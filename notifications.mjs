import { generateRequestDetails } from 'web-push';

const maxEndpointLength = 2048;
const maxSubscriptions = 3;
const maxMentionRecipients = 8;
const maxFailures = 5;
const allowedPushHosts = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'web.push.apple.com'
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
  const windowsPush = host.endsWith('.notify.windows.com') && host !== '.notify.windows.com';
  requireThat(url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash &&
    (allowedPushHosts.has(host) || windowsPush), 400, 'この通知先には対応していません。');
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
  const base = new URL(baseUrl);
  requireThat(base.href === base.origin + '/', 500, 'Notification base URL must be an origin');
  const pushAvailable = enabledVapid(vapid);
  if (pushAvailable && typeof fetchImpl !== 'function') throw new Error('A fetch implementation is required for Web Push');
  if (pushAvailable) generateRequestDetails({endpoint: 'https://fcm.googleapis.com/fcm/send/config-check'}, null, {
    TTL: 300, vapidDetails: vapid
  });

  function publicState(uid) {
    requireThat(identity(uid), 400, '利用者を確認してください。');
    const selected = preference(store, uid);
    const contact = typeof sendMail === 'function' ? verifiedContact(store, uid) : null;
    const subscribed = !!store.get('SELECT 1 FROM push_subscriptions WHERE uid=? LIMIT 1', uid);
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

  function subscribe(uid, subscription) {
    requireThat(identity(uid), 400, '利用者を確認してください。');
    requireThat(pushAvailable, 503, '端末通知は準備中です。');
    requireThat(subscription && typeof subscription === 'object' && !Array.isArray(subscription),
      400, '通知先を確認してください。');
    const endpoint = endpointUrl(subscription.endpoint).href;
    const now = Date.now();
    store.transaction(() => {
      store.run(`INSERT INTO push_subscriptions(endpoint,uid,created,failure) VALUES (?,?,?,0)
        ON CONFLICT(endpoint) DO UPDATE SET uid=excluded.uid,created=excluded.created,failure=0`, endpoint, uid, now);
      const overflow = store.all(`SELECT endpoint FROM push_subscriptions WHERE uid=?
        ORDER BY created DESC,endpoint DESC LIMIT -1 OFFSET ?`, uid, maxSubscriptions);
      for (const old of overflow) store.run('DELETE FROM push_subscriptions WHERE endpoint=? AND uid=?', old.endpoint, uid);
    });
    return {ok: true};
  }

  function unsubscribe(uid, endpoint) {
    requireThat(identity(uid), 400, '利用者を確認してください。');
    if (endpoint === undefined || endpoint === null) {
      store.run('DELETE FROM push_subscriptions WHERE uid=?', uid);
    } else {
      const normalized = endpointUrl(endpoint).href;
      store.run('DELETE FROM push_subscriptions WHERE uid=? AND endpoint=?', uid, normalized);
    }
    if (!store.get('SELECT 1 FROM push_subscriptions WHERE uid=? LIMIT 1', uid)) {
      store.run('UPDATE notification_preferences SET push=0 WHERE uid=?', uid);
    }
    return {ok: true};
  }

  function preferences(uid, changes) {
    requireThat(identity(uid), 400, '利用者を確認してください。');
    const mode = typeof changes === 'string' ? changes : changes?.mode;
    requireThat(['off', 'push', 'email'].includes(mode), 400, '通知設定を確認してください。');
    if (mode === 'push') {
      requireThat(pushAvailable, 503, '端末通知は準備中です。');
      requireThat(store.get('SELECT 1 FROM push_subscriptions WHERE uid=? LIMIT 1', uid), 409, 'この端末の通知を先に許可してください。');
    }
    if (mode === 'email') {
      requireThat(typeof sendMail === 'function', 503, 'メール通知は準備中です。');
      requireThat(verifiedContact(store, uid), 409, '確認済みのメールアドレスを設定してください。');
    }
    store.run(`INSERT INTO notification_preferences(uid,push,email) VALUES (?,?,?)
      ON CONFLICT(uid) DO UPDATE SET push=excluded.push,email=excluded.email`, uid, +(mode === 'push'), +(mode === 'email'));
    return publicState(uid);
  }

  async function deliverPush(row) {
    let endpoint = row.endpoint;
    try {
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
        redirect: 'error',
        signal: AbortSignal.timeout(10_000)
      });
      if (response.ok) {
        store.run('UPDATE push_subscriptions SET failure=0 WHERE endpoint=? AND uid=?', endpoint, row.uid);
      } else if (response.status === 404 || response.status === 410) {
        store.run('DELETE FROM push_subscriptions WHERE endpoint=? AND uid=?', endpoint, row.uid);
      } else if (response.status === 400) {
        store.run('UPDATE push_subscriptions SET failure=failure+1 WHERE endpoint=? AND uid=?', endpoint, row.uid);
      }
      await response.body?.cancel().catch(() => {});
    } catch (error) {
      reportFailure('Push', error);
    }
    store.run('DELETE FROM push_subscriptions WHERE endpoint=? AND uid=? AND failure>=?', row.endpoint, row.uid, maxFailures);
    if (!store.get('SELECT 1 FROM push_subscriptions WHERE uid=? LIMIT 1', row.uid)) {
      store.run('UPDATE notification_preferences SET push=0 WHERE uid=?', row.uid);
    }
  }

  async function deliverEmail(row) {
    try {
      await sendMail({
        to: row.email,
        subject: 'TowaNoteに新しいお知らせがあります',
        text: `TowaNoteに新しいお知らせがあります。\n${base.origin}/`
      });
    } catch (error) {
      reportFailure('Email', error);
    }
  }

  function message({room, sender, mid}) {
    requireThat(identity(room) && identity(sender), 400, '通知対象を確認してください。');
    const recipients = store.all(`SELECT m.uid,p.push,p.email,c.email AS address
      FROM members m JOIN rooms r ON r.id=m.room JOIN notification_preferences p ON p.uid=m.uid
      LEFT JOIN user_contacts c ON c.uid=m.uid AND c.verified_at IS NOT NULL AND c.email<>''
      WHERE m.room=? AND m.uid<>? AND m.muted=0 AND (p.push=1 OR p.email=1)
      AND EXISTS(SELECT 1 FROM members author WHERE author.room=m.room AND author.uid=?)
      AND (r.kind='dm' OR EXISTS(SELECT 1 FROM community_mentions mention JOIN messages post ON post.id=mention.mid
        WHERE mention.mid=? AND mention.uid=m.uid AND post.room=m.room AND post.uid=? AND post.deleted IS NULL))
      ORDER BY m.uid LIMIT ?`, room, sender, sender, mid ?? null, sender, maxMentionRecipients);
    const jobs = [];
    for (const recipient of recipients) {
      if (pushAvailable && recipient.push) {
        const subscriptions = store.all(`SELECT uid,endpoint FROM push_subscriptions
          WHERE uid=? ORDER BY created DESC,endpoint DESC LIMIT ?`, recipient.uid, maxSubscriptions);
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
    route({path, method, user, data, res, json}) {
      if (path === '/api/notifications' && method === 'GET') {
        json(res, 200, publicState(user.id));
        return true;
      }
      if (path === '/api/notifications' && method === 'PATCH') {
        json(res, 200, preferences(user.id, data));
        return true;
      }
      if (path === '/api/notifications/push' && method === 'POST') {
        subscribe(user.id, data);
        json(res, 201, publicState(user.id));
        return true;
      }
      if (path === '/api/notifications/push/remove' && method === 'POST') {
        requireThat(typeof data?.endpoint === 'string', 400, '通知先を確認してください。');
        unsubscribe(user.id, data.endpoint);
        json(res, 200, publicState(user.id));
        return true;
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
