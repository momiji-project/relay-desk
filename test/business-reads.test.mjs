import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../store.mjs';
import { createBusinessReads } from '../business-reads.mjs';
import { createCommunity } from '../community.mjs';

const requireThat=(condition,status,message)=>{
  if(!condition) throw Object.assign(new Error(message),{status});
};

function setup(t) {
  const store=new Store(':memory:','demo');
  t.after(()=>store.db.close());
  store.run(`CREATE TABLE operator_accounts (
    id TEXT PRIMARY KEY,name TEXT NOT NULL,shadow_uid TEXT NOT NULL UNIQUE REFERENCES users(id),created INTEGER NOT NULL)`);
  store.run(`CREATE TABLE operator_threads (
    account TEXT NOT NULL REFERENCES operator_accounts(id),member TEXT NOT NULL REFERENCES users(id),
    room TEXT NOT NULL UNIQUE REFERENCES rooms(id),created INTEGER NOT NULL,PRIMARY KEY(account,member))`);
  store.run(`CREATE TABLE operator_groups (
    account TEXT NOT NULL REFERENCES operator_accounts(id),room TEXT NOT NULL UNIQUE REFERENCES rooms(id),
    locked INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(account,room))`);
  store.run("INSERT INTO users(id,provider,subject,name,share_reads,share_reads_since,profile_authored) VALUES ('official','official','business','公式窓口',0,NULL,1)");
  store.run("INSERT INTO users(id,provider,subject,name,share_reads,share_reads_since,profile_authored) VALUES ('member','demo','member','相談者',1,1,1)");
  store.run("INSERT INTO rooms(id,kind,title,pair,created) VALUES ('thread','dm','','member:official',1)");
  store.run("INSERT INTO members(room,uid,seen) VALUES ('thread','official',0),('thread','member',0)");
  store.run("INSERT INTO operator_accounts VALUES ('account','窓口','official',1)");
  store.run("INSERT INTO operator_threads VALUES ('account','member','thread',1)");
  return store;
}

async function patchSetting(reads,visibility) {
  let result;
  await reads.manageRoute({path:'/api/manage/accounts/account/read-settings',method:'PATCH',req:{},
    input:async()=>({readVisibility:visibility}),res:{},json:(_res,_status,value)=>{result=value;},
    requireThat,account:'account',member:{role:'owner'},currentAgain:()=>true});
  return result;
}

test('運用者の既読は利用者の同意後の公式メッセージだけへ付く',t=>{
  const store=setup(t);
  const reads=createBusinessReads({store});
  const sent=store.get("INSERT INTO messages(room,uid,body,at) VALUES ('thread','official','ご案内',10) RETURNING id");
  store.run("UPDATE members SET seen=? WHERE room='thread' AND uid='member'",sent.id);
  const rows=[{id:sent.id,body:'ご案内',at:10,official:true}];
  const visible=reads.operatorConversation('account','thread',rows);
  assert.equal(visible.readVisibility,'mutual');
  assert.equal(visible.rows[0].receipt.count,1);
  assert.deepEqual({...visible.rows[0].receipt.people[0]},{id:'member',name:'相談者',avatar:'sun'});
  assert.equal(store.get("SELECT seen FROM members WHERE room='thread' AND uid='official'").seen,sent.id);

  store.run("UPDATE users SET share_reads=0,share_reads_since=NULL WHERE id='member'");
  const privateView=reads.operatorConversation('account','thread',rows);
  assert.equal(Object.hasOwn(privateView.rows[0],'receipt'),false);
});

test('運用者のみ・非表示では利用者レスポンスへ既読の有無を含めない',async t=>{
  const store=setup(t);
  const reads=createBusinessReads({store});
  const community=createCommunity(store);
  const message=store.get("INSERT INTO messages(room,uid,body,at) VALUES ('thread','member','相談',10) RETURNING id");
  store.run("UPDATE members SET seen=? WHERE room='thread' AND uid='official'",message.id);
  const receipt=async()=>{
    let result;
    community.route({path:'/api/messages/'+message.id+'/receipts',method:'GET',user:{id:'member'},
      requireThat,json:(_res,_status,value)=>{result=value;},res:{}});
    return result;
  };
  assert.equal((await receipt()).people[0].name,'窓口');

  assert.deepEqual(await patchSetting(reads,'operator-only'),{readVisibility:'operator-only'});
  assert.deepEqual(await receipt(),{kind:'dm',count:null,people:[]});
  const operator=reads.operatorConversation('account','thread',[{id:message.id,body:'相談',at:10,official:false}]);
  assert.equal(operator.readVisibility,'operator-only');
  assert.equal(Object.hasOwn(operator.rows[0],'receipt'),false);

  assert.deepEqual(await patchSetting(reads,'off'),{readVisibility:'off'});
  assert.deepEqual(await receipt(),{kind:'dm',count:null,people:[]});
});

test('相互表示へ戻しても切替前のメッセージは利用者へ公開しない',async t=>{
  const store=setup(t);
  const reads=createBusinessReads({store});
  const message=store.get("INSERT INTO messages(room,uid,body,at) VALUES ('thread','member','過去の相談',10) RETURNING id");
  store.run("UPDATE members SET seen=? WHERE room='thread' AND uid='official'",message.id);
  await patchSetting(reads,'operator-only');
  await patchSetting(reads,'mutual');
  assert.equal(reads.memberPolicy('thread',10).hidden,true);
});

test('Businessグループの既読方針は匿名人数と同意済みニックネームを同時に隠す',async t=>{
  const store=setup(t);
  const reads=createBusinessReads({store});
  const community=createCommunity(store,{businessReads:reads});
  for(const [id,name,avatar,nameConsentAt] of [
    ['reader-a','青木','leaf',1],['reader-b','井上','wave',1],['reader-c','上田','plum',10]
  ]) store.run(`INSERT INTO users
    (id,provider,subject,name,avatar,share_reads,share_reads_since,share_group_read_names_since,profile_authored)
    VALUES (?,'demo',?,?,?,1,1,?,1)`,id,id,name,avatar,nameConsentAt);
  store.run("INSERT INTO rooms(id,kind,title,owner,created) VALUES ('group','room','案内','member',1)");
  store.run(`INSERT INTO members(room,uid,seen) VALUES
    ('group','member',0),('group','official',0),
    ('group','reader-a',0),('group','reader-b',0),('group','reader-c',0)`);
  store.run("INSERT INTO operator_groups(account,room) VALUES ('account','group')");
  const message=store.get("INSERT INTO messages(room,uid,body,at) VALUES ('group','member','相談',10) RETURNING id");
  store.run("UPDATE members SET seen=? WHERE room='group' AND uid<>'member'",message.id);
  const receipt=()=>{
    let result;
    community.route({path:'/api/messages/'+message.id+'/receipts',method:'GET',user:{id:'member'},
      requireThat,json:(_res,_status,value)=>{result=value;},res:{}});
    return result;
  };
  const mutual=receipt();
  assert.equal(mutual.count,4);
  assert.deepEqual(mutual.people.map(person=>({...person})),[
    {name:'井上',avatar:'wave'},{name:'青木',avatar:'leaf'}
  ]);
  assert.ok(mutual.people.every(person=>!Object.hasOwn(person,'id')));

  await patchSetting(reads,'operator-only');
  assert.deepEqual(receipt(),{kind:'room',count:null,people:[]});
  await patchSetting(reads,'off');
  assert.deepEqual(receipt(),{kind:'room',count:null,people:[]});
  await patchSetting(reads,'mutual');
  assert.deepEqual(receipt(),{kind:'room',count:null,people:[]});
});
