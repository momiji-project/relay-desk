import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { contactExport } from '../continuity.mjs';
import { Store } from '../store.mjs';

const origin='https://towanote.example';
const path='/api/ops/contact-export';
const key='test-only-recovery-key-for-contact-export';
const zeroRevision='00000000000000000000000000000000';

function request(query='?format=2',credential=key) {
  return new Request(origin+path+query,{
    headers:credential?{Authorization:'Bearer '+credential}:{}
  });
}

function memoryStore(t) {
  const store=new Store(':memory:','live');
  store.prepareIdentity();
  t.after(()=>store.db.close());
  return store;
}

function seedContact(store,subject,{email,verified=true,outage=false,updates=false,oldConsent=false}) {
  const {id}=store.user('google',subject);
  store.run(`INSERT INTO user_contacts(uid,email,verified_at,outage,outage_at,updates,updates_at,updated)
    VALUES (?,?,?,?,?,?,?,?)`,id,email,verified?1000:null,+outage,outage&&!oldConsent?2000:null,
    +updates,updates&&!oldConsent?3000:null,4000);
  return id;
}

function revision(store) {
  return store.get("SELECT value FROM metadata WHERE key='contact_export_revision'")?.value;
}

test('障害連絡の退避先は専用キーのないクライアントにデータを返さない',async()=>{
  const noRead={
    get(){assert.fail('An unauthorized export read metadata.');},
    all(){assert.fail('An unauthorized export accessed the contact table.');},
    transaction(){assert.fail('An unauthorized export opened a transaction.');}
  };
  assert.equal(contactExport(new Request(origin+'/api/owner/session'),noRead,key),null);
  for (const credential of [null,'different-recovery-key-that-is-long-enough']) {
    const denied=contactExport(request('?after=private@example.test',credential),noRead,key);
    assert.equal(denied.status,404);
    assert.equal(denied.headers.get('cache-control'),'no-store');
    assert.equal(await denied.text(),'');
  }
  assert.equal(contactExport(request('?format=2',key),noRead,undefined).status,404);
  assert.equal(contactExport(new Request(origin+path+'?format=2',{
    method:'POST',headers:{Authorization:'Bearer '+key}
  }),noRead,key).status,404);
});

test('形式2以外・重複・未知・旧カーソル・不正オフセットをデータ参照前に拒否する',async()=>{
  const noRead={
    get(){assert.fail('An invalid export read metadata.');},
    all(){assert.fail('An invalid export read contacts.');},
    transaction(){assert.fail('An invalid export opened a transaction.');}
  };
  const badQueries=[
    '',
    '?format=1',
    '?format=2&format=2',
    '?format=2&after=private@example.test',
    '?format=2&unknown=1',
    '?format=2&offset=250',
    '?format=2&revision='+zeroRevision,
    '?format=2&offset=0&revision='+zeroRevision,
    '?format=2&offset=251&revision='+zeroRevision,
    '?format=2&offset=250.0&revision='+zeroRevision,
    '?format=2&offset=0250&revision='+zeroRevision,
    '?format=2&offset=20000&revision='+zeroRevision,
    '?format=2&offset=250&revision='+'A'.repeat(32),
    '?format=2&check=0&revision='+zeroRevision,
    '?format=2&check=1&check=1&revision='+zeroRevision,
    '?format=2&check=1&offset=250&revision='+zeroRevision
  ];
  for (const query of badQueries) {
    const denied=contactExport(request(query),noRead,key);
    assert.equal(denied.status,400,query);
    assert.equal(denied.headers.get('cache-control'),'private, no-store');
    assert.equal(await denied.text(),'');
  }
});

