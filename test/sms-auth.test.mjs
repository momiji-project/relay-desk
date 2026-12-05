import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../store.mjs';
import { ChatStore } from '../chat-store.mjs';
import { createSmsAuth } from '../sms-auth.mjs';

const accountSid = 'AC' + 'a'.repeat(32);
const serviceSid = 'VA' + 'b'.repeat(32);
const verificationSid = 'VE' + 'c'.repeat(32);
const authToken = 'twilio-test-auth-token-not-real';
const subjectKey = 'test-subject-key-'.padEnd(48, 'x');

class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireThat(value, status, message) {
  if (!value) throw new Problem(status, message);
}

function providerResponse(status, body = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    body: null,
    async json() { return body; }
  };
}

class RunlessStore extends ChatStore {
  constructor(database) {
    super();
    this.database = database;
    this.db = database.db;
  }
  get(sql, ...args) { return this.database.get(sql, ...args); }
  all(sql, ...args) { return this.database.all(sql, ...args); }
  run(sql, ...args) { this.database.run(sql, ...args); }
  transaction(fn) { return this.database.transaction(fn); }
}

function harness(fetchImpl, options = {}) {
  const database = new Store(':memory:', 'live');
  const store = options.runless ? new RunlessStore(database) : database;
  const sms = createSmsAuth({
    store,
    settings: {accountSid, authToken, serviceSid, subjectKey, fetchImpl},
    baseUrl: 'https://towanote.example',
    demo: options.demo || false,
    poll: false
  });
  const sessions = [];

  function context(path, body, cookieHeader = '', extra = {}) {
    const response = {cookies: [], status: null, value: null};
    const req = {
      headers: {cookie: cookieHeader},
      socket: {remoteAddress: extra.ip || '203.0.113.7'}
    };
    return {
      response,
      route: {
        path,
        method: extra.method || 'POST',
        req,
        res: response,
        input: async () => body,
        json: (res, status, value) => {
          res.status = status;
          res.value = value;
        },
        requireThat,
        cookie: (res, name, value, age) => res.cookies.push({name, value, age}),
        cookieValue: (request, name) => (request.headers.cookie || '').split(';')
          .map(part => part.trim()).find(part => part.startsWith(name + '='))
          ?.slice(name.length + 1) || '',
        throttle: () => {},
        session: (request, res, uid) => sessions.push(uid),
        store,
        checkWorkspaceCode: extra.checkWorkspaceCode || (() => {})
      }
    };
  }

  return {store, sms, sessions, context};
}

function cookieHeader(response) {
  const binding = response.cookies.find(item => item.name === '__Host-towanote_sms' && item.value);
  assert.ok(binding);
  return `${binding.name}=${binding.value}`;
}

function databaseText(store) {
  const tables = store.all(`SELECT name FROM sqlite_master
    WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`);
  return JSON.stringify(tables.map(({name}) => [name, store.all(`SELECT * FROM "${name}"`)]));
}

test('starts Japanese SMS verification and stores only keyed identifiers', async t => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({url, options, form: new URLSearchParams(options.body)});
    return providerResponse(201, {sid: verificationSid, status: 'pending', channel: 'sms'});
  };
  const app = harness(fetchImpl);
  t.after(() => app.store.db.close());
  let workspaceCode;
  const start = app.context('/api/auth/sms/start', {phone: '０９０-１２３４-５６７８', code: 'workspace'}, '', {
    checkWorkspaceCode(value) { workspaceCode = value; }
  });

  assert.equal(await app.sms.route(start.route), true);
  assert.equal(workspaceCode, 'workspace');
  assert.equal(start.response.status, 200);
  assert.deepEqual(start.response.value, {expiresIn: 600});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url,
    `https://verify.twilio.com/v2/Services/${serviceSid}/Verifications`);
  assert.equal(calls[0].form.get('To'), '+819012345678');
  assert.equal(calls[0].form.get('Channel'), 'sms');
  assert.match(calls[0].options.headers.Authorization, /^Basic /);

  const challenge = app.store.get('SELECT * FROM sms_auth_challenges');
  assert.equal(challenge.verification_sid, verificationSid);
  assert.match(challenge.subject, /^[a-f0-9]{64}$/);
  const persisted = databaseText(app.store);
  for (const secret of ['09012345678', '+819012345678', authToken, 'workspace']) {
    assert.equal(persisted.includes(secret), false);
  }
});

