import { randomUUID } from 'node:crypto';
import { generateRequestDetails } from 'web-push';

const maxEndpointLength = 2048;
const maxSubscriptions = 3;
const maxMentionRecipients = 8;
const maxFailures = 5;
const allowedPushHosts = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com'
]);

export const notificationSchema = `
CREATE TABLE IF NOT EXISTS notification_preferences (
  uid TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  push INTEGER NOT NULL DEFAULT 0 CHECK (push IN (0,1)),
  email INTEGER NOT NULL DEFAULT 0 CHECK (email IN (0,1)),
  CHECK (push + email <= 1)
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created INTEGER NOT NULL,
  failure INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS push_subscriptions_by_user ON push_subscriptions(uid,created);
CREATE TABLE IF NOT EXISTS push_subscription_sessions (
  endpoint TEXT PRIMARY KEY REFERENCES push_subscriptions(endpoint) ON DELETE CASCADE,
  token_hash TEXT NOT NULL REFERENCES sessions(hash) ON DELETE CASCADE,
  registration TEXT
);
CREATE INDEX IF NOT EXISTS push_subscription_sessions_by_token ON push_subscription_sessions(token_hash);
`;

export class NotificationError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireThat(condition, status, message) {
  if (!condition) throw new NotificationError(status, message);
}

function identity(value) {
  return typeof value === 'string' && /^[\w-]{1,64}$/.test(value);
}

function enabledVapid(vapid) {
  if (!vapid) return false;
  const publicKey = typeof vapid.publicKey === 'string' && vapid.publicKey.length > 0;
  const privateKey = typeof vapid.privateKey === 'string' && vapid.privateKey.length > 0;
  if (!publicKey && !privateKey) return false;
  const subject = typeof vapid.subject === 'string' && vapid.subject.length > 0;
  if (!subject || !publicKey || !privateKey) {
    throw new Error('VAPID subject, public key, and private key must be configured together');
  }
  return true;
}

function endpointUrl(value) {
  requireThat(typeof value === 'string' && value.length > 0 && value.length <= maxEndpointLength,
    400, '通知先を確認してください。');
  let url;
  try { url = new URL(value); }
  catch { throw new NotificationError(400, '通知先を確認してください。'); }
  const host = url.hostname.toLowerCase();
  const applePush = /^[a-z\d-]+(?:\.[a-z\d-]+)*\.push\.apple\.com$/.test(host);
  const windowsPush = host.endsWith('.notify.windows.com') && host !== '.notify.windows.com';
  requireThat(url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash &&
    (allowedPushHosts.has(host) || applePush || windowsPush), 400, 'この通知先には対応していません。');
  return url;
}

function preference(store, uid) {
  return store.get('SELECT push,email FROM notification_preferences WHERE uid=?', uid) || {push: 0, email: 0};
}

function verifiedContact(store, uid) {
  return store.get(`SELECT email FROM user_contacts
    WHERE uid=? AND verified_at IS NOT NULL AND email<>''`, uid);
}

function reportFailure(kind, error) {
  console.warn(`${kind} notification delivery failed`, error?.name || 'Error');
}

