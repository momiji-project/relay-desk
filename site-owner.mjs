import { createHash, randomBytes, randomUUID } from 'node:crypto';

const sessionLifetime = 12 * 60 * 60 * 1000;
const intentLifetime = 10 * 60 * 1000;
const businessInviteLifetime = 48 * 60 * 60 * 1000;
const gmailPattern = /^[^\s@]+@gmail\.com$/i;
const idPattern = /^[\w-]{1,64}$/;
const hash = value => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('base64url');

function prepare(store) {
  store.run(`CREATE TABLE IF NOT EXISTS site_owner_sessions (
    hash TEXT PRIMARY KEY, expires INTEGER NOT NULL)`);
  store.run('CREATE INDEX IF NOT EXISTS site_owner_session_expiry ON site_owner_sessions(expires)');
  store.run(`CREATE TABLE IF NOT EXISTS site_owner_oauth (
    state TEXT PRIMARY KEY, binding TEXT NOT NULL, expires INTEGER NOT NULL)`);
  store.run('CREATE INDEX IF NOT EXISTS site_owner_oauth_expiry ON site_owner_oauth(expires)');
  store.run(`CREATE TABLE IF NOT EXISTS site_owner_identity (
    singleton INTEGER PRIMARY KEY CHECK (singleton=1), subject TEXT NOT NULL UNIQUE, created INTEGER NOT NULL)`);
  store.run(`CREATE TABLE IF NOT EXISTS site_owner_recovery (
    singleton INTEGER PRIMARY KEY CHECK (singleton=1),
    official_line_url TEXT NOT NULL, status_url TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK (revision>=0), updated INTEGER NOT NULL)`);
  store.run(`INSERT OR IGNORE INTO site_owner_recovery
    (singleton,official_line_url,status_url,revision,updated) VALUES (1,'','',0,0)`);
  store.run(`CREATE TABLE IF NOT EXISTS site_owner_paused_users (
    uid TEXT PRIMARY KEY REFERENCES users(id), reason TEXT NOT NULL, updated INTEGER NOT NULL)`);
  store.run(`CREATE TABLE IF NOT EXISTS site_owner_paused_groups (
    room TEXT PRIMARY KEY REFERENCES rooms(id), reason TEXT NOT NULL, updated INTEGER NOT NULL)`);
  store.run(`CREATE TABLE IF NOT EXISTS site_owner_paused_businesses (
    account TEXT PRIMARY KEY REFERENCES operator_accounts(id), reason TEXT NOT NULL, updated INTEGER NOT NULL)`);
  store.run(`CREATE TABLE IF NOT EXISTS site_owner_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT, reporter TEXT NOT NULL REFERENCES users(id),
    room TEXT NOT NULL REFERENCES rooms(id), mid INTEGER NOT NULL REFERENCES messages(id),
    category TEXT NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('open','resolved')),
    excerpt TEXT NOT NULL, at INTEGER NOT NULL, updated INTEGER NOT NULL)`);
  store.run('CREATE INDEX IF NOT EXISTS site_owner_reports_status ON site_owner_reports(status,at DESC)');
  store.run(`CREATE TABLE IF NOT EXISTS site_owner_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, target TEXT NOT NULL,
    code TEXT NOT NULL, reason TEXT NOT NULL, at INTEGER NOT NULL)`);
  store.run('CREATE INDEX IF NOT EXISTS site_owner_audit_latest ON site_owner_audit(at DESC,id DESC)');
  store.run(`CREATE TABLE IF NOT EXISTS site_owner_business_invites (
    id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    created INTEGER NOT NULL, expires INTEGER NOT NULL, revoked INTEGER,
    claimed INTEGER, claimed_account TEXT)`);
  store.run('CREATE INDEX IF NOT EXISTS site_owner_business_invite_expiry ON site_owner_business_invites(expires)');
}

