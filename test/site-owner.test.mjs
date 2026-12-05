import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './support.mjs';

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
    const result = (response.headers.get('content-type') || '').includes('json') ?
      await response.json() : await response.text();
    return {status:response.status,result,headers:response.headers};
  };
}

test('サイトオーナーGoogle認証は許可メールと固定subを専用セッションだけへ結び付ける',async t => {
  let claims = {sub:'owner-google-subject',email:'owner@gmail.com',email_verified:true};
  const starts = [];
  const providers = {
    enabled:['google'],
    async start(name,callback,flow,options) {
      starts.push({options,state:flow.state});
      return callback+'?code=owner-code&state='+flow.state;
    },
    async finish() { return claims; }
  };
  const {url,stop} = await fixture({demo:false,providers,siteOwnerEmail:'owner@gmail.com'});
  t.after(stop);
  const owner = browser(url);
  assert.deepEqual((await owner('/api/owner/session')).result,{me:false,demo:false,googleAvailable:true});
  const start = await owner('/auth/google/start','POST',{siteOwner:true});
  assert.equal(starts[0].options.selectAccount,true);
  assert.match(starts[0].state,/^owner-/);
  assert.equal((await owner(start.result.location.slice(url.length))).headers.get('location'),'/owner');
  assert.equal((await owner('/api/owner/session')).result.me,true);
  assert.equal((await owner('/api/session')).result.me,null);
  assert.equal((await owner('/api/owner/overview')).result.recent[0].code,'login');

  const ordinary = browser(url);
  const ordinaryStart = await ordinary('/auth/google/start','POST',{});
  assert.equal(starts[1].options.selectAccount,false);
  assert.doesNotMatch(starts[1].state,/^owner-/);
  assert.equal((await ordinary(ordinaryStart.result.location.slice(url.length))).headers.get('location'),'/');
  assert.equal((await ordinary('/api/session')).result.me.provider,'google');
  assert.equal((await ordinary('/api/owner/session')).result.me,false);

  await owner('/api/owner/logout','POST',{});
  const again = await owner('/auth/google/start','POST',{siteOwner:true});
  await owner(again.result.location.slice(url.length));
  assert.ok((await owner('/api/owner/audit')).result.items.some(item=>item.code === 'logout'));
  await owner('/api/owner/logout','POST',{});
  claims = {sub:'different-google-subject',email:'owner@gmail.com',email_verified:true};
  const changed = await owner('/auth/google/start','POST',{siteOwner:true});
  assert.equal((await owner(changed.result.location.slice(url.length))).headers.get('location'),'/owner?login=failed');
  assert.equal((await owner('/api/owner/session')).result.me,false);

  claims = {sub:'owner-google-subject',email:'wrong@gmail.com',email_verified:true};
  const wrong = browser(url);
  const wrongStart = await wrong('/auth/google/start','POST',{siteOwner:true});
  assert.equal((await wrong(wrongStart.result.location.slice(url.length))).headers.get('location'),'/owner?login=failed');
  assert.equal((await wrong('/api/owner/session')).result.me,false);
});

