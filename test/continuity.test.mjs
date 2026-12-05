import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contactExport } from '../continuity.mjs';
import { Store } from '../store.mjs';

const origin='https://towanote.example';
const path='/api/ops/contact-export';
const key='test-only-recovery-key-for-contact-export';

function request(query='',credential=key) {
  return new Request(origin+path+query,{
    headers:credential?{Authorization:'Bearer '+credential}:{}
  });
}

function seedContact(store,subject,{email,verified=true,outage=false,updates=false,oldConsent=false}) {
  const {id}=store.user('google',subject);
  store.run(`INSERT INTO user_contacts(uid,email,verified_at,outage,outage_at,updates,updates_at,updated)
    VALUES (?,?,?,?,?,?,?,?)`,id,email,verified?1000:null,+outage,outage&&!oldConsent?2000:null,
    +updates,updates&&!oldConsent?3000:null,4000);
}

test('障害連絡の退避先は専用キーのないクライアントにデータを返さない',()=>{
  const noRead={all(){assert.fail('An unauthorized export accessed the contact table.');}};
  assert.equal(contactExport(new Request(origin+'/api/owner/session'),noRead,key),null);
  for (const credential of [null,'different-recovery-key-that-is-long-enough']) {
    const denied=contactExport(request('',credential),noRead,key);
    assert.equal(denied.status,404);
    assert.equal(denied.headers.get('cache-control'),'no-store');
  }
  assert.equal(contactExport(request(),noRead,undefined).status,404);
  assert.equal(contactExport(new Request(origin+path,{method:'POST',headers:{Authorization:'Bearer '+key}}),noRead,key).status,404);
});

test('確認済みで同意のある宛先だけを用途別に重複なく退避する',async t=>{
  const store=new Store(':memory:','live');
  t.after(()=>store.db.close());
  seedContact(store,'outage',{email:'Repeat@example.test',outage:true});
  seedContact(store,'updates',{email:'repeat@example.test',updates:true});
  seedContact(store,'legacy',{email:'older@example.test',outage:true,oldConsent:true});
  seedContact(store,'no-consent',{email:'declined@example.test'});
  seedContact(store,'unverified',{email:'unverified@example.test',verified:false,updates:true});
  const response=contactExport(request(),store,key);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.deepEqual(await response.json(),{items:[
    {email:'older@example.test',outage:1,updates:0,verified_at:1000,outage_at:null,updates_at:null,updated:4000},
    {email:'repeat@example.test',outage:1,updates:1,verified_at:1000,outage_at:2000,updates_at:3000,updated:4000}
  ],next:null});
  store.run('UPDATE user_contacts SET updates=0,updates_at=NULL WHERE email=?','repeat@example.test');
  const {items}=await contactExport(request(),store,key).json();
  assert.equal(items[1].outage,1);
  assert.equal(items[1].updates,0);
  assert.equal(items[1].updates_at,null);
});

test('退避のページ境界で宛先や同意が抜けず、再取得しても順序が安定する',async t=>{
  const store=new Store(':memory:','live');
  t.after(()=>store.db.close());
  const email=index=>'contact-'+String(index).padStart(3,'0')+'@example.test';
  for (let index=0;index<251;index++) {
    seedContact(store,'fixture-'+index,{email:email(index),updates:true});
  }
  const first=await contactExport(request(),store,key).json();
  assert.deepEqual(await contactExport(request(),store,key).json(),first);
  assert.equal(first.items.length,250);
  assert.equal(first.next,email(249));
  const second=await contactExport(request('?after='+encodeURIComponent(first.next)),store,key).json();
  assert.equal(second.next,null);
  assert.deepEqual([...first.items,...second.items].map(item=>item.email),Array.from({length:251},(_,index)=>email(index)));
});
