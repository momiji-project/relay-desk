import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Store } from '../store.mjs';
import { createEmailAuth } from '../email-auth.mjs';
import { fixture } from './support.mjs';

const apiKey = 'test-firebase-api-key-value';

class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function requireThat(value, status, message) {
  if (!value) throw new Problem(status, message);
}
function providerResponse(status, body = {}) {
  return {ok:status >= 200 && status < 300,status,body:null,async json() { return body; }};
}
function harness(fetchImpl, options = {}) {
  const store = new Store(':memory:','live');
  const auth = createEmailAuth({settings:{
    apiKey:options.firebase === false ? undefined : apiKey,fetchImpl,pilot:options.pilot
  },demo:options.demo});
  const sessions = [];
  const response = {};
  const route = (body, extra = {}) => ({
    path:'/api/auth/email/login', method:extra.method || 'POST',
    req:{socket:{remoteAddress:'203.0.113.20'}}, res:response,
    input:async () => body, json:(res,status,value) => Object.assign(res,{status,value}), requireThat,
    throttle:extra.throttle || (() => {}), session:(req,res,uid) => sessions.push(uid), store,
    checkWorkspaceCode:extra.checkWorkspaceCode || (() => {})
  });
  return {store,auth,sessions,response,route};
}

function pilotBinding(email,password,expiresAt) {
  const canonical = email.trim().toLowerCase();
  return JSON.stringify({
    email:canonical,
    passwordDigest:createHash('sha256').update(canonical).update('\0').update(password).digest('hex'),
    expiresAt
  });
}

test('verified Firebase account creates a distinct email session without storing provider secrets', async t => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({url,body});
    if (url.includes('signInWithPassword')) {
      return providerResponse(200,{idToken:'fresh-provider-token-long-enough',localId:'firebase-user-1'});
    }
    return providerResponse(200,{users:[{localId:'firebase-user-1',emailVerified:true}]});
  };
  const app = harness(fetchImpl);
  t.after(() => app.store.db.close());
  let code;
  const handled = await app.auth.route(app.route({
    email:'reader@example.test',password:'synthetic-password',code:'invite-code'
  },{checkWorkspaceCode:value => { code = value; }}));
  assert.equal(handled,true);
  assert.equal(code,'invite-code');
  assert.equal(app.response.status,200);
  assert.equal(app.sessions.length,1);
  const stored = app.store.get('SELECT provider,subject FROM users WHERE id=?',app.sessions[0]);
  assert.equal(stored.provider,'firebase-email');
  assert.equal(stored.subject,'firebase-user-1');
  assert.match(calls[0].url,/accounts:signInWithPassword\?key=/);
  assert.deepEqual(calls[0].body,{email:'reader@example.test',password:'synthetic-password',returnSecureToken:true});
  assert.deepEqual(calls[1].body,{idToken:'fresh-provider-token-long-enough'});
  const persisted = JSON.stringify(app.store.all('SELECT * FROM users'));
  assert.equal(persisted.includes('synthetic-password'),false);
  assert.equal(persisted.includes('fresh-provider-token'),false);
  assert.equal(persisted.includes('reader@example.test'),false);
});

test('wrong password, unverified account, and mismatched lookup never create a session', async t => {
  const cases = [
    async () => providerResponse(400),
    async url => url.includes('signInWithPassword')
      ? providerResponse(200,{idToken:'fresh-provider-token-long-enough',localId:'user-1'})
      : providerResponse(200,{users:[{localId:'user-1',emailVerified:false}]}),
    async url => url.includes('signInWithPassword')
      ? providerResponse(200,{idToken:'fresh-provider-token-long-enough',localId:'user-1'})
      : providerResponse(200,{users:[{localId:'user-2',emailVerified:true}]})
  ];
  for (const fetchImpl of cases) {
    const app = harness(fetchImpl);
    t.after(() => app.store.db.close());
    await assert.rejects(() => app.auth.route(app.route({email:'reader@example.test',password:'wrong-pass'})),
      error => error.status === 401 && error.message === 'メールアドレスまたはパスワードを確認してください。');
    assert.equal(app.sessions.length,0);
    assert.equal(app.store.get("SELECT count(*) AS count FROM users WHERE provider='firebase-email'").count,0);
  }
});

test('workspace code runs before credentials and demo mode keeps email login disabled', async t => {
  let providerCalls = 0;
  const fetchImpl = async () => { providerCalls++; return providerResponse(500); };
  const app = harness(fetchImpl);
  t.after(() => app.store.db.close());
  await assert.rejects(() => app.auth.route(app.route({email:'bad',password:'bad'}, {
    checkWorkspaceCode() { throw new Problem(403,'参加コードを確認してください。'); }
  })), error => error.status === 403);
  assert.equal(providerCalls,0);

  const demo = harness(fetchImpl,{demo:true});
  t.after(() => demo.store.db.close());
  assert.equal(demo.auth.available,false);
  await assert.rejects(() => demo.auth.route(demo.route({email:'reader@example.test',password:'password'})),
    error => error.status === 503);
  assert.equal(providerCalls,0);
});

