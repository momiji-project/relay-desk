import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../store.mjs';
import { createDeviceSessions } from '../device-sessions.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const requireThat=(condition,status,message)=>{
  if(!condition) throw Object.assign(new Error(message),{status});
};

function setup(t) {
  const store=new Store(':memory:','demo');
  t.after(()=>store.db.close());
  store.run("INSERT INTO users(id,provider,subject,name,profile_authored) VALUES ('same-user','demo','same-user','同じ利用者',1)");
  store.run("INSERT INTO users(id,provider,subject,name,profile_authored) VALUES ('other-user','demo','other-user','別の利用者',1)");
  return store;
}

test('同じIDの二端末セッションを維持し、秘密値を含まない端末一覧を返す',t=>{
  const store=setup(t);
  const first=hash('first-secret');
  const second=hash('second-secret');
  const expires=Date.now()+60_000;
  store.run("INSERT INTO sessions VALUES (?,'same-user',?),(?,'same-user',?)",first,expires,second,expires);
  let sequence=0;
  const devices=createDeviceSessions({store,uuid:()=>`00000000-0000-4000-8000-00000000000${++sequence}`});
  assert.equal(devices.issued({uid:'same-user',tokenHash:first,
    req:{headers:{'user-agent':'Mozilla/5.0 (iPhone) AppleWebKit Safari/605.1 private-build'}}}),true);
  assert.equal(devices.issued({uid:'same-user',tokenHash:second,
    req:{headers:{'user-agent':'Mozilla/5.0 (Macintosh) AppleWebKit Chrome/124.0 private-build'}}}),true);

  const listed=devices.list('same-user',second);
  assert.equal(listed.length,2);
  assert.equal(listed[0].current,true);
  assert.equal(listed[0].label,'Mac · Chrome');
  assert.equal(listed[1].label,'iPhone · Safari');
  assert.equal(JSON.stringify(listed).includes('secret'),false);
  assert.equal(JSON.stringify(listed).includes('private-build'),false);
  assert.equal(store.get("SELECT count(*) AS count FROM sessions WHERE uid='same-user'").count,2);
  assert.equal(store.get("SELECT name FROM users WHERE id='same-user'").name,'同じ利用者');
});

test('利用者は自分の指定端末だけをログアウトでき、現在端末は維持される',async t=>{
  const store=setup(t);
  const current=hash('current-token');
  const remote=hash('remote-token');
  const other=hash('other-token');
  const expires=Date.now()+60_000;
  store.run("INSERT INTO sessions VALUES (?,'same-user',?),(?,'same-user',?),(?,'other-user',?)",
    current,expires,remote,expires,other,expires);
  const ids=[
    '10000000-0000-4000-8000-000000000001',
    '10000000-0000-4000-8000-000000000002',
    '10000000-0000-4000-8000-000000000003'
  ];
  const devices=createDeviceSessions({store,uuid:()=>ids.shift()});
  devices.issued({uid:'same-user',tokenHash:current,req:{headers:{'user-agent':'iPhone Safari/17'}}});
  devices.issued({uid:'same-user',tokenHash:remote,req:{headers:{'user-agent':'Windows Chrome/124'}}});
  devices.issued({uid:'other-user',tokenHash:other,req:{headers:{'user-agent':'Android Chrome/124'}}});
  const remoteId=devices.list('same-user',current).find(device=>!device.current).id;
  const otherId=devices.list('other-user',other)[0].id;
  const revoked=[];
  let response;
  await devices.route({path:'/api/devices/'+remoteId+'/revoke',method:'POST',res:{},
    json:(_res,_status,value)=>{response=value;},requireThat,user:{id:'same-user'},tokenHash:current,
    onRevoke:tokenHash=>revoked.push(tokenHash)});
  assert.deepEqual(response,{ok:true,current:false});
  assert.deepEqual(revoked,[remote]);
  assert.equal(store.get('SELECT 1 FROM sessions WHERE hash=?',remote),undefined);
  assert(store.get('SELECT 1 FROM sessions WHERE hash=?',current));

  await assert.rejects(()=>devices.route({path:'/api/devices/'+otherId+'/revoke',method:'POST',res:{},
    json:()=>{},requireThat,user:{id:'same-user'},tokenHash:current,onRevoke:()=>{}}),
  error=>error.status===404);
  assert(store.get('SELECT 1 FROM sessions WHERE hash=?',other));
});

test('通常ログアウトと期限切れ清掃で端末表示も消える',t=>{
  const store=setup(t);
  const tokenHash=hash('short-lived-token');
  store.run("INSERT INTO sessions VALUES (?,'same-user',?)",tokenHash,Date.now()+60_000);
  const devices=createDeviceSessions({store,uuid:()=> '20000000-0000-4000-8000-000000000001'});
  devices.issued({uid:'same-user',tokenHash,req:{headers:{}}});
  assert.equal(devices.list('same-user',tokenHash).length,1);
  store.run('DELETE FROM sessions WHERE hash=?',tokenHash);
  devices.revoked({tokenHash});
  assert.equal(devices.list('same-user',tokenHash).length,0);
});
