import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import QRCode from 'qrcode';

export const roomAccessSchema = `
CREATE TABLE IF NOT EXISTS room_access (
  room TEXT PRIMARY KEY REFERENCES rooms(id),
  invite TEXT NOT NULL UNIQUE,
  mode TEXT NOT NULL CHECK (mode IN ('open','password')),
  visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','invite')),
  salt TEXT,
  password_hash TEXT,
  updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS room_access_by_invite ON room_access(invite);`;

const invitePattern = /^[A-Za-z0-9_-]{32}$/;
const passwordBytes = 256;
const invitation = () => randomBytes(24).toString('base64url');

async function qrSvg(inviteUrl) {
  return QRCode.toString(inviteUrl,{type:'svg',errorCorrectionLevel:'M',margin:4,width:384,
    color:{dark:'#173a35',light:'#fffaf3'}});
}

export async function inviteQr(inviteUrl) {
  const url = new URL(inviteUrl);
  if (!['https:','http:'].includes(url.protocol)) throw new Error('Invalid invite URL');
  return 'data:image/svg+xml;base64,'+Buffer.from(await qrSvg(url.href)).toString('base64');
}

function checkedPassword(value,requireThat) {
  requireThat(typeof value === 'string' && value.length >= 8 && value.length <= 72 &&
    Buffer.byteLength(value,'utf8') <= passwordBytes && !/[\u0000-\u001f\u007f]/.test(value),
  400,'パスワードは8〜72文字で入力してください。');
  return value;
}

