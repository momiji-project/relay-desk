import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { generateVAPIDKeys } from 'web-push';
import { Store } from '../store.mjs';
import { createCommunity } from '../community.mjs';
import { createNotifications, notificationSchema, NotificationError } from '../notifications.mjs';

const keys = generateVAPIDKeys();
const vapid = {subject: 'mailto:relay@example.test', publicKey: keys.publicKey, privateKey: keys.privateKey};

function setup(t, options = {}) {
  const store = new Store(':memory:', 'demo');
  store.seed();
  createCommunity(store);
  store.db.exec(notificationSchema);
  t.after(() => store.db.close());
  const deferred = [];
  const notifications = createNotifications({
    store,
    baseUrl: 'https://relay.example.test',
    vapid,
    defer(promise) { deferred.push(promise); },
    ...options
  });
  return {store, notifications, deferred};
}

function mentionPost(store,targets) {
  const {id} = store.get(`INSERT INTO messages(room,uid,body,at) VALUES ('general','aki','テスト',?) RETURNING id`,Date.now());
  for (const uid of targets) store.run('INSERT INTO community_mentions VALUES (?,?)',id,uid);
  return id;
}

test('端末通知は許可済みPushサービスのHTTPS endpointだけを最小限保存する', t => {
  const {store, notifications} = setup(t);
  for (const endpoint of [
    'http://fcm.googleapis.com/fcm/send/x',
    'https://fcm.googleapis.com:444/fcm/send/x',
    'https://example.com/push/x'
  ]) {
    assert.throws(() => notifications.subscribe('aki', {endpoint}), NotificationError);
  }
  notifications.subscribe('aki', {
    endpoint: 'https://fcm.googleapis.com/fcm/send/private-token',
    keys: {p256dh: 'must-not-be-stored', auth: 'must-not-be-stored'}
  });
  const subscription = store.get('SELECT * FROM push_subscriptions WHERE uid=?', 'aki');
  assert.equal(subscription.endpoint, 'https://fcm.googleapis.com/fcm/send/private-token');
  assert.equal(subscription.uid, 'aki');
  assert.equal(subscription.failure, 0);
  assert.equal(Object.hasOwn(subscription, 'p256dh'), false);
  assert.equal(Object.hasOwn(subscription, 'auth'), false);
});

test('VAPID鍵が未設定の環境では端末通知だけを無効にする', t => {
  const {store} = setup(t);
  const notifications = createNotifications({store, baseUrl: 'https://relay.example.test', vapid: {subject: 'https://relay.example.test'}});
  assert.equal(notifications.publicState('aki').push.available, false);
  assert.throws(() => notifications.subscribe('aki', {endpoint: 'https://fcm.googleapis.com/fcm/send/token'}), /準備中/);
});

