import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { inviteQr } from './room-access.mjs';
import { businessAccountMode } from './business-settings.mjs';
import { assertBusinessContent, createBusinessWorkflow } from './business-workflow.mjs';
import { createBusinessReads } from './business-reads.mjs';
import { readPrivateQuote } from './private-quotes.mjs';
import { findSticker } from './public/stickers.js';

const sessionLifetime = 12 * 60 * 60 * 1000;
const inviteLifetime = 48 * 60 * 60 * 1000;
const passwordIterations = 100_000;
const roles = new Set(['owner','admin','agent']);
const elevated = new Set(['owner','admin']);
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const idPattern = /^[\w-]{1,64}$/;
const encoder = new TextEncoder();
const invitationError = 'この招待リンクは利用できません。';

const token = () => randomBytes(32).toString('base64url');
const sha256 = value => createHash('sha256').update(value).digest('hex');
const equal = (left,right) => {
  const a=Buffer.from(left);
  const b=Buffer.from(right);
  return a.length===b.length && timingSafeEqual(a,b);
};

async function passwordHash(password,salt) {
  const material=await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);
  const bits=await crypto.subtle.deriveBits({
    name:'PBKDF2',hash:'SHA-256',salt:Buffer.from(salt,'base64url'),iterations:passwordIterations
  },material,256);
  return Buffer.from(bits).toString('base64url');
}

function prepare(store) {
  store.run(`CREATE TABLE IF NOT EXISTS operator_users (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, salt TEXT NOT NULL,
    password_hash TEXT NOT NULL, created INTEGER NOT NULL)`);
  store.run(`CREATE TABLE IF NOT EXISTS operator_sessions (
    hash TEXT PRIMARY KEY, operator TEXT NOT NULL REFERENCES operator_users(id),
    expires INTEGER NOT NULL)`);
  store.run('CREATE INDEX IF NOT EXISTS operator_session_expiry ON operator_sessions(expires)');
  store.run(`CREATE TABLE IF NOT EXISTS operator_accounts (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, shadow_uid TEXT NOT NULL UNIQUE REFERENCES users(id),
    created INTEGER NOT NULL)`);
  store.run(`CREATE TABLE IF NOT EXISTS operator_memberships (
    account TEXT NOT NULL REFERENCES operator_accounts(id), operator TEXT NOT NULL REFERENCES operator_users(id),
    role TEXT NOT NULL CHECK (role IN ('owner','admin','agent')), PRIMARY KEY(account,operator))`);
  store.run(`CREATE TABLE IF NOT EXISTS operator_invites (
    hash TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES operator_accounts(id),
    role TEXT NOT NULL CHECK (role IN ('admin','agent')), expires INTEGER NOT NULL,
    created_by TEXT NOT NULL REFERENCES operator_users(id), used INTEGER)`);
  store.run('CREATE INDEX IF NOT EXISTS operator_invite_expiry ON operator_invites(expires)');
  store.run(`CREATE TABLE IF NOT EXISTS operator_groups (
    account TEXT NOT NULL REFERENCES operator_accounts(id), room TEXT NOT NULL UNIQUE REFERENCES rooms(id),
    locked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(account,room))`);
  store.run(`CREATE TABLE IF NOT EXISTS operator_threads (
    account TEXT NOT NULL REFERENCES operator_accounts(id), member TEXT NOT NULL REFERENCES users(id),
    room TEXT NOT NULL UNIQUE REFERENCES rooms(id), created INTEGER NOT NULL,
    PRIMARY KEY(account,member))`);
}

function clean(value,max,requireThat,label) {
  requireThat(typeof value==='string',400,label+'を確認してください。');
  const result=value.trim();
  requireThat(result.length>0 && result.length<=max && !result.includes('\0'),400,
    label+'は'+max+'文字以内で入力してください。');
  return result;
}
function cleanEmail(value,requireThat) {
  const email=clean(value,254,requireThat,'メールアドレス').toLowerCase();
  requireThat(emailPattern.test(email),400,'メールアドレスを確認してください。');
  return email;
}
function cleanPassword(value,requireThat) {
  requireThat(typeof value==='string' && value.length>=12 && value.length<=128,400,
    'パスワードは12文字以上128文字以内で入力してください。');
  return value;
}