test('API exposes availability and issues the normal TowaNote session after email login', async t => {
  const fetchImpl = async url => url.includes('signInWithPassword')
    ? providerResponse(200,{idToken:'fresh-provider-token-long-enough',localId:'api-user'})
    : providerResponse(200,{users:[{localId:'api-user',emailVerified:true}]});
  const {url,stop} = await fixture({demo:false,emailSettings:{apiKey,fetchImpl}});
  t.after(stop);
  const first = await fetch(url+'/api/session');
  assert.equal((await first.json()).emailAvailable,true);
  const login = await fetch(url+'/api/auth/email/login',{
    method:'POST',headers:{Origin:url,'Content-Type':'application/json'},
    body:JSON.stringify({email:'reader@example.test',password:'synthetic-password'})
  });
  assert.equal(login.status,200);
  const sessionCookie = login.headers.getSetCookie().find(value => value.startsWith('relay_sid='));
  assert.ok(sessionCookie);
  const session = await fetch(url+'/api/session',{headers:{Cookie:sessionCookie.split(';',1)[0]}});
  const {me} = await session.json();
  assert.equal(me.provider,'firebase-email');
  assert.equal(me.needsProfile,true);
});

test('wrong workspace codes count toward the public login rate limit before Firebase calls', async t => {
  let providerCalls = 0;
  const fetchImpl = async () => { providerCalls++; return providerResponse(500); };
  const {url,stop} = await fixture({
    demo:false,workspaceCode:'correct-invite',emailSettings:{apiKey,fetchImpl}
  });
  t.after(stop);
  const attempt = () => fetch(url+'/api/auth/email/login',{
    method:'POST',headers:{Origin:url,'Content-Type':'application/json'},
    body:JSON.stringify({email:'reader@example.test',password:'synthetic-password',code:'wrong-invite'})
  });
  for (let index=0;index<10;index++) assert.equal((await attempt()).status,403);
  assert.equal((await attempt()).status,429);
  assert.equal(providerCalls,0);
});

test('short-lived pilot identity stays separate, never reaches Firebase, and loses its live session at expiry', async t => {
  const email = 'towanote-pilot@example.com';
  const password = 'pilot-password-'.padEnd(40,'x');
  const expiresAt = Date.now() + 1600;
  let providerCalls = 0;
  const fetchImpl = async () => { providerCalls++; return providerResponse(500); };
  const {url,stop} = await fixture({
    demo:false,emailSettings:{pilot:pilotBinding(email,password,expiresAt),fetchImpl}
  });
  t.after(stop);
  assert.equal((await (await fetch(url+'/api/session')).json()).emailAvailable,true);
  const login = await fetch(url+'/api/auth/email/login',{
    method:'POST',headers:{Origin:url,'Content-Type':'application/json'},
    body:JSON.stringify({email:email.toUpperCase(),password})
  });
  assert.equal(login.status,200);
  const sessionCookie = login.headers.getSetCookie().find(value => value.startsWith('relay_sid='));
  assert.ok(sessionCookie);
  const headers = {Cookie:sessionCookie.split(';',1)[0]};
  const active = await (await fetch(url+'/api/session',{headers})).json();
  assert.equal(active.me.provider,'pilot-email');
  assert.equal(active.me.needsProfile,true);
  assert.equal((await fetch(url+'/api/manage/accounts',{headers})).status,401);
  assert.equal(providerCalls,0);
  await new Promise(resolve => setTimeout(resolve,1700));
  const expired = await (await fetch(url+'/api/session',{headers})).json();
  assert.equal(expired.me,null);
  assert.equal(expired.emailAvailable,false);
});

test('expired pilot credentials fail generically and pilot login is disabled in demo mode', async t => {
  const email = 'pilot@acceptance.example';
  const password = 'expired-password-'.padEnd(40,'x');
  const pilot = pilotBinding(email,password,Date.now()-1);
  let providerCalls = 0;
  const fetchImpl = async () => { providerCalls++; return providerResponse(500); };
  const live = await fixture({demo:false,emailSettings:{apiKey,fetchImpl,pilot}});
  t.after(live.stop);
  assert.equal((await (await fetch(live.url+'/api/session')).json()).emailAvailable,true);
  const expired = await fetch(live.url+'/api/auth/email/login',{
    method:'POST',headers:{Origin:live.url,'Content-Type':'application/json'},
    body:JSON.stringify({email,password})
  });
  assert.equal(expired.status,401);
  assert.equal((await expired.json()).error,'メールアドレスまたはパスワードを確認してください。');
  assert.equal(providerCalls,0);

  const demo = await fixture({demo:true,emailSettings:{apiKey,fetchImpl,pilot}});
  t.after(demo.stop);
  assert.equal((await (await fetch(demo.url+'/api/session')).json()).emailAvailable,false);
  const rejected = await fetch(demo.url+'/api/auth/email/login',{
    method:'POST',headers:{Origin:demo.url,'Content-Type':'application/json'},
    body:JSON.stringify({email,password})
  });
  assert.equal(rejected.status,503);
  assert.equal(providerCalls,0);
});

test('pilot binding longer than seven days is disabled', async t => {
  const email = 'pilot@example.com';
  const password = 'overlong-password-'.padEnd(40,'x');
  const pilot = pilotBinding(email,password,Date.now()+8*24*60*60*1000);
  const app = harness(async () => providerResponse(500),{firebase:false,pilot});
  t.after(() => app.store.db.close());
  assert.equal(app.auth.available,false);
  await assert.rejects(() => app.auth.route(app.route({email,password})),
    error => error.status === 401 && error.message === 'メールアドレスまたはパスワードを確認してください。');
  assert.equal(app.sessions.length,0);
});
