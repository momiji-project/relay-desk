import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { makeProviders } from './providers.mjs';

const hour = 3_600_000;
const maxId = Number.MAX_SAFE_INTEGER;
const emojis = new Set(['👍','✅','👏','👀','🎉']);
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
async function input(req) {
  requireThat(req.headers['content-type']?.split(';', 1)[0] === 'application/json',415,'JSONを送信してください。');
  const chunks = [];
  let size = 0;
  for await (const chunk of (req.iterator ? req.iterator({ destroyOnReturn: false }) : req.body || [])) {
    size += chunk.length;
    requireThat(size <= 32_768,413,'入力サイズの上限を超えました。');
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
  store, baseUrl, demo = false, poll = false, workspaceCode = '', settings = {}, providers = makeProviders(settings)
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
  if (demo) store.seed();
  const audience = demo ? "provider='demo'" : "provider<>'demo'";
  const listeners = new Set();
  const attempts = new Map();

  function cookie(res, name, value, age) {
    res.appendHeader('Set-Cookie', `${name}=${value}; Max-Age=${age}; Path=/; HttpOnly; SameSite=Lax${local ? '' : '; Secure'}`);
  }
  function userFor(tokenHash) {
    return store.get(`SELECT u.id,u.name,u.color,u.provider,s.expires FROM sessions s JOIN users u ON u.id=s.uid
      WHERE s.hash=? AND s.expires>? AND ${audience}`, tokenHash, Date.now());
  }
  function session(req, res, uid) {
    if (cookieValue(req, sessionCookie)) revoke(req);
    const token = secret();
    store.run('INSERT INTO sessions VALUES (?,?,?)', hash(token), uid, Date.now() + 12*hour);
    cookie(res, sessionCookie, token, 12*3600);
  }
  function revoke(req) {
    const tokenHash = hash(cookieValue(req, sessionCookie));
    store.run('DELETE FROM sessions WHERE hash=?', tokenHash);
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
      return;
    }
    for (const item of listeners) {
      if (item.uid !== uid && (!room || !store.get('SELECT 1 FROM members WHERE room=? AND uid=?', room,item.uid))) continue;
      if (!item.res.write('event: update\ndata: {}\n\n')) item.res.end();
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
    store.run('DELETE FROM oauth WHERE expires<=?',now);
    for (const [key, value] of attempts) if (value.until <= now) attempts.delete(key);
    for (const item of listeners) {
      if (!userFor(item.tokenHash) || !item.res.write(': keepalive\n\n')) item.res.end();
    }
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
    const token = cookieValue(req, sessionCookie);
    const user = identity(token) ? userFor(hash(token)) : null;
    if (path === '/api/session' && method === 'GET') {
      const me = user ? {id:user.id,name:user.name,color:user.color,provider:user.provider} : null;
      return json(res,200,{me,demo,poll,providers:providers.enabled,accessCode:!!workspaceCode});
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
        if (workspaceCode) {
          const code = text(data.code || '',200,true);
          requireThat(timingSafeEqual(Buffer.from(hash(code)),Buffer.from(hash(workspaceCode))),403,'参加コードを確認してください。');
        }
        const browser = cookieValue(req,bindingCookie) || secret();
        const flow = {state:secret(),verifier:secret(),nonce:secret()};
        const location = await providers.start(name,callbackUrl,flow);
        store.run('INSERT INTO oauth VALUES (?,?,?,?,?,?)',flow.state,name,hash(browser),flow.verifier,flow.nonce,Date.now()+10*60_000);
        cookie(res,bindingCookie,browser,600);
        return json(res,200,{location});
      }
      if (step === 'callback' && method === 'GET') {
        const state = url.searchParams.get('state');
        const browser = cookieValue(req,bindingCookie);
        let flow;
        if (identity(state) && identity(browser)) flow = store.get(
          'DELETE FROM oauth WHERE state=? AND provider=? AND binding=? AND expires>? RETURNING state,verifier,nonce',
          state,name,hash(browser),Date.now()
        );
        if (!flow || url.searchParams.has('error') || !url.searchParams.get('code')) return redirect(res,'/?login=cancelled');
        try {
          const claims = await providers.finish(name,callbackUrl,url,flow);
          if (typeof claims?.sub !== 'string' || !claims.sub || claims.sub.length > 255) throw new Error('Missing subject');
          const profileName = typeof claims.name === 'string' ? claims.name.replace(/[\u0000-\u001f\u007f]/g,'').trim() : '';
          const account = store.user(name,claims.sub,profileName.slice(0,60) || 'メンバー');
          session(req,res,account.id);
          return redirect(res,'/');
        } catch (error) {
          console.error('認証処理に失敗しました', name, error.name);
          return redirect(res,'/?login=failed');
        }
      }
      throw new Problem(405,'この操作には対応していません。');
    }
    requireThat(path.startsWith('/api/'),404,'ページが見つかりません。');
    requireThat(user,401,'サインインしてください。');
    const uid = user.id;
    if (method !== 'GET') throttle('write:'+uid,180);
    const bodylessPost = /^(?:\/api\/rooms\/[\w-]+\/(?:join|leave)|\/api\/messages\/\d+\/delete)$/.test(path);
    const data = method === 'PATCH' || (method === 'POST' && !bodylessPost) ? await input(req) : null;
    if (data) requireThat(userFor(hash(token)),401,'サインインしてください。');
    if (method === 'GET') {
      if (path === '/api/events' && !poll) return stream(res,user,hash(token));
      if (path === '/api/revision' && poll) {
        return json(res,200,{revision:store.get('SELECT value FROM revisions WHERE uid=?',uid)?.value || 0});
      }
      if (path === '/api/inbox') return json(res,200,store.sidebar(uid));
      if (path === '/api/discover') {
        const q = text(url.searchParams.get('q') || '',80,true);
        const rooms = store.all(`
          SELECT r.id,r.title,r.description,EXISTS(SELECT 1 FROM members WHERE room=r.id AND uid=?) AS joined,
          (SELECT count(*) FROM members WHERE room=r.id) AS members
          FROM rooms r WHERE kind='room' AND instr(lower(r.title||' '||r.description),lower(?))>0
          ORDER BY members DESC, r.title LIMIT 80`,uid,q);
        const people = store.all(`SELECT id,name,color FROM users WHERE id<>? AND ${audience}
          AND instr(lower(name),lower(?))>0 ORDER BY name LIMIT 80`,uid,q);
        return json(res,200,{rooms,people});
      }
      if (path === '/api/search' || path === '/api/saved') {
        const saved = path.endsWith('/saved');
        const q = saved ? '' : text(url.searchParams.get('q') || '',120);
        const rows = store.all(`SELECT m.id,m.room,m.body,m.at,u.name FROM messages m
          JOIN members x ON x.room=m.room AND x.uid=? JOIN users u ON u.id=m.uid
          WHERE m.deleted IS NULL AND ${saved ? 'EXISTS(SELECT 1 FROM saved WHERE uid=? AND mid=m.id)' :
            'instr(lower(m.body),lower(?))>0'} ORDER BY m.id DESC LIMIT 60`,uid,saved ? uid : q);
        return json(res,200,rows);
      }
    }

    if (path === '/api/rooms' && method === 'POST') {
      throttle('room:'+uid,12);
      const room = store.createRoom(uid,text(data.title,40),text(data.description ?? '',240,true));
      notify(null,uid);
      return json(res,201,{room});
    }
    if (path === '/api/dm' && method === 'POST') {
      throttle('dm:'+uid,30);
      const {peer} = data;
      requireThat(identity(peer) && peer !== uid,400,'会話相手を選んでください。');
      requireThat(store.get(`SELECT 1 FROM users WHERE id=? AND ${audience}`,peer),404,'メンバーが見つかりません。');
      const room = store.direct(uid,peer);
      notify(room,uid);
      return json(res,200,{room});
    }
    if (path === '/api/profile' && method === 'PATCH') {
      const {name} = data;
      const updated = text(name,40);
      requireThat(!/[\r\n\t]/.test(updated),400,'表示名は1行で入力してください。');
      store.run('UPDATE users SET name=? WHERE id=?',updated,uid);
      for (const row of store.all('SELECT room FROM members WHERE uid=?',uid)) notify(row.room,uid);
      return json(res,200,{name:updated});
    }

    const roomMatch = path.match(/^\/api\/rooms\/([\w-]{1,64})\/(join|leave|messages|seen|preferences|members|pins)$/);
    if (roomMatch) {
      const [,room,action] = roomMatch;
      if (action === 'join' && method === 'POST') {
        requireThat(store.get("SELECT 1 FROM rooms WHERE id=? AND kind='room'",room),404,'公開ルームが見つかりません。');
        store.run('INSERT OR IGNORE INTO members(room,uid,seen) VALUES (?,?,coalesce((SELECT max(id) FROM messages WHERE room=?),0))',room,uid,room);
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
          return json(res,200,store.messages(room,uid,edge?.id || maxId,0));
        }
        return json(res,200,store.messages(room,uid,before,0));
      }
      if (action === 'messages' && method === 'POST') {
        const value = text(data.body,4000);
        const reply = idNumber(data.reply,true);
        const request = data.request;
        requireThat(request === undefined || (typeof request === 'string' && /^[a-f0-9-]{36}$/.test(request)),
          400,'送信番号を確認してください。');
        const sent = store.transaction(() => {
          const previous = request && store.get('SELECT mid FROM sends WHERE room=? AND uid=? AND request=?',room,uid,request);
          if (previous) return {id:previous.mid,created:false};
          if (reply) requireThat(store.get('SELECT 1 FROM messages WHERE room=? AND id=? AND deleted IS NULL',room,reply),
            400,'返信元のメッセージが表示できません。');
          const {id:mid} = store.get('INSERT INTO messages(room,uid,body,at,reply) VALUES (?,?,?,?,?) RETURNING id',
            room,uid,value,Date.now(),reply);
          if (request) store.run('INSERT INTO sends VALUES (?,?,?,?)',room,uid,request,mid);
          return {id:mid,created:true};
        });
        if (sent.created) notify(room,uid);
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
        return json(res,200,store.all(`SELECT u.id,u.name,u.color,u.id=? AS owner
          FROM members x JOIN users u ON x.uid=u.id WHERE x.room=? ORDER BY owner DESC,u.name LIMIT 150`,member.owner,room));
      }
      if (action === 'pins' && method === 'GET') {
        return json(res,200,store.all(`SELECT m.id,m.room,m.body,m.at,u.name FROM pins p JOIN messages m ON p.mid=m.id
          JOIN users u ON m.uid=u.id WHERE p.room=? AND m.deleted IS NULL ORDER BY m.id DESC LIMIT 30`,room));
      }
    }
    const message = path.match(/^\/api\/messages\/(\d+)\/(edit|delete|reaction|save|pin)$/);
    if (message) {
      const [,raw,action] = message;
      const mid = idNumber(raw);
      const row = visibleMessage(mid,uid);
      if (action === 'edit' && method === 'PATCH') {
        requireThat(row.uid === uid,403,'自分のメッセージだけ編集できます。');
        store.run('UPDATE messages SET body=?,edited=? WHERE id=?',text(data.body,4000),Date.now(),mid);
      } else if (action === 'delete' && method === 'POST') {
        requireThat(row.uid === uid || row.owner === uid,403,'このメッセージの削除権限がありません。');
        store.transaction(() => {
          store.run("UPDATE messages SET deleted=?,body='' WHERE id=?",Date.now(),mid);
          store.run('DELETE FROM pins WHERE mid=?',mid);
          store.run('DELETE FROM saved WHERE mid=?',mid);
          store.run('DELETE FROM reactions WHERE mid=?',mid);
        });
      } else if (['reaction','save','pin'].includes(action) && method === 'POST') {
        requireThat(typeof data.enabled === 'boolean',400,'設定を確認してください。');
        if (action === 'reaction') {
          requireThat(emojis.has(data.emoji),400,'リアクションを選んでください。');
          store.run(data.enabled ? 'INSERT OR IGNORE INTO reactions VALUES (?,?,?)' :
            'DELETE FROM reactions WHERE mid=? AND uid=? AND emoji=?',mid,uid,data.emoji);
        }
        if (action === 'save') store.run(data.enabled ? 'INSERT OR IGNORE INTO saved VALUES (?,?)' :
          'DELETE FROM saved WHERE uid=? AND mid=?',uid,mid);
        if (action === 'pin') {
          requireThat(row.owner === uid || row.kind === 'dm',403,'公開ルームでは管理者が固定できます。');
          if (data.enabled && !store.get('SELECT 1 FROM pins WHERE room=? AND mid=?',row.room,mid)) {
            requireThat(store.get('SELECT count(*) AS n FROM pins WHERE room=?',row.room).n < 30,409,'固定できる件数は30件です。');
          }
          store.run(data.enabled ? 'INSERT OR IGNORE INTO pins VALUES (?,?)' :
            'DELETE FROM pins WHERE room=? AND mid=?',row.room,mid);
        }
      } else throw new Problem(405,'この操作には対応していません。');
      notify(action === 'save' ? null : row.room,uid);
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
  return {handle,sweep};
}
