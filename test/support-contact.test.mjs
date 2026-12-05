import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Store } from '../store.mjs';
import { createSupportContact } from '../support-contact.mjs';

function requireThat(value,status,message) {
  if (!value) throw Object.assign(new Error(message),{status});
}

function setup(t,options={}) {
  const store = new Store(':memory:',options.demo ? 'demo' : 'live');
  t.after(()=>store.db.close());
  const mail = [];
  const sendMail = options.sendMail || (async value=>mail.push(value));
  const service = createSupportContact({
    store,recipient:'private-owner@example.test',sendMail,demo:options.demo
  });
  async function request(data,{user={id:'secret-member-id',name:'非公開の名前',email:'member@example.test'},
    method='POST',path='/api/support/contact'}={}) {
    const response = {};
    const handled = await service.route({path,method,user,req:{socket:{remoteAddress:'192.0.2.100'}},res:response,
      input:async()=>data,json:(_res,status,value)=>Object.assign(response,{status,value}),requireThat});
    return {handled,...response};
  }
  return {store,mail,service,request};
}

test('support contact sends only anonymous submitted content and stores no plaintext',async t=>{
  const {store,mail,service,request}=setup(t);
  assert.equal(service.available,true);
  const id=randomUUID();
  const result=await request({category:'bug',body:'  画面が表示されません。\r\n確認をお願いします。  ',idempotencyKey:id});
  assert.deepEqual(result,{handled:true,status:200,value:{ok:true,simulated:false,duplicate:false}});
  assert.equal(mail.length,1);
  assert.deepEqual(Object.keys(mail[0]).sort(),['idempotencyKey','subject','text','to']);
  assert.equal(mail[0].to,'private-owner@example.test');
  assert.equal(mail[0].subject,'TowaNote お問い合わせ');
  assert.equal(mail[0].text,'bug\n\n画面が表示されません。\n確認をお願いします。');
  assert.match(mail[0].idempotencyKey,/^support-contact-[a-f0-9]{64}-[a-f0-9-]{36}$/);
  assert(mail[0].idempotencyKey.endsWith('-'+id));
  const serialized=JSON.stringify(mail[0]);
  for (const privateValue of ['secret-member-id','非公開の名前','member@example.test','192.0.2.100']) {
    assert.equal(serialized.includes(privateValue),false);
  }
  assert.equal(Object.hasOwn(mail[0],'from'),false);
  assert.equal(Object.hasOwn(mail[0],'replyTo'),false);
  const rows=store.all('SELECT * FROM support_contact_requests');
  assert.equal(rows.length,1);
  const persisted=JSON.stringify(rows);
  assert.equal(persisted.includes('画面が表示されません'),false);
  assert.equal(persisted.includes('secret-member-id'),false);
  assert.equal(rows[0].state,'sent');
});

test('support contact is idempotent, rejects changed replay, and retries a failed delivery',async t=>{
  let attempts=0;
  const delivered=[];
  const app=setup(t,{sendMail:async value=>{
    attempts++;
    if (attempts===1) throw Object.assign(new Error('temporary outage'),{confirmedNotSent:true});
    delivered.push(value);
  }});
  const data={category:'general',body:'同じお問い合わせです。',idempotencyKey:randomUUID()};
  await assert.rejects(()=>app.request(data),error=>error.status===503);
  const retried=await app.request(data);
  assert.equal(retried.value.duplicate,false);
  assert.equal(attempts,2);
  const duplicate=await app.request(data);
  assert.deepEqual(duplicate.value,{ok:true,simulated:false,duplicate:true});
  assert.equal(attempts,2);
  assert.equal(delivered.length,1);
  await assert.rejects(()=>app.request({...data,body:'変更された内容'}),error=>error.status===409);
  assert.equal(app.store.get("SELECT count AS n FROM support_contact_rates WHERE scope='workspace'").n,2);
});

test('unknown delivery results are held and actual retries consume the rate limit',async t=>{
  let deliveries=0;
  const unknown=setup(t,{sendMail:async()=>{deliveries++;throw new Error('connection interrupted');}});
  const data={category:'general',body:'送信結果の確認',idempotencyKey:randomUUID()};
  await assert.rejects(()=>unknown.request(data),error=>error.status===503);
  await assert.rejects(()=>unknown.request(data),error=>error.status===409);
  assert.equal(deliveries,1);

  const retry=setup(t,{sendMail:async()=>{throw Object.assign(new Error('not accepted'),{confirmedNotSent:true});}});
  for(let count=0;count<5;count++){
    await assert.rejects(()=>retry.request(data),error=>error.status===503);
  }
  await assert.rejects(()=>retry.request(data),error=>error.status===429);
});
test('support contact validates permissions, payload, controls, and availability',async t=>{
  const app=setup(t);
  const valid={category:'account',body:'確認してください。',idempotencyKey:randomUUID()};
  assert.equal((await app.request(valid,{path:'/api/other'})).handled,false);
  await assert.rejects(()=>app.request(valid,{method:'GET'}),error=>error.status===405);
  await assert.rejects(()=>app.request(valid,{user:null}),error=>error.status===401);
  await assert.rejects(()=>app.request({...valid,email:'leak@example.test'}),error=>error.status===400);
  await assert.rejects(()=>app.request({...valid,category:'unknown'}),error=>error.status===400);
  await assert.rejects(()=>app.request({...valid,body:'unsafe\u0001text'}),error=>error.status===400);
  await assert.rejects(()=>app.request({...valid,body:'あ'.repeat(2001)}),error=>error.status===400);
  await assert.rejects(()=>app.request({...valid,idempotencyKey:'not-a-uuid'}),error=>error.status===400);

  const store = new Store(':memory:','live');
  t.after(()=>store.db.close());
  const unavailable=createSupportContact({store,recipient:'',sendMail:undefined});
  assert.equal(unavailable.available,false);
  await assert.rejects(()=>unavailable.route({path:'/api/support/contact',method:'POST',user:{id:'member'},
    req:{},res:{},input:async()=>valid,json:()=>{},requireThat}),error=>error.status===503);
});

test('support contact persistently limits each member and the workspace',async t=>{
  let time=1_800_000_000_000;
  t.mock.method(Date,'now',()=>time);
  const app=setup(t);
  for (let index=0;index<5;index++) {
    const result=await app.request({category:'other',body:'member '+index,idempotencyKey:randomUUID()});
    assert.equal(result.status,200);
  }
  await assert.rejects(()=>app.request({category:'other',body:'blocked',idempotencyKey:randomUUID()}),
    error=>error.status===429);
  time+=60*60*1000;
  await app.request({category:'other',body:'after window',idempotencyKey:randomUUID()});

  const workspace=setup(t);
  for (let index=0;index<100;index++) {
    const result=await workspace.request({category:'general',body:'workspace '+index,idempotencyKey:randomUUID()},
      {user:{id:'member-'+index}});
    assert.equal(result.status,200);
  }
  await assert.rejects(()=>workspace.request({category:'general',body:'over workspace',idempotencyKey:randomUUID()},
    {user:{id:'member-over'}}),error=>error.status===429);
});

test('demo simulates completion without mail delivery',async t=>{
  let sends=0;
  const {service,request}=setup(t,{demo:true,sendMail:async()=>{sends++;}});
  assert.equal(service.available,true);
  const first=await request({category:'safety',body:'デモのお問い合わせ',idempotencyKey:randomUUID()});
  assert.deepEqual(first.value,{ok:true,simulated:true,duplicate:false});
  assert.equal(sends,0);
});
