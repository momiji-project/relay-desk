import { randomUUID } from 'node:crypto';

const publicId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function prepare(store) {
  store.run(`CREATE TABLE IF NOT EXISTS device_sessions (
    id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE REFERENCES sessions(hash) ON DELETE CASCADE,
    uid TEXT NOT NULL REFERENCES users(id), label TEXT NOT NULL,
    created INTEGER NOT NULL, last_seen INTEGER NOT NULL)`);
  store.run('CREATE INDEX IF NOT EXISTS device_sessions_uid ON device_sessions(uid,last_seen DESC)');
}

function deviceLabel(req) {
  const userAgent=typeof req?.headers?.['user-agent']==='string' ? req.headers['user-agent'] : '';
  const device=/iPhone/i.test(userAgent) ? 'iPhone' : /iPad/i.test(userAgent) ? 'iPad' :
    /Android/i.test(userAgent) ? 'Android' : /Windows/i.test(userAgent) ? 'Windows' :
    /Macintosh|Mac OS X/i.test(userAgent) ? 'Mac' : /Linux/i.test(userAgent) ? 'Linux' : '端末';
  const browser=/Edg\//i.test(userAgent) ? 'Edge' : /Firefox\//i.test(userAgent) ? 'Firefox' :
    /CriOS|Chrome\//i.test(userAgent) ? 'Chrome' : /Safari\//i.test(userAgent) ? 'Safari' : 'ブラウザ';
  return device+' · '+browser;
}

export function createDeviceSessions({store,uuid=randomUUID,now=Date.now}={}) {
  prepare(store);

  function record({uid,tokenHash,req}) {
    if(typeof tokenHash!=='string' || !/^[a-f0-9]{64}$/.test(tokenHash)) return false;
    const active=store.get('SELECT uid FROM sessions WHERE hash=? AND uid=? AND expires>?',tokenHash,uid,now());
    if(!active) return false;
    const existing=store.get('SELECT last_seen FROM device_sessions WHERE token_hash=?',tokenHash);
    const at=now();
    if(existing) {
      if (at-existing.last_seen>=60_000) store.run('UPDATE device_sessions SET last_seen=? WHERE token_hash=?',at,tokenHash);
    }
    else store.run('INSERT INTO device_sessions VALUES (?,?,?,?,?,?)',uuid(),tokenHash,uid,deviceLabel(req),at,at);
    return true;
  }

  const issued=record;
  const touched=record;

  function revoked({tokenHash}) {
    if(typeof tokenHash==='string') store.run('DELETE FROM device_sessions WHERE token_hash=?',tokenHash);
  }

  function sweep() {
    store.run(`DELETE FROM device_sessions WHERE NOT EXISTS (
      SELECT 1 FROM sessions s WHERE s.hash=device_sessions.token_hash AND s.expires>?)`,now());
  }

  function list(uid,currentHash) {
    sweep();
    return store.all(`SELECT d.id,d.label,d.created,d.last_seen,d.token_hash=? AS current
      FROM device_sessions d JOIN sessions s ON s.hash=d.token_hash
      WHERE d.uid=? AND s.uid=d.uid AND s.expires>? ORDER BY current DESC,d.last_seen DESC,d.id`,
    currentHash,uid,now()).map(item=>({...item,current:!!item.current}));
  }

  async function route({path,method,res,json,requireThat,user,tokenHash,onRevoke}) {
    if(path==='/api/devices' && method==='GET') {
      touched({uid:user.id,tokenHash});
      json(res,200,{devices:list(user.id,tokenHash)});
      return true;
    }
    const match=method==='POST' && path.match(/^\/api\/devices\/([0-9a-f-]{36})\/revoke$/i);
    if(!match) return false;
    requireThat(publicId.test(match[1]),404,'端末が見つかりません。');
    let removed;
    store.transaction(()=>{
      removed=store.get(`SELECT d.token_hash FROM device_sessions d JOIN sessions s ON s.hash=d.token_hash
        WHERE d.id=? AND d.uid=? AND s.uid=d.uid AND s.expires>?`,match[1],user.id,now());
      requireThat(removed,404,'端末が見つかりません。');
      store.run('DELETE FROM sessions WHERE hash=? AND uid=?',removed.token_hash,user.id);
      store.run('DELETE FROM device_sessions WHERE id=? AND uid=?',match[1],user.id);
    });
    if(typeof onRevoke==='function') await onRevoke(removed.token_hash);
    json(res,200,{ok:true,current:removed.token_hash===tokenHash});
    return true;
  }

  return {issued,touched,revoked,sweep,list,route};
}
