import { createHmac, randomBytes } from 'node:crypto';

const challengeLifetime = 10 * 60 * 1000;
const providerTimeout = 8_000;
const verificationSidPattern = /^VE[0-9a-fA-F]{32}$/;
const accountSidPattern = /^AC[0-9a-fA-F]{32}$/;
const serviceSidPattern = /^VA[0-9a-fA-F]{32}$/;
const bindingPattern = /^[A-Za-z0-9_-]{43}$/;
const codePattern = /^[A-Za-z0-9]{4,10}$/;

function prepare(store) {
  store.run(`CREATE TABLE IF NOT EXISTS sms_auth_challenges (
    binding_hash TEXT PRIMARY KEY,
    verification_sid TEXT NOT NULL UNIQUE,
    subject TEXT NOT NULL,
    expires INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    lock_until INTEGER NOT NULL DEFAULT 0,
    used INTEGER)`);
  store.run('CREATE INDEX IF NOT EXISTS sms_auth_challenge_expiry ON sms_auth_challenges(expires)');
  store.run(`CREATE TABLE IF NOT EXISTS sms_auth_limits (
    bucket TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    reset INTEGER NOT NULL)`);
  store.run('CREATE INDEX IF NOT EXISTS sms_auth_limit_expiry ON sms_auth_limits(reset)');
}

function configured(settings, demo) {
  return !demo && accountSidPattern.test(settings?.accountSid || '') &&
    serviceSidPattern.test(settings?.serviceSid || '') &&
    typeof settings?.authToken === 'string' && settings.authToken.length >= 16 &&
    typeof settings?.subjectKey === 'string' && settings.subjectKey.length >= 32 &&
    (settings.fetchImpl === undefined || typeof settings.fetchImpl === 'function');
}

function japaneseMobile(value, requireThat) {
  requireThat(typeof value === 'string', 400, '携帯電話番号を入力してください。');
  const compact = value.normalize('NFKC').replace(/[\s().-]/g, '');
  if (/^0(?:60|70|80|90)\d{8}$/.test(compact)) return '+81' + compact.slice(1);
  if (/^\+81(?:60|70|80|90)\d{8}$/.test(compact)) return compact;
  requireThat(false, 400, '日本の携帯電話番号を入力してください。');
}

function requestIp(req) {
  const address = req?.socket?.remoteAddress;
  return typeof address === 'string' && address.length <= 128 ? address : 'unknown';
}

