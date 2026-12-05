import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { generateVAPIDKeys } from 'web-push';
import { Store } from '../store.mjs';
import { createCommunity } from '../community.mjs';
import { createNotifications, notificationSchema, NotificationError } from '../notifications.mjs';
import { createSiteOwner } from '../site-owner.mjs';

const keys = generateVAPIDKeys();
const vapid = {subject: 'mailto:relay@example.test', publicKey: keys.publicKey, privateKey: keys.privateKey};

function setup(t, options = {}) {
  const store = new Store(':memory:', 'demo');
  store.seed();
  createCommunity(store);
  store.db.exec(notificationSchema);
  createSiteOwner({store,baseUrl:'https://relay.example.test',demo:true});
  for (const uid of ['aki','nao','ken']) store.run('INSERT INTO sessions VALUES (?,?,?)','test-'+uid,uid,Date.now()+60_000);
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
  },'test-aki');
  const subscription = store.get('SELECT * FROM push_subscriptions WHERE uid=?', 'aki');
  assert.equal(subscription.endpoint, 'https://fcm.googleapis.com/fcm/send/private-token');
  assert.equal(subscription.uid, 'aki');
  assert.equal(subscription.failure, 0);
  assert.equal(Object.hasOwn(subscription, 'p256dh'), false);
  assert.equal(Object.hasOwn(subscription, 'auth'), false);
});

test('旧版の端末紐付けを保持したまま登録世代を安全に追加する', async t => {
  const store = new Store(':memory:', 'demo');
  store.seed();
  createCommunity(store);
  const legacySchema = notificationSchema.replace(',\n  registration TEXT','');
  assert.notEqual(legacySchema,notificationSchema);
  store.db.exec(legacySchema);
  createSiteOwner({store,baseUrl:'https://relay.example.test',demo:true});
  t.after(()=>store.db.close());
  store.run('INSERT INTO sessions VALUES (?,?,?)','legacy-nao','nao',Date.now()+60_000);
  const endpoint='https://fcm.googleapis.com/fcm/send/legacy-token';
  store.run('INSERT INTO push_subscriptions(endpoint,uid,created) VALUES (?,?,?)',endpoint,'nao',Date.now());
  store.run('INSERT INTO push_subscription_sessions(endpoint,token_hash) VALUES (?,?)',endpoint,'legacy-nao');
  const requests=[];
  const deferred=[];
  const notifications=createNotifications({store,baseUrl:'https://relay.example.test',vapid,
    fetchImpl:async url=>{ requests.push(url); return new Response(null,{status:201}); },
    defer:promise=>deferred.push(promise)});
  assert.deepEqual(store.all('PRAGMA table_info(push_subscription_sessions)').map(column=>column.name),
    ['endpoint','token_hash','registration']);
  assert.equal(store.get('SELECT registration FROM push_subscription_sessions WHERE endpoint=?',endpoint).registration,null);
  notifications.preferences('nao',{mode:'push'},'legacy-nao');
  notifications.message({room:'general',sender:'aki',mid:mentionPost(store,['nao'])});
  await deferred.at(-1);
  assert.deepEqual(requests,[endpoint]);
});

test('VAPID鍵が未設定の環境では端末通知だけを無効にする', t => {
  const {store} = setup(t);
  const notifications = createNotifications({store, baseUrl: 'https://relay.example.test', vapid: {subject: 'https://relay.example.test'}});
  assert.equal(notifications.publicState('aki').push.available, false);
  assert.throws(() => notifications.subscribe('aki', {endpoint: 'https://fcm.googleapis.com/fcm/send/token'}), /準備中/);
});

test('AppleのPush専用サブドメイン宛てに固定内容の通知を送れる', async t => {
  const requests = [];
  const {store, notifications, deferred} = setup(t, {
    fetchImpl: async (url, options) => {
      requests.push({url,options});
      return new Response(null,{status:201});
    }
  });
  const endpoint = 'https://regional.web.push.apple.com/Q/test-device';
  for (const untrusted of [
    'https://push.apple.com/Q/test-device',
    'https://web.push.apple.com.example.test/Q/test-device'
  ]) {
    assert.throws(() => notifications.subscribe('nao',{endpoint:untrusted},'test-nao'),NotificationError);
  }
  notifications.subscribe('nao',{endpoint},'test-nao');
  notifications.preferences('nao',{mode:'push'},'test-nao');
  notifications.message({room:'general',sender:'aki',mid:mentionPost(store,['nao'])});
  await deferred.at(-1);
  assert.equal(requests.length,1);
  assert.equal(requests[0].url,endpoint);
  assert.equal(requests[0].options.body,null);
  assert.equal(requests[0].options.redirect,'manual');
});