export function createNotifications({
  store, baseUrl, vapid, sendMail, defer = promise => void promise.catch(error => reportFailure('Background', error)),
  fetchImpl = globalThis.fetch
}) {
  requireThat(store && typeof store.get === 'function' && typeof store.all === 'function' && typeof store.run === 'function',
    500, 'Notification store is not configured');
  const bindingColumns = store.all('PRAGMA table_info(push_subscription_sessions)');
  if (bindingColumns.length && !bindingColumns.some(column => column.name === 'registration')) {
    store.run('ALTER TABLE push_subscription_sessions ADD COLUMN registration TEXT');
  }
  const base = new URL(baseUrl);
  requireThat(base.href === base.origin + '/', 500, 'Notification base URL must be an origin');
  const pushAvailable = enabledVapid(vapid);
  if (pushAvailable && typeof fetchImpl !== 'function') throw new Error('A fetch implementation is required for Web Push');
  if (pushAvailable) generateRequestDetails({endpoint: 'https://fcm.googleapis.com/fcm/send/config-check'}, null, {
    TTL: 300, vapidDetails: vapid
  });

  function activeSubscriptions(uid,tokenHash) {
    return store.all(`SELECT p.uid,p.endpoint,b.token_hash,b.registration FROM push_subscriptions p
      JOIN push_subscription_sessions b ON b.endpoint=p.endpoint
      JOIN sessions s ON s.hash=b.token_hash AND s.uid=p.uid AND s.expires>?
      WHERE p.uid=? AND (? IS NULL OR b.token_hash=?) ORDER BY p.created DESC,p.endpoint DESC LIMIT ?`,
    Date.now(),uid,tokenHash ?? null,tokenHash ?? null,maxSubscriptions);
  }

  function publicState(uid,tokenHash) {
    requireThat(identity(uid), 400, '利用者を確認してください。');
    const selected = preference(store, uid);
    const contact = typeof sendMail === 'function' ? verifiedContact(store, uid) : null;
    const subscribed = activeSubscriptions(uid,tokenHash).length>0;
    return {
      mode: selected.push ? 'push' : selected.email ? 'email' : 'off',
      push: {
        available: pushAvailable,
        enabled: !!selected.push,
        subscribed,
        publicKey: pushAvailable ? vapid.publicKey : null
      },
      email: {
        available: typeof sendMail === 'function',
        verified: !!contact,
        enabled: !!selected.email
      }
    };
  }

  function subscribe(uid, subscription, tokenHash) {
    requireThat(identity(uid), 400, '利用者を確認してください。');
    requireThat(pushAvailable, 503, '端末通知は準備中です。');
    requireThat(subscription && typeof subscription === 'object' && !Array.isArray(subscription),
      400, '通知先を確認してください。');
    const endpoint = endpointUrl(subscription.endpoint).href;
    const now = Date.now();
    store.transaction(() => {
      requireThat(typeof tokenHash==='string' && store.get('SELECT 1 FROM sessions WHERE hash=? AND uid=? AND expires>?',
        tokenHash,uid,now),401,'この端末でもう一度ログインしてください。');
      const other=store.get(`SELECT p.uid FROM push_subscriptions p JOIN push_subscription_sessions b
        ON p.endpoint=b.endpoint JOIN sessions s ON s.hash=b.token_hash AND s.expires>?
        WHERE p.endpoint=? AND p.uid<>?`,now,endpoint,uid);
      requireThat(!other,409,'このブラウザでは別のアカウントが端末通知を使用しています。');
      store.run(`INSERT INTO push_subscriptions(endpoint,uid,created,failure) VALUES (?,?,?,0)
        ON CONFLICT(endpoint) DO UPDATE SET uid=excluded.uid,created=excluded.created,failure=0`, endpoint, uid, now);
      store.run(`INSERT INTO push_subscription_sessions(endpoint,token_hash,registration) VALUES (?,?,?)
        ON CONFLICT(endpoint) DO UPDATE SET token_hash=excluded.token_hash,registration=excluded.registration`,
      endpoint,tokenHash,randomUUID());
      const overflow = store.all(`SELECT endpoint FROM push_subscriptions WHERE uid=?
        ORDER BY created DESC,endpoint DESC LIMIT -1 OFFSET ?`, uid, maxSubscriptions);
      for (const old of overflow) store.run('DELETE FROM push_subscriptions WHERE endpoint=? AND uid=?', old.endpoint, uid);
    });
    return {ok: true};
  }

  function unsubscribe(uid, endpoint, tokenHash) {
    requireThat(identity(uid), 400, '利用者を確認してください。');
    if (endpoint === undefined || endpoint === null) {
      store.run('DELETE FROM push_subscriptions WHERE uid=?', uid);
    } else {
      const normalized = endpointUrl(endpoint).href;
      store.run(`DELETE FROM push_subscriptions WHERE uid=? AND endpoint=? AND EXISTS(
        SELECT 1 FROM push_subscription_sessions b WHERE b.endpoint=push_subscriptions.endpoint AND b.token_hash=?
      )`,uid,normalized,tokenHash ?? null);
    }
    if (!store.get('SELECT 1 FROM push_subscriptions WHERE uid=? LIMIT 1', uid)) {
      store.run('UPDATE notification_preferences SET push=0 WHERE uid=?', uid);
    }
    return {ok: true};
  }

  function preferences(uid, changes, tokenHash) {
    requireThat(identity(uid), 400, '利用者を確認してください。');
    const mode = typeof changes === 'string' ? changes : changes?.mode;
    requireThat(['off', 'push', 'email'].includes(mode), 400, '通知設定を確認してください。');
    if (mode === 'push') {
      requireThat(pushAvailable, 503, '端末通知は準備中です。');
      requireThat(activeSubscriptions(uid,tokenHash).length,409,'この端末の通知を先に許可してください。');
    }
    if (mode === 'email') {
      requireThat(typeof sendMail === 'function', 503, 'メール通知は準備中です。');
      requireThat(verifiedContact(store, uid), 409, '確認済みのメールアドレスを設定してください。');
    }
    store.run(`INSERT INTO notification_preferences(uid,push,email) VALUES (?,?,?)
      ON CONFLICT(uid) DO UPDATE SET push=excluded.push,email=excluded.email`, uid, +(mode === 'push'), +(mode === 'email'));
    return publicState(uid,tokenHash);
  }

  async function deliverPush(row) {
    let endpoint = row.endpoint;
    let accepted = false;
    try {
      if (!activeSubscriptions(row.uid,row.token_hash).some(item=>item.endpoint===endpoint &&
        item.registration===row.registration)) return false;
      endpoint = endpointUrl(row.endpoint).href;
      const details = generateRequestDetails({endpoint}, null, {
        TTL: 300,
        urgency: 'normal',
        topic: 'relay-message',
        vapidDetails: vapid
      });
      requireThat(details.method === 'POST' && endpointUrl(details.endpoint).href === endpoint,
        500, 'Invalid Web Push request');
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: details.headers,
        body: details.body,
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000)
      });
      accepted = response.ok;
      if (response.ok) {
        store.run(`UPDATE push_subscriptions SET failure=0 WHERE endpoint=? AND uid=? AND EXISTS(
          SELECT 1 FROM push_subscription_sessions b WHERE b.endpoint=push_subscriptions.endpoint
          AND b.token_hash=? AND b.registration IS ?
        )`,endpoint,row.uid,row.token_hash,row.registration);
      } else {
        console.warn('Push provider rejected request', response.status);
        if (response.status === 404 || response.status === 410) {
          store.run(`DELETE FROM push_subscriptions WHERE endpoint=? AND uid=? AND EXISTS(
            SELECT 1 FROM push_subscription_sessions b WHERE b.endpoint=push_subscriptions.endpoint
            AND b.token_hash=? AND b.registration IS ?
          )`,endpoint,row.uid,row.token_hash,row.registration);
        } else if (response.status === 400) {
          store.run(`UPDATE push_subscriptions SET failure=failure+1 WHERE endpoint=? AND uid=? AND EXISTS(
            SELECT 1 FROM push_subscription_sessions b WHERE b.endpoint=push_subscriptions.endpoint
            AND b.token_hash=? AND b.registration IS ?
          )`,endpoint,row.uid,row.token_hash,row.registration);
        }
      }
      await response.body?.cancel().catch(() => {});
    } catch (error) {
      reportFailure('Push', error);
    }
    store.run(`DELETE FROM push_subscriptions WHERE endpoint=? AND uid=? AND failure>=? AND EXISTS(
      SELECT 1 FROM push_subscription_sessions b WHERE b.endpoint=push_subscriptions.endpoint
      AND b.token_hash=? AND b.registration IS ?
    )`,row.endpoint,row.uid,maxFailures,row.token_hash,row.registration);
    if (!store.get('SELECT 1 FROM push_subscriptions WHERE uid=? LIMIT 1', row.uid)) {
      store.run('UPDATE notification_preferences SET push=0 WHERE uid=?', row.uid);
    }
    return accepted;
  }

  async function deliverEmail(row) {
    try {
      await sendMail({
        to: row.email,
        subject: 'TowaNoteに新しいお知らせがあります',
        text: `TowaNoteに新しいお知らせがあります。\n${base.origin}/`
      });
      return true;
    } catch (error) {
      reportFailure('Email', error);
      return false;
    }
  }

  async function testDelivery(uid,tokenHash,mode,throttle) {
    requireThat(identity(uid) && typeof tokenHash === 'string' && store.get(
      'SELECT 1 FROM sessions WHERE hash=? AND uid=? AND expires>?',tokenHash,uid,Date.now()),
    401,'サインインしてください。');
    requireThat(!store.get('SELECT 1 FROM site_owner_paused_users WHERE uid=?',uid),
      403,'このアカウントは一時停止中です。');
    requireThat(mode === 'push' || mode === 'email',400,'通知方法を確認してください。');
    const selected = preference(store,uid);
    requireThat((mode === 'push' && selected.push) || (mode === 'email' && selected.email),
      409,'現在選択中の通知方法でテストしてください。');
    requireThat(typeof throttle === 'function',500,'Notification throttle is not configured');
    throttle('notification-test:'+uid,2);
    let accepted;
    if (mode === 'push') {
      requireThat(pushAvailable,503,'端末通知は準備中です。');
      const subscription = activeSubscriptions(uid,tokenHash)[0];
      requireThat(subscription,409,'この端末の通知を先に許可してください。');
      accepted = await deliverPush(subscription);
    } else {
      requireThat(typeof sendMail === 'function',503,'メール通知は準備中です。');
      const contact = verifiedContact(store,uid);
      requireThat(contact,409,'確認済みのメールアドレスを設定してください。');
      accepted = await deliverEmail(contact);
    }
    requireThat(accepted,502,'通知サービスがテスト通知を受け付けませんでした。');
    return {ok:true};
  }

  function message({room, sender, mid}) {
    requireThat(identity(room) && identity(sender), 400, '通知対象を確認してください。');
    const recipients = store.all(`SELECT m.uid,p.push,p.email,c.email AS address
      FROM members m JOIN rooms r ON r.id=m.room JOIN notification_preferences p ON p.uid=m.uid
      LEFT JOIN user_contacts c ON c.uid=m.uid AND c.verified_at IS NOT NULL AND c.email<>''
      WHERE m.room=? AND m.uid<>? AND m.muted=0 AND (p.push=1 OR p.email=1)
      AND EXISTS(SELECT 1 FROM members author WHERE author.room=m.room AND author.uid=?)
      AND NOT EXISTS(SELECT 1 FROM site_owner_paused_users paused WHERE paused.uid=m.uid)
      AND (r.kind='dm' OR EXISTS(SELECT 1 FROM community_mentions mention JOIN messages post ON post.id=mention.mid
        WHERE mention.mid=? AND mention.uid=m.uid AND post.room=m.room AND post.uid=? AND post.deleted IS NULL))
      ORDER BY m.uid LIMIT ?`, room, sender, sender, mid ?? null, sender, maxMentionRecipients);
    const jobs = [];
    for (const recipient of recipients) {
      if (pushAvailable && recipient.push) {
        const subscriptions = activeSubscriptions(recipient.uid);
        for (const subscription of subscriptions) jobs.push(deliverPush(subscription));
      }
      if (typeof sendMail === 'function' && recipient.email && recipient.address) {
        jobs.push(deliverEmail({email: recipient.address}));
      }
    }
    const delivery = Promise.allSettled(jobs).then(() => ({deliveries: jobs.length}));
    defer(delivery);
    return {queued: jobs.length};
  }

  function sweep() {
    const cutoff = Date.now() - 180 * 24 * 60 * 60 * 1000;
    store.run('DELETE FROM push_subscriptions WHERE created<? OR failure>=?', cutoff, maxFailures);
    store.run(`UPDATE notification_preferences SET push=0
      WHERE push=1 AND NOT EXISTS(SELECT 1 FROM push_subscriptions s WHERE s.uid=notification_preferences.uid)`);
  }

  const extension = {
    route({path, method, user, tokenHash, data, res, json, throttle}) {
      if (path === '/api/notifications' && method === 'GET') {
        json(res, 200, publicState(user.id,tokenHash));
        return true;
      }
      if (path === '/api/notifications' && method === 'PATCH') {
        json(res, 200, preferences(user.id, data,tokenHash));
        return true;
      }
      if (path === '/api/notifications/push' && method === 'POST') {
        subscribe(user.id, data,tokenHash);
        json(res, 201, publicState(user.id,tokenHash));
        return true;
      }
      if (path === '/api/notifications/push/remove' && method === 'POST') {
        requireThat(typeof data?.endpoint === 'string', 400, '通知先を確認してください。');
        unsubscribe(user.id, data.endpoint,tokenHash);
        json(res, 200, publicState(user.id,tokenHash));
        return true;
      }
      if (path === '/api/notifications/test' && method === 'POST') {
        return testDelivery(user.id,tokenHash,data?.mode,throttle).then(value=>{
          json(res,200,value);
          return true;
        });
      }
      return false;
    },
    published({room, uid, mid}) {
      message({room, sender: uid, mid});
    },
    sweep
  };

  return {publicState, subscribe, unsubscribe, preferences, message, sweep, extension};
}
