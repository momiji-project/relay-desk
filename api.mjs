import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { makeProviders } from './providers.mjs';
import { avatarKeys } from './chat-store.mjs';
import { isCustomAvatar } from './public/avatars.js';
import { normalizeAvatar } from './avatar-image.mjs';
import { createOperations } from './operations.mjs';
import { createRoomAccess } from './room-access.mjs';
import { createRoomLifecycle } from './room-lifecycle.mjs';
import { createSmsAuth } from './sms-auth.mjs';
import { createEmailAuth } from './email-auth.mjs';
import { createEmailCodeAuth } from './email-code-auth.mjs';
import { createSiteOwner } from './site-owner.mjs';
import { createBusinessSettings } from './business-settings.mjs';
import { createLinkCards } from './link-cards.mjs';
import { assertBusinessContent } from './business-workflow.mjs';
import { createPrivateQuotes } from './private-quotes.mjs';
import { createDeviceSessions } from './device-sessions.mjs';
import { createStickerPreferences } from './sticker-preferences.mjs';
import { createBusinessProfiles } from './business-profiles.mjs';
import { createSupportContact } from './support-contact.mjs';
import { createConversationAppearance } from './conversation-appearance.mjs';
import { findSticker, isReaction } from './public/stickers.js';

const hour = 3_600_000;
const maxId = Number.MAX_SAFE_INTEGER;
class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function requireThat(condition, status, message) {
  if (!condition) throw new Problem(status, message);
}
const secret = () => randomBytes(32).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('hex');
const identity = value => typeof value === 'string' && /^[\w-]{1,64}$/.test(value);
const avatarSet = new Set(avatarKeys);
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function text(value, max, optional = false) {
  requireThat(typeof value === 'string',400,'入力内容を確認してください。');
  const cleaned = value.trim();
  requireThat((optional || cleaned.length) && cleaned.length <= max && !cleaned.includes('\0'),
    400, `${max}文字以内で入力してください。`);
  return cleaned;
}
function idNumber(value, optional = false) {
  if (optional && (value === null || value === undefined)) return null;
  requireThat((typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) &&
    Number.isSafeInteger(Number(value)) && Number(value) > 0, 400, '指定された項目を確認してください。');
  return Number(value);
}
function idList(value, field, max) {
  if (value === undefined) return [];
  requireThat(Array.isArray(value) && value.length <= max && value.every(identity),400,`${field}を確認してください。`);
  requireThat(new Set(value).size === value.length,400,`${field}を確認してください。`);
  return value;
}
function emailAddress(value) {
  const cleaned = text(value,254).toLowerCase();
  requireThat(emailPattern.test(cleaned),400,'メールアドレスを確認してください。');
  return cleaned;
}
async function input(req, maxBytes = 32_768) {
  requireThat(req.headers['content-type']?.split(';', 1)[0] === 'application/json',415,'JSONを送信してください。');
  const chunks = [];
  let size = 0;
  for await (const chunk of (req.iterator ? req.iterator({ destroyOnReturn: false }) : req.body || [])) {
    size += chunk.length;
    requireThat(size <= maxBytes,413,'入力サイズの上限を超えました。');
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Problem(400, '入力内容を読み取れませんでした。'); }
  requireThat(data && typeof data === 'object' && !Array.isArray(data), 400,'入力内容を確認してください。');
  return data;
}
function json(res, status, value) {
  if (!res.destroyed) res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(value));
}
const redirect = (res, location) => res.writeHead(303, {Location: location}).end();
const cookieValue = (req, name) => (req.headers.cookie || '').split(';').map(v => v.trim())
  .find(v => v.startsWith(name + '='))?.slice(name.length + 1) || '';