test('checks by VerificationSid, creates one sms account, and rejects replay', async t => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    const form = new URLSearchParams(options.body);
    calls.push({url, form});
    if (url.endsWith('/Verifications')) {
      return providerResponse(201, {sid: verificationSid, status: 'pending', channel: 'sms'});
    }
    return providerResponse(200, {sid: verificationSid, status: 'approved', channel: 'sms'});
  };
  const app = harness(fetchImpl);
  t.after(() => app.store.db.close());
  const start = app.context('/api/auth/sms/start', {phone: '080-1111-2222'});
  await app.sms.route(start.route);
  const header = cookieHeader(start.response);
  const verify = app.context('/api/auth/sms/verify', {code: '123456'}, header);

  assert.equal(await app.sms.route(verify.route), true);
  assert.equal(verify.response.status, 200);
  assert.deepEqual(verify.response.value, {ok: true});
  assert.equal(app.sessions.length, 1);
  const user = app.store.get("SELECT provider,subject FROM users WHERE provider='sms'");
  assert.equal(user.provider, 'sms');
  assert.match(user.subject, /^[a-f0-9]{64}$/);
  const check = calls[1];
  assert.equal(check.url,
    `https://verify.twilio.com/v2/Services/${serviceSid}/VerificationCheck`);
  assert.equal(check.form.get('VerificationSid'), verificationSid);
  assert.equal(check.form.get('Code'), '123456');
  assert.equal(check.form.has('To'), false);

  const replay = app.context('/api/auth/sms/verify', {code: '123456'}, header);
  await assert.rejects(() => app.sms.route(replay.route), error => error.status === 400);
  assert.equal(calls.length, 2);
  assert.equal(app.sessions.length, 1);
});

test('provider failure never persists a challenge or starts a session', async t => {
  const app = harness(async () => providerResponse(500));
  t.after(() => app.store.db.close());
  const start = app.context('/api/auth/sms/start', {phone: '070-9999-0000', code: 'entry'});

  await assert.rejects(() => app.sms.route(start.route), error => error.status === 503);
  assert.equal(app.store.get('SELECT count(*) AS count FROM sms_auth_challenges').count, 0);
  assert.equal(app.sessions.length, 0);
  const persisted = databaseText(app.store);
  assert.equal(persisted.includes('07099990000'), false);
  assert.equal(persisted.includes('+817099990000'), false);
  assert.equal(persisted.includes('entry'), false);
});

test('workspace code is checked before phone validation, rate limits, or provider calls', async t => {
  let calls = 0;
  const app = harness(async () => {
    calls += 1;
    return providerResponse(500);
  });
  t.after(() => app.store.db.close());
  const start = app.context('/api/auth/sms/start', {phone: 'not-a-phone', code: 'wrong'}, '', {
    checkWorkspaceCode() { throw new Problem(403, '参加コードを確認してください。'); }
  });

  await assert.rejects(() => app.sms.route(start.route), error => error.status === 403);
  assert.equal(calls, 0);
  assert.equal(app.store.get('SELECT count(*) AS count FROM sms_auth_limits').count, 0);
});