test('端末と確認済みメールは別々に明示opt-inし、無効な状態では有効化しない', t => {
  const {store, notifications} = setup(t, {sendMail: async () => {}});
  assert.throws(() => notifications.preferences('nao', {mode: 'push'}), /端末の通知を先に/);
  assert.throws(() => notifications.preferences('nao', {mode: 'email'}), /確認済み/);
  notifications.subscribe('nao', {endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/token'});
  store.run(`INSERT INTO user_contacts(uid,email,verified_at,outage,updates,updated) VALUES (?,?,?,?,?,?)`,
    'nao', 'nao@example.test', Date.now(), 0, 0, Date.now());
  let state = notifications.preferences('nao', {mode: 'push'});
  assert.equal(state.push.enabled, true);
  assert.equal(state.email.enabled, false);
  state = notifications.preferences('nao', {mode: 'email'});
  assert.equal(state.push.enabled, false);
  assert.equal(state.email.enabled, true);
  notifications.unsubscribe('nao');
  assert.equal(notifications.publicState('nao').push.enabled, false);
  assert.equal(notifications.publicState('nao').email.enabled, true);
});

test('新着通知は参加者だけを対象にし、送信者・ミュート・未確認メールを除外して固定内容だけ送る', async t => {
  const pushes = [];
  const emails = [];
  const {store, notifications, deferred} = setup(t, {
    fetchImpl: async (url, options) => {
      pushes.push({url, options});
      return new Response(null, {status: 201});
    },
    sendMail: async message => { emails.push(message); }
  });
  notifications.subscribe('nao', {endpoint: 'https://fcm.googleapis.com/fcm/send/nao-token'});
  notifications.preferences('nao', {mode: 'push'});
  store.run(`INSERT INTO user_contacts(uid,email,verified_at,outage,updates,updated) VALUES (?,?,?,?,?,?)`,
    'mina', 'mina@example.test', Date.now(), 0, 0, Date.now());
  notifications.preferences('mina', {mode: 'email'});
  notifications.subscribe('ken', {endpoint: 'https://web.push.apple.com/Q/ken-token'});
  notifications.preferences('ken', {mode: 'push'});
  store.run("UPDATE members SET muted=1 WHERE room='general' AND uid='ken'");
  store.run(`INSERT INTO user_contacts(uid,email,verified_at,outage,updates,updated) VALUES (?,?,?,?,?,?)`,
    'yui', 'unverified@example.test', null, 0, 0, Date.now());
  store.run('INSERT INTO notification_preferences VALUES (?,?,?)', 'yui', 0, 1);

  const mid = mentionPost(store,['nao','mina','ken','yui']);
  const result = notifications.message({room: 'general', sender: 'aki',mid});
  assert.equal(result.queued, 2);
  await deferred.at(-1);
  assert.equal(pushes.length, 1);
  assert.equal(pushes[0].url, 'https://fcm.googleapis.com/fcm/send/nao-token');
  assert.equal(pushes[0].options.method, 'POST');
  assert.equal(pushes[0].options.body, null);
  assert.equal(pushes[0].options.redirect, 'error');
  assert.equal(pushes[0].options.headers.TTL, 300);
  assert.equal(emails.length, 1);
  assert.deepEqual(emails[0], {
    to: 'mina@example.test',
    subject: 'TowaNoteに新しいお知らせがあります',
    text: 'TowaNoteに新しいお知らせがあります。\nhttps://relay.example.test/'
  });
});

test('失効したPush endpointを取り消し、最後の端末を失ったopt-inも解除する', async t => {
  const {store, notifications, deferred} = setup(t, {
    fetchImpl: async () => new Response(null, {status: 410})
  });
  notifications.subscribe('nao', {endpoint: 'https://fcm.googleapis.com/fcm/send/stale-token'});
  notifications.preferences('nao', {mode: 'push'});
  notifications.message({room: 'general', sender: 'aki',mid:mentionPost(store,['nao'])});
  await deferred.at(-1);
  assert.equal(store.get('SELECT 1 FROM push_subscriptions WHERE uid=?', 'nao'), undefined);
  assert.equal(notifications.publicState('nao').push.enabled, false);
});

test('拡張routeは排他的な通知modeと端末の登録解除を公開する', t => {
  const {notifications} = setup(t);
  let response;
  const context = (path, method, data) => ({
    path, method, data, user: {id: 'nao'}, res: {},
    json(_res, status, value) { response = {status, value}; }
  });
  assert.equal(notifications.extension.route(context('/api/notifications', 'GET')), true);
  assert.equal(response.status, 200);
  assert.equal(response.value.mode, 'off');
  const endpoint = 'https://fcm.googleapis.com/fcm/send/route-token';
  notifications.extension.route(context('/api/notifications/push', 'POST', {endpoint}));
  assert.equal(response.status, 201);
  notifications.extension.route(context('/api/notifications', 'PATCH', {mode: 'push'}));
  assert.equal(response.value.mode, 'push');
  notifications.extension.route(context('/api/notifications/push/remove', 'POST', {endpoint}));
  assert.equal(response.value.mode, 'off');
});

test('PWA manifestは安定したroot scopeと実寸PNGアイコンを公開する', async () => {
  const root = new URL('../public/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('manifest.webmanifest', root), 'utf8'));
  assert.equal(manifest.id, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.name, 'TowaNote');
  for (const [expected, purpose] of [[192, 'any'], [512, 'any'], [512, 'maskable']]) {
    const icon = manifest.icons.find(item => item.sizes === `${expected}x${expected}` && item.purpose === purpose);
    assert.ok(icon);
    const png = await readFile(new URL(icon.src.slice(1), root));
    assert.equal(png.toString('ascii', 1, 4), 'PNG');
    assert.equal(png.readUInt32BE(16), expected);
    assert.equal(png.readUInt32BE(20), expected);
  }
});