test('停止・通報・監査は実際のアクセス境界へ反映され、無変更操作を監査へ重複記録しない',async t => {
  const {url,stop} = await fixture();
  t.after(stop);
  const owner = browser(url);
  assert.equal((await owner('/api/owner/demo','POST',{})).status,200);
  assert.deepEqual((await owner('/api/owner/session')).result,{me:true,demo:true,googleAvailable:false});
  const demo = async id => {
    const request = browser(url);
    assert.equal((await request('/api/demo','POST',{id})).status,200);
    return request;
  };
  const [aki,mina,nao] = await Promise.all(['aki','mina','nao'].map(demo));
  const room = (await aki('/api/rooms','POST',{title:'安全確認',description:'',visibility:'public'})).result.room;
  assert.equal((await mina('/api/rooms/'+room+'/join','POST')).status,200);
  const reported = (await aki('/api/rooms/'+room+'/messages','POST',{body:'この投稿だけを報告対象にする'})).result.id;
  await aki('/api/rooms/'+room+'/messages','POST',{body:'報告していない秘密の投稿'});
  const report = await mina('/api/reports','POST',{
    room,message:reported,category:'迷惑行為',reason:''
  });
  assert.equal(report.status,201);
  const reports = (await owner('/api/owner/reports')).result.items;
  assert.equal(reports[0].excerpt,'この投稿だけを報告対象にする');
  assert.equal(JSON.stringify(reports).includes('報告していない秘密の投稿'),false);
  assert.equal(Object.hasOwn(reports[0],'reporter'),false);
  await owner('/api/owner/reports/'+report.result.id,'PATCH',{status:'resolved',reason:'確認完了'});
  const auditBeforeNoop = (await owner('/api/owner/audit')).result.items.length;
  await owner('/api/owner/reports/'+report.result.id,'PATCH',{status:'resolved',reason:'二重操作'});
  assert.equal((await owner('/api/owner/audit')).result.items.length,auditBeforeNoop);

  await owner('/api/owner/users/mina','PATCH',{paused:true,reason:'一時確認'});
  assert.equal((await mina('/api/inbox')).status,401);
  const pauseAudit = (await owner('/api/owner/audit')).result.items.length;
  await owner('/api/owner/users/mina','PATCH',{paused:true,reason:'同じ状態'});
  assert.equal((await owner('/api/owner/audit')).result.items.length,pauseAudit);
  await owner('/api/owner/users/mina','PATCH',{paused:false,reason:'確認終了'});
  assert.equal((await mina('/api/inbox')).status,401);
  assert.equal((await mina('/api/demo','POST',{id:'mina'})).status,200);
  assert.equal((await mina('/api/inbox')).status,200);

  const invite = (await aki('/api/rooms/'+room+'/access')).result.inviteUrl;
  const inviteCode = new URL(invite).searchParams.get('invite');
  await owner('/api/owner/groups/'+room,'PATCH',{paused:true,reason:'参加受付を停止'});
  assert.equal((await nao('/api/rooms/'+room+'/join','POST')).status,403);
  assert.equal((await nao('/api/invites/'+inviteCode+'/join','POST',{})).status,403);
  await owner('/api/owner/groups/'+room,'PATCH',{paused:false,reason:'受付再開'});
  assert.equal((await nao('/api/invites/'+inviteCode+'/join','POST',{})).status,200);

  const operator = browser(url);
  await operator('/api/manage/demo','POST',{username:'admin',password:'0000'});
  const account = (await operator('/api/manage/accounts')).result.accounts[0].id;
  await aki('/api/official-accounts/'+account+'/contact','POST',{});
  const endpoint = '/api/manage/accounts/'+account+'/campaigns';
  const campaign = (await operator(endpoint,'POST',{
    body:'停止確認配信',card:{},audience:{kind:'all-direct'}
  })).result.campaign;
  const preview = await operator(endpoint+'/'+campaign.id+'/preview','POST');
  await owner('/api/owner/businesses/'+account,'PATCH',{paused:true,reason:'配信審査'});
  assert.equal((await operator(endpoint+'/'+campaign.id+'/send','POST',{token:preview.result.token})).status,409);
  await owner('/api/owner/businesses/'+account,'PATCH',{paused:false,reason:'審査終了'});
  assert.equal((await operator(endpoint+'/'+campaign.id+'/send','POST',{token:preview.result.token})).status,200);

  const overview = (await owner('/api/owner/overview')).result;
  assert.ok(overview.metrics.users >= 3 && overview.metrics.groups >= 1 && overview.metrics.businesses >= 1);
  assert.ok(overview.metrics.messages >= 3);
  assert.equal(overview.metrics.reports,0);
  assert.ok(overview.recent.every(item=>!Object.hasOwn(item,'email')));
  assert.equal((await owner('/api/owner/users?q=mina&offset=0')).result.items[0].provider,'demo');
});