test('wrong codes do not create sessions and concurrent checks are locked', async t => {
  let releaseCheck;
  const waiting = new Promise(resolve => { releaseCheck = resolve; });
  let checkCalls = 0;
  const fetchImpl = async url => {
    if (url.endsWith('/Verifications')) {
      return providerResponse(201, {sid: verificationSid, status: 'pending', channel: 'sms'});
    }
    checkCalls += 1;
    await waiting;
    return providerResponse(200, {sid: verificationSid, status: 'pending', channel: 'sms'});
  };
  const app = harness(fetchImpl);
  t.after(() => app.store.db.close());
  const start = app.context('/api/auth/sms/start', {phone: '+817012345678'});
  await app.sms.route(start.route);
  const header = cookieHeader(start.response);
  const first = app.context('/api/auth/sms/verify', {code: '1234'}, header);
  const second = app.context('/api/auth/sms/verify', {code: '1234'}, header);
  const firstResult = app.sms.route(first.route);

  await assert.rejects(() => app.sms.route(second.route), error => error.status === 409);
  assert.equal(checkCalls, 1);
  releaseCheck();
  await assert.rejects(() => firstResult, error => error.status === 401);
  assert.equal(app.sessions.length, 0);
  assert.equal(app.store.get("SELECT count(*) AS count FROM users WHERE provider='sms'").count, 0);
});

test('persistent phone limits stop a fourth billable send', async t => {
  let sent = 0;
  const app = harness(async () => {
    sent += 1;
    const sid = 'VE' + sent.toString(16).padStart(32, '0');
    return providerResponse(201, {sid, status: 'pending', channel: 'sms'});
  });
  t.after(() => app.store.db.close());
  for (let index = 0; index < 3; index += 1) {
    const start = app.context('/api/auth/sms/start', {phone: '090-2222-3333'}, '', {
      ip: `203.0.113.${index + 10}`
    });
    await app.sms.route(start.route);
  }
  const blocked = app.context('/api/auth/sms/start', {phone: '090-2222-3333'}, '', {ip: '203.0.113.99'});
  await assert.rejects(() => app.sms.route(blocked.route), error => error.status === 429);
  assert.equal(sent, 3);
});

test('demo and incomplete configuration keep SMS unavailable', async t => {
  let calls = 0;
  const demo = harness(async () => { calls += 1; }, {demo: true});
  t.after(() => demo.store.db.close());
  assert.equal(demo.sms.available, false);
  const start = demo.context('/api/auth/sms/start', {phone: '090-1234-5678'});
  await assert.rejects(() => demo.sms.route(start.route), error => error.status === 503);
  assert.equal(calls, 0);

  const store = new Store(':memory:', 'live');
  t.after(() => store.db.close());
  const incomplete = createSmsAuth({
    store, baseUrl: 'https://towanote.example', settings: {accountSid}, demo: false
  });
  assert.equal(incomplete.available, false);
});

test('Cloudflare-compatible stores may return undefined from run()', async t => {
  const fetchImpl = async url => url.endsWith('/Verifications')
    ? providerResponse(201, {sid: verificationSid, status: 'pending', channel: 'sms'})
    : providerResponse(200, {sid: verificationSid, status: 'approved', channel: 'sms'});
  const app = harness(fetchImpl, {runless: true});
  t.after(() => app.store.db.close());
  const start = app.context('/api/auth/sms/start', {phone: '090-5555-6666'});
  await app.sms.route(start.route);
  const verify = app.context('/api/auth/sms/verify', {code: '123456'}, cookieHeader(start.response));

  await app.sms.route(verify.route);
  assert.equal(app.sessions.length, 1);
  assert.doesNotThrow(() => app.sms.sweep());
});

test('a reused pending VerificationSid moves the challenge to the latest browser only', async t => {
  let checks = 0;
  const fetchImpl = async url => {
    if (url.endsWith('/Verifications')) {
      return providerResponse(201, {sid: verificationSid, status: 'pending', channel: 'sms'});
    }
    checks += 1;
    return providerResponse(200, {sid: verificationSid, status: 'approved', channel: 'sms'});
  };
  const app = harness(fetchImpl);
  t.after(() => app.store.db.close());
  const first = app.context('/api/auth/sms/start', {phone: '090-7777-8888'}, '', {ip: '203.0.113.20'});
  await app.sms.route(first.route);
  const firstCookie = cookieHeader(first.response);
  const second = app.context('/api/auth/sms/start', {phone: '090-7777-8888'}, '', {ip: '203.0.113.21'});
  await app.sms.route(second.route);
  const secondCookie = cookieHeader(second.response);

  assert.equal(app.store.get('SELECT count(*) AS count FROM sms_auth_challenges').count, 1);
  const obsolete = app.context('/api/auth/sms/verify', {code: '123456'}, firstCookie);
  await assert.rejects(() => app.sms.route(obsolete.route), error => error.status === 400);
  assert.equal(checks, 0);
  const current = app.context('/api/auth/sms/verify', {code: '123456'}, secondCookie);
  await app.sms.route(current.route);
  assert.equal(checks, 1);
  assert.equal(app.sessions.length, 1);
});