test('端末と確認済みメールは別々に明示opt-inし、無効な状態では有効化しない', t => {
  const {store, notifications} = setup(t, {sendMail: async () => {}});
  assert.throws(() => notifications.preferences('nao', {mode: 'push'}), /端末の通知を先に/);
  assert.throws(() => notifications.preferences('nao', {mode: 'email'}), /確認済み/);
  notifications.subscribe('nao', {endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/token'},'test-nao');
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
  notifications.subscribe('nao', {endpoint: 'https://fcm.googleapis.com/fcm/send/nao-token'},'test-nao');
  notifications.preferences('nao', {mode: 'push'});
  store.run(`INSERT INTO user_contacts(uid,email,verified_at,outage,updates,updated) VALUES (?,?,?,?,?,?)`,
    'mina', 'mina@example.test', Date.now(), 0, 0, Date.now());
  notifications.preferences('mina', {mode: 'email'});
  notifications.subscribe('ken', {endpoint: 'https://web.push.apple.com/Q/ken-token'},'test-ken');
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
  assert.equal(pushes[0].options.redirect, 'manual');
  assert.equal(pushes[0].options.headers.TTL, 300);
  assert.equal(emails.length, 1);
  assert.deepEqual(emails[0], {
    to: 'mina@example.test',
    subject: 'TowaNoteに新しいお知らせがあります',
    text: 'TowaNoteに新しいお知らせがあります。\nhttps://relay.example.test/'
  });
});

test('一時停止中はPushとメールを送らず、再開後も本人のopt-inを維持する', async t => {
  const pushes=[];
  const emails=[];
  const {store,notifications,deferred}=setup(t,{
    fetchImpl:async url=>{ pushes.push(url); return new Response(null,{status:201}); },
    sendMail:async message=>{ emails.push(message); }
  });
  notifications.subscribe('nao',{endpoint:'https://fcm.googleapis.com/fcm/send/paused-nao'},'test-nao');
  notifications.preferences('nao',{mode:'push'},'test-nao');
  store.run(`INSERT INTO user_contacts(uid,email,verified_at,outage,updates,updated) VALUES (?,?,?,?,?,?)`,
    'mina','mina@example.test',Date.now(),0,0,Date.now());
  notifications.preferences('mina',{mode:'email'});
  for (const uid of ['nao','mina']) {
    store.run('INSERT INTO site_owner_paused_users(uid,reason,updated) VALUES (?,?,?)',uid,'運営確認中',Date.now());
  }
  const paused=notifications.message({room:'general',sender:'aki',mid:mentionPost(store,['nao','mina'])});
  assert.equal(paused.queued,0);
  assert.equal(pushes.length,0);
  assert.equal(emails.length,0);
  assert.equal(notifications.publicState('nao','test-nao').mode,'push');
  assert.equal(notifications.publicState('mina').mode,'email');
  await assert.rejects(notifications.extension.route({
    path:'/api/notifications/test',method:'POST',user:{id:'nao'},tokenHash:'test-nao',
    data:{mode:'push'},res:{},json(){},throttle(){}
  }),error=>error.status===403);
  store.run("DELETE FROM site_owner_paused_users WHERE uid IN ('nao','mina')");
  const resumed=notifications.message({room:'general',sender:'aki',mid:mentionPost(store,['nao','mina'])});
  assert.equal(resumed.queued,2);
  await deferred.at(-1);
  assert.equal(pushes.length,1);
  assert.equal(emails.length,1);
  assert.equal(notifications.publicState('nao','test-nao').mode,'push');
  assert.equal(notifications.publicState('mina').mode,'email');
});

test('失効したPush endpointを取り消し、最後の端末を失ったopt-inも解除する', async t => {
  const {store, notifications, deferred} = setup(t, {
    fetchImpl: async () => new Response(null, {status: 410})
  });
  notifications.subscribe('nao', {endpoint: 'https://fcm.googleapis.com/fcm/send/stale-token'},'test-nao');
  notifications.preferences('nao', {mode: 'push'});
  notifications.message({room: 'general', sender: 'aki',mid:mentionPost(store,['nao'])});
  await deferred.at(-1);
  assert.equal(store.get('SELECT 1 FROM push_subscriptions WHERE uid=?', 'nao'), undefined);
  assert.equal(notifications.publicState('nao').push.enabled, false);
});

test('古いPush応答は同じendpointの再登録を削除しない', async t => {
  let release;
  let calls=0;
  const {store,notifications,deferred}=setup(t,{
    fetchImpl:async ()=>{
      calls++;
      if (calls===1) return new Promise(resolve=>{ release=resolve; });
      return new Response(null,{status:201});
    }
  });
  const endpoint='https://fcm.googleapis.com/fcm/send/rebound-token';
  notifications.subscribe('nao',{endpoint},'test-nao');
  notifications.preferences('nao',{mode:'push'},'test-nao');
  const before=store.get('SELECT registration FROM push_subscription_sessions WHERE endpoint=?',endpoint).registration;
  notifications.message({room:'general',sender:'aki',mid:mentionPost(store,['nao'])});
  notifications.subscribe('nao',{endpoint},'test-nao');
  const after=store.get('SELECT registration FROM push_subscription_sessions WHERE endpoint=?',endpoint).registration;
  assert.notEqual(after,before);
  release(new Response(null,{status:410}));
  await deferred.at(-1);
  assert.ok(store.get('SELECT 1 FROM push_subscriptions WHERE endpoint=? AND uid=?',endpoint,'nao'));
  assert.equal(notifications.publicState('nao','test-nao').mode,'push');
  notifications.message({room:'general',sender:'aki',mid:mentionPost(store,['nao'])});
  await deferred.at(-1);
  assert.equal(calls,2);
});

test('拡張routeは排他的な通知modeと端末の登録解除を公開する', t => {
  const {notifications} = setup(t);
  let response;
  const context = (path, method, data) => ({
    path, method, data, user: {id: 'nao'},tokenHash:'test-nao',res: {},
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

test('通知テストは現在の端末だけにPushし、確認済みメールにも固定内容を送る', async t => {
  const pushes=[];
  const emails=[];
  const throttles=[];
  const {store,notifications}=setup(t,{
    fetchImpl:async url=>{ pushes.push(url); return new Response(null,{status:201}); },
    sendMail:async message=>{ emails.push(message); }
  });
  store.run("INSERT INTO sessions VALUES ('test-nao-remote','nao',?)",Date.now()+60_000);
  const remote='https://fcm.googleapis.com/fcm/send/test-remote';
  const current='https://fcm.googleapis.com/fcm/send/test-current';
  notifications.subscribe('nao',{endpoint:remote},'test-nao-remote');
  notifications.subscribe('nao',{endpoint:current},'test-nao');
  notifications.preferences('nao',{mode:'push'},'test-nao');
  let response;
  const context=(uid,tokenHash,mode)=>({
    path:'/api/notifications/test',method:'POST',user:{id:uid},tokenHash,data:{mode},res:{},
    json(_res,status,value){ response={status,value}; },
    throttle(key,max){ throttles.push({key,max}); }
  });
  assert.equal(await notifications.extension.route(context('nao','test-nao','push')),true);
  assert.deepEqual(response,{status:200,value:{ok:true}});
  assert.deepEqual(pushes,[current]);
  assert.equal(pushes.includes(remote),false);

  store.run("INSERT INTO sessions VALUES ('test-mina','mina',?)",Date.now()+60_000);
  store.run(`INSERT INTO user_contacts(uid,email,verified_at,outage,updates,updated) VALUES (?,?,?,?,?,?)`,
    'mina','mina@example.test',Date.now(),0,0,Date.now());
  notifications.preferences('mina',{mode:'email'},'test-mina');
  assert.equal(await notifications.extension.route(context('mina','test-mina','email')),true);
  assert.deepEqual(response,{status:200,value:{ok:true}});
  assert.deepEqual(emails,[{
    to:'mina@example.test',
    subject:'TowaNoteに新しいお知らせがあります',
    text:'TowaNoteに新しいお知らせがあります。\nhttps://relay.example.test/'
  }]);
  assert.deepEqual(throttles,[
    {key:'notification-test:nao',max:2},
    {key:'notification-test:mina',max:2}
  ]);
});

test('通知テストはプロバイダー拒否を502として返す', async t => {
  const {notifications}=setup(t,{fetchImpl:async()=>new Response(null,{status:410})});
  const endpoint='https://fcm.googleapis.com/fcm/send/rejected-test';
  notifications.subscribe('nao',{endpoint},'test-nao');
  notifications.preferences('nao',{mode:'push'},'test-nao');
  await assert.rejects(notifications.extension.route({
    path:'/api/notifications/test',method:'POST',user:{id:'nao'},tokenHash:'test-nao',
    data:{mode:'push'},res:{},json(){},throttle(){}
  }),error=>error.status===502 && /受け付けませんでした/.test(error.message));
});

test('セッションを失効した端末と旧版の未紐付け端末には通知せず、他の端末の通知は維持する',async t=>{
  const pushes=[];
  const {store,notifications,deferred}=setup(t,{fetchImpl:async url=>{
    pushes.push(url);
    return new Response(null,{status:201});
  }});
  const base='https://fcm.googleapis.com/fcm/send/';
  store.run("INSERT INTO sessions VALUES ('test-nao-remote','nao',?)",Date.now()+60_000);
  store.run('INSERT INTO push_subscriptions(endpoint,uid,created) VALUES (?,?,?)',base+'old','nao',Date.now());
  notifications.subscribe('nao',{endpoint:base+'current'},'test-nao');
  notifications.subscribe('nao',{endpoint:base+'remote'},'test-nao-remote');
  notifications.preferences('nao',{mode:'push'},'test-nao');
  store.run("DELETE FROM sessions WHERE hash='test-nao-remote'");
  notifications.message({room:'general',sender:'aki',mid:mentionPost(store,['nao'])});
  await deferred.at(-1);
  assert.deepEqual(pushes,[base+'current']);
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