function cleaned(value,max,requireThat,label,{optional=false}={}) {
  requireThat(typeof value === 'string',400,label+'を確認してください。');
  const result = value.trim();
  requireThat((optional || result.length > 0) && result.length <= max && !result.includes('\0'),400,
    label+'は'+max+'文字以内で入力してください。');
  return result;
}

function search(url,requireThat) {
  const q = (url.searchParams.get('q') || '').trim();
  requireThat(q.length <= 80 && !q.includes('\0'),400,'検索条件を確認してください。');
  const raw = url.searchParams.get('offset') || '0';
  requireThat(/^\d{1,6}$/.test(raw),400,'表示位置を確認してください。');
  const offset = Number(raw);
  requireThat(Number.isSafeInteger(offset) && offset <= 100_000,400,'表示位置を確認してください。');
  return {q,offset};
}

function page(rows) {
  return {items:rows.slice(0,50),more:rows.length > 50};
}

function parsedPublicUrl(value,requireThat,label,{allowRootSlash=false}={}) {
  requireThat(typeof value === 'string',400,label+'を確認してください。');
  if (value === '') return null;
  requireThat(value.length <= 2048 && value === value.trim() &&
    !/[\\\s\u0000-\u001f\u007f]/.test(value),400,label+'を確認してください。');
  let url;
  try { url = new URL(value); }
  catch { requireThat(false,400,label+'を確認してください。'); }
  const rootSlashOnly = allowRootSlash && url.pathname === '/' && url.href === value+'/';
  requireThat(url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    !url.search && !url.hash && !value.includes('?') && !value.includes('#') &&
    (url.href === value || rootSlashOnly),400,label+'を確認してください。');
  return url;
}

function officialLineUrl(value,requireThat) {
  const url = parsedPublicUrl(value,requireThat,'公式LINE URL');
  if (!url) return '';
  const shortLink = url.hostname === 'lin.ee' && /^\/[A-Za-z0-9_-]{1,128}$/.test(url.pathname);
  const friendLink = url.hostname === 'line.me' &&
    /^\/R\/ti\/p\/%40[A-Za-z0-9._-]{1,64}$/.test(url.pathname);
  requireThat(shortLink || friendLink,400,'公式LINEの友だち追加URLを確認してください。');
  return url.href;
}

