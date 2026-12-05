import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../store.mjs';
import { createEmailCodeAuth } from '../email-code-auth.mjs';
import { makeCloudflareMailer, notificationSender } from '../delivery.mjs';
import { fixture } from './support.mjs';

const key = 'test-only-email-auth-key-000000000000000';
const codeIn = mail => mail.text.match(/\b\d{6}\b/)[0];
const invalidVersion = code => code === '000000' ? '111111' : '000000';

test('mail-code sign-in uses member sessions, retains identity on another device, and does not enroll notifications',async t => {
  let time = Date.now();
  t.mock.method(Date,'now',()=>time);
  const mail = [];
  const sendMail = makeCloudflareMailer({async send(payload){mail.push(payload);return {messageId:'simulated'};}});
  const app = await fixture({demo:false,emailSettings:{codeKey:key},workspaceCode:'join-test',sendMail});
  t.after(app.stop);
  const post = (suffix, data, origin = app.url) => fetch(app.url+'/api/auth/email/'+suffix,{
    method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(data)
  });
  const state = async cookie => (await (await fetch(app.url+'/api/session',{headers:cookie?{Cookie:cookie}:{}})).json());
  const current = await state();
  assert.equal(current.emailAvailable,true);
  assert.equal(current.emailCodeAvailable,true);
  assert.equal(current.emailPasswordAvailable,false);
  assert.equal((await post('start',{email:'member@towanote.invalid',code:'join-test'},'https://other.invalid')).status,403);
  assert.equal((await post('start',{email:'member@towanote.invalid',code:'wrong'})).status,403);
  assert.equal(mail.length,0);
  const start = async email => {
    const response = await post('start',{email,code:'join-test'});
    assert.equal(response.status,200);
    assert.equal(response.headers.get('set-cookie'),null);
    const {challenge} = await response.json();
    return {challenge,code:codeIn(mail.at(-1)),workspaceCode:'join-test'};
  };
  const first = await start('MEMBER@towanote.invalid');
  assert.deepEqual(mail[0].from,{email:notificationSender,name:'TowaNote'});
  assert.equal(mail[0].to,'member@towanote.invalid');
  assert(!Object.hasOwn(mail[0],'replyTo'));
  assert.equal((await post('start',{email:'member@towanote.invalid',code:'join-test'})).status,429);
  assert.equal((await post('confirm',{...first,workspaceCode:'wrong'})).status,403);
  assert.equal((await post('confirm',{...first,code:invalidVersion(first.code)})).status,400);
  const completed = await Promise.all([post('confirm',first),post('confirm',first)]);
  assert.deepEqual(completed.map(response=>response.status).sort(),[200,400]);
  const token = completed.find(response=>response.ok).headers.get('set-cookie').split(';',1)[0];
  const {me} = await state(token);
  assert.equal(me.provider,'email-code');
  assert.equal(me.needsProfile,true);
  const profile = await fetch(app.url+'/api/profile',{method:'PATCH',headers:{Origin:app.url,Cookie:token,
    'Content-Type':'application/json'},body:JSON.stringify({name:'メール利用者',avatar:'sun',shareReads:false})});
  assert.equal(profile.status,200);
  const contact = await (await fetch(app.url+'/api/contact',{headers:{Cookie:token}})).json();
  assert.deepEqual([contact.email,contact.verified,contact.outage,contact.updates],['',false,false,false]);
  assert.equal((await fetch(app.url+'/api/manage/accounts',{headers:{Cookie:token}})).status,401);
  assert.equal((await fetch(app.url+'/api/owner/users',{headers:{Cookie:token}})).status,401);
  time += 61_000;
  const second = await post('confirm',await start('member@towanote.invalid'));
  assert.equal(second.status,200);
  const secondToken = second.headers.get('set-cookie').split(';',1)[0];
  assert.notEqual(secondToken,token);
  const again = (await state(secondToken)).me;
  assert.equal(again.id,me.id);
  assert.equal(again.name,'メール利用者');
  assert.equal((await state(token)).me.id,me.id);
  const other = await post('confirm',await start('other@towanote.invalid'));
  const otherId = (await state(other.headers.get('set-cookie').split(';',1)[0])).me.id;
  assert.notEqual(otherId,me.id);
});

test('mail-code holds only digests, expires, and rejects a code after five failures',async t => {
  let time = Date.now();
  t.mock.method(Date,'now',()=>time);
  const storage = new Store(':memory:','live');
  t.after(()=>storage.db.close());
  const mail = [];
  let fail = false;
  const service = createEmailCodeAuth({store:storage,key,sendMail:async payload=>{
    if (fail) throw Error('temporary service outage');
    mail.push(payload);
  }});
  const request = async (path,data) => {
    const result = {};
    await service.route({path:'/api/auth/email/'+path,method:'POST',req:{socket:{remoteAddress:'192.0.2.5'}},res:result,
      input:async()=>data,json:(response,status,value)=>Object.assign(response,{status,value}),
      requireThat:(value,status,message)=>{if(!value) throw Object.assign(new Error(message),{status});},
      throttle:()=>{},checkWorkspaceCode:()=>{},session:()=>{throw Error('Unexpected session');}});
    return result.value;
  };
  const email = 'case@towanote.invalid';
  const {challenge} = await request('start',{email});
  const code = codeIn(mail[0]);
  const record = storage.get('SELECT * FROM email_login_challenges');
  assert.equal(storage.get('SELECT COUNT(*) AS count FROM users').count,0);
  assert(!JSON.stringify(record).includes(email));
  assert.notEqual(record.id,challenge);
  assert.notEqual(record.code_hash,code);
  for (let attempt=0; attempt<5; attempt++) await assert.rejects(request('confirm',{challenge,code:invalidVersion(code)}),{status:400});
  await assert.rejects(request('confirm',{challenge,code}),{status:400});
  time += 61_000;
  const next = await request('start',{email});
  time += 10*60_000;
  await assert.rejects(request('confirm',{challenge:next.challenge,code:codeIn(mail[1])}),{status:400});
  service.sweep();
  assert.equal(storage.get('SELECT COUNT(*) AS count FROM email_login_challenges').count,0);
  fail = true;
  await assert.rejects(request('start',{email}),{status:503});
  assert.equal(storage.get('SELECT COUNT(*) AS count FROM email_login_challenges').count,0);
});