export function createApi({
  store, baseUrl, demo = false, poll = false, workspaceCode = '', settings = {},
  providers = makeProviders(settings), sendMail, contactCodeKey = secret(), operatorBootstrapCode = '',
  roomPasswordKey, smsSettings, emailSettings, siteOwnerEmail='', business, conversationAttachments,operatorArticles,
  extension, extensions = []
}) {
  const base = new URL(baseUrl);
  const loopback = new Set(['127.0.0.1','localhost','[::1]']);
  if (base.href !== base.origin + '/' || (base.protocol !== 'https:' && !(base.protocol === 'http:' && loopback.has(base.hostname)))) {
    throw new Error('BASE_URL must be an HTTPS origin or a local HTTP origin');
  }
  if (demo && ((!loopback.has(base.hostname) && !poll) || providers.enabled.length)) throw new Error('Demo requires a separate instance');
  const local = base.protocol === 'http:';
  const sessionCookie = demo && poll ? '__Host-relay_demo' : local ? 'relay_sid' : '__Host-relay_sid';
  const bindingCookie = local ? 'relay_login' : '__Host-relay_login';
  const businessSettings = createBusinessSettings({store});
  const linkCards=createLinkCards({store});
  const privateQuotes=createPrivateQuotes(store);
  const stickerPreferences=createStickerPreferences(store);
  const businessProfiles=createBusinessProfiles(store);
  const supportContact=createSupportContact({store,recipient:siteOwnerEmail,sendMail,demo});
  const appearance=createConversationAppearance(store);
  const requestedHooks = [businessSettings.extension,...(business?.extension ? [business.extension] : []),
    ...(extension ? [extension] : []), ...extensions].filter(Boolean);
  store.prepareIdentity();
  const deviceSessions=createDeviceSessions({store});
  if (demo) store.seed();
  if (demo && !roomPasswordKey) {
    store.run("INSERT OR IGNORE INTO metadata VALUES ('demo_room_key',?)",secret());
    roomPasswordKey = store.get("SELECT value FROM metadata WHERE key='demo_room_key'").value;
  }
  const siteOwner = createSiteOwner({store,baseUrl,demo,poll,siteOwnerEmail,
    googleAvailable:providers.enabled.includes('google')});
  const roomLifecycle=createRoomLifecycle(store);
  const roomAccess = createRoomAccess({store,baseUrl,roomPasswordKey,publicDemo:demo && poll,
    isRoomPaused:siteOwner.isGroupPaused,isRoomClosed:roomLifecycle.isClosed});
  const hooks = [roomAccess.extension,...requestedHooks,linkCards.extension,privateQuotes.extension];
  const operations = createOperations({store,baseUrl,demo,poll,bootstrapCode:operatorBootstrapCode,
    roomAccess,business,businessSettings,conversationAttachments,operatorArticles,siteOwnerInvites:siteOwner.businessInvites,
    isBusinessPaused:siteOwner.isBusinessPaused,stickerPreferences,businessProfiles,appearance,roomLifecycle});
  business?.setRoomClosedGuard?.(roomLifecycle.isClosed);
  business?.setPauseGuard?.(siteOwner.isBusinessPaused);
  business?.setPublisher?.(publishMessages);
  const sms = createSmsAuth({store,settings:smsSettings,baseUrl,demo,poll});
  const email = createEmailAuth({settings:emailSettings,demo});
  const emailCode = createEmailCodeAuth({store,key:emailSettings?.codeKey,sendMail,demo});
  const audience = demo ? "provider='demo'" : "provider IN ('google','line','sms','firebase-email','pilot-email','email-code')";
  const listeners = new Set();
  const attempts = new Map();

  function cookie(res, name, value, age) {
    res.appendHeader('Set-Cookie', `${name}=${value}; Max-Age=${age}; Path=/; HttpOnly; SameSite=Lax${local ? '' : '; Secure'}`);
  }
  function checkWorkspaceCode(value) {
    if (!workspaceCode) return;
    const code = text(value ?? '',200,true);
    requireThat(timingSafeEqual(Buffer.from(hash(code)),Buffer.from(hash(workspaceCode))),403,'参加コードを確認してください。');
  }
  function userFor(tokenHash) {
    return store.get(`SELECT u.id,u.name,u.avatar,u.share_reads,u.share_reads_since,
      u.share_group_read_names_since,u.profile_authored,u.provider,s.expires
      FROM sessions s JOIN users u ON u.id=s.uid
      WHERE s.hash=? AND s.expires>? AND ${audience}
      AND NOT EXISTS (SELECT 1 FROM site_owner_paused_users p WHERE p.uid=u.id)`, tokenHash, Date.now());
  }
  const publicProfile = user => ({
    name:user.name, avatar:user.avatar, shareReads:!!user.share_reads,
    shareGroupReadNames:!!user.share_reads && user.share_group_read_names_since!==null,
    needsProfile:!user.profile_authored
  });
  function contactFor(uid) {
    const contact = store.get('SELECT email,verified_at,outage,updates FROM user_contacts WHERE uid=?',uid);
    const pending = store.get('SELECT email FROM contact_verifications WHERE uid=? AND expires>?',uid,Date.now());
    return {
      email:contact?.email || '', verified:!!contact?.verified_at,
      outage:!!contact?.outage, updates:!!contact?.updates,
      pendingEmail:pending?.email || '',deliveryAvailable:typeof sendMail === 'function'
    };
  }
  function saveVerifiedContact(uid,email) {
    const now = Date.now();
    store.transaction(() => {
      store.run(`INSERT INTO user_contacts(uid,email,verified_at,outage,outage_at,updates,updates_at,updated)
        VALUES (?,?,?,0,NULL,0,NULL,?)
        ON CONFLICT(uid) DO UPDATE SET email=excluded.email,verified_at=excluded.verified_at,
        outage=0,outage_at=NULL,updates=0,updates_at=NULL,updated=excluded.updated
        WHERE user_contacts.email<>excluded.email OR user_contacts.verified_at IS NULL`,uid,email,now,now);
      store.run('DELETE FROM contact_verifications WHERE uid=?',uid);
    });
  }
  const codeDigest = (code,salt) => createHmac('sha256',contactCodeKey).update(salt).update(code).digest();
  function callTransactional(hook, args) {
    const result = hook?.(args);
    requireThat(!result || typeof result.then !== 'function',500,'拡張処理を完了できませんでした。');
    return result;
  }
  async function decorateMessages(room, uid, result) {
    let decorated = result;
    for (const item of hooks) {
      const next = await item.decorate?.({store,room,uid,result:decorated});
      if (next !== undefined) decorated = next;
    }
    return decorated;
  }
  async function postMessage(room,uid,data,stickerActor='member:'+uid) {
    const sticker = data.stickerId === undefined ? null : findSticker(data.stickerId);
    requireThat(data.stickerId === undefined || sticker,400,'スタンプを選び直してください。');
    const suppliedBody = text(data.body ?? '',4000,true);
    requireThat(!sticker || !suppliedBody,400,'スタンプの内容を変更することはできません。');
    const value = sticker?.scene.label || suppliedBody;
    const attachments = idList(data.attachments,'添付ファイル',12);
    const mentions = idList(data.mentions,'メンション',50);
    requireThat(!sticker || (!attachments.length && !mentions.length),400,
      'スタンプと添付ファイル・メンションは同時に送信できません。');
    const reply = idNumber(data.reply,true);
    const request = data.request;
    requireThat(request === undefined || (typeof request === 'string' && /^[a-f0-9-]{36}$/.test(request)),
      400,'送信番号を確認してください。');
    const postData = {...data,body:value,attachments,mentions};
    const sent = store.transaction(() => {
      const previous = request && store.get('SELECT mid FROM sends WHERE room=? AND uid=? AND request=?',room,uid,request);
      if (previous) return {id:previous.mid,created:false};
      requireThat(!roomLifecycle.isClosed(room),409,'このグループは解散済みです。');
      assertBusinessContent(store,room,value,requireThat);
      if (reply) requireThat(store.get('SELECT 1 FROM messages WHERE room=? AND id=? AND deleted IS NULL',room,reply),
        400,'返信元のメッセージが表示できません。');
      const prepared = new Map();
      for (const item of hooks) if (item.preparePost) {
        prepared.set(item,callTransactional(item.preparePost,{store,room,uid,data:postData,requireThat}));
      }
      requireThat((!attachments.length && !mentions.length) || prepared.size,
        400,'添付またはメンションは現在利用できません。');
      requireThat(value || (attachments.length && prepared.size),400,'メッセージまたは添付ファイルを入力してください。');
      const {id:mid} = store.get('INSERT INTO messages(room,uid,body,at,reply) VALUES (?,?,?,?,?) RETURNING id',
        room,uid,value,Date.now(),reply);
      if (sticker) {
        store.run('INSERT INTO message_stickers(mid,sticker_id) VALUES (?,?)',mid,sticker.id);
        stickerPreferences.record(stickerActor,sticker.id,mid);
      }
      for (const item of hooks) if (item.recordPost) {
        callTransactional(item.recordPost,{store,room,uid,mid,body:value,prepared:prepared.get(item)});
      }
      if (request) store.run('INSERT INTO sends VALUES (?,?,?,?)',room,uid,request,mid);
      return {id:mid,created:true};
    });
    if (sent.created) {
      for (const item of hooks) await item.published?.({store,room,uid,mid:sent.id});
      notify(room,uid);
    }
    return sent;
  }

  function sessionFeatures() {
    const flags = {};
    for (const item of hooks) {
      const provided = typeof item.sessionFlags === 'function' ? item.sessionFlags() : item.sessionFlags;
      if (provided && typeof provided === 'object' && !Array.isArray(provided)) Object.assign(flags,provided);
      if (Object.hasOwn(item,'attachmentsEnabled')) flags.attachmentsEnabled = !!item.attachmentsEnabled;
      if (Object.hasOwn(item,'attachmentMaxBytes')) flags.attachmentMaxBytes = item.attachmentMaxBytes;
    }
    return flags;
  }
  function session(req, res, uid, absoluteExpiry) {
    const now = Date.now();
    requireThat(!siteOwner.isUserPaused(uid),403,'このアカウントは一時停止中です。');
    if (absoluteExpiry !== undefined) requireThat(Number.isSafeInteger(absoluteExpiry) && absoluteExpiry > now,
      401,'メールアドレスまたはパスワードを確認してください。');
    const expires = absoluteExpiry === undefined ? now + 12*hour : Math.min(now + 12*hour,absoluteExpiry);
    if (cookieValue(req, sessionCookie)) revoke(req);
    const token = secret();
    const tokenHash=hash(token);
    store.transaction(()=>{
      store.run('INSERT INTO sessions VALUES (?,?,?)',tokenHash,uid,expires);
      deviceSessions.issued({uid,tokenHash,expires,req});
    });
    cookie(res, sessionCookie, token, Math.ceil((expires-now)/1000));
  }
  function revoke(req) {
    const tokenHash = hash(cookieValue(req, sessionCookie));
    invalidateSessionHash(tokenHash);
  }
  function invalidateSessionHash(tokenHash) {
    store.run('DELETE FROM sessions WHERE hash=?', tokenHash);
    deviceSessions.revoked({tokenHash});
    for (const item of hooks) if (item.revoked) callTransactional(item.revoked,{tokenHash});
    for (const item of listeners) if (item.tokenHash === tokenHash) item.res.end();
  }
  function notify(room, uid) {
    if (poll) {
      if (room) {
        store.run(`INSERT INTO revisions(uid,value)
          SELECT uid,1 FROM members WHERE room=? UNION SELECT ?,1
          ON CONFLICT(uid) DO UPDATE SET value=value+1`,room,uid);
      } else {
        store.run('INSERT INTO revisions VALUES (?,1) ON CONFLICT(uid) DO UPDATE SET value=value+1',uid);
      }
      for (const item of hooks) if (item.revised) callTransactional(item.revised,{room,uid});
      return;
    }
    for (const item of listeners) {
      if (item.uid !== uid && (!room || !store.get('SELECT 1 FROM members WHERE room=? AND uid=?', room,item.uid))) continue;
      if (!item.res.write('event: update\ndata: {}\n\n')) item.res.end();
    }
  }
  function invalidateUser(uid) {
    if (poll) {
      try { notify(null,uid); } catch { /* The pause is already committed and remains authoritative. */ }
      return;
    }
    for (const item of listeners) if (item.uid === uid) item.res.end();
  }
  async function publishMessages(messages,uid) {
    for (const message of messages) {
      for (const item of hooks) {
        try { await item.published?.({store,room:message.room,uid,mid:message.mid}); }
        catch (error) { console.error('配信後の通知処理に失敗しました',error?.name || 'Error'); }
      }
      try { notify(message.room,uid); }
      catch (error) { console.error('配信後の更新通知に失敗しました',error?.name || 'Error'); }
    }
  }
  function throttle(key, max) {
    const now = Date.now();
    let record = attempts.get(key);
    if (!record || record.until <= now) {
      record = {until: now + 60_000, count: 0};
      attempts.set(key, record);
    }
    requireThat(++record.count <= max,429,'操作が続いています。少し時間をおいてお試しください。');
  }
  function visibleMessage(mid, uid) {
    const row = store.get(`SELECT m.*,r.owner,r.kind FROM messages m JOIN rooms r ON r.id=m.room
      JOIN members x ON x.room=m.room AND x.uid=? WHERE m.id=? AND m.deleted IS NULL`,uid,mid);
    requireThat(row,404,'このメッセージは表示できません。');
    return row;
  }
  function stream(res, user, tokenHash) {
    requireThat([...listeners].filter(item => item.uid === user.id).length < 8,429,'開いているタブが多すぎます。');
    res.writeHead(200, {'Content-Type':'text/event-stream','X-Accel-Buffering':'no'});
    res.write('retry: 2500\nevent: ready\ndata: {}\n\n');
    const item = {uid:user.id, tokenHash, res};
    listeners.add(item);
    res.on('close', () => listeners.delete(item));
  }
  function sweep() {
    const now = Date.now();
    store.run('DELETE FROM sessions WHERE expires<=?',now);
    deviceSessions.sweep();
    store.run('DELETE FROM oauth WHERE expires<=?',now);
    store.run('DELETE FROM contact_verifications WHERE expires<=?',now);
    operations.sweep();
    siteOwner.sweep();
    linkCards.sweep();
    sms.sweep();
    emailCode.sweep();
    for (const [key, value] of attempts) if (value.until <= now) attempts.delete(key);
    for (const item of listeners) {
      if (!userFor(item.tokenHash) || !item.res.write(': keepalive\n\n')) item.res.end();
    }
  }
  function eventUser(req) {
    if (req.headers.host !== base.host || req.headers.origin !== base.origin) return null;
    const token = cookieValue(req,sessionCookie);
    if (!identity(token)) return null;
    const tokenHash = hash(token);
    const user = userFor(tokenHash);
    return user?.profile_authored ? {uid:user.id,tokenHash} : null;
  }
  function eventRecipient(tokenHash, uid) {
    if (typeof tokenHash !== 'string' || !/^[a-f0-9]{64}$/.test(tokenHash) || !identity(uid)) return false;
    const user = userFor(tokenHash);
    return !!(user?.profile_authored && user.id === uid);
  }

  async function route(req, res) {
    requireThat(req.headers.host === base.host,421,'このホスト名ではアクセスできません。');
    requireThat(req.url?.startsWith('/') && !req.url.startsWith('//') && !req.url.includes('\\'),
      400,'無効なURLです。');
    const url = new URL(req.url, base);
    const path = url.pathname;
    const method = req.method;
    if (!['GET','HEAD'].includes(method)) {
      requireThat(req.headers.origin === base.origin,403,'操作元を確認できません。');
    }
    if (path.startsWith('/api/owner/')) {
      return siteOwner.route({path,url,method,req,res,input,requireThat,json,throttle,invalidateUser});
    }
    if (path.startsWith('/api/manage/')) {
      return operations.route({path,url,method,req,res,input,requireThat,json,notify,cookie,cookieValue,throttle,
        publishMessages,postMessage:(room,uid,value,actor)=>postMessage(room,uid,typeof value==='string'?{body:value}:value,actor)});
    }
    if (path.startsWith('/api/auth/sms/')) {
      if (await sms.route({path,method,req,res,input,json,requireThat,cookie,cookieValue,throttle,session,store,checkWorkspaceCode})) return;
      throw new Problem(404,'指定された操作は見つかりません。');
    }
    if (path.startsWith('/api/auth/email/')) {
      const context = {path,method,req,res,input,json,requireThat,throttle,session,store,checkWorkspaceCode};
      if (await emailCode.route(context) || await email.route(context)) return;
      throw new Problem(404,'指定された操作は見つかりません。');
    }
    const token = cookieValue(req, sessionCookie);
    const tokenHash=identity(token)?hash(token):null;
    const user = tokenHash ? userFor(tokenHash) : null;
    if (user) deviceSessions.touched({uid:user.id,tokenHash,req});
    if (path==='/api/support/contact') {
      const authorizedInput=async request=>{
        const body=await input(request);
        requireThat(!!user && userFor(tokenHash)?.id===user.id,401,'サインインしてください。');
        return body;
      };
      if (await supportContact.route({path,method,user,req,res,input:authorizedInput,json,requireThat})) return;
      throw new Problem(405,'この操作には対応していません。');
    }
    if (path === '/api/session' && method === 'GET') {
      const me = user ? {id:user.id,provider:user.provider,...publicProfile(user)} : null;
      return json(res,200,{me,demo,poll,providers:providers.enabled,accessCode:!!workspaceCode,
        smsAvailable:sms.available,emailAvailable:emailCode.available || email.available,
        emailCodeAvailable:emailCode.available,emailPasswordAvailable:email.available,
        recovery:siteOwner.publicRecovery(),...(user?{appearance:appearance.global(user.id)}:{}),...sessionFeatures()});
    }
    if (path==='/api/devices' || path.startsWith('/api/devices/')) {
      requireThat(user,401,'サインインしてください。');
      if (await deviceSessions.route({path,method,req,res,json,requireThat,user,tokenHash,
        onRevoke:value=>{
          invalidateSessionHash(value);
          if (value===tokenHash) cookie(res,sessionCookie,'',0);
        }})) return;
      throw new Problem(404,'端末が見つかりません。');
    }
    if (path === '/api/demo' && method === 'POST' && demo) {
      throttle('demo:'+req.socket.remoteAddress,30);
      const {id} = await input(req);
      requireThat(id === 'aki' || id === 'nao' || id === 'mina',400,'体験アカウントを選んでください。');
      session(req,res,id);
      return json(res,200,{ok:true});
    }
    if (path === '/api/logout' && method === 'POST') {
      revoke(req);
      cookie(res,sessionCookie,'',0);
      cookie(res,bindingCookie,'',0);
      return json(res,200,{ok:true});
    }
    const auth = path.match(/^\/auth\/(google|line)\/(start|callback)$/);
    if (auth) {
      const [,name,step] = auth;
      const callback = '/auth/'+name+'/callback';
      const callbackUrl = base.origin + callback;
      requireThat(providers.enabled.includes(name),404,'この認証方法はまだ設定されていません。');
      if (step === 'start' && method === 'POST') {
        throttle('oauth:'+req.socket.remoteAddress,25);
        const data = await input(req);
        requireThat(data.siteOwner === undefined || typeof data.siteOwner === 'boolean',400,'ログイン方法を確認してください。');
        const ownerIntent = data.siteOwner === true;
        requireThat(!ownerIntent || name === 'google',400,'サイトオーナーはGoogleでログインしてください。');
        requireThat(!ownerIntent || siteOwner.googleAvailable,404,'サイトオーナーログインは設定されていません。');
        if (!ownerIntent) checkWorkspaceCode(data.code);
        const browser = cookieValue(req,bindingCookie) || secret();
        const flow = {state:(ownerIntent?'owner-':'')+secret(),verifier:secret(),nonce:secret()};
        const location = await providers.start(name,callbackUrl,flow,{selectAccount:ownerIntent});
        store.transaction(()=>{
          store.run('INSERT INTO oauth VALUES (?,?,?,?,?,?)',flow.state,name,hash(browser),flow.verifier,flow.nonce,Date.now()+10*60_000);
          if (ownerIntent) siteOwner.beginIntent(flow.state,hash(browser));
        });
        cookie(res,bindingCookie,browser,600);
        return json(res,200,{location});
      }
      if (step === 'callback' && method === 'GET') {
        const state = url.searchParams.get('state');
        const browser = cookieValue(req,bindingCookie);
        let flow;
        let purpose = 'member';
        if (identity(state) && identity(browser)) store.transaction(()=>{
          flow = store.get(
            'DELETE FROM oauth WHERE state=? AND provider=? AND binding=? AND expires>? RETURNING state,verifier,nonce',
            state,name,hash(browser),Date.now()
          );
          if (flow) purpose = siteOwner.classifyIntent(flow.state,hash(browser));
        });
        if (flow?.state.startsWith('owner-') && purpose === 'member') purpose = 'invalid';
        const ownerIntent = purpose === 'owner';
        if (purpose === 'invalid') return redirect(res,'/owner?login=failed');
        if (!flow || url.searchParams.has('error') || !url.searchParams.get('code')) {
          return redirect(res,ownerIntent?'/owner?login=cancelled':'/?login=cancelled');
        }
        try {
          const claims = await providers.finish(name,callbackUrl,url,flow);
          if (typeof claims?.sub !== 'string' || !claims.sub || claims.sub.length > 255) throw new Error('Missing subject');
          if (ownerIntent) {
            siteOwner.completeGoogle(req,res,claims);
            return redirect(res,'/owner');
          }
          const account = store.user(name,claims.sub);
          session(req,res,account.id);
          return redirect(res,'/');
        } catch (error) {
          if (!ownerIntent) console.error('認証処理に失敗しました', name, error.name);
          return redirect(res,ownerIntent?'/owner?login=failed':'/?login=failed');
        }
      }
      throw new Problem(405,'この操作には対応していません。');
    }
    requireThat(path.startsWith('/api/'),404,'ページが見つかりません。');
    requireThat(user,401,'サインインしてください。');
    const uid = user.id;
    if (path === '/api/profile' && method === 'GET') return json(res,200,publicProfile(user));
    if (path === '/api/profile' && method === 'PATCH') {
      throttle('write:'+uid,180);
      const data = await input(req,96_000);
      const active = userFor(hash(token));
      requireThat(active,401,'サインインしてください。');
      const name = text(data.name,40);
      requireThat(!/[\r\n\t]/.test(name),400,'表示名は1行で入力してください。');
      requireThat(data.shareReads === undefined || typeof data.shareReads === 'boolean',400,'既読共有の設定を確認してください。');
      requireThat(data.shareGroupReadNames === undefined || typeof data.shareGroupReadNames === 'boolean',400,
        'グループの既読者名の共有設定を確認してください。');
      let avatar = data.avatar;
      let png;
      if (data.avatarImage !== undefined) {
        throttle('avatar:'+uid,12);
        png = normalizeAvatar(data.avatarImage);
        requireThat(png,400,'アイコンに使える画像を読み込めませんでした。');
        avatar = 'custom-' + randomBytes(16).toString('hex');
      } else {
        requireThat(avatarSet.has(avatar) || (isCustomAvatar(avatar) && avatar === active.avatar),
          400,'アイコンを選び直してください。');
      }
      const shareReads = data.shareReads === undefined ? !!active.share_reads : data.shareReads;
      const shareReadsSince = shareReads ? (active.share_reads ? active.share_reads_since : Date.now()) : null;
      const shareGroupReadNames = shareReads && (data.shareGroupReadNames === undefined ?
        active.share_group_read_names_since!==null : data.shareGroupReadNames);
      const shareGroupReadNamesSince = shareGroupReadNames ?
        (active.share_group_read_names_since ?? Date.now()) : null;
      store.transaction(() => {
        if (png) {
          store.run(`INSERT INTO profile_avatars(uid,id,png) VALUES (?,?,?)
            ON CONFLICT(uid) DO UPDATE SET id=excluded.id,png=excluded.png`,uid,avatar,png);
        } else if (avatarSet.has(avatar) && isCustomAvatar(active.avatar)) {
          store.run('DELETE FROM profile_avatars WHERE uid=?',uid);
        }
        store.run(`UPDATE users SET name=?,avatar=?,share_reads=?,share_reads_since=?,
          share_group_read_names_since=?,profile_authored=1 WHERE id=?`,
          name,avatar,+shareReads,shareReadsSince,shareGroupReadNamesSince,uid);
        if (!active.profile_authored) appearance.initializeTutorial(uid);
      });
      for (const row of store.all('SELECT room FROM members WHERE uid=?',uid)) notify(row.room,uid);
      const current = userFor(hash(token));
      return json(res,200,{...publicProfile(current),appearance:appearance.global(uid)});
    }
    requireThat(user.profile_authored,403,'ニックネームとアイコンを設定してください。');
    if (path.startsWith('/api/avatars/') && method === 'GET') {
      const id = path.slice('/api/avatars/'.length);
      const avatar = isCustomAvatar(id) && store.get('SELECT png FROM profile_avatars WHERE id=?',id);
      requireThat(avatar,404,'アイコンが見つかりません。');
      return res.writeHead(200,{'Content-Type':'image/png','X-Content-Type-Options':'nosniff',
        'Cache-Control':'private, max-age=120','Vary':'Cookie','Cross-Origin-Resource-Policy':'same-origin'}).end(Buffer.from(avatar.png,'base64'));
    }
    if (method !== 'GET') throttle('write:'+uid,180);
    const stillAuthorized = () => !!userFor(hash(token));
    function assertRoomChange(room) {
      if (room && store.get('SELECT 1 FROM members WHERE room=? AND uid=?',room,uid)) {
        requireThat(!roomLifecycle.isClosed(room),409,'このグループは解散済みです。');
      }
    }
    const roomChange=path.match(/^\/api\/rooms\/([\w-]{1,64})\/(.+)$/);
    const writingToRoom=roomChange && !['GET','HEAD'].includes(method) &&
      !['close','seen','preferences','note','appearance','join'].includes(roomChange[2]) ? roomChange[1] : null;
    const attachmentChange=path.match(/^\/api\/attachments\/([0-9a-f-]{36})\/preview$/);
    const writeRoom=writingToRoom || (attachmentChange && method==='PUT' && conversationAttachments?.attachmentsEnabled ?
      store.get('SELECT room FROM community_attachments WHERE id=?',attachmentChange[1])?.room : null);
    assertRoomChange(writeRoom);
    const canContinueUpload=()=>stillAuthorized() && (!writeRoom || !roomLifecycle.isClosed(writeRoom));
    for (const item of hooks) {
      if (await item.raw?.({path,url,method,req,res,user,store,json,requireThat,notify,stillAuthorized:canContinueUpload})) return;
    }
    const roomJoin = method === 'POST' && /^\/api\/rooms\/[\w-]+\/join$/.test(path);
    const bodylessPost = /^(?:\/api\/rooms\/[\w-]+\/leave|\/api\/messages\/\d+\/delete)$/.test(path);
    const hasJson = req.headers['content-type']?.split(';',1)[0] === 'application/json';
    const data = method === 'PATCH' || (method === 'POST' && !bodylessPost && (!roomJoin || hasJson)) ?
      await input(req) : null;
    requireThat(stillAuthorized(),401,'サインインしてください。');
    assertRoomChange(writeRoom);
    if (path==='/api/appearance') {
      if (method==='GET') return json(res,200,appearance.global(uid));
      requireThat(method==='PATCH',405,'この操作には対応していません。');
      return json(res,200,appearance.setGlobal(uid,data,requireThat));
    }
    const closeGroup=path.match(/^\/api\/rooms\/([\w-]{1,64})\/close$/);
    if (closeGroup && method==='POST') {
      const room=closeGroup[1];
      const target=store.get("SELECT title FROM rooms WHERE id=? AND kind='room' AND owner=?",room,uid);
      requireThat(target,404,'グループを解散できません。');
      requireThat(data?.confirmation===target.title,400,'確認のためグループ名を入力してください。');
      const archived=roomLifecycle.close(room,uid,requireThat);
      business?.cancelClosedGroupSchedules?.(room);
      notify(room,uid);
      return json(res,200,{closed:true,closedAt:archived.closedAt});
    }
    const roomAppearance=path.match(/^\/api\/rooms\/([\w-]{1,64})\/appearance(?:\/(shared))?$/);
    if (roomAppearance) {
      const [,room,shared]=roomAppearance;
      const membership=store.get('SELECT r.kind,r.owner FROM rooms r JOIN members m ON m.room=r.id WHERE r.id=? AND m.uid=?',room,uid);
      requireThat(membership,404,'この会話は表示できません。');
      if (method==='GET' && !shared) return json(res,200,appearance.getRoom(uid,room));
      requireThat(method==='PATCH',405,'この操作には対応していません。');
      if (shared) {
        requireThat(membership.kind==='room' && membership.owner===uid,403,'グループ運営者のみ変更できます。');
        assertRoomChange(room);
        appearance.setShared(room,data,requireThat);
        notify(room,uid);
      } else appearance.setPersonal(uid,room,data,requireThat);
      return json(res,200,appearance.getRoom(uid,room));
    }
    if (path==='/api/sticker-preferences') {
      const actor='member:'+uid;
      if (method==='GET') return json(res,200,stickerPreferences.state(actor));
      if (method==='PATCH') return json(res,200,stickerPreferences.favorite(actor,data,requireThat));
      throw new Problem(405,'この操作には対応していません。');
    }
    if (path==='/api/official-accounts' || path.startsWith('/api/official-accounts/')) {
      return operations.memberRoute({path,url,method,req,res,user,data,store,requireThat,json,notify,
        publishMessages,throttle,stillAuthorized});
    }
    if (path.startsWith('/api/rooms/') && path.endsWith('/business-menu')) {
      const handled = await business?.memberRoute?.({path,url,method,req,res,user,data,store,requireThat,json,notify,throttle,stillAuthorized});
      if (handled) return;
      throw new Problem(404,'指定された操作は見つかりません。');
    }
    if (path === '/api/reports') {
      const handled = siteOwner.memberRoute({path,url,method,req,res,user,data,store,requireThat,json,notify,throttle,stillAuthorized});
      if (handled) return;
    }
    const consultation=path.match(/^\/api\/rooms\/([\w-]{1,64})\/consult$/);
    if (consultation && method==='POST') {
      return json(res,200,privateQuotes.reference(consultation[1],idNumber(data?.message),uid,requireThat));
    }
    for (const item of hooks) {
      assertRoomChange(writeRoom);
      if (await item.route?.({path,url,method,req,res,user,tokenHash,data,store,json,requireThat,notify,throttle})) return;
    }
    if (method === 'GET') {
      const list=path.match(/^\/api\/rooms\/([\w-]{1,64})\/link-list$/);
      if (list) {
        requireThat(store.get('SELECT 1 FROM members WHERE room=? AND uid=?',list[1],uid),404,'この会話は表示できません。');
        return json(res,200,linkCards.list(list[1],idNumber(url.searchParams.get('before'),true) || maxId));
      }
      if (path === '/api/events' && !poll) return stream(res,user,hash(token));
      if (path === '/api/revision' && poll) {
        return json(res,200,{revision:store.get('SELECT value FROM revisions WHERE uid=?',uid)?.value || 0});
      }
      if (path === '/api/inbox') {
        const rows = store.sidebar(uid);
        appearance.decorateInbox(uid,rows);
        business?.decorateInbox?.(uid,rows);
        const profiles=new Map();
        for (const room of rows) {
          if (room.kind==='room') room.closed=roomLifecycle.isClosed(room.id);
          const account=room.businessAccount;
          if (!account || siteOwner.isBusinessPaused(account)) continue;
          if (!profiles.has(account)) profiles.set(account,businessProfiles.get(account));
          room.businessProfile=profiles.get(account);
        }
        return json(res,200,rows);
      }
      if (path === '/api/discover') {
        const q = text(url.searchParams.get('q') || '',80,true);
        const rooms = store.all(`
          SELECT r.id,r.title,r.description,coalesce(a.mode,'open')='password' AS locked,
          EXISTS(SELECT 1 FROM members WHERE room=r.id AND uid=?) AS joined,
          (SELECT count(*) FROM members WHERE room=r.id) AS members
          FROM rooms r LEFT JOIN room_access a ON a.room=r.id
          WHERE r.kind='room' AND coalesce(a.visibility,'public')='public'
            AND NOT EXISTS (SELECT 1 FROM room_lifecycle x WHERE x.room=r.id)
            AND instr(lower(r.title||' '||r.description),lower(?))>0
          ORDER BY members DESC, r.title LIMIT 80`,uid,q);
        const people = store.all(`SELECT id,name,avatar FROM users WHERE id<>? AND ${audience}
          AND profile_authored=1 AND instr(lower(name),lower(?))>0 ORDER BY name LIMIT 80`,uid,q);
        return json(res,200,{rooms,people});
      }
      if (path === '/api/search') {
        const q = text(url.searchParams.get('q') || '',120);
        const room=url.searchParams.get('room');
        requireThat(room===null || (identity(room) && store.get('SELECT 1 FROM members WHERE room=? AND uid=?',room,uid)),
          404,'この会話は表示できません。');
        const rows = store.all(`SELECT m.id,m.room,m.body,m.at,u.name,u.avatar FROM messages m
          JOIN members x ON x.room=m.room AND x.uid=? JOIN users u ON u.id=m.uid
          WHERE m.deleted IS NULL AND (? IS NULL OR m.room=?) AND instr(lower(m.body),lower(?))>0
          ORDER BY m.id DESC LIMIT 60`,uid,room,room,q);
        return json(res,200,rows);
      }
      if (path === '/api/contact') return json(res,200,{...contactFor(uid),recovery:siteOwner.publicRecovery()});
    }

    if (path === '/api/contact' && method === 'PATCH') {
      requireThat(Object.hasOwn(data,'outage') || Object.hasOwn(data,'updates'),400,'変更する設定を選んでください。');
      for (const field of ['outage','updates']) if (Object.hasOwn(data,field)) {
        requireThat(typeof data[field] === 'boolean',400,'連絡設定を確認してください。');
      }
      const contact = store.get(`SELECT verified_at,outage,outage_at,updates,updates_at
        FROM user_contacts WHERE uid=?`,uid);
      requireThat(contact,409,'先に連絡先メールアドレスを確認してください。');
      requireThat(contact.verified_at || (!data.outage && !data.updates),409,'先にメールアドレスを確認してください。');
      const now = Date.now();
      const outage = data.outage === undefined ? !!contact.outage : data.outage;
      const updates = data.updates === undefined ? !!contact.updates : data.updates;
      const outageAt = outage ? (contact.outage ? contact.outage_at || now : now) : null;
      const updatesAt = updates ? (contact.updates ? contact.updates_at || now : now) : null;
      store.run(`UPDATE user_contacts SET outage=?,outage_at=?,updates=?,updates_at=?,updated=? WHERE uid=?`,
        +outage,outageAt,+updates,updatesAt,now,uid);
      return json(res,200,contactFor(uid));
    }
    if (path === '/api/contact/verify-start' && method === 'POST') {
      throttle('contact:'+uid,6);
      const email = emailAddress(data.email);
      const currentContact = store.get('SELECT email,verified_at FROM user_contacts WHERE uid=?',uid);
      if (currentContact?.email === email && currentContact.verified_at) {
        store.run('DELETE FROM contact_verifications WHERE uid=?',uid);
        return json(res,200,{ok:true,verified:true});
      }
      requireThat(typeof sendMail === 'function',503,'メール確認は現在利用できません。');
      const code = String(randomInt(0,1_000_000)).padStart(6,'0');
      const salt = randomBytes(16).toString('hex');
      const codeHash = codeDigest(code,salt).toString('hex');
      const now = Date.now();
      store.run(`INSERT INTO contact_verifications(uid,email,salt,code_hash,expires,attempts) VALUES (?,?,?,?,?,0)
        ON CONFLICT(uid) DO UPDATE SET email=excluded.email,salt=excluded.salt,code_hash=excluded.code_hash,
        expires=excluded.expires,attempts=0`,uid,email,salt,codeHash,now+10*60_000);
      try {
        await sendMail({to:email,subject:'TowaNote メールアドレス確認',
          text:`確認コードは ${code} です。10分以内に入力してください。`});
      } catch (error) {
        store.run('DELETE FROM contact_verifications WHERE uid=? AND email=? AND code_hash=?',uid,email,codeHash);
        throw new Problem(503,'確認メールを送れませんでした。時間をおいて再試行してください。');
      }
      return json(res,200,{ok:true,verified:false});
    }
    if (path === '/api/contact/verify-confirm' && method === 'POST') {
      throttle('contact-confirm:'+uid,12);
      const code = text(data.code,12);
      const verification = store.get('SELECT * FROM contact_verifications WHERE uid=?',uid);
      requireThat(verification && verification.expires > Date.now() && verification.attempts < 5,400,'確認コードを確認してください。');
      const actual = codeDigest(code,verification.salt);
      const expected = Buffer.from(verification.code_hash,'hex');
      const valid = actual.length === expected.length && timingSafeEqual(actual,expected);
      if (!valid) {
        store.run(`UPDATE contact_verifications SET attempts=attempts+1 WHERE uid=?`,uid);
        if (verification.attempts + 1 >= 5) store.run('DELETE FROM contact_verifications WHERE uid=?',uid);
        throw new Problem(400,'確認コードを確認してください。');
      }
      saveVerifiedContact(uid,verification.email);
      return json(res,200,contactFor(uid));
    }

    if (path === '/api/rooms' && method === 'POST') {
      throttle('room:'+uid,12);
      const access = roomAccess.settings({...data,visibility:data.visibility ?? 'invite'},requireThat);
      const room = store.createRoom(uid,text(data.title,40),text(data.description ?? '',240,true),
        id=>roomAccess.provision(id,access));
      notify(null,uid);
      return json(res,201,{room});
    }
    if (path === '/api/dm' && method === 'POST') {
      throttle('dm:'+uid,30);
      const {peer} = data;
      requireThat(identity(peer) && peer !== uid,404,'メンバーが見つかりません。');
      requireThat(store.get(`SELECT 1 FROM users WHERE id=? AND profile_authored=1 AND ${audience}`,peer),404,'メンバーが見つかりません。');
      const room = store.direct(uid,peer);
      return json(res,200,{room});
    }

    const roomMatch = path.match(/^\/api\/rooms\/([\w-]{1,64})\/(join|leave|messages|seen|preferences|members|pins)$/);
    if (roomMatch) {
      const [,room,action] = roomMatch;
      if (action === 'join' && method === 'POST') {
        roomAccess.authorizeJoin(room,uid,data?.password,requireThat,req.socket.remoteAddress);
        store.run(`INSERT OR IGNORE INTO members(room,uid,seen,joined_after_mid)
          SELECT ?,?,coalesce(max(id),0),coalesce(max(id),0) FROM messages WHERE room=?`,room,uid,room);
        notify(room,uid);
        return json(res,200,{room});
      }
      const member = store.get('SELECT r.*,m.seen FROM rooms r JOIN members m ON m.room=r.id WHERE r.id=? AND m.uid=?',room,uid);
      requireThat(member,404,'この会話は表示できません。');
      if (action === 'leave' && method === 'POST') {
        requireThat(member.kind === 'room' && member.owner !== uid,403,'管理者は自分のルームから退出できません。');
        store.run('DELETE FROM members WHERE room=? AND uid=?',room,uid);
        notify(room,uid);
        return json(res,200,{ok:true});
      }
      if (action === 'messages' && method === 'GET') {
        const before = idNumber(url.searchParams.get('before'),true) || maxId;
        const around = idNumber(url.searchParams.get('around'),true);
        if (around) {
          requireThat(store.get('SELECT 1 FROM messages WHERE room=? AND id=?',room,around),404,'メッセージが見つかりません。');
          const edge = store.get('SELECT id FROM messages WHERE room=? AND id>=? ORDER BY id LIMIT 1 OFFSET 15',room,around);
          const result = await decorateMessages(room,uid,store.messages(room,uid,edge?.id || maxId,0));
          return json(res,200,result);
        }
        const result = await decorateMessages(room,uid,store.messages(room,uid,before,0));
        return json(res,200,result);
      }
      if (action === 'messages' && method === 'POST') {
        const sent = await postMessage(room,uid,data);
        return json(res,sent.created ? 201 : 200,{id:sent.id});
      }
      if (action === 'seen' && method === 'POST') {
        const {id} = data;
        const mid = idNumber(id);
        requireThat(store.get('SELECT 1 FROM messages WHERE id=? AND room=?',mid,room),404,'メッセージが見つかりません。');
        if (mid > member.seen) {
          store.run('UPDATE members SET seen=max(seen,?) WHERE room=? AND uid=?',mid,room,uid);
          if (poll) notify(null,uid);
        }
        return json(res,200,{ok:true});
      }
      if (action === 'preferences' && method === 'PATCH') {
        for (const field of ['favorite','muted']) if (Object.hasOwn(data,field)) {
          requireThat(typeof data[field] === 'boolean',400,'設定を確認してください。');
        }
        store.run('UPDATE members SET favorite=coalesce(?,favorite),muted=coalesce(?,muted) WHERE room=? AND uid=?',
          data.favorite === undefined ? null : +data.favorite,data.muted === undefined ? null : +data.muted,room,uid);
        notify(null,uid);
        return json(res,200,{ok:true});
      }
      if (action === 'members' && method === 'GET') {
        return json(res,200,store.all(`SELECT u.id,u.name,u.avatar,u.id=? AS owner
          FROM members x JOIN users u ON x.uid=u.id WHERE x.room=? ORDER BY owner DESC,u.name LIMIT 150`,member.owner,room));
      }
      if (action === 'pins' && method === 'GET') {
        return json(res,200,store.all(`SELECT m.id,m.room,m.body,m.at,u.name,u.avatar,
          sticker.sticker_id AS stickerId FROM pins p JOIN messages m ON p.mid=m.id
          JOIN users u ON m.uid=u.id LEFT JOIN message_stickers sticker ON sticker.mid=m.id
          WHERE p.room=? AND m.deleted IS NULL ORDER BY m.id DESC LIMIT 30`,room));
      }
    }
    const message = path.match(/^\/api\/messages\/(\d+)\/(edit|delete|reaction|pin)$/);
    if (message) {
      const [,raw,action] = message;
      const mid = idNumber(raw);
      const row = visibleMessage(mid,uid);
      assertRoomChange(row.room);
      if (action === 'edit' && method === 'PATCH') {
        requireThat(row.uid === uid,403,'自分のメッセージだけ編集できます。');
        requireThat(!store.get('SELECT 1 FROM message_stickers WHERE mid=?',mid),409,
          'スタンプは編集できません。削除して送り直してください。');
        const updated = text(data.body,4000);
        assertBusinessContent(store,row.room,updated,requireThat);
        store.transaction(() => {
          store.run('UPDATE messages SET body=?,edited=? WHERE id=?',updated,Date.now(),mid);
          for (const item of hooks) if (item.edited) {
            callTransactional(item.edited,{store,room:row.room,mid,body:updated});
          }
        });
      } else if (action === 'delete' && method === 'POST') {
        requireThat(row.uid === uid || row.owner === uid,403,'このメッセージの削除権限がありません。');
        store.transaction(() => {
          store.run("UPDATE messages SET deleted=?,body='' WHERE id=?",Date.now(),mid);
          store.run('DELETE FROM message_stickers WHERE mid=?',mid);
          store.run('DELETE FROM pins WHERE mid=?',mid);
          store.run('DELETE FROM reactions WHERE mid=?',mid);
          for (const item of hooks) if (item.deleted) {
            callTransactional(item.deleted,{store,room:row.room,mid});
          }
        });
      } else if (['reaction','pin'].includes(action) && method === 'POST') {
        requireThat(typeof data.enabled === 'boolean',400,'設定を確認してください。');
        if (action === 'reaction') {
          requireThat(isReaction(data.emoji),400,'リアクションを選んでください。');
          store.run(data.enabled ? 'INSERT OR IGNORE INTO reactions VALUES (?,?,?)' :
            'DELETE FROM reactions WHERE mid=? AND uid=? AND emoji=?',mid,uid,data.emoji);
        }
        if (action === 'pin') {
          requireThat(row.owner === uid || row.kind === 'dm',403,'公開ルームでは管理者が固定できます。');
          if (data.enabled && !store.get('SELECT 1 FROM pins WHERE room=? AND mid=?',row.room,mid)) {
            requireThat(store.get('SELECT count(*) AS n FROM pins WHERE room=?',row.room).n < 30,409,'固定できる件数は30件です。');
          }
          store.run(data.enabled ? 'INSERT OR IGNORE INTO pins VALUES (?,?)' :
            'DELETE FROM pins WHERE room=? AND mid=?',row.room,mid);
        }
      } else throw new Problem(405,'この操作には対応していません。');
      notify(row.room,uid);
      return json(res,200,{ok:true});
    }
    throw new Problem(404,'指定された操作は見つかりません。');
  }

  function handle(req,res) {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; img-src 'self' data:");
    if (!local) res.setHeader('Strict-Transport-Security','max-age=31536000');
    return route(req,res).catch(error => {
      if (error.status === 413 && !poll) res.setHeader('Connection','close');
      if (!error.status) console.error('サーバー処理に失敗しました',error);
      if (!res.headersSent) json(res,error.status || 500,{error:error.status ? error.message : 'サーバーで問題が発生しました。'});
    });
  }
  return {handle,sweep,eventUser,eventRecipient,publishMessages};
}
