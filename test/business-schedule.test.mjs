import { once } from 'node:events';
import { createServer as createNetServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server.mjs';
import { workspaceExpired } from '../cloud/workspace-lifetime.mjs';
import { fixture } from './support.mjs';

const wallNow = Date.now.bind(Date);
const wallSetTimeout = setTimeout;
// Polling uses wall time because mocked time only moves when a test advances it explicitly.
const pause = milliseconds => new Promise(resolve=>wallSetTimeout(resolve,milliseconds));

function scheduleClock(t) {
  const now = wallNow();
  t.mock.timers.enable({apis:['Date','setTimeout'],now});
  return {advance:milliseconds=>t.mock.timers.tick(milliseconds)};
}

test('liveのalarmは期限値があってもワークスペース削除の対象にならない',()=>{
  const now = Date.now();
  assert.equal(workspaceExpired('live',now-1,now),false);
  assert.equal(workspaceExpired('demo',Number.NaN,now),false);
  assert.equal(workspaceExpired('demo',now+1,now),false);
  assert.equal(workspaceExpired('demo',now-1,now),true);
});

function browser(url) {
  const jar = new Map();
  return async (route,method='GET',body,extra={}) => {
    const headers = {cookie:[...jar].map(([key,value])=>key+'='+value).join('; '),...extra};
    if (method !== 'GET') headers.Origin = url;
    if (body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const payload = headers['Content-Type'] === 'application/json' ? JSON.stringify(body) : body;
    const response = await fetch(url+route,{method,headers,body:payload,redirect:'manual'});
    for (const cookie of response.headers.getSetCookie()) {
      const [name,value] = cookie.split(';')[0].split('=');
      if (value) jar.set(name,value); else jar.delete(name);
    }
    const type = response.headers.get('content-type') || '';
    const result = type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer());
    return {status:response.status,result,headers:response.headers};
  };
}

async function scenario(t,options={}) {
  const {url,stop} = await fixture(options);
  t.after(stop);
  const operator = browser(url);
  assert.equal((await operator('/api/manage/demo','POST',{username:'admin',password:'0000'})).status,200);
  const account = (await operator('/api/manage/accounts')).result.accounts[0].id;
  const demo = async id => {
    const request = browser(url);
    assert.equal((await request('/api/demo','POST',{id})).status,200);
    return request;
  };
  return {url,operator,account,demo};
}

async function waitCampaign(operator,endpoint,id,status,timeout=4_000) {
  const until = wallNow()+timeout;
  let observed = '一覧に存在しない';
  do {
    const listing = await operator(endpoint);
    const campaign = listing.result.campaigns.find(item=>item.id===id);
    observed = campaign ? campaign.status+(campaign.failure?' (failure: '+campaign.failure+')':'') : '一覧に存在しない';
    if (campaign?.status === status) return campaign;
    await pause(25);
  } while (wallNow()<until);
  assert.fail('配信の状態が '+status+' になりませんでした。最終確認: '+observed);
}

async function schedule(operator,endpoint,campaign,scheduledAt) {
  const preview = await operator(endpoint+'/'+campaign.id+'/preview','POST');
  assert.equal(preview.status,200);
  const result = await operator(endpoint+'/'+campaign.id+'/schedule','POST',{
    token:preview.result.token,scheduledAt
  });
  assert.equal(result.status,200);
  assert.equal(result.result.campaign.status,'scheduled');
  assert.equal(result.result.campaign.scheduledAt,scheduledAt);
  return {preview,result};
}

test('一斉予約は確定済み対象のみへ届け、後から購読停止した個別チャットを除外する',async t=>{
  const {operator,account,demo} = await scenario(t);
  const clock = scheduleClock(t);
  const [aki,nao] = await Promise.all([demo('aki'),demo('nao')]);
  const first = (await aki('/api/official-accounts/'+account+'/contact','POST',{})).result.room;
  const second = (await nao('/api/official-accounts/'+account+'/contact','POST',{})).result.room;
  const endpoint = '/api/manage/accounts/'+account+'/campaigns';
  const draft = (await operator(endpoint,'POST',{
    body:'予約一斉配信',card:{url:'https://example.test/scheduled',label:'詳細'},
    audience:{kind:'all-direct'}
  })).result.campaign;
  const scheduledAt = Date.now()+600;
  const {preview} = await schedule(operator,endpoint,draft,scheduledAt);
  assert.equal(preview.result.count,2);
  assert.equal((await nao('/api/rooms/'+second+'/business-menu','PATCH',{subscribed:false})).status,200);
  const mina = await demo('mina');
  const addedLater = (await mina('/api/official-accounts/'+account+'/contact','POST',{})).result.room;

  clock.advance(600);
  const sent = await waitCampaign(operator,endpoint,draft.id,'sent');
  assert.equal(sent.count,1);
  assert.equal(sent.scheduledAt,scheduledAt);
  assert.equal(sent.failure,null);
  const firstRows = (await aki('/api/rooms/'+first+'/messages')).result.rows;
  const secondRows = (await nao('/api/rooms/'+second+'/messages')).result.rows;
  assert.equal(firstRows.filter(row=>row.business?.campaign===draft.id).length,1);
  assert.equal(secondRows.some(row=>row.business?.campaign===draft.id),false);
  assert.equal((await mina('/api/rooms/'+addedLater+'/messages')).result.rows
    .some(row=>row.business?.campaign===draft.id),false);
  clock.advance(100);
  assert.equal((await aki('/api/rooms/'+first+'/messages')).result.rows
    .filter(row=>row.business?.campaign===draft.id).length,1);
});

test('グループ予約は参加者が変われば送信せず失敗とし、取り消し後は下書きに戻る',async t=>{
  const {operator,account,demo} = await scenario(t);
  const clock = scheduleClock(t);
  const [aki,nao] = await Promise.all([demo('aki'),demo('nao')]);
  const group = (await operator('/api/manage/accounts/'+account+'/groups','POST',{
    title:'予約確認グループ',description:'',visibility:'public'
  })).result.room;
  assert.equal((await aki('/api/rooms/'+group+'/join','POST')).status,200);
  const endpoint = '/api/manage/accounts/'+account+'/campaigns';
  const draft = (await operator(endpoint,'POST',{
    body:'参加者固定配信',card:{},audience:{kind:'group',room:group}
  })).result.campaign;
  await schedule(operator,endpoint,draft,Date.now()+300);
  assert.equal((await nao('/api/rooms/'+group+'/join','POST')).status,200);

  clock.advance(300);
  const failed = await waitCampaign(operator,endpoint,draft.id,'failed');
  assert.equal(failed.failure,'audience_changed');
  assert.equal(failed.sent,null);
  assert.equal((await aki('/api/rooms/'+group+'/messages')).result.rows
    .some(row=>row.business?.campaign===draft.id),false);
  const cancelled = await operator(endpoint+'/'+draft.id+'/cancel','POST',{});
  assert.equal(cancelled.status,200);
  assert.equal(cancelled.result.campaign.status,'draft');
  assert.equal(cancelled.result.campaign.scheduledAt,null);
  assert.equal(cancelled.result.campaign.failure,null);
});

test('個別予約は停止中のBusinessへ送らず、予約取り消しも送信しない',async t=>{
  const {operator,account,demo,url} = await scenario(t);
  const clock = scheduleClock(t);
  const aki = await demo('aki');
  const room = (await aki('/api/official-accounts/'+account+'/contact','POST',{})).result.room;
  const endpoint = '/api/manage/accounts/'+account+'/campaigns';
  const owner = browser(url);
  assert.equal((await owner('/api/owner/demo','POST',{})).status,200);
  const pausedDraft = (await operator(endpoint,'POST',{
    body:'停止中は届かない',card:{},audience:{kind:'direct',room}
  })).result.campaign;
  await schedule(operator,endpoint,pausedDraft,Date.now()+300);
  assert.equal((await owner('/api/owner/businesses/'+account,'PATCH',{
    paused:true,reason:'予約配信の停止確認'
  })).status,200);
  clock.advance(300);
  const failed = await waitCampaign(operator,endpoint,pausedDraft.id,'failed');
  assert.equal(failed.failure,'business_paused');
  assert.equal((await aki('/api/rooms/'+room+'/messages')).result.rows
    .some(row=>row.business?.campaign===pausedDraft.id),false);
  assert.equal((await operator(endpoint+'/'+pausedDraft.id+'/cancel','POST',{})).result.campaign.status,'draft');
  assert.equal((await owner('/api/owner/businesses/'+account,'PATCH',{
    paused:false,reason:'確認完了'
  })).status,200);

  const cancelledDraft = (await operator(endpoint,'POST',{
    body:'取り消しは届かない',card:{},audience:{kind:'direct',room}
  })).result.campaign;
  await schedule(operator,endpoint,cancelledDraft,Date.now()+300);
  assert.equal((await operator(endpoint+'/'+cancelledDraft.id+'/cancel','POST',{})).result.campaign.status,'draft');
  clock.advance(300);
  assert.equal((await aki('/api/rooms/'+room+'/messages')).result.rows
    .some(row=>row.business?.campaign===cancelledDraft.id),false);
});

test('プロセス再起動後に期限済み予約を1回だけ実行する',async t=>{
  const directory = await mkdtemp(join(tmpdir(),'towanote-schedule-'));
  const dbFile = join(directory,'chat.sqlite');
  const provisional = createNetServer().listen(0,'127.0.0.1');
  await once(provisional,'listening');
  const port = provisional.address().port;
  await new Promise(resolve=>provisional.close(resolve));
  const url = 'http://127.0.0.1:'+port;
  let server;
  const start = async()=>{
    server = createApp({baseUrl:url,dbFile,demo:true});
    server.listen(port,'127.0.0.1');
    await once(server,'listening');
  };
  const stop = async()=>{
    if (!server) return;
    const current = server;
    server = null;
    await new Promise(resolve=>{
      current.close(resolve);
      current.closeAllConnections();
    });
  };
  t.after(async()=>{ await stop(); await rm(directory,{recursive:true,force:true}); });
  await start();
  const operator = browser(url);
  const aki = browser(url);
  assert.equal((await operator('/api/manage/demo','POST',{username:'admin',password:'0000'})).status,200);
  assert.equal((await aki('/api/demo','POST',{id:'aki'})).status,200);
  const account = (await operator('/api/manage/accounts')).result.accounts[0].id;
  const room = (await aki('/api/official-accounts/'+account+'/contact','POST',{})).result.room;
  const endpoint = '/api/manage/accounts/'+account+'/campaigns';
  const draft = (await operator(endpoint,'POST',{
    body:'再起動後の配信',card:{},audience:{kind:'direct',room}
  })).result.campaign;
  scheduleClock(t);
  const dueAt = Date.now()+350;
  await schedule(operator,endpoint,draft,dueAt);
  assert.equal((await aki('/api/rooms/'+room+'/messages')).result.rows
    .some(row=>row.business?.campaign===draft.id),false);
  await stop();
  t.mock.timers.reset();
  await pause(Math.max(0,dueAt-Date.now()+10));
  await start();
  const sent = await waitCampaign(operator,endpoint,draft.id,'sent');
  assert.equal(sent.count,1);
  assert.equal((await aki('/api/rooms/'+room+'/messages')).result.rows
    .filter(row=>row.business?.campaign===draft.id).length,1);
  await stop();
  await start();
  await pause(100);
  assert.equal((await aki('/api/rooms/'+room+'/messages')).result.rows
    .filter(row=>row.business?.campaign===draft.id).length,1);
});