export function createSmsAuth({store, settings = {}, baseUrl, demo = false, poll = false} = {}) {
  prepare(store);
  const available = configured(settings, demo);
  const local = new URL(baseUrl).protocol === 'http:';
  const cookieName = local ? 'towanote_sms' : '__Host-towanote_sms';
  const fetchImpl = settings.fetchImpl || globalThis.fetch;
  const endpoints = available ? Object.freeze({
    start: `https://verify.twilio.com/v2/Services/${settings.serviceSid}/Verifications`,
    check: `https://verify.twilio.com/v2/Services/${settings.serviceSid}/VerificationCheck`
  }) : Object.freeze({});
  const authorization = available
    ? 'Basic ' + Buffer.from(`${settings.accountSid}:${settings.authToken}`).toString('base64')
    : '';

  const keyed = (purpose, value) => createHmac('sha256', settings.subjectKey || 'disabled')
    .update(purpose).update('\0').update(value).digest('hex');

  function sweep(now = Date.now()) {
    store.run('DELETE FROM sms_auth_challenges WHERE expires<=?', now);
    store.run('DELETE FROM sms_auth_limits WHERE reset<=?', now);
    // The global billing bucket limits new active keys; this is a final storage bound.
    store.run(`DELETE FROM sms_auth_limits WHERE bucket IN (
      SELECT bucket FROM sms_auth_limits ORDER BY reset ASC LIMIT
      max(0,(SELECT count(*) FROM sms_auth_limits)-512))`);
  }

  function take(bucket, maximum, window, now, requireThat) {
    const row = store.get(`INSERT INTO sms_auth_limits(bucket,count,reset) VALUES (?,1,?)
      ON CONFLICT(bucket) DO UPDATE SET
        count=CASE WHEN reset<=? THEN 1 ELSE count+1 END,
        reset=CASE WHEN reset<=? THEN excluded.reset ELSE reset END
      RETURNING count,reset`, bucket, now + window, now, now);
    requireThat(row.count <= maximum, 429, 'SMSの送信回数が上限に達しました。時間をおいてお試しください。');
  }

  function reserveStart(subject, ipSubject, requireThat) {
    const now = Date.now();
    sweep(now);
    store.transaction(() => {
      take('total', 50, 60 * 60 * 1000, now, requireThat);
      take('ip:' + ipSubject, 8, 15 * 60 * 1000, now, requireThat);
      take('phone:' + subject, 3, 60 * 60 * 1000, now, requireThat);
    });
  }

  async function post(operation, parameters) {
    const providerUrl = endpoints[operation];
    if (!providerUrl) return {kind: 'unavailable'};
    let response;
    try {
      response = await fetchImpl(providerUrl, {
        method: 'POST',
        headers: {
          Authorization: authorization,
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json'
        },
        body: new URLSearchParams(parameters),
        redirect: 'manual',
        signal: AbortSignal.timeout(providerTimeout)
      });
    } catch {
      return {kind: 'unavailable'};
    }
    if (!response.ok) {
      response.body?.cancel?.().catch?.(() => {});
      return {kind: response.status === 404 ? 'expired' : 'unavailable', status: response.status};
    }
    try {
      return {kind: 'ok', body: await response.json()};
    } catch {
      return {kind: 'unavailable'};
    }
  }

  function release(bindingHash) {
    store.run('UPDATE sms_auth_challenges SET lock_until=0 WHERE binding_hash=? AND used IS NULL', bindingHash);
  }

  async function start(context) {
    const {req, res, input, json, requireThat, cookie, cookieValue, throttle, checkWorkspaceCode} = context;
    requireThat(available, 503, 'SMS認証は現在利用できません。');
    const data = await input(req);
    checkWorkspaceCode?.(data.code);
    const phone = japaneseMobile(data.phone, requireThat);
    const subject = keyed('account', phone);
    const ipSubject = keyed('ip', requestIp(req));
    throttle?.('sms:start:' + ipSubject, 5);
    reserveStart(subject, ipSubject, requireThat);

    const provider = await post('start', {To: phone, Channel: 'sms'});
    requireThat(provider.kind === 'ok', 503, '確認コードを送信できませんでした。時間をおいてお試しください。');
    requireThat(verificationSidPattern.test(provider.body?.sid || '') &&
      provider.body?.status === 'pending' && provider.body?.channel === 'sms',
    502, 'SMS認証サービスから正しい応答を受け取れませんでした。');

    const binding = randomBytes(32).toString('base64url');
    const bindingHash = keyed('browser', binding);
    const previous = cookieValue(req, cookieName);
    const previousHash = bindingPattern.test(previous) ? keyed('browser', previous) : '';
    const stored = store.transaction(() => {
      const result = store.get(`INSERT INTO sms_auth_challenges
        (binding_hash,verification_sid,subject,expires,attempts,lock_until,used)
        VALUES (?,?,?,?,0,0,NULL)
        ON CONFLICT(verification_sid) DO UPDATE SET
          binding_hash=excluded.binding_hash,subject=excluded.subject,expires=excluded.expires,
          attempts=0,lock_until=0,used=NULL
        WHERE sms_auth_challenges.used IS NULL
          AND sms_auth_challenges.lock_until<=?
          AND sms_auth_challenges.subject=excluded.subject
        RETURNING binding_hash`, bindingHash, provider.body.sid, subject,
      Date.now() + challengeLifetime, Date.now());
      if (result && previousHash && previousHash !== result.binding_hash) {
        store.run('DELETE FROM sms_auth_challenges WHERE binding_hash=?', previousHash);
      }
      return result;
    });
    requireThat(!!stored, 409, 'SMS認証の確認処理中です。少し待ってからお試しください。');
    cookie(res, cookieName, binding, challengeLifetime / 1000);
    return json(res, 200, {expiresIn: challengeLifetime / 1000});
  }

  async function verify(context) {
    const {req, res, input, json, requireThat, cookie, cookieValue, session} = context;
    requireThat(available, 503, 'SMS認証は現在利用できません。');
    const data = await input(req);
    requireThat(typeof data.code === 'string' && codePattern.test(data.code),
      400, '確認コードは4〜10文字で入力してください。');
    const binding = cookieValue(req, cookieName);
    requireThat(bindingPattern.test(binding), 400, 'SMS認証を最初からやり直してください。');
    const bindingHash = keyed('browser', binding);
    const now = Date.now();
    const challenge = store.get(`UPDATE sms_auth_challenges SET attempts=attempts+1,lock_until=?
      WHERE binding_hash=? AND used IS NULL AND expires>? AND attempts<5 AND lock_until<=?
      RETURNING verification_sid,subject,attempts`, now + 15_000, bindingHash, now, now);
    if (!challenge) {
      const existing = store.get(`SELECT expires,attempts,lock_until,used
        FROM sms_auth_challenges WHERE binding_hash=?`, bindingHash);
      requireThat(!(existing?.used || !existing || existing.expires <= now || existing.attempts >= 5),
        400, 'SMS認証の有効期限が切れました。最初からやり直してください。');
      requireThat(existing.lock_until <= now, 409, '確認処理中です。少し待ってからお試しください。');
      requireThat(false, 400, 'SMS認証を最初からやり直してください。');
    }

    const provider = await post('check', {
      VerificationSid: challenge.verification_sid,
      Code: data.code
    });
    if (provider.kind === 'unavailable') {
      release(bindingHash);
      requireThat(false, 503, '確認処理を完了できませんでした。時間をおいてお試しください。');
    }
    if (provider.kind === 'expired') {
      store.run('UPDATE sms_auth_challenges SET used=?,lock_until=0 WHERE binding_hash=?', Date.now(), bindingHash);
      requireThat(false, 400, 'SMS認証の有効期限が切れました。最初からやり直してください。');
    }
    if (!verificationSidPattern.test(provider.body?.sid || '') ||
      provider.body.sid !== challenge.verification_sid || typeof provider.body.status !== 'string') {
      release(bindingHash);
      requireThat(false, 502, 'SMS認証サービスから正しい応答を受け取れませんでした。');
    }
    if (provider.body.status !== 'approved') {
      const terminal = challenge.attempts >= 5 || ['canceled','max_attempts_reached','deleted','failed','expired']
        .includes(provider.body.status);
      store.run(`UPDATE sms_auth_challenges SET lock_until=0,used=? WHERE binding_hash=? AND used IS NULL`,
        terminal ? Date.now() : null, bindingHash);
      requireThat(false, terminal ? 400 : 401,
        terminal ? 'SMS認証を最初からやり直してください。' : '確認コードが一致しません。');
    }

    const consumedAt = Date.now();
    const consumed = store.get(`UPDATE sms_auth_challenges SET used=?,lock_until=0
      WHERE binding_hash=? AND used IS NULL AND expires>? RETURNING binding_hash`,
    consumedAt, bindingHash, consumedAt);
    if (!consumed) {
      store.run(`UPDATE sms_auth_challenges SET used=?,lock_until=0
        WHERE binding_hash=? AND used IS NULL AND expires<=?`, consumedAt, bindingHash, consumedAt);
      requireThat(false, 400, 'SMS認証の有効期限が切れました。最初からやり直してください。');
    }
    const account = store.user('sms', challenge.subject);
    session(req, res, account.id);
    cookie(res, cookieName, '', 0);
    return json(res, 200, {ok: true});
  }

  async function route(context) {
    if (context.method !== 'POST') return false;
    if (context.path === '/api/auth/sms/start') {
      await start(context);
      return true;
    }
    if (context.path === '/api/auth/sms/verify') {
      await verify(context);
      return true;
    }
    return false;
  }

  return Object.freeze({available, sweep, route});
}
