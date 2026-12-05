import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './support.mjs';

function browser(url) {
  const jar = new Map();
  return async (route,method='GET',body) => {
    const headers = {cookie:[...jar].map(([key,value])=>key+'='+value).join('; ')};
    if (method !== 'GET') headers.Origin = url;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(url+route,{method,headers,
      body:body===undefined?undefined:JSON.stringify(body),redirect:'manual'});
    for (const cookie of response.headers.getSetCookie()) {
      const [name,value] = cookie.split(';')[0].split('=');
      if (value) jar.set(name,value); else jar.delete(name);
    }
    return {status:response.status,result:await response.json()};
  };
}

async function setup(t) {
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

test('挨拶は設定後に新しく開いた公式個別チャットへ一度だけ届く',async t=>{
  const {operator,account,visitor}=await setup(t);
  const root='/api/manage/accounts/'+account;
  assert.deepEqual((await operator(root+'/settings')).result,
    {mode:'chat',greetingEnabled:false,greeting:''});

  const aki=await visitor('aki');
  const oldRoom=(await aki('/api/official-accounts/'+account+'/contact','POST',{})).result.room;
  assert.equal((await operator(root+'/settings','PATCH',{
    mode:'chat',greetingEnabled:true,greeting:'お問い合わせありがとうございます。'
  })).status,200);
  await aki('/api/official-accounts/'+account+'/contact','POST',{});
  assert.equal((await aki('/api/rooms/'+oldRoom+'/messages')).result.rows.length,0);

  const nao=await visitor('nao');
  const [first,duplicate]=await Promise.all([
    nao('/api/official-accounts/'+account+'/contact','POST',{}),
    nao('/api/official-accounts/'+account+'/contact','POST',{})
  ]);
  assert.equal(first.status,200);
  assert.equal(duplicate.status,200);
  assert.equal(duplicate.result.room,first.result.room);
  const rows=(await nao('/api/rooms/'+first.result.room+'/messages')).result.rows;
  assert.equal(rows.filter(row=>row.body==='お問い合わせありがとうございます。').length,1);
  assert.notEqual(rows.find(row=>row.body==='お問い合わせありがとうございます。').uid,'nao');
});

test('あとからNGワードに該当した挨拶を送らず、新規相談は開ける',async t=>{
  const {operator,account,visitor}=await setup(t);
  const root='/api/manage/accounts/'+account;
  const greeting={mode:'chat',greetingEnabled:true,greeting:'ご予約コードをご確認ください。'};
  assert.equal((await operator(root+'/settings','PATCH',greeting)).status,200);
  assert.equal((await operator(root+'/workflow','PATCH',{terms:[{term:'予約コード',scope:'direct'}]})).status,200);
  assert.equal((await operator(root+'/settings','PATCH',greeting)).status,400);
  const visitorSession=await visitor('aki');
  const contact=await visitorSession('/api/official-accounts/'+account+'/contact','POST',{});
  assert.equal(contact.status,200);
  assert.deepEqual((await visitorSession('/api/rooms/'+contact.result.room+'/messages')).result.rows,[]);
});

test('配信専用モードは対象Businessの手動送信と編集だけを止める',async t=>{
  const {operator,account,visitor}=await setup(t);
  const root='/api/manage/accounts/'+account;
  const aki=await visitor('aki');
  const nao=await visitor('nao');
  const official=(await aki('/api/official-accounts/'+account+'/contact','POST',{})).result.room;
  const direct=(await aki('/api/dm','POST',{peer:'nao'})).result.room;
  assert.equal((await aki('/api/rooms/'+official+'/messages','POST',{body:'切替前',request:crypto.randomUUID()})).status,201);
  const original=(await aki('/api/rooms/'+official+'/messages')).result.rows.at(-1);

  const group=(await operator(root+'/groups','POST',{title:'配信専用の確認',description:'',visibility:'public'})).result.room;
  assert.equal((await aki('/api/rooms/'+group+'/join','POST')).status,200);
  const changed=await operator(root+'/settings','PATCH',{
    mode:'broadcast',greetingEnabled:false,greeting:''
  });
  assert.deepEqual(changed.result,{mode:'broadcast',greetingEnabled:false,greeting:''});
  assert.equal((await operator(root+'/conversations/'+official)).result.mode,'broadcast');

  assert.equal((await aki('/api/rooms/'+official+'/messages','POST',{body:'送れない',request:crypto.randomUUID()})).status,409);
  assert.equal((await aki('/api/rooms/'+group+'/messages','POST',{body:'送れない',request:crypto.randomUUID()})).status,409);
  assert.equal((await operator(root+'/conversations/'+official,'POST',{body:'運用者の手動送信'})).status,409);
  assert.equal((await aki('/api/messages/'+original.id+'/edit','PATCH',{body:'編集できない'})).status,409);
  assert.equal((await aki('/api/rooms/'+direct+'/messages','POST',{body:'通常DMは送れる',request:crypto.randomUUID()})).status,201);

  assert.equal((await operator(root+'/settings','PATCH',{
    mode:'chat',greetingEnabled:false,greeting:''
  })).status,200);
  assert.equal((await operator(root+'/conversations/'+official)).result.mode,'chat');
  assert.equal((await aki('/api/rooms/'+official+'/messages','POST',{body:'再開後',request:crypto.randomUUID()})).status,201);
});

test('設定はアカウント境界と管理権限を越えない',async t=>{
  const bootstrap='TowaNote-settings-bootstrap';
  const {url,stop}=await fixture({demo:false,operatorBootstrapCode:bootstrap});
  t.after(stop);
  const owner=browser(url);
  const agent=browser(url);
  const password='a unique synthetic passphrase';
  assert.equal((await owner('/api/manage/register','POST',{
    email:'settings-owner@example.test',password,invite:bootstrap
  })).status,201);
  const account=(await owner('/api/manage/accounts','POST',{name:'相談窓口'})).result.account.id;
  const invitation=(await owner('/api/manage/accounts/'+account+'/invites','POST',{role:'agent'})).result.url;
  const invite=new URLSearchParams(new URL(invitation).hash.slice(1)).get('invite');
  assert.equal((await agent('/api/manage/register','POST',{
    email:'settings-agent@example.test',password,invite
  })).status,201);
  const endpoint='/api/manage/accounts/'+account+'/settings';
  assert.equal((await agent(endpoint)).status,200);
  assert.equal((await agent(endpoint,'PATCH',{mode:'broadcast',greetingEnabled:false,greeting:''})).status,403);
  const readEndpoint='/api/manage/accounts/'+account+'/read-settings';
  assert.deepEqual((await owner(readEndpoint)).result,{readVisibility:'mutual'});
  assert.deepEqual((await owner(readEndpoint,'PATCH',{readVisibility:'operator-only'})).result,
    {readVisibility:'operator-only'});
  assert.equal((await agent(readEndpoint,'PATCH',{readVisibility:'off'})).status,403);
  assert.equal((await owner('/api/manage/accounts/unknown/settings')).status,404);
});