test('確認済みで同意のある宛先だけを用途別に重複なく退避する',async t=>{
  const store=memoryStore(t);
  seedContact(store,'outage',{email:'Repeat@example.test',outage:true});
  seedContact(store,'updates',{email:'repeat@example.test',updates:true});
  seedContact(store,'legacy',{email:'older@example.test',outage:true,oldConsent:true});
  seedContact(store,'no-consent',{email:'declined@example.test'});
  seedContact(store,'unverified',{email:'unverified@example.test',verified:false,updates:true});
  const response=contactExport(request(),store,key);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  const body=await response.json();
  assert.match(body.revision,/^[0-9a-f]{32}$/);
  assert.deepEqual(body,{items:[
    {email:'older@example.test',outage:1,updates:0,verified_at:1000,outage_at:null,updates_at:null,updated:4000},
    {email:'repeat@example.test',outage:1,updates:1,verified_at:1000,outage_at:2000,updates_at:3000,updated:4000}
  ],revision:body.revision,next:null});
  store.run('UPDATE user_contacts SET updates=0,updates_at=NULL WHERE email=?','repeat@example.test');
  const updated=await contactExport(request(),store,key).json();
  assert.notEqual(updated.revision,body.revision);
  assert.equal(updated.items[1].outage,1);
  assert.equal(updated.items[1].updates,0);
  assert.equal(updated.items[1].updates_at,null);
});

test('250件を超える退避を数値オフセットで同一リビジョンのまま取得する',async t=>{
  const store=memoryStore(t);
  const email=index=>'contact-'+String(index).padStart(3,'0')+'@example.test';
  for (let index=0;index<251;index++) {
    seedContact(store,'fixture-'+index,{email:email(index),updates:true});
  }
  const first=await contactExport(request(),store,key).json();
  assert.deepEqual(await contactExport(request(),store,key).json(),first);
  assert.equal(first.items.length,250);
  assert.equal(first.next,250);
  const continuation='?format=2&offset='+first.next+'&revision='+first.revision;
  assert.equal(continuation.includes('@'),false);
  const second=await contactExport(request(continuation),store,key).json();
  assert.equal(second.revision,first.revision);
  assert.equal(second.next,null);
  assert.deepEqual([...first.items,...second.items].map(item=>item.email),
    Array.from({length:251},(_,index)=>email(index)));
});

test('ページ取得中の同意撤回は古いスナップショットを409で中止し宛先を漏らさない',async t=>{
  const store=memoryStore(t);
  for (let index=0;index<251;index++) {
    seedContact(store,'withdraw-'+index,{
      email:'withdraw-'+String(index).padStart(3,'0')+'@example.test',updates:true
    });
  }
  const first=await contactExport(request(),store,key).json();
  store.run(`UPDATE user_contacts SET updates=0,updates_at=NULL,updated=updated+1
    WHERE email='withdraw-000@example.test'`);
  const stale=contactExport(request('?format=2&offset=250&revision='+first.revision),store,key);
  assert.equal(stale.status,409);
  assert.equal(stale.headers.get('cache-control'),'private, no-store');
  const body=await stale.text();
  assert.equal(body,'');
  assert.equal(body.includes('withdraw-000@example.test'),false);
});

test('最終確認は宛先表を読まず変更前204・変更後409を返す',async t=>{
  const store=memoryStore(t);
  const id=seedContact(store,'check',{email:'check-private@example.test',outage:true});
  const first=await contactExport(request(),store,key).json();
  const originalAll=store.all.bind(store);
  let contactReads=0;
  store.all=(sql,...args)=>{
    if (/\buser_contacts\b/i.test(sql)) contactReads++;
    return originalAll(sql,...args);
  };
  const check='?format=2&check=1&revision='+first.revision;
  const unchanged=contactExport(request(check),store,key);
  assert.equal(unchanged.status,204);
  assert.equal(await unchanged.text(),'');
  assert.equal(contactReads,0);
  store.run('UPDATE user_contacts SET outage=0,outage_at=NULL,updated=updated+1 WHERE uid=?',id);
  const stale=contactExport(request(check),store,key);
  assert.equal(stale.status,409);
  assert.equal(await stale.text(),'');
  assert.equal(contactReads,0);
});