function externalStatusUrl(value,base,requireThat) {
  const url = parsedPublicUrl(value,requireThat,'外部ステータスURL',{allowRootSlash:true});
  if (!url) return '';
  const host = url.hostname.toLowerCase();
  const labels = host.split('.');
  const publicHost = labels.length >= 2 && labels.every(label=>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
  const localHost = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
    host.endsWith('.internal') || host.endsWith('.lan') || host.endsWith('.home');
  const ipLiteral = host.includes(':') || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host);
  const cleanPath = url.pathname.length <= 512 &&
    /^\/(?:[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*\/?)?$/.test(url.pathname);
  requireThat(publicHost && !localHost && !ipLiteral && host !== base.hostname.toLowerCase() && cleanPath,
    400,'外部ステータスURLを確認してください。');
  return url.href;
}

export function createSiteOwner({
  store,baseUrl,demo=false,poll=false,siteOwnerEmail='',googleAvailable=false
}={}) {
  prepare(store);
  const local = new URL(baseUrl).protocol === 'http:';
  const cookieName = local ? 'towanote_owner' : demo && poll ? '__Host-towanote_owner_demo' : '__Host-towanote_owner';
  const allowedEmail = typeof siteOwnerEmail === 'string' && gmailPattern.test(siteOwnerEmail.trim()) ?
    siteOwnerEmail.trim().toLowerCase() : '';
  const canUseGoogle = !demo && !!allowedEmail && !!googleAvailable;
  const base = new URL(baseUrl);

  function cookieValue(req) {
    return (req.headers.cookie || '').split(';').map(value=>value.trim())
      .find(value=>value.startsWith(cookieName+'='))?.slice(cookieName.length+1) || '';
  }
  function appendCookie(res,value,age) {
    res.appendHeader('Set-Cookie',cookieName+'='+value+'; Max-Age='+age+
      '; Path=/; HttpOnly; SameSite=Lax'+(local ? '' : '; Secure'));
  }
  function current(req) {
    const value = cookieValue(req);
    if (!idPattern.test(value)) return false;
    return !!store.get('SELECT 1 FROM site_owner_sessions WHERE hash=? AND expires>?',hash(value),Date.now());
  }
  function issue(req,res,auditEvent) {
    const old = cookieValue(req);
    const value = token();
    const now = Date.now();
    store.transaction(()=>{
      if (old) store.run('DELETE FROM site_owner_sessions WHERE hash=?',hash(old));
      store.run('INSERT INTO site_owner_sessions VALUES (?,?)',hash(value),now+sessionLifetime);
      if (auditEvent) audit('owner','site',auditEvent.code,auditEvent.reason,now);
    });
    appendCookie(res,value,sessionLifetime/1000);
  }
  function logout(req,res) {
    const value = cookieValue(req);
    const active = current(req);
    store.transaction(()=>{
      if (value) store.run('DELETE FROM site_owner_sessions WHERE hash=?',hash(value));
      if (active && !demo) audit('owner','site','logout','Googleログアウト');
    });
    appendCookie(res,'',0);
  }

  function beginIntent(state,binding) {
    if (!canUseGoogle) return false;
    store.run('INSERT INTO site_owner_oauth VALUES (?,?,?)',state,binding,Date.now()+intentLifetime);
    return true;
  }
  function classifyIntent(state,binding) {
    const intent = store.get('SELECT binding,expires FROM site_owner_oauth WHERE state=?',state);
    if (!intent) return 'member';
    if (intent.binding !== binding) return 'invalid';
    store.run('DELETE FROM site_owner_oauth WHERE state=?',state);
    return intent.expires > Date.now() ? 'owner' : 'invalid';
  }
  function completeGoogle(req,res,claims) {
    if (!canUseGoogle || claims?.email_verified !== true || typeof claims.email !== 'string' ||
        claims.email.toLowerCase() !== allowedEmail || typeof claims.sub !== 'string' ||
        !claims.sub || claims.sub.length > 255) throw new Error('Site owner identity rejected');
    store.transaction(()=>{
      const pinned = store.get('SELECT subject FROM site_owner_identity WHERE singleton=1');
      if (pinned && pinned.subject !== claims.sub) throw new Error('Site owner subject changed');
      if (!pinned) store.run('INSERT INTO site_owner_identity VALUES (1,?,?)',claims.sub,Date.now());
    });
    issue(req,res,{code:'login',reason:'Googleログイン'});
  }

  const isUserPaused = uid => !!store.get('SELECT 1 FROM site_owner_paused_users WHERE uid=?',uid);
  const isGroupPaused = room => !!store.get('SELECT 1 FROM site_owner_paused_groups WHERE room=?',room);
  const isBusinessPaused = account => !!store.get('SELECT 1 FROM site_owner_paused_businesses WHERE account=?',account);

  function audit(kind,target,code,reason,at=Date.now()) {
    store.run('INSERT INTO site_owner_audit(kind,target,code,reason,at) VALUES (?,?,?,?,?)',
      kind,String(target),code,reason,at);
  }

  function recoveryState() {
    const row = store.get(`SELECT official_line_url AS officialLineUrl,status_url AS statusUrl,revision
      FROM site_owner_recovery WHERE singleton=1`);
    return {officialLineUrl:row.officialLineUrl,statusUrl:row.statusUrl,revision:row.revision};
  }

  function publicRecovery() {
    const {officialLineUrl,statusUrl} = recoveryState();
    return {officialLineUrl,statusUrl};
  }

  function updateRecovery(data,requireThat) {
    requireThat(data && typeof data === 'object' && Number.isSafeInteger(data.revision) && data.revision >= 0,
      400,'設定のリビジョンを確認してください。');
    requireThat(Object.hasOwn(data,'officialLineUrl') && Object.hasOwn(data,'statusUrl'),
      400,'継続連絡先を確認してください。');
    const next = {
      officialLineUrl:officialLineUrl(data.officialLineUrl,requireThat),
      statusUrl:externalStatusUrl(data.statusUrl,base,requireThat)
    };
    return store.transaction(()=>{
      const current = recoveryState();
      requireThat(current.revision === data.revision,409,'設定が更新されています。読み直してください。');
      if (current.officialLineUrl === next.officialLineUrl && current.statusUrl === next.statusUrl) return current;
      const now = Date.now();
      const updated = store.get(`UPDATE site_owner_recovery
        SET official_line_url=?,status_url=?,revision=revision+1,updated=?
        WHERE singleton=1 AND revision=?
        RETURNING official_line_url AS officialLineUrl,status_url AS statusUrl,revision`,
        next.officialLineUrl,next.statusUrl,now,data.revision);
      requireThat(updated,409,'設定が更新されています。読み直してください。');
      audit('owner','site','recovery-updated','継続連絡先設定を更新',now);
      return updated;
    });
  }

  function inspectBusinessInvite(value) {
    if (demo || typeof value !== 'string' || !value || value.length > 256 || value.includes('\0')) return null;
    const row = store.get(`SELECT id,name,expires FROM site_owner_business_invites
      WHERE hash=? AND revoked IS NULL AND claimed IS NULL AND expires>?`,hash(value),Date.now());
    return row ? {id:row.id,kind:'business-owner',businessName:row.name,expires:row.expires} : null;
  }

  function claimBusinessInvite(value,{account,businessName},requireThat) {
    const now = Date.now();
    const row = store.get(`UPDATE site_owner_business_invites SET claimed=?,claimed_account=?
      WHERE hash=? AND revoked IS NULL AND claimed IS NULL AND expires>?
      RETURNING id,name,expires`,now,account,hash(value),now);
    requireThat(row && row.name === businessName,403,'この招待リンクは利用できません。');
    audit('business',account,'business-created','招待ID '+row.id,now);
    return row;
  }

  function businessInviteItems(offset) {
    const now = Date.now();
    return page(store.all(`SELECT id,name,created,expires,
      CASE WHEN claimed IS NOT NULL THEN 'claimed'
        WHEN revoked IS NOT NULL THEN 'revoked'
        WHEN expires<=? THEN 'expired' ELSE 'pending' END AS status,
      claimed_account AS account
      FROM site_owner_business_invites
      ORDER BY (status='pending') DESC,created DESC,id DESC LIMIT 51 OFFSET ?`,now,offset));
  }

  function setPaused(kind,id,paused,reason,requireThat) {
    const configuration = {
      users:{table:'site_owner_paused_users',column:'uid',source:'users',sourceColumn:'id',where:"provider<>'official'",audit:'user'},
      groups:{table:'site_owner_paused_groups',column:'room',source:'rooms',sourceColumn:'id',where:"kind='room'",audit:'group'},
      businesses:{table:'site_owner_paused_businesses',column:'account',source:'operator_accounts',sourceColumn:'id',where:'1=1',audit:'business'}
    }[kind];
    requireThat(configuration && idPattern.test(id),404,'対象が見つかりません。');
    const why = cleaned(reason,500,requireThat,'理由');
    return store.transaction(()=>{
      requireThat(store.get(`SELECT 1 FROM ${configuration.source}
        WHERE ${configuration.sourceColumn}=? AND ${configuration.where}`,id),404,'対象が見つかりません。');
      const exists = !!store.get(`SELECT 1 FROM ${configuration.table} WHERE ${configuration.column}=?`,id);
      if (exists === paused) return false;
      const now = Date.now();
      if (paused) {
        store.run(`INSERT INTO ${configuration.table} VALUES (?,?,?)`,id,why,now);
        if (kind === 'users') store.run('DELETE FROM sessions WHERE uid=?',id);
      }
      else store.run(`DELETE FROM ${configuration.table} WHERE ${configuration.column}=?`,id);
      audit(configuration.audit,id,paused?'paused':'resumed',why,now);
      return true;
    });
  }

  function overview() {
    const count = sql => store.get(sql)?.count || 0;
    return {
      metrics:{
        users:count("SELECT count(*) AS count FROM users WHERE provider<>'official'"),
        groups:count("SELECT count(*) AS count FROM rooms WHERE kind='room'"),
        businesses:count('SELECT count(*) AS count FROM operator_accounts'),
        messages:count('SELECT count(*) AS count FROM messages WHERE deleted IS NULL'),
        reports:count("SELECT count(*) AS count FROM site_owner_reports WHERE status='open'")
      },
      recent:store.all(`SELECT kind,target,code,reason,at FROM site_owner_audit
        ORDER BY at DESC,id DESC LIMIT 20`)
    };
  }

  function list(resource,url,requireThat) {
    const {q,offset} = search(url,requireThat);
    if (resource === 'users') return page(store.all(`SELECT u.id,u.name,u.provider,
      EXISTS(SELECT 1 FROM site_owner_paused_users p WHERE p.uid=u.id) AS paused
      FROM users u WHERE u.provider<>'official' AND instr(lower(u.id||' '||u.name||' '||u.provider),lower(?))>0
      ORDER BY u.name,u.id LIMIT 51 OFFSET ?`,q,offset).map(item=>({...item,paused:!!item.paused})));
    if (resource === 'groups') return page(store.all(`SELECT r.id,r.title,
      (SELECT count(*) FROM members m JOIN users u ON u.id=m.uid WHERE m.room=r.id AND u.provider<>'official') AS members,
      EXISTS(SELECT 1 FROM site_owner_paused_groups p WHERE p.room=r.id) AS paused
      FROM rooms r WHERE r.kind='room' AND instr(lower(r.id||' '||r.title),lower(?))>0
      ORDER BY r.created DESC,r.id LIMIT 51 OFFSET ?`,q,offset).map(item=>({...item,paused:!!item.paused})));
    if (resource === 'businesses') return page(store.all(`SELECT a.id,a.name,
      (SELECT count(*) FROM operator_groups g WHERE g.account=a.id) AS groups,
      (SELECT count(*) FROM operator_threads t WHERE t.account=a.id) AS threads,
      EXISTS(SELECT 1 FROM site_owner_paused_businesses p WHERE p.account=a.id) AS paused
      FROM operator_accounts a WHERE instr(lower(a.id||' '||a.name),lower(?))>0
      ORDER BY a.created DESC,a.id LIMIT 51 OFFSET ?`,q,offset).map(item=>({...item,paused:!!item.paused})));
    if (resource === 'reports') return page(store.all(`SELECT id,category,reason,status,at,room,excerpt
      FROM site_owner_reports WHERE instr(lower(category||' '||reason||' '||status||' '||room||' '||excerpt),lower(?))>0
      ORDER BY at DESC,id DESC LIMIT 51 OFFSET ?`,q,offset));
    if (resource === 'audit') return page(store.all(`SELECT kind,target,code,reason,at FROM site_owner_audit
      WHERE instr(lower(kind||' '||target||' '||code||' '||reason),lower(?))>0
      ORDER BY at DESC,id DESC LIMIT 51 OFFSET ?`,q,offset));
    requireThat(false,404,'指定された一覧は見つかりません。');
  }

  async function route({path,url,method,req,res,input,requireThat,json,throttle,invalidateUser}) {
    if (!path.startsWith('/api/owner/')) return false;
    if (path === '/api/owner/session' && method === 'GET') {
      json(res,200,{me:current(req),demo,googleAvailable:canUseGoogle});
      return true;
    }
    if (path === '/api/owner/demo' && method === 'POST') {
      requireThat(demo,404,'この操作は利用できません。');
      throttle('site-owner-demo:'+req.socket.remoteAddress,12);
      await input(req);
      issue(req,res);
      json(res,200,{ok:true});
      return true;
    }
    if (path === '/api/owner/logout' && method === 'POST') {
      logout(req,res);
      json(res,200,{ok:true});
      return true;
    }
    requireThat(current(req),401,'サイトオーナーとしてログインしてください。');
    if (path === '/api/owner/recovery' && method === 'GET') {
      json(res,200,recoveryState());
      return true;
    }
    if (path === '/api/owner/recovery' && method === 'PUT') {
      throttle('site-owner-recovery:'+req.socket.remoteAddress,60);
      const data = await input(req);
      requireThat(current(req),401,'サイトオーナーとして再度ログインしてください。');
      json(res,200,updateRecovery(data,requireThat));
      return true;
    }
    if (path === '/api/owner/business-invites' && method === 'GET') {
      requireThat(!demo,404,'この操作は利用できません。');
      const {offset}=search(url,requireThat);
      json(res,200,businessInviteItems(offset));
      return true;
    }
    if (path === '/api/owner/business-invites' && method === 'POST') {
      requireThat(!demo,404,'この操作は利用できません。');
      throttle('site-owner-business-invite:'+req.socket.remoteAddress,30);
      const data = await input(req);
      requireThat(current(req),401,'サイトオーナーとして再度ログインしてください。');
      const name = cleaned(data.name,50,requireThat,'Business名');
      const reason = cleaned(data.reason,500,requireThat,'発行理由');
      const value = token();
      const id = randomUUID();
      const created = Date.now();
      const expires = created + businessInviteLifetime;
      store.transaction(()=>{
        store.run(`INSERT INTO site_owner_business_invites
          (id,hash,name,created,expires,revoked,claimed,claimed_account)
          VALUES (?,?,?,?,?,NULL,NULL,NULL)`,id,hash(value),name,created,expires);
        audit('business',id,'invite-issued',reason,created);
      });
      const invitationUrl = new URL('/manage#invite='+encodeURIComponent(value),baseUrl).href;
      json(res,201,{id,url:invitationUrl,expires});
      return true;
    }
    const businessInviteMatch = path.match(/^\/api\/owner\/business-invites\/([\w-]{1,64})$/);
    if (businessInviteMatch && method === 'PATCH') {
      requireThat(!demo,404,'この操作は利用できません。');
      throttle('site-owner-business-invite:'+req.socket.remoteAddress,30);
      const data = await input(req);
      requireThat(current(req),401,'サイトオーナーとして再度ログインしてください。');
      requireThat(data.revoked === true,400,'招待の取消状態を確認してください。');
      const reason = cleaned(data.reason,500,requireThat,'取消理由');
      const now = Date.now();
      store.transaction(()=>{
        const row = store.get(`UPDATE site_owner_business_invites SET revoked=?
          WHERE id=? AND revoked IS NULL AND claimed IS NULL AND expires>? RETURNING id`,
          now,businessInviteMatch[1],now);
        requireThat(row,409,'この招待は取り消せません。');
        audit('business',row.id,'invite-revoked',reason,now);
      });
      json(res,200,{id:businessInviteMatch[1],status:'revoked'});
      return true;
    }
    if (path === '/api/owner/overview' && method === 'GET') {
      json(res,200,overview());
      return true;
    }
    const listMatch = path.match(/^\/api\/owner\/(users|groups|businesses|reports|audit)$/);
    if (listMatch && method === 'GET') {
      json(res,200,list(listMatch[1],url,requireThat));
      return true;
    }
    const pauseMatch = path.match(/^\/api\/owner\/(users|groups|businesses)\/([\w-]{1,64})$/);
    if (pauseMatch && method === 'PATCH') {
      throttle('site-owner-write:'+req.socket.remoteAddress,120);
      const data = await input(req);
      requireThat(current(req),401,'サイトオーナーとして再度ログインしてください。');
      requireThat(typeof data.paused === 'boolean',400,'停止状態を確認してください。');
      const changed = setPaused(pauseMatch[1],pauseMatch[2],data.paused,data.reason,requireThat);
      if (changed && data.paused && pauseMatch[1] === 'users') invalidateUser?.(pauseMatch[2]);
      json(res,200,{paused:data.paused});
      return true;
    }
    const reportMatch = path.match(/^\/api\/owner\/reports\/(\d+)$/);
    if (reportMatch && method === 'PATCH') {
      throttle('site-owner-write:'+req.socket.remoteAddress,120);
      const data = await input(req);
      requireThat(current(req),401,'サイトオーナーとして再度ログインしてください。');
      requireThat(data.status === 'open' || data.status === 'resolved',400,'報告の状態を確認してください。');
      const why = cleaned(data.reason,500,requireThat,'理由');
      const id = Number(reportMatch[1]);
      const status = store.transaction(()=>{
        const report = store.get('SELECT status FROM site_owner_reports WHERE id=?',id);
        requireThat(report,404,'報告が見つかりません。');
        if (report.status === data.status) return report.status;
        const now = Date.now();
        store.run('UPDATE site_owner_reports SET status=?,updated=? WHERE id=?',data.status,now,id);
        audit('report',id,data.status === 'resolved'?'resolved':'reopened',why,now);
        return data.status;
      });
      json(res,200,{status});
      return true;
    }
    requireThat(false,404,'指定された操作は見つかりません。');
  }

  function memberRoute({path,method,user,data,res,json,requireThat,notify,throttle}) {
    if (path !== '/api/reports') return false;
    requireThat(method === 'POST',405,'この操作には対応していません。');
    throttle('member-report:'+user.id,10);
    requireThat(data && idPattern.test(data.room),400,'報告する会話を確認してください。');
    const mid = Number(data.message);
    requireThat(Number.isSafeInteger(mid) && mid > 0,400,'報告するメッセージを確認してください。');
    const category = cleaned(data.category,40,requireThat,'カテゴリ');
    const reason = cleaned(data.reason ?? '',1000,requireThat,'理由',{optional:true});
    const message = store.get(`SELECT m.body FROM messages m
      JOIN members member ON member.room=m.room AND member.uid=?
      WHERE m.room=? AND m.id=? AND m.deleted IS NULL`,user.id,data.room,mid);
    requireThat(message,404,'報告するメッセージを表示できません。');
    const now = Date.now();
    const created = store.transaction(()=>{
      const row = store.get(`INSERT INTO site_owner_reports
        (reporter,room,mid,category,reason,status,excerpt,at,updated)
        VALUES (?,?,?,?,?,'open',?,?,?) RETURNING id`,user.id,data.room,mid,category,reason,
        message.body.slice(0,240),now,now);
      audit('report',row.id,'created','利用者からの報告',now);
      return row;
    });
    try { notify(null,user.id); }
    catch (error) { console.error('報告受付後の更新通知に失敗しました',error?.name || 'Error'); }
    json(res,201,{ok:true,id:created.id});
    return true;
  }

  function sweep() {
    const now = Date.now();
    store.run('DELETE FROM site_owner_sessions WHERE expires<=?',now);
    store.run('DELETE FROM site_owner_oauth WHERE expires<=?',now);
  }

  return {
    route,memberRoute,sweep,beginIntent,classifyIntent,completeGoogle,
    isUserPaused,isGroupPaused,isBusinessPaused,publicRecovery,googleAvailable:canUseGoogle,
    businessInvites:{inspect:inspectBusinessInvite,claim:claimBusinessInvite}
  };
}
