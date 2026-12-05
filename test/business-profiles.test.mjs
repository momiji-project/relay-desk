import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../store.mjs';
import { createBusinessProfiles } from '../business-profiles.mjs';

const requireThat=(condition,status,message)=>{
  if(!condition) throw Object.assign(new Error(message),{status});
};

function setup(t) {
  const store=new Store(':memory:','demo');
  t.after(()=>store.db.close());
  store.run(`CREATE TABLE operator_accounts (
    id TEXT PRIMARY KEY,name TEXT NOT NULL,shadow_uid TEXT NOT NULL UNIQUE REFERENCES users(id),created INTEGER NOT NULL)`);
  store.run(`INSERT INTO users
    (id,provider,subject,name,color,avatar,share_reads,share_reads_since,profile_authored)
    VALUES ('official','official','account','旧名称',0,'slate',0,NULL,1)`);
  store.run("INSERT INTO operator_accounts VALUES ('account','旧名称','official',1700000000000)");
  return {store,profiles:createBusinessProfiles(store)};
}

test('公開プロフィールは運営者の個人情報を含めず既存表示を初期値にする',t=>{
  const {profiles}=setup(t);
  assert.deepEqual({...profiles.get('account')},{
    id:'account',name:'旧名称',avatar:'slate',description:'',website:'',created:1700000000000,revision:0
  });
  assert.equal(profiles.get('missing'),null);
});

test('公開プロフィールを公式ユーザーと運営アカウントへ同時に反映する',t=>{
  const {store,profiles}=setup(t);
  const updated=profiles.update('account',{
    name:'新しい公式窓口',avatar:'rabbit',description:' 安心してご相談ください。 ',
    website:'https://example.com/official',revision:0
  },requireThat);
  assert.deepEqual({...updated},{
    id:'account',name:'新しい公式窓口',avatar:'rabbit',description:'安心してご相談ください。',
    website:'https://example.com/official',created:1700000000000,revision:1
  });
  assert.deepEqual({...store.get("SELECT name,avatar,profile_authored FROM users WHERE id='official'")},
    {name:'新しい公式窓口',avatar:'rabbit',profile_authored:1});
  assert.equal(store.get("SELECT name FROM operator_accounts WHERE id='account'").name,'新しい公式窓口');
});

test('不正URL・未登録アイコン・古いrevisionを拒否し既存値を保持する',t=>{
  const {profiles}=setup(t);
  const valid={name:'公式窓口',avatar:'rabbit',description:'',website:'https://example.com',revision:0};
  assert.throws(()=>profiles.update('account',{...valid,website:'http://example.com'},requireThat),
    error=>error.status===400);
  assert.throws(()=>profiles.update('account',{...valid,website:'https://user@example.com'},requireThat),
    error=>error.status===400);
  assert.throws(()=>profiles.update('account',{...valid,website:'https://example.com/\nredirect'},requireThat),
    error=>error.status===400);
  assert.throws(()=>profiles.update('account',{...valid,avatar:'custom-unsafe'},requireThat),
    error=>error.status===400);
  assert.equal(profiles.update('account',valid,requireThat).revision,1);
  assert.throws(()=>profiles.update('account',{...valid,name:'競合更新'},requireThat),
    error=>error.status===409);
  assert.equal(profiles.get('account').name,'公式窓口');
});