export function createRoomAccess({
  store,baseUrl,roomPasswordKey='',publicDemo=false,isRoomPaused=()=>false,isRoomClosed=()=>false
}) {
  const origin = new URL(baseUrl).origin;
  const entryPath = publicDemo ? '/demo' : '/';
  const attempts = new Map();
  const available = typeof roomPasswordKey === 'string' && roomPasswordKey.length >= 32;
  store.run(roomAccessSchema);
  const accessColumns = new Set(store.all('PRAGMA table_info(room_access)').map(column=>column.name));
  if (!accessColumns.has('visibility')) {
    store.run(`ALTER TABLE room_access ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public'
      CHECK (visibility IN ('public','invite'))`);
  }
  store.run('CREATE INDEX IF NOT EXISTS room_access_by_visibility ON room_access(visibility)');
  for (const {id} of store.all(`SELECT r.id FROM rooms r LEFT JOIN room_access a ON a.room=r.id
      WHERE r.kind='room' AND a.room IS NULL`)) {
    store.run(`INSERT OR IGNORE INTO room_access(room,invite,mode,visibility,updated)
      VALUES (?,?,'open','public',?)`,id,invitation(),Date.now());
  }

  function settings(data,requireThat,existing) {
    const mode = data?.access === undefined ? (existing?.mode ?? 'open') : data.access;
    requireThat(mode === 'open' || mode === 'password',400,'参加方法を確認してください。');
    // `access` was the legacy public-room switch. Keep explicit legacy callers public,
    // while a newly provisioned configuration with no visibility defaults to invite-only.
    const legacyPublic = data && Object.hasOwn(data,'access') ? 'public' : 'invite';
    const visibility = data?.visibility === undefined ? (existing?.visibility ?? legacyPublic) : data.visibility;
    requireThat(visibility === 'public' || visibility === 'invite',400,'ルームの公開範囲を確認してください。');
    if (mode === 'open') return {mode,visibility,salt:null,passwordHash:null};
    if (data?.password === undefined && existing?.password_hash) {
      return {mode,visibility,salt:existing.salt,passwordHash:existing.password_hash};
    }
    requireThat(available,503,'パスワード付きルームは現在準備中です。');
    const password = checkedPassword(data?.password,requireThat);
    const salt = randomBytes(16).toString('hex');
    const passwordHash = createHmac('sha256',roomPasswordKey).update(salt).update('\0').update(password).digest('hex');
    return {mode,visibility,salt,passwordHash};
  }

  function provision(room,configuration={}) {
    const normalized = {
      mode:configuration.mode ?? 'open',
      visibility:configuration.visibility ?? 'invite',
      salt:configuration.salt ?? null,
      passwordHash:configuration.passwordHash ?? null
    };
    store.run(`INSERT INTO room_access(room,invite,mode,visibility,salt,password_hash,updated)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(room) DO NOTHING`,room,invitation(),normalized.mode,
    normalized.visibility,normalized.salt,normalized.passwordHash,Date.now());
    return store.get('SELECT * FROM room_access WHERE room=?',room);
  }

  function rateLimit(uid,room,scope,requireThat) {
    const now = Date.now();
    if (attempts.size > 300) {
      for (const [key,record] of attempts) if (record.until <= now) attempts.delete(key);
    }
    for (const key of ['user:'+uid+':'+room,'network:'+(scope || 'unknown')+':'+room]) {
      const previous = attempts.get(key);
      const record = !previous || previous.until <= now ? {count:0,until:now+60_000} : previous;
      attempts.set(key,record);
      requireThat(++record.count <= 10,429,'入力が続いています。少し時間をおいてお試しください。');
    }
    if (attempts.size > 600) attempts.delete(attempts.keys().next().value);
  }

  function verify(record,password,requireThat,uid,scope) {
    if (record.mode !== 'password') return;
    requireThat(available,503,'パスワード付きルームは現在準備中です。');
    rateLimit(uid,record.room,scope,requireThat);
    const value = typeof password === 'string' ? password : '';
    const actual = value.length <= 72 && Buffer.byteLength(value,'utf8') <= passwordBytes ?
      createHmac('sha256',roomPasswordKey).update(record.salt).update('\0').update(value).digest() : Buffer.alloc(32);
    const expected = Buffer.from(record.password_hash,'hex');
    requireThat(actual.length === expected.length && timingSafeEqual(actual,expected),
      403,'ルームのパスワードを確認してください。');
  }

  function authorizeJoin(room,uid,password,requireThat,scope) {
    const record = store.get(`SELECT a.room,a.mode,a.visibility,a.salt,a.password_hash
      FROM room_access a JOIN rooms r ON r.id=a.room
      WHERE a.room=? AND r.kind='room'`,room);
    requireThat(record,404,'公開ルームが見つかりません。');
    const joined=store.get('SELECT 1 FROM members WHERE room=? AND uid=?',room,uid);
    if (!joined) requireThat(record.visibility === 'public',403,'このグループへの参加には招待URLが必要です。');
    requireThat(!isRoomClosed(room),409,'このグループは解散され、読み取り専用です。');
    if (!joined) {
      requireThat(!isRoomPaused(room),403,'このグループへの新規参加は一時停止中です。');
      verify(record,password,requireThat,uid,scope);
    }
    return record;
  }

  function accessView(record) {
    const encoded = encodeURIComponent(record.invite);
    return {mode:record.mode,visibility:record.visibility,locked:record.mode==='password',
      inviteUrl:origin+entryPath+'?invite='+encoded,qrUrl:'/api/invites/'+encoded+'/qr',updated:record.updated};
  }

  function getInvite(room,actorUid,requireThat) {
    const record = store.get(`SELECT a.* FROM room_access a JOIN rooms r ON r.id=a.room
      WHERE a.room=? AND r.kind='room' AND r.owner=?`,room,actorUid);
    requireThat(record,404,'ルームの招待設定を表示できません。');
    requireThat(!isRoomClosed(room),409,'解散済みグループの招待設定は変更できません。');
    return accessView(record);
  }

  function updateSettings(room,actorUid,data,requireThat) {
    getInvite(room,actorUid,requireThat);
    const current = store.get('SELECT * FROM room_access WHERE room=?',room);
    const configuration = settings(data,requireThat,current);
    requireThat(data?.rotate === undefined || typeof data.rotate === 'boolean',400,'招待URLの設定を確認してください。');
    store.run(`UPDATE room_access SET invite=?,mode=?,visibility=?,salt=?,password_hash=?,updated=? WHERE room=?`,
      data?.rotate ? invitation() : current.invite,configuration.mode,configuration.visibility,
      configuration.salt,configuration.passwordHash,Date.now(),room);
    return getInvite(room,actorUid,requireThat);
  }

  async function route({path,method,req,res,user,data,json,requireThat,notify}) {
    let match = path.match(/^\/api\/rooms\/([\w-]{1,64})\/access$/);
    if (match) {
      const room = match[1];
      const current = store.get('SELECT * FROM room_access WHERE room=?',room);
      getInvite(room,user.id,requireThat);
      if (method === 'GET') { json(res,200,accessView(current)); return true; }
      if (method !== 'PATCH') return false;
      const updated = updateSettings(room,user.id,data,requireThat);
      notify(room,user.id);
      json(res,200,updated);
      return true;
    }

    match = path.match(/^\/api\/invites\/([A-Za-z0-9_-]{32})(?:\/(join|qr))?$/);
    if (!match || !invitePattern.test(match[1])) return false;
    const [,invite,action] = match;
    const record = store.get(`SELECT a.*,r.title,r.description,
      (SELECT count(*) FROM members WHERE room=r.id) AS members,
      EXISTS(SELECT 1 FROM members WHERE room=r.id AND uid=?) AS joined,
      r.owner=? AS owner FROM room_access a JOIN rooms r ON r.id=a.room
      WHERE a.invite=? AND r.kind='room'`,user.id,user.id,invite);
    requireThat(record && !isRoomClosed(record.room),404,'この招待URLは利用できません。');
    if (!action && method === 'GET') {
      json(res,200,{room:record.room,title:record.title,description:record.description,
        members:record.members,joined:!!record.joined,locked:record.mode==='password'});
      return true;
    }
    if (action === 'join' && method === 'POST') {
      if (!record.joined) {
        requireThat(!isRoomPaused(record.room),403,'このグループへの新規参加は一時停止中です。');
        verify(record,data?.password,requireThat,user.id,req.socket?.remoteAddress);
        store.run(`INSERT INTO members(room,uid,seen,joined_after_mid)
          SELECT ?,?,coalesce(max(id),0),coalesce(max(id),0) FROM messages WHERE room=?`,
        record.room,user.id,record.room);
        notify(record.room,user.id);
      }
      json(res,200,{room:record.room});
      return true;
    }
    if (action === 'qr' && method === 'GET') {
      requireThat(record.owner,403,'QRコードはルーム管理者だけが表示できます。');
      const svg = await qrSvg(origin+entryPath+'?invite='+encodeURIComponent(invite));
      const current=store.get("SELECT a.invite FROM room_access a JOIN rooms r ON r.id=a.room WHERE a.room=? AND r.owner=?",record.room,user.id);
      requireThat(!isRoomClosed(record.room) && current?.invite===invite,404,'この招待URLは利用できません。');
      res.writeHead(200,{'Content-Type':'image/svg+xml; charset=utf-8','Cache-Control':'private, no-store',
        'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; sandbox"}).end(svg);
      return true;
    }
    return false;
  }

  return {extension:{route},settings,provision,authorizeJoin,getInvite,updateSettings};
}
