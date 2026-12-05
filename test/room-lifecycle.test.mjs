import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../store.mjs';
import { createRoomAccess } from '../room-access.mjs';
import { createRoomLifecycle } from '../room-lifecycle.mjs';

function requireThat(condition,status,message) {
  if (condition) return;
  const error = new Error(message);
  error.status = status;
  throw error;
}

const accessOptions = store => ({
  store,
  baseUrl:'https://towanote.test',
  roomPasswordKey:'room-password-key-for-tests-000000',
  isRoomClosed:()=>false
});

test('旧ルームは公開を維持し、新規設定は招待制を既定にする',t=>{
  const store = new Store(':memory:','demo');
  t.after(()=>store.db.close());
  store.seed();
  store.run(`CREATE TABLE room_access (
    room TEXT PRIMARY KEY REFERENCES rooms(id), invite TEXT NOT NULL UNIQUE,
    mode TEXT NOT NULL CHECK (mode IN ('open','password')),
    salt TEXT, password_hash TEXT, updated INTEGER NOT NULL)`);
  store.run(`INSERT INTO room_access(room,invite,mode,updated)
    VALUES ('general','12345678901234567890123456789012','open',?)`,Date.now());

  const access = createRoomAccess(accessOptions(store));
  assert.equal(store.get("SELECT visibility FROM room_access WHERE room='general'").visibility,'public');
  assert.equal(store.get("SELECT visibility FROM room_access WHERE room='project'").visibility,'public');

  const inviteConfiguration = access.settings({},requireThat);
  assert.equal(inviteConfiguration.visibility,'invite');
  const inviteRoom = store.createRoom('aki','招待制の新規ルーム','',
    room=>access.provision(room,inviteConfiguration));
  assert.equal(store.get('SELECT visibility FROM room_access WHERE room=?',inviteRoom).visibility,'invite');
  assert.throws(()=>access.authorizeJoin(inviteRoom,'nao',undefined,requireThat,'test'),
    error=>error.status===403 && /招待URL/.test(error.message));

  const publicConfiguration = access.settings({visibility:'public'},requireThat);
  const publicRoom = store.createRoom('aki','公開する新規ルーム','',
    room=>access.provision(room,publicConfiguration));
  assert.equal(access.authorizeJoin(publicRoom,'nao',undefined,requireThat,'test').visibility,'public');
});

test('解散は所有者だけが一度実行でき、履歴を残して全招待を失効する',async t=>{
  const store = new Store(':memory:','demo');
  t.after(()=>store.db.close());
  store.seed();
  const lifecycle = createRoomLifecycle(store);
  const access = createRoomAccess({...accessOptions(store),isRoomClosed:lifecycle.isClosed});
  const room = store.createRoom('aki','解散するグループ','記録は保持',id=>access.provision(id));
  store.run('INSERT INTO members(room,uid) VALUES (?,?)',room,'nao');
  store.run('INSERT INTO messages(room,uid,body,at) VALUES (?,?,?,?)',room,'nao','保存する記録',Date.now());
  const before = store.get('SELECT invite FROM room_access WHERE room=?',room).invite;

  assert.throws(()=>lifecycle.close(room,{id:'nao',type:'member'},requireThat),
    error=>error.status===404);
  assert.equal(lifecycle.isClosed(room),false);
  assert.equal(store.get('SELECT invite FROM room_access WHERE room=?',room).invite,before);

  const closed = lifecycle.close(room,{id:'aki',type:'business'},requireThat);
  const after = store.get('SELECT invite FROM room_access WHERE room=?',room).invite;
  assert.equal(closed.room,room);
  assert.equal(closed.closed,true);
  assert.deepEqual(closed.closedBy,{id:'aki',type:'business'});
  assert.notEqual(after,before);
  assert.equal(store.get('SELECT count(*) AS count FROM members WHERE room=?',room).count,2);
  assert.equal(store.get('SELECT count(*) AS count FROM messages WHERE room=?',room).count,1);
  assert.equal(store.get('SELECT description FROM rooms WHERE id=?',room).description,'記録は保持');

  const repeated = lifecycle.close(room,'aki',requireThat);
  assert.equal(repeated.closedAt,closed.closedAt);
  assert.deepEqual(repeated.closedBy,closed.closedBy);
  assert.equal(store.get('SELECT invite FROM room_access WHERE room=?',room).invite,after);
  assert.throws(()=>access.getInvite(room,'aki',requireThat),error=>error.status===409);
  assert.throws(()=>access.updateSettings(room,'aki',{rotate:true},requireThat),error=>error.status===409);
  assert.throws(()=>access.authorizeJoin(room,'mina',undefined,requireThat,'test'),error=>error.status===403);
  assert.throws(()=>access.authorizeJoin(room,'nao',undefined,requireThat,'test'),error=>error.status===409);

  const callInvite = (token,suffix='',method='GET') => access.extension.route({
    path:'/api/invites/'+token+suffix,
    method,
    req:{socket:{remoteAddress:'127.0.0.1'}},
    res:{},
    user:{id:'aki'},
    data:{},
    json(){ assert.fail('解散済みの招待情報を返しました。'); },
    requireThat,
    notify(){}
  });
  await assert.rejects(callInvite(before),error=>error.status===404);
  for (const [suffix,method] of [['','GET'],['/join','POST'],['/qr','GET']]) {
    await assert.rejects(callInvite(after,suffix,method),error=>error.status===404);
  }
});
