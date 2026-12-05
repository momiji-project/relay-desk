import { createHash, timingSafeEqual } from 'node:crypto';

const identityToolkit = 'https://identitytoolkit.googleapis.com/v1';
const providerTimeout = 8_000;
const maximumPilotLifetime = 7 * 24 * 60 * 60 * 1000;
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const digestPattern = /^[a-f0-9]{64}$/;
const invalidCredential = 'メールアドレスまたはパスワードを確認してください。';

function firebaseConfigured(settings, demo) {
  return !demo && typeof settings?.apiKey === 'string' && settings.apiKey.length >= 20 &&
    (settings.fetchImpl === undefined || typeof settings.fetchImpl === 'function');
}

function canonicalEmail(value) {
  return value.trim().toLowerCase();
}

function exampleAddress(email) {
  const domain = email.slice(email.lastIndexOf('@') + 1);
  return domain === 'example.com' || domain.endsWith('.example');
}

function parsePilot(value, demo) {
  if (demo || typeof value !== 'string' || !value) return null;
  try {
    const parsed = JSON.parse(value);
    const email = typeof parsed?.email === 'string' ? canonicalEmail(parsed.email) : '';
    if (!emailPattern.test(email) || !exampleAddress(email) || !digestPattern.test(parsed?.passwordDigest || '') ||
        !Number.isSafeInteger(parsed?.expiresAt) || parsed.expiresAt <= 0 ||
        parsed.expiresAt > Date.now() + maximumPilotLifetime) return null;
    return Object.freeze({
      email, passwordDigest:parsed.passwordDigest,
      expiresAt:parsed.expiresAt,
      subject:createHash('sha256').update(email).digest('hex')
    });
  } catch {
    return null;
  }
}

function discard(response) {
  response?.body?.cancel?.().catch?.(() => {});
}

export function createEmailAuth({settings = {}, demo = false} = {}) {
  const firebaseAvailable = firebaseConfigured(settings, demo);
  const pilot = parsePilot(settings.pilot, demo);
  const fetchImpl = settings.fetchImpl || globalThis.fetch;
  const endpoint = operation => `${identityToolkit}/accounts:${operation}?key=${encodeURIComponent(settings.apiKey)}`;

  async function post(operation, body) {
    let response;
    try {
      response = await fetchImpl(endpoint(operation), {
        method: 'POST',
        headers: {'Content-Type':'application/json', Accept:'application/json'},
        body: JSON.stringify(body),
        redirect: 'manual',
        signal: AbortSignal.timeout(providerTimeout)
      });
    } catch {
      return {kind:'unavailable'};
    }
    if (!response.ok) {
      discard(response);
      if (operation === 'signInWithPassword' && (response.status === 400 || response.status === 401)) {
        return {kind:'rejected'};
      }
      return {kind:'unavailable'};
    }
    try {
      return {kind:'ok', body:await response.json()};
    } catch {
      return {kind:'invalid'};
    }
  }

  async function login(context) {
    const {req, res, input, json, requireThat, throttle, session, store, checkWorkspaceCode} = context;
    requireThat(!demo, 503, 'メールログインは現在利用できません。');
    throttle?.('email-login:' + (req?.socket?.remoteAddress || 'unknown'), 10);
    const data = await input(req);
    checkWorkspaceCode?.(data.code);
    requireThat(typeof data.email === 'string' && data.email.length <= 254 && emailPattern.test(data.email.trim()),
      400, 'メールアドレスを確認してください。');
    requireThat(typeof data.password === 'string' && data.password.length >= 6 && data.password.length <= 1024,
      400, 'パスワードを確認してください。');
    const email = canonicalEmail(data.email);
    if (exampleAddress(email)) {
      const passwordBytes = Buffer.byteLength(data.password,'utf8');
      const supplied = createHash('sha256').update(email).update('\0').update(data.password).digest();
      const expected = pilot ? Buffer.from(pilot.passwordDigest,'hex') : Buffer.alloc(32);
      requireThat(pilot?.email === email && passwordBytes >= 32 && passwordBytes <= 1024 &&
        pilot.expiresAt > Date.now() && timingSafeEqual(supplied,expected), 401, invalidCredential);
      const user = store.user('pilot-email',pilot.subject);
      requireThat(pilot.expiresAt > Date.now(), 401, invalidCredential);
      session(req,res,user.id,pilot.expiresAt);
      return json(res,200,{ok:true});
    }
    requireThat(firebaseAvailable, 503, 'メールログインは現在利用できません。');
    const signedIn = await post('signInWithPassword', {
      email, password:data.password, returnSecureToken:true
    });
    requireThat(signedIn.kind !== 'unavailable', 503,
      'メールログインを完了できませんでした。時間をおいてお試しください。');
    requireThat(signedIn.kind === 'ok' && typeof signedIn.body?.idToken === 'string' &&
      signedIn.body.idToken.length > 20 && typeof signedIn.body?.localId === 'string' &&
      signedIn.body.localId.length > 0 && signedIn.body.localId.length <= 128,
    401, invalidCredential);

    const lookup = await post('lookup', {idToken:signedIn.body.idToken});
    requireThat(lookup.kind !== 'unavailable', 503,
      'メールログインを完了できませんでした。時間をおいてお試しください。');
    const account = Array.isArray(lookup.body?.users) && lookup.body.users.length === 1
      ? lookup.body.users[0] : null;
    requireThat(lookup.kind === 'ok' && account?.localId === signedIn.body.localId &&
      account.emailVerified === true, 401, invalidCredential);

    const user = store.user('firebase-email', account.localId);
    session(req, res, user.id);
    return json(res, 200, {ok:true});
  }

  return {
    get available() { return firebaseAvailable || !!(pilot && pilot.expiresAt > Date.now()); },
    async route(context) {
      if (context.path !== '/api/auth/email/login') return false;
      context.requireThat(context.method === 'POST', 405, 'この操作には対応していません。');
      await login(context);
      return true;
    }
  };
}