export function createOperations({
  store,baseUrl,demo=false,poll=false,bootstrapCode='',roomAccess,rooms=roomAccess,business,businessSettings,
  conversationAttachments,operatorArticles,siteOwnerInvites,isBusinessPaused=()=>false,stickerPreferences,businessProfiles,appearance,roomLifecycle
}={}) {
  prepare(store);
  const workflow=createBusinessWorkflow({store});
  const businessReads=createBusinessReads({store});
  const local=new URL(baseUrl).protocol==='http:';
  const cookieName=local?'towanote_ops':demo&&poll?'__Host-towanote_ops_demo':'__Host-towanote_ops';

  function appendCookie(res,value,age) {
    res.appendHeader('Set-Cookie',cookieName+'='+value+'; Max-Age='+age+
      '; Path=/; HttpOnly; SameSite=Lax'+(local?'':'; Secure'));
  }
  function sessionToken(req) {
    return (req.headers.cookie||'').split(';').map(part=>part.trim())
      .find(part=>part.startsWith(cookieName+'='))?.slice(cookieName.length+1)||'';
  }
  function operatorFor(req) {
    const value=sessionToken(req);
    if(!value) return null;
    return store.get(`SELECT u.id,u.email FROM operator_sessions s
      JOIN operator_users u ON u.id=s.operator WHERE s.hash=? AND s.expires>?`,sha256(value),Date.now());
  }
  function issueSession(req,res,operator) {
    const previous=sessionToken(req);
    if(previous) store.run('DELETE FROM operator_sessions WHERE hash=?',sha256(previous));
    const value=token();
    store.run('INSERT INTO operator_sessions VALUES (?,?,?)',sha256(value),operator,Date.now()+sessionLifetime);
    appendCookie(res,value,sessionLifetime/1000);
  }
  function membership(account,operator) {
    return store.get(`SELECT m.role,a.name,a.shadow_uid FROM operator_memberships m
      JOIN operator_accounts a ON a.id=m.account WHERE m.account=? AND m.operator=?`,account,operator);
  }
  function requireMembership(account,operator,requireThat,allowed=roles) {
    requireThat(idPattern.test(account),404,'運営アカウントが見つかりません。');
    const member=membership(account,operator);
    requireThat(member && allowed.has(member.role),404,'運営アカウントが見つかりません。');
    return member;
  }
  function invitationCode(value,requireThat) {
    requireThat(typeof value==='string',404,invitationError);
    const result=value.trim();
    requireThat(result.length>0&&result.length<=256&&!result.includes('\0'),404,invitationError);
    return result;
  }
  function availableInvitation(invite) {
    const businessOwner=siteOwnerInvites?.inspect?.(invite);
    if(businessOwner) return businessOwner;
    const staff=store.get(`SELECT account,role FROM operator_invites
      WHERE hash=? AND used IS NULL AND expires>?`,sha256(invite),Date.now());
    if(staff) return {kind:'staff',...staff};
    if(!store.get('SELECT 1 FROM operator_users LIMIT 1')&&bootstrapCode&&
        equal(sha256(invite),sha256(bootstrapCode))) return {kind:'bootstrap'};
    return null;
  }
  function memberCount(account) {
    return store.get(`SELECT count(DISTINCT uid) AS members FROM (
      SELECT m.uid FROM operator_groups g JOIN members m ON m.room=g.room
        JOIN users u ON u.id=m.uid WHERE g.account=? AND u.provider<>'official'
      UNION
      SELECT t.member AS uid FROM operator_threads t WHERE t.account=?)`,account,account)?.members||0;
  }
  function accountSummary(account,operator) {
    const member=membership(account,operator);
    return member&&{id:account,name:member.name,members:memberCount(account),role:member.role};
  }
  function insertAccountRows(operator,name,account,shadow,now=Date.now()) {
    store.run(`INSERT INTO users
      (id,provider,subject,name,color,avatar,share_reads,share_reads_since,profile_authored)
      VALUES (?,'official',?,?,0,'slate',0,NULL,1)`,shadow,account,name);
    store.run('INSERT INTO operator_accounts VALUES (?,?,?,?)',account,name,shadow,now);
    store.run("INSERT INTO operator_memberships VALUES (?,?,'owner')",account,operator);
  }
  function createAccount(operator,name) {
    const account=randomUUID();
    const shadow=randomUUID();
    store.transaction(()=>insertAccountRows(operator,name,account,shadow));
    return account;
  }
  function conversation(account,room,operator,requireThat) {
    const access=requireMembership(account,operator,requireThat);
    const target=store.get(`SELECT 'thread' AS type FROM operator_threads WHERE account=? AND room=?
      UNION ALL SELECT 'group' AS type FROM operator_groups WHERE account=? AND room=? LIMIT 1`,
      account,room,account,room);
    requireThat(target,404,'会話が見つかりません。');
    return {...target,shadow_uid:access.shadow_uid,closed:!!roomLifecycle?.isClosed(room)};
  }
  function messageRows(rows) {
    return rows.map(row=>{
      const quote=readPrivateQuote(store,row.id);
      return {...row,official:!!row.official,...(quote?{quote}:{})};
    });
  }
  function conversationMessages(condition, order, values) {
    const rows=store.all(`SELECT m.id,m.body,m.at,m.reply,u.name,m.uid=? AS official,
      quotedAuthor.name AS reply_name,
      CASE WHEN ref.deleted IS NULL AND ref.id IS NOT NULL
        THEN coalesce(nullif(substr(ref.body,1,120),''),'添付ファイル') END AS reply_body,
      sticker.sticker_id AS stickerId
      FROM messages m JOIN users u ON u.id=m.uid
      LEFT JOIN message_stickers sticker ON sticker.mid=m.id
      LEFT JOIN messages ref ON ref.id=m.reply AND ref.room=m.room
      LEFT JOIN users quotedAuthor ON quotedAuthor.id=ref.uid
      WHERE m.room=? AND m.deleted IS NULL ${condition}
      ORDER BY ${order}`,...values);
    return messageRows(rows);
  }
  function rowsFor(room,shadow,around) {
    if(!around) return conversationMessages('','m.id DESC LIMIT 100',[shadow,room]).reverse();
    const before=conversationMessages('AND m.id<=?','m.id DESC LIMIT 30',[shadow,room,around]).reverse();
    const after=conversationMessages('AND m.id>?','m.id LIMIT 30',[shadow,room,around]);
    return [...before,...after];
  }
  function currentAgain(req,expected,requireThat) {
    const current=operatorFor(req);
    requireThat(current?.id===expected,401,'運営画面へ再度ログインしてください。');
    return current;
  }
  function articleAccess(account,room,operator,requireThat) {
    const member=requireMembership(account,operator,requireThat);
    requireThat(store.get(`SELECT 1 FROM operator_groups g JOIN rooms r ON r.id=g.room
      WHERE g.account=? AND g.room=? AND r.kind='room'`,account,room),404,'ルームが見つかりません。');
    return member;
  }
  function conversationStillAuthorized(req,expected,account,room,writable=false) {
    if(operatorFor(req)?.id!==expected) return false;
    if(writable && (roomLifecycle?.isClosed(room) || businessAccountMode(store,account)!=='chat')) return false;
    const access=membership(account,expected);
    const linked=store.get(`SELECT 1 FROM operator_threads WHERE account=? AND room=?
      UNION ALL SELECT 1 FROM operator_groups WHERE account=? AND room=? LIMIT 1`,account,room,account,room);
    return !!(access && linked && store.get('SELECT 1 FROM members WHERE room=? AND uid=?',room,access.shadow_uid));
  }
  async function seedDemo(req,res) {
    let operator=store.get("SELECT id FROM operator_users WHERE email='demo@towanote.local'");
    if(!operator) {
      const id=randomUUID();
      store.run(`INSERT INTO operator_users VALUES (?,'demo@towanote.local','demo','demo',?)`,id,Date.now());
      operator={id};
      for(const name of ['TowaNote 公式','作品案内デスク','コミュニティ運営']) createAccount(id,name);
    }
    issueSession(req,res,operator.id);
  }

  function ensureOfficialThread(account,member) {
    let thread=store.get('SELECT room FROM operator_threads WHERE account=? AND member=?',account.id,member);
    let greeting=null;
    if(!thread) {
      const pair=[account.shadow_uid,member].sort().join(':');
      const candidate=randomUUID();
      store.transaction(()=>{
        const linked=store.get('SELECT room FROM operator_threads WHERE account=? AND member=?',account.id,member);
        if(linked) return;
        const existing=store.get('SELECT id FROM rooms WHERE pair=?',pair);
        const room=existing?.id||candidate;
        if(!existing) {
          store.run("INSERT INTO rooms(id,kind,title,pair,created) VALUES (?,'dm','',?,?)",
            room,pair,Date.now());
          store.run('INSERT INTO members(room,uid) VALUES (?,?),(?,?)',
            room,account.shadow_uid,room,member);
        }
        store.run('INSERT INTO operator_threads VALUES (?,?,?,?)',account.id,member,room,Date.now());
        greeting=businessSettings?.greetNewThread?.({
          account:account.id,member,room,uid:account.shadow_uid
        }) || null;
      });
      thread=store.get('SELECT room FROM operator_threads WHERE account=? AND member=?',account.id,member);
    }
    return {room:thread.room,greeting};
  }

  async function route(context) {
    const {path,url,method,req,res,input,requireThat,json,throttle,notify,postMessage,publishMessages}=context;
    if(!path.startsWith('/api/manage/')) return false;
    if(path==='/api/manage/session'&&method==='GET') {
      const operator=operatorFor(req);
      json(res,200,{me:operator?{id:operator.id,email:operator.email}:null,demo});
      return true;
    }
    if(path==='/api/manage/logout'&&method==='POST') {
      const value=sessionToken(req);
      if(value) store.run('DELETE FROM operator_sessions WHERE hash=?',sha256(value));
      appendCookie(res,'',0);
      json(res,200,{ok:true});
      return true;
    }
    if(path==='/api/manage/demo'&&method==='POST') {
      requireThat(demo,404,'この操作は利用できません。');
      throttle('operator-demo:'+req.socket.remoteAddress,20);
      const credentials=await input(req);
      requireThat(credentials?.username==='admin'&&credentials.password==='0000',401,'ユーザー名またはパスワードを確認してください。');
      await seedDemo(req,res);
      json(res,200,{ok:true});
      return true;
    }
    if(path==='/api/manage/invitation'&&method==='POST') {
      requireThat(!demo,404,invitationError);
      throttle('operator-invitation:'+req.socket.remoteAddress,12);
      const data=await input(req);
      const invite=invitationCode(data.invite,requireThat);
      throttle('operator-invitation-code:'+sha256(invite),6);
      const invitation=availableInvitation(invite);
      requireThat(invitation,404,invitationError);
      json(res,200,invitation.kind==='business-owner'?{
        ok:true,kind:'business-owner',businessName:invitation.businessName,expires:invitation.expires
      }:{ok:true});
      return true;
    }
    if(path==='/api/manage/register'&&method==='POST') {
      requireThat(!demo,404,'この操作は利用できません。');
      throttle('operator-register:'+req.socket.remoteAddress,8);
      const data=await input(req);
      const email=cleanEmail(data.email,requireThat);
      throttle('operator-register-email:'+sha256(email),5);
      const password=cleanPassword(data.password,requireThat);
      const invite=invitationCode(data.invite,requireThat);
      const available=availableInvitation(invite);
      requireThat(available,403,invitationError);
      const salt=randomBytes(18).toString('base64url');
      const digest=await passwordHash(password,salt);
      const id=randomUUID();
      store.transaction(()=>{
        const current=availableInvitation(invite);
        requireThat(current?.kind===available.kind,403,invitationError);
        if(available.kind==='business-owner') {
          requireThat(current.id===available.id&&current.businessName===available.businessName,403,invitationError);
        }
        if(available.kind==='staff') {
          requireThat(current.account===available.account&&current.role===available.role,403,invitationError);
        }
        if(available.kind==='bootstrap') {
          const first=!store.get('SELECT 1 FROM operator_users LIMIT 1');
          requireThat(!!bootstrapCode&&equal(sha256(invite),sha256(bootstrapCode)),403,
            invitationError);
          requireThat(first,403,invitationError);
        }
        let staff=null;
        if(available.kind==='staff') {
          const now=Date.now();
          staff=store.get(`UPDATE operator_invites SET used=?
            WHERE hash=? AND used IS NULL AND expires>? RETURNING account,role`,now,sha256(invite),now);
          requireThat(staff,403,invitationError);
        }
        requireThat(!store.get('SELECT 1 FROM operator_users WHERE email=?',email),409,
          'このメールアドレスは登録済みです。');
        store.run('INSERT INTO operator_users VALUES (?,?,?,?,?)',id,email,salt,digest,Date.now());
        if(staff) store.run('INSERT INTO operator_memberships VALUES (?,?,?)',
          staff.account,id,staff.role);
        if(available.kind==='business-owner') {
          const account=randomUUID();
          insertAccountRows(id,available.businessName,account,randomUUID());
          siteOwnerInvites.claim(invite,{account,businessName:available.businessName},requireThat);
        }
      });
      issueSession(req,res,id);
      json(res,201,{ok:true});
      return true;
    }
    if(path==='/api/manage/login'&&method==='POST') {
      requireThat(!demo,404,'この操作は利用できません。');
      throttle('operator-login:'+req.socket.remoteAddress,12);
      const data=await input(req);
      const email=cleanEmail(data.email,requireThat);
      throttle('operator-login-email:'+sha256(email),8);
      const password=cleanPassword(data.password,requireThat);
      const operator=store.get('SELECT id,salt,password_hash FROM operator_users WHERE email=?',email);
      const salt=operator?.salt||randomBytes(18).toString('base64url');
      const digest=await passwordHash(password,salt);
      requireThat(operator&&equal(digest,operator.password_hash),401,
        'メールアドレスまたはパスワードを確認してください。');
      issueSession(req,res,operator.id);
      json(res,200,{ok:true});
      return true;
    }

    const operator=operatorFor(req);
    requireThat(operator,401,'運営画面へログインしてください。');
    if(path==='/api/manage/sticker-preferences') {
      requireThat(stickerPreferences,503,'スタンプ設定は準備中です。');
      const actor='operator:'+operator.id;
      if(method==='GET') json(res,200,stickerPreferences.state(actor));
      else if(method==='PATCH') {
        throttle('operator-sticker:'+operator.id,90);
        const data=await input(req);
        currentAgain(req,operator.id,requireThat);
        json(res,200,stickerPreferences.favorite(actor,data,requireThat));
      } else requireThat(false,405,'この操作には対応していません。');
      return true;
    }
    if(path==='/api/manage/accounts'&&method==='GET') {
      const accounts=store.all('SELECT account FROM operator_memberships WHERE operator=? ORDER BY account',operator.id)
        .map(row=>accountSummary(row.account,operator.id));
      json(res,200,{accounts});
      return true;
    }
    if(path==='/api/manage/accounts'&&method==='POST') {
      const canCreate=!store.get('SELECT 1 FROM operator_memberships WHERE operator=?',operator.id)||
        !!store.get("SELECT 1 FROM operator_memberships WHERE operator=? AND role='owner'",operator.id);
      requireThat(canCreate,403,'運営アカウントを作成する権限がありません。');
      const data=await input(req);
      currentAgain(req,operator.id,requireThat);
      const account=createAccount(operator.id,clean(data.name,50,requireThat,'運営アカウント名'));
      json(res,201,{account:accountSummary(account,operator.id)});
      return true;
    }
    const attachmentMatch=path.match(/^\/api\/manage\/accounts\/([\w-]{1,64})\/conversations\/([\w-]{1,64})\/(uploads|attachments\/([0-9a-f-]{36})(?:\/(preview))?)$/);
    if(attachmentMatch) {
      const [,account,room,action,file,previewAction]=attachmentMatch;
      const targetRoom=conversation(account,room,operator.id,requireThat);
      requireThat(conversationAttachments,503,'この環境では添付を利用できません。');
      if(action==='uploads'&&method==='POST') {
        requireThat(!targetRoom.closed,409,'このグループは解散済みです。');
        requireThat(businessAccountMode(store,account)==='chat',409,
          'この公式アカウントは現在、配信専用モードです。手動メッセージは送信できません。');
        throttle('operator-upload:'+operator.id,30);
        await conversationAttachments.upload(room,{...context,user:{id:targetRoom.shadow_uid},
          stillAuthorized:()=>conversationStillAuthorized(req,operator.id,account,room,true)});
        return true;
      }
      if(action.startsWith('attachments/')&&!previewAction&&(method==='GET'||method==='HEAD')) {
        if(method==='GET') throttle('operator-attachment-read:'+operator.id,240);
        await conversationAttachments.serve(room,file,{...context,
          stillAuthorized:()=>conversationStillAuthorized(req,operator.id,account,room)});
        return true;
      }
      if(previewAction==='preview'&&(method==='GET'||method==='PUT')) {
        requireThat(typeof conversationAttachments.preview==='function',503,'プレビューは準備中です。');
        throttle('operator-attachment-preview-'+method.toLowerCase()+':'+operator.id,method==='GET'?360:120);
        requireThat(method!=='PUT' || !targetRoom.closed,409,'このグループは解散済みです。');
        await conversationAttachments.preview(room,file,{...context,user:{id:targetRoom.shadow_uid},
          stillAuthorized:()=>conversationStillAuthorized(req,operator.id,account,room,method==='PUT')});
        return true;
      }
      requireThat(false,404,'指定された操作は見つかりません。');
    }
    const publicProfile=path.match(/^\/api\/manage\/accounts\/([\w-]{1,64})\/profile$/);
    if(publicProfile) {
      const account=publicProfile[1];
      const scope=requireMembership(account,operator.id,requireThat);
      requireThat(businessProfiles,503,'公開プロフィールは準備中です。');
      if(method==='GET') {
        json(res,200,{profile:businessProfiles.get(account)});
        return true;
      }
      requireThat(method==='PATCH',405,'この操作には対応していません。');
      requireThat(elevated.has(scope.role),403,'この操作を行う権限がありません。');
      const data=await input(req);
      currentAgain(req,operator.id,requireThat);
      requireThat(elevated.has(requireMembership(account,operator.id,requireThat).role),403,'この操作を行う権限がありません。');
      const profile=businessProfiles.update(account,data,requireThat);
      const affected=store.all(`SELECT room FROM operator_threads WHERE account=?
        UNION SELECT room FROM operator_groups WHERE account=? LIMIT 250`,account,account);
      for(const {room} of affected) notify(room,scope.shadow_uid);
      json(res,200,{profile});
      return true;
    }
    const articleMatch=path.match(/^\/api\/manage\/accounts\/([\w-]{1,64})\/groups\/([\w-]{1,64})\/articles(?:\/([0-9a-f-]{36}))?$/);
    if(articleMatch) {
      const [,account,room,articleId]=articleMatch;
      let member=articleAccess(account,room,operator.id,requireThat);
      const canManage=elevated.has(member.role) && !roomLifecycle?.isClosed(room);
      requireThat(operatorArticles,503,'作品案内は準備中です。');
      if(method==='GET'&&!articleId) {
        const publishingPaused=isBusinessPaused(account);
        json(res,200,{items:operatorArticles.list(room),canManage,
          ...(publishingPaused?{publishingPaused:true}:{})});
        return true;
      }
      requireThat(canManage,403,'この操作を行う権限がありません。');
      if((method==='POST'&&!articleId)||(method==='PATCH'&&articleId)) {
        const data=await input(req);
        currentAgain(req,operator.id,requireThat);
        member=articleAccess(account,room,operator.id,requireThat);
        requireThat(elevated.has(member.role),403,'この操作を行う権限がありません。');
        requireThat(!roomLifecycle?.isClosed(room),409,'このグループは解散済みです。');
        if(method==='POST') {
          requireThat(!isBusinessPaused(account),409,'このビジネスの作品公開は一時停止中です。');
          const article=operatorArticles.create(room,data,requireThat);
          notify(room,member.shadow_uid);
          json(res,201,{article});
          return true;
        }
        requireThat(data.remove===true,400,'削除する作品案内を確認してください。');
        operatorArticles.remove(room,articleId,requireThat);
        notify(room,member.shadow_uid);
        json(res,200,{ok:true});
        return true;
      }
      requireThat(false,404,'指定された操作は見つかりません。');
    }
    const businessMatch=path.match(/^\/api\/manage\/accounts\/([\w-]{1,64})\/(?:campaigns|menu|assets|settings|read-settings)(?:\/|$)/);
    if(businessMatch) {
      const account=businessMatch[1];
      const member=requireMembership(account,operator.id,requireThat);
      if(path==='/api/manage/accounts/'+account+'/settings') {
        requireThat(businessSettings?.manageRoute,503,'ビジネス設定は準備中です。');
        const handled=await businessSettings.manageRoute({...context,account,member,operator,
          currentAgain:()=>currentAgain(req,operator.id,requireThat)});
        if(handled!==false) return true;
      }
      if(path==='/api/manage/accounts/'+account+'/read-settings') {
        const handled=await businessReads.manageRoute({...context,account,member,operator,
          currentAgain:()=>currentAgain(req,operator.id,requireThat)});
        if(handled!==false) return true;
      }
      requireThat(business?.manageRoute,503,'ビジネス配信は準備中です。');
      const handled=await business.manageRoute({...context,account,member,operator,
        currentAgain:()=>currentAgain(req,operator.id,requireThat)});
      if(handled!==false) return true;
      requireThat(false,404,'指定された操作は見つかりません。');
    }
    const workflowMatch=path.match(/^\/api\/manage\/accounts\/([\w-]{1,64})(?:\/workflow|\/conversations\/[\w-]{1,64}\/(?:workflow|search))$/);
    if(workflowMatch) {
      const account=workflowMatch[1];
      const member=requireMembership(account,operator.id,requireThat);
      const handled=await workflow.manageRoute({...context,account,member,operator,
        currentAgain:()=>currentAgain(req,operator.id,requireThat)});
      if(handled!==false) return true;
      requireThat(false,404,'指定された操作は見つかりません。');
    }
    const match=path.match(/^\/api\/manage\/accounts\/([\w-]{1,64})(?:\/(groups|invites|conversations)(?:\/([\w-]{1,64}))?(?:\/(invite|access|consult|appearance|close))?)?$/);
    requireThat(match,404,'指定された操作は見つかりません。');
    const [,account,resource,target,action]=match;
    const member=requireMembership(account,operator.id,requireThat);
    if(!resource&&method==='GET') {
      const groups=workflow.decorate(account,store.all(`SELECT r.id,r.title,r.description,
        (SELECT count(*) FROM members mx JOIN users ux ON ux.id=mx.uid
          WHERE mx.room=r.id AND ux.provider<>'official') AS members,g.locked
        FROM operator_groups g JOIN rooms r ON r.id=g.room WHERE g.account=?
        ORDER BY r.created DESC`,account).map(row=>({...row,locked:!!row.locked,closed:!!roomLifecycle?.isClosed(row.id)})));
      const threads=workflow.decorate(account,store.all(`SELECT t.room AS id,u.name AS title,2 AS members,
        coalesce((SELECT max(id) FROM messages WHERE room=t.room AND deleted IS NULL),0) AS latest,
        (SELECT count(*) FROM messages m WHERE m.room=t.room AND m.uid=t.member AND m.deleted IS NULL
          AND m.id>coalesce(seen.seen,0)) AS unread
        FROM operator_threads t JOIN users u ON u.id=t.member JOIN operator_accounts a ON a.id=t.account
        LEFT JOIN members seen ON seen.room=t.room AND seen.uid=a.shadow_uid
        WHERE t.account=? ORDER BY latest DESC,t.created DESC`,account));
      json(res,200,{account:accountSummary(account,operator.id),groups,threads});
      return true;
    }
    if(resource==='groups'&&!target&&method==='POST') {
      requireThat(elevated.has(member.role),403,'この操作を行う権限がありません。');
      const data=await input(req);
      currentAgain(req,operator.id,requireThat);
      const title=clean(data.title,40,requireThat,'ルーム名');
      const description=typeof data.description==='string'?data.description.trim():'';
      requireThat(description.length<=240,400,'ルームの説明は240文字以内で入力してください。');
      const configuration=rooms?.settings?.({
        access:data.password?'password':'open',password:data.password,visibility:data.visibility ?? 'invite'
      },requireThat);
      const room=randomUUID();
      store.transaction(()=>{
        store.run("INSERT INTO rooms(id,kind,title,description,owner,created) VALUES (?,'room',?,?,?,?)",
          room,title,description,member.shadow_uid,Date.now());
        store.run('INSERT INTO members(room,uid) VALUES (?,?)',room,member.shadow_uid);
        store.run('INSERT INTO operator_groups VALUES (?,?,?)',account,room,+!!data.password);
        rooms?.provision?.(room,configuration);
      });
      notify(null,member.shadow_uid);
      json(res,201,{room});
      return true;
    }
    if(resource==='groups'&&target&&['appearance','close'].includes(action)) {
      requireThat(elevated.has(member.role),403,'この操作を行う権限がありません。');
      const group=store.get(`SELECT r.title FROM operator_groups g JOIN rooms r ON r.id=g.room
        WHERE g.account=? AND g.room=?`,account,target);
      requireThat(group,404,'グループが見つかりません。');
      if(action==='appearance' && method==='GET') {
        json(res,200,appearance.getRoom(member.shadow_uid,target).shared);
        return true;
      }
      requireThat((action==='appearance' && method==='PATCH') || (action==='close' && method==='POST'),
        405,'この操作には対応していません。');
      const data=await input(req);
      currentAgain(req,operator.id,requireThat);
      requireThat(elevated.has(requireMembership(account,operator.id,requireThat).role),403,'この操作を行う権限がありません。');
      if(action==='close') {
        requireThat(data.confirmation===group.title,400,'確認のためグループ名を入力してください。');
        const archived=roomLifecycle.close(target,{id:member.shadow_uid,type:'business'},requireThat);
        business?.cancelClosedGroupSchedules?.(target);
        notify(target,member.shadow_uid);
        json(res,200,{closed:true,closedAt:archived.closedAt});
        return true;
      }
      requireThat(!roomLifecycle.isClosed(target),409,'このグループは解散済みです。');
      const settings=appearance.setShared(target,data,requireThat);
      notify(target,member.shadow_uid);
      json(res,200,settings);
      return true;
    }
    if(resource==='groups'&&target&&action==='invite'&&method==='POST') {
      requireThat(elevated.has(member.role),403,'この操作を行う権限がありません。');
      requireThat(store.get('SELECT 1 FROM operator_groups WHERE account=? AND room=?',account,target),404,
        'ルームが見つかりません。');
      currentAgain(req,operator.id,requireThat);
      requireThat(typeof rooms?.getInvite==='function',503,'招待URLは準備中です。');
      const invitation=rooms.getInvite(target,member.shadow_uid,requireThat);
      const qr=await inviteQr(invitation.inviteUrl);
      currentAgain(req,operator.id,requireThat);
      requireThat(elevated.has(requireMembership(account,operator.id,requireThat).role),403,'この操作を行う権限がありません。');
      const current=rooms.getInvite(target,member.shadow_uid,requireThat);
      requireThat(current.inviteUrl===invitation.inviteUrl,409,'招待URLが更新されました。もう一度開いてください。');
      json(res,200,{url:current.inviteUrl,qr,locked:current.locked,visibility:current.visibility});
      return true;
    }
    if(resource==='groups'&&target&&action==='access'&&method==='PATCH') {
      requireThat(elevated.has(member.role),403,'この操作を行う権限がありません。');
      requireThat(store.get('SELECT 1 FROM operator_groups WHERE account=? AND room=?',account,target),404,
        'ルームが見つかりません。');
      const data=await input(req);
      currentAgain(req,operator.id,requireThat);
      requireThat(elevated.has(requireMembership(account,operator.id,requireThat).role),403,'この操作を行う権限がありません。');
      requireThat(typeof rooms?.updateSettings==='function',503,'参加方法の変更は準備中です。');
      let invitation;
      store.transaction(()=>{
        invitation=rooms.updateSettings(target,member.shadow_uid,data,requireThat);
        store.run('UPDATE operator_groups SET locked=? WHERE account=? AND room=?',
          +invitation.locked,account,target);
      });
      notify(target,member.shadow_uid);
      const qr=await inviteQr(invitation.inviteUrl);
      currentAgain(req,operator.id,requireThat);
      requireThat(elevated.has(requireMembership(account,operator.id,requireThat).role),403,'この操作を行う権限がありません。');
      const current=rooms.getInvite(target,member.shadow_uid,requireThat);
      requireThat(current.inviteUrl===invitation.inviteUrl,409,'招待URLが更新されました。もう一度開いてください。');
      json(res,200,{url:current.inviteUrl,qr,locked:current.locked,visibility:current.visibility});
      return true;
    }
    if(resource==='invites'&&!target&&method==='POST') {
      requireThat(!demo,404,'この操作は利用できません。');
      requireThat(elevated.has(member.role),403,'この操作を行う権限がありません。');
      const data=await input(req);
      currentAgain(req,operator.id,requireThat);
      const role=data.role===undefined?'agent':data.role;
      requireThat(role==='admin'||role==='agent',400,'運営権限を確認してください。');
      const code=token();
      const expires=Date.now()+inviteLifetime;
      store.run('INSERT INTO operator_invites VALUES (?,?,?,?,?,NULL)',
        sha256(code),account,role,expires,operator.id);
      const url=new URL('/manage#invite='+encodeURIComponent(code),baseUrl).href;
      json(res,201,{url,expires});
      return true;
    }
    if(resource==='conversations'&&target&&!action&&method==='GET') {
      const targetRoom=conversation(account,target,operator.id,requireThat);
      const rawAround=url.searchParams.get('around');
      let around;
      if(rawAround!==null) {
        requireThat(/^\d{1,16}$/.test(rawAround),400,'表示するメッセージを確認してください。');
        around=Number(rawAround);
        requireThat(Number.isSafeInteger(around)&&around>0,400,'表示するメッセージを確認してください。');
        requireThat(store.get('SELECT 1 FROM messages WHERE room=? AND id=? AND deleted IS NULL',target,around),404,
          'メッセージが見つかりません。');
      }
      const rows=rowsFor(target,targetRoom.shadow_uid,around);
      conversationAttachments?.decorateRows(target,rows,targetRoom.shadow_uid);
      const readView=businessReads.operatorConversation(account,target,rows);
      json(res,200,{...readView,mode:businessAccountMode(store,account),closed:targetRoom.closed,
        attachmentsEnabled:!!conversationAttachments?.attachmentsEnabled,
        attachmentMaxBytes:conversationAttachments?.attachmentMaxBytes || 0});
      return true;
    }
    if(resource==='conversations'&&target&&!action&&method==='POST') {
      const data=await input(req);
      currentAgain(req,operator.id,requireThat);
      const sticker=data.stickerId===undefined?null:findSticker(data.stickerId);
      requireThat(data.stickerId===undefined || sticker,400,'スタンプを選び直してください。');
      requireThat(!sticker || data.body===undefined || data.body==='',400,
        'スタンプの内容を変更することはできません。');
      requireThat(sticker || data.body===undefined || typeof data.body==='string',400,'メッセージを確認してください。');
      const body=sticker?.scene.label || (data.body || '').trim();
      requireThat(body.length<=4000 && !body.includes('\0'),400,'メッセージは4000文字以内で入力してください。');
      const targetRoom=conversation(account,target,operator.id,requireThat);
      requireThat(!targetRoom.closed,409,'このグループは解散済みです。');
      assertBusinessContent(store,target,body,requireThat);
      let quote;
      if(data.quote!==undefined) {
        requireThat(data.quote && typeof data.quote==='object' && !Array.isArray(data.quote) &&
          idPattern.test(data.quote.room) && Number.isSafeInteger(data.quote.mid) && data.quote.mid>0,
        400,'引用元のメッセージを確認してください。');
        quote={room:data.quote.room,mid:data.quote.mid};
      }
      requireThat(typeof postMessage==='function',503,'メッセージ送信は準備中です。');
      const sent=await postMessage(target,targetRoom.shadow_uid,{
        ...(sticker?{stickerId:sticker.id}:{body}),
        ...(data.attachments===undefined?{}:{attachments:data.attachments}),
        ...(data.request===undefined?{}:{request:data.request}),
        ...(data.reply===undefined?{}:{reply:data.reply}),
        ...(quote?{quote}:{})
      },'operator:'+operator.id);
      currentAgain(req,operator.id,requireThat);
      conversation(account,target,operator.id,requireThat);
      const [message]=conversationMessages('AND m.id=?','m.id',[targetRoom.shadow_uid,target,sent.id]);
      requireThat(message,404,'送信したメッセージを確認できませんでした。');
      conversationAttachments?.decorateRows(target,[message],targetRoom.shadow_uid);
      json(res,sent.created===false?200:201,{message});
      return true;
    }
    if(resource==='conversations'&&target&&action==='consult'&&method==='POST') {
      requireThat(store.get('SELECT 1 FROM operator_groups WHERE account=? AND room=?',account,target),404,
        'グループが見つかりません。');
      const data=await input(req);
      requireThat(data && Number.isSafeInteger(data.message) && data.message>0,400,
        '引用するメッセージを確認してください。');
      currentAgain(req,operator.id,requireThat);
      const sourceRoom=conversation(account,target,operator.id,requireThat);
      requireThat(!sourceRoom.closed,409,'このグループは解散済みです。');
      const source=store.get(`SELECT m.id,m.room,m.uid,m.body,u.name FROM messages m
        JOIN users u ON u.id=m.uid JOIN operator_groups g ON g.room=m.room
        JOIN members active ON active.room=m.room AND active.uid=m.uid
        WHERE g.account=? AND g.room=? AND m.id=? AND m.deleted IS NULL AND u.provider<>'official'`,
      account,target,data.message);
      requireThat(source,404,'引用するメッセージが見つかりません。');
      const accountRecord=store.get('SELECT id,shadow_uid FROM operator_accounts WHERE id=?',account);
      requireThat(accountRecord,404,'運営アカウントが見つかりません。');
      const thread=ensureOfficialThread(accountRecord,source.uid);
      if(thread.greeting && typeof publishMessages==='function') {
        await publishMessages([thread.greeting],accountRecord.shadow_uid);
      }
      currentAgain(req,operator.id,requireThat);
      const clipped=[...source.body.trim()].slice(0,240).join('') || '添付のある投稿';
      json(res,200,{room:thread.room,title:source.name,
        quote:{room:source.room,mid:source.id,body:clipped,name:source.name}});
      return true;
    }
    requireThat(false,404,'指定された操作は見つかりません。');
  }

  async function memberRoute(context) {
    const {path,method,user,json,requireThat,notify,publishMessages,res}=context;
    const database=store;
    if(path==='/api/official-accounts'&&method==='GET') {
      json(res,200,{accounts:database.all('SELECT id,name FROM operator_accounts ORDER BY created,name')});
      return true;
    }
    const publicProfile=path.match(/^\/api\/official-accounts\/([\w-]{1,64})\/profile$/);
    if(publicProfile && method==='GET') {
      const account=publicProfile[1];
      const known=database.get(`SELECT 1 FROM operator_threads WHERE account=? AND member=?
        UNION SELECT 1 FROM operator_groups g JOIN members m ON m.room=g.room
        WHERE g.account=? AND m.uid=? LIMIT 1`,account,user.id,account,user.id);
      requireThat(known && !isBusinessPaused(account),404,'公開プロフィールが見つかりません。');
      const profile=businessProfiles?.get(account);
      requireThat(profile,404,'公開プロフィールが見つかりません。');
      json(res,200,{profile});
      return true;
    }
    const match=path.match(/^\/api\/official-accounts\/([\w-]{1,64})\/contact$/);
    if(!match||method!=='POST') return false;
    const account=database.get('SELECT id,shadow_uid FROM operator_accounts WHERE id=?',match[1]);
    requireThat(account,404,'公式アカウントが見つかりません。');
    requireThat(user.provider!=='official',403,'この操作は利用できません。');
    const thread=ensureOfficialThread(account,user.id);
    if(thread.greeting && typeof publishMessages==='function') await publishMessages([thread.greeting],account.shadow_uid);
    else notify(thread.room,user.id);
    json(res,200,{room:thread.room});
    return true;
  }

  function sweep() {
    const now=Date.now();
    store.run('DELETE FROM operator_sessions WHERE expires<=?',now);
    store.run('DELETE FROM operator_invites WHERE expires<=? OR used IS NOT NULL',now);
  }
  return {route,memberRoute,sweep};
}