test('20,000件を超える最終ページは413だけを返し宛先を露出しない',async()=>{
  const store={
    transaction(fn){return fn();},
    get(){return {value:zeroRevision};},
    all(sql,limit,offset){
      assert.match(sql,/LIMIT \? OFFSET \?/);
      assert.equal(limit,251);
      assert.equal(offset,19_750);
      return Array.from({length:251},(_,index)=>({email:'private-'+index+'@example.test'}));
    }
  };
  const response=contactExport(request(
    '?format=2&offset=19750&revision='+zeroRevision
  ),store,key);
  assert.equal(response.status,413);
  const body=await response.text();
  assert.equal(body,'');
  assert.equal(body.includes('@example.test'),false);
});

test('リビジョンは対象変更だけで回転し、同一時刻・ロールバック・再起動でも整合する',t=>{
  const directory=mkdtempSync(join(tmpdir(),'towanote-continuity-'));
  const file=join(directory,'relay.sqlite');
  let store=new Store(file,'live');
  t.after(()=>{
    try { store.db.close(); } catch {}
    rmSync(directory,{recursive:true,force:true});
  });
  store.prepareIdentity();
  assert.equal(revision(store),zeroRevision);

  const unverified=seedContact(store,'excluded-unverified',{
    email:'unverified@example.test',verified:false,updates:true
  });
  const declined=seedContact(store,'excluded-declined',{email:'declined@example.test'});
  assert.equal(revision(store),zeroRevision);
  store.run("UPDATE user_contacts SET email='still-unverified@example.test' WHERE uid=?",unverified);
  store.run("UPDATE user_contacts SET email='still-declined@example.test' WHERE uid=?",declined);
  assert.equal(revision(store),zeroRevision);

  const eligible=seedContact(store,'eligible',{email:'eligible@example.test',updates:true});
  const inserted=revision(store);
  assert.match(inserted,/^[0-9a-f]{32}$/);
  assert.notEqual(inserted,zeroRevision);
  store.run('UPDATE user_contacts SET updated=updated WHERE uid=?',eligible);
  assert.equal(revision(store),inserted);

  store.run(`UPDATE user_contacts SET outage=1,outage_at=4000,updated=4000 WHERE uid=?`,eligible);
  const sameTimestampChange=revision(store);
  assert.notEqual(sameTimestampChange,inserted);
  assert.throws(()=>store.transaction(()=>{
    store.run("UPDATE user_contacts SET email='rolled-back@example.test' WHERE uid=?",eligible);
    throw new Error('rollback');
  }),/rollback/);
  assert.equal(revision(store),sameTimestampChange);
  assert.equal(store.get('SELECT email FROM user_contacts WHERE uid=?',eligible).email,'eligible@example.test');

  store.db.close();
  store=new Store(file,'live');
  store.prepareIdentity();
  assert.equal(revision(store),sameTimestampChange);
  store.run('DELETE FROM user_contacts WHERE uid=?',declined);
  assert.equal(revision(store),sameTimestampChange);
  store.run('DELETE FROM user_contacts WHERE uid=?',eligible);
  assert.notEqual(revision(store),sameTimestampChange);
});

test('旧ログイン由来の確認状態を無効化する処理も先に設置したトリガーへ反映する',t=>{
  const store=new Store(':memory:','live');
  t.after(()=>store.db.close());
  const id=seedContact(store,'legacy-provider',{
    email:'legacy-provider@example.test',outage:true
  });
  store.run(`INSERT INTO private_identities(uid,email,email_verified,updated)
    VALUES (?,?,1,4000)`,id,'legacy-provider@example.test');
  assert.equal(revision(store),undefined);
  store.prepareIdentity();
  assert.equal(store.get('SELECT verified_at FROM user_contacts WHERE uid=?',id).verified_at,null);
  assert.match(revision(store),/^[0-9a-f]{32}$/);
  assert.notEqual(revision(store),zeroRevision);
});
