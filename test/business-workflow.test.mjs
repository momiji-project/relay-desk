import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './support.mjs';

function browser(url) {
  const jar=new Map();
  return async(route,method='GET',body)=>{
    const headers={cookie:[...jar].map(([key,value])=>key+'='+value).join('; ')};
    if(method!=='GET') headers.Origin=url;
    if(body!==undefined) headers['Content-Type']='application/json';
    const response=await fetch(url+route,{method,headers,
      body:body===undefined?undefined:JSON.stringify(body),redirect:'manual'});
    for(const cookie of response.headers.getSetCookie()) {
      const [name,value]=cookie.split(';')[0].split('=');
      if(value) jar.set(name,value); else jar.delete(name);
    }
    return {status:response.status,result:await response.json()};
  };
}

async function demoScenario(t) {
  const {url,stop}=await fixture();
  t.after(stop);
  const operator=browser(url);
  assert.equal((await operator('/api/manage/demo','POST',{username:'admin',password:'0000'})).status,200);
  const account=(await operator('/api/manage/accounts')).result.accounts[0].id;
  const visitor=async id=>{
    const request=browser(url);
    assert.equal((await request('/api/demo','POST',{id})).status,200);
    return request;
  };
  return {url,operator,account,visitor};
}

test('NGワードはBusinessとグループ・個別の対象範囲を越えない',async t=>{
  const {operator,account,visitor}=await demoScenario(t);
  const aki=await visitor('aki');
  const root='/api/manage/accounts/'+account;
  const group=(await operator(root+'/groups','POST',{title:'NG表現の確認',description:'',visibility:'public'})).result.room;
  assert.equal((await aki('/api/rooms/'+group+'/join','POST')).status,200);
  const direct=(await aki('/api/official-accounts/'+account+'/contact','POST',{})).result.room;
  const endpoint=root+'/workflow';
  const terms=[
    {term:'グループ限定語',scope:'group'},
    {term:'ＤＡＮＧＥＲ',scope:'direct'},
    {term:'共通禁止語',scope:'both'}
  ];
  const saved=await operator(endpoint,'PATCH',{terms});
  assert.equal(saved.status,200);
  assert.deepEqual(new Set(saved.result.terms.map(item=>item.scope)),new Set(['group','direct','both']));
  assert.equal((await operator(endpoint,'PATCH',{terms:[terms[0],{...terms[0],term:'  グループ限定語  '}]})).status,400);

  const groupConversation=root+'/conversations/'+group;
  const directConversation=root+'/conversations/'+direct;
  assert.equal((await operator(groupConversation,'POST',{body:'これはグループ限定語です'})).status,400);
  assert.equal((await operator(directConversation,'POST',{body:'グループ限定語は個別では許可'})).status,201);
  assert.equal((await operator(directConversation,'POST',{body:'danger は正規化後も禁止'})).status,400);
  assert.equal((await operator(groupConversation,'POST',{body:'danger はグループでは許可'})).status,201);
  assert.equal((await operator(directConversation,'POST',{body:'共通禁止語'})).status,400);
  assert.equal((await operator(groupConversation,'POST',{body:'共通禁止語'})).status,400);
});