test('a provider must not reactivate an already consumed VerificationSid', async t => {
  const fetchImpl = async url => url.endsWith('/Verifications')
    ? providerResponse(201, {sid: verificationSid, status: 'pending', channel: 'sms'})
    : providerResponse(200, {sid: verificationSid, status: 'approved', channel: 'sms'});
  const app = harness(fetchImpl);
  t.after(() => app.store.db.close());
  const first = app.context('/api/auth/sms/start', {phone: '090-4444-8888'}, '', {ip: '203.0.113.30'});
  await app.sms.route(first.route);
  await app.sms.route(app.context('/api/auth/sms/verify', {code: '123456'}, cookieHeader(first.response)).route);

  const replayedSid = app.context('/api/auth/sms/start', {phone: '090-4444-8888'}, '', {ip: '203.0.113.31'});
  await assert.rejects(() => app.sms.route(replayedSid.route), error => error.status === 409);
  assert.equal(app.sessions.length, 1);
  assert.ok(app.store.get('SELECT used FROM sms_auth_challenges WHERE verification_sid=?', verificationSid).used);
});

test('resending from the same browser cannot delete an in-flight verification', async t => {
  let releaseCheck;
  let markCheckStarted;
  const checkWait = new Promise(resolve => { releaseCheck = resolve; });
  const checkStarted = new Promise(resolve => { markCheckStarted = resolve; });
  const fetchImpl = async url => {
    if (url.endsWith('/Verifications')) {
      return providerResponse(201, {sid: verificationSid, status: 'pending', channel: 'sms'});
    }
    markCheckStarted();
    await checkWait;
    return providerResponse(200, {sid: verificationSid, status: 'approved', channel: 'sms'});
  };
  const app = harness(fetchImpl);
  t.after(() => app.store.db.close());
  const first = app.context('/api/auth/sms/start', {phone: '080-3333-9999'});
  await app.sms.route(first.route);
  const header = cookieHeader(first.response);
  const verification = app.sms.route(app.context('/api/auth/sms/verify', {code: '123456'}, header).route);
  await checkStarted;

  const resend = app.context('/api/auth/sms/start', {phone: '080-3333-9999'}, header);
  await assert.rejects(() => app.sms.route(resend.route), error => error.status === 409);
  assert.equal(app.store.get('SELECT count(*) AS count FROM sms_auth_challenges').count, 1);
  releaseCheck();
  await verification;
  assert.equal(app.sessions.length, 1);
});

test('local expiry is rechecked after provider approval before session mutation', async t => {
  let app;
  const fetchImpl = async url => {
    if (url.endsWith('/Verifications')) {
      return providerResponse(201, {sid: verificationSid, status: 'pending', channel: 'sms'});
    }
    app.store.run('UPDATE sms_auth_challenges SET expires=?', Date.now() - 1);
    return providerResponse(200, {sid: verificationSid, status: 'approved', channel: 'sms'});
  };
  app = harness(fetchImpl);
  t.after(() => app.store.db.close());
  const start = app.context('/api/auth/sms/start', {phone: '080-7777-9999'});
  await app.sms.route(start.route);
  const verify = app.context('/api/auth/sms/verify', {code: '123456'}, cookieHeader(start.response));

  await assert.rejects(() => app.sms.route(verify.route), error => error.status === 400);
  assert.equal(app.sessions.length, 0);
  assert.equal(app.store.get("SELECT count(*) AS count FROM users WHERE provider='sms'").count, 0);
});