test('優先度・対応状況・会話内検索は運営アカウントとルームに固定される',async t=>{
  const {operator,account,visitor}=await demoScenario(t);
  const aki=await visitor('aki');
  const accounts=(await operator('/api/manage/accounts')).result.accounts;
  const other=accounts.find(item=>item.id!==account).id;
  const first=(await aki('/api/official-accounts/'+account+'/contact','POST',{})).result.room;
  const second=(await aki('/api/official-accounts/'+other+'/contact','POST',{})).result.room;
  const firstMessage=(await aki('/api/rooms/'+first+'/messages','POST',{
    body:'案件番号 ABC-42 の相談',request:crypto.randomUUID()
  })).result.id;
  await aki('/api/rooms/'+second+'/messages','POST',{body:'別窓口の ABC-42',request:crypto.randomUUID()});
  const workflow='/api/manage/accounts/'+account+'/conversations/'+first+'/workflow';
  assert.deepEqual((await operator(workflow)).result,{priority:3,status:''});
  assert.deepEqual((await operator(workflow,'PATCH',{priority:5,status:'waiting'})).result,
    {priority:5,status:'waiting'});
  assert.equal((await operator(workflow,'PATCH',{priority:6,status:'waiting'})).status,400);
  assert.equal((await operator(workflow,'PATCH',{priority:4,status:'closed'})).status,400);

  const overview=(await operator('/api/manage/accounts/'+account)).result;
  const item=overview.threads.find(row=>row.id===first);
  assert.equal(item.priority,5);
  assert.equal(item.status,'waiting');
  const search='/api/manage/accounts/'+account+'/conversations/'+first+'/search?q='+encodeURIComponent('ABC-42');
  const results=await operator(search);
  assert.equal(results.status,200);
  assert.equal(results.result.length,1);
  assert.deepEqual(Object.keys(results.result[0]).sort(),['at','body','id','name']);
  assert.match(results.result[0].body,/ABC-42/);
  const jumped=await operator('/api/manage/accounts/'+account+'/conversations/'+first+'?around='+firstMessage);
  assert.equal(jumped.status,200);
  assert.ok(jumped.result.rows.some(row=>row.id===firstMessage));
  assert.ok(jumped.result.rows.length<=60);
  assert.equal((await operator('/api/manage/accounts/'+account+'/conversations/'+first+'?around=invalid')).status,400);
  assert.equal((await operator('/api/manage/accounts/'+account+'/conversations/'+first+'?around=999999999')).status,404);
  assert.equal((await operator('/api/manage/accounts/'+account+'/conversations/'+second+'/workflow')).status,404);
  assert.equal((await operator('/api/manage/accounts/'+account+'/conversations/'+second+'/search?q=ABC-42')).status,404);
  assert.equal((await operator('/api/manage/accounts/'+account+'/conversations/'+first+'/search?q=')).status,400);
});

test('agentは内部の優先度と状況を更新できるがNGワード設定は変更できない',async t=>{
  const bootstrap='TowaNote-workflow-bootstrap';
  const {url,stop}=await fixture({demo:false,operatorBootstrapCode:bootstrap});
  t.after(stop);
  const owner=browser(url),agent=browser(url);
  const password='a workflow-only synthetic passphrase';
  assert.equal((await owner('/api/manage/register','POST',{
    email:'workflow-owner@example.test',password,invite:bootstrap
  })).status,201);
  const first=(await owner('/api/manage/accounts','POST',{name:'第一窓口'})).result.account.id;
  const second=(await owner('/api/manage/accounts','POST',{name:'第二窓口'})).result.account.id;
  const room=(await owner('/api/manage/accounts/'+first+'/groups','POST',{
    title:'対応中グループ',description:''
  })).result.room;
  const otherRoom=(await owner('/api/manage/accounts/'+second+'/groups','POST',{
    title:'他窓口グループ',description:''
  })).result.room;
  assert.equal((await owner('/api/manage/accounts/'+first+'/workflow','PATCH',{
    terms:[{term:'管理者のみ',scope:'both'}]
  })).status,200);
  const invitation=(await owner('/api/manage/accounts/'+first+'/invites','POST',{role:'agent'})).result.url;
  const invite=new URLSearchParams(new URL(invitation).hash.slice(1)).get('invite');
  assert.equal((await agent('/api/manage/register','POST',{
    email:'workflow-agent@example.test',password,invite
  })).status,201);
  assert.equal((await agent('/api/manage/accounts/'+first+'/workflow')).status,200);
  assert.equal((await agent('/api/manage/accounts/'+first+'/workflow','PATCH',{terms:[]})).status,403);
  const state='/api/manage/accounts/'+first+'/conversations/'+room+'/workflow';
  assert.deepEqual((await agent(state,'PATCH',{priority:1,status:'in-progress'})).result,
    {priority:1,status:'in-progress'});
  assert.equal((await agent('/api/manage/accounts/'+first+'/conversations/'+otherRoom+'/workflow')).status,404);
  assert.equal((await agent('/api/manage/accounts/'+second)).status,404);
});
