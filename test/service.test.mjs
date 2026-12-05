import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture } from './support.mjs';
import { Store } from '../store.mjs';

function browser(url) {
  const jar = new Map();
  return async (route,method='GET',body) => {
    const headers = {cookie:[...jar].map(([k,v])=>k+'='+v).join('; ')};
    if (method!=='GET') headers.Origin = url;
    if (body!==undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(url+route,{method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:'manual'});
    for (const cookie of res.headers.getSetCookie()) {
      const [name,value] = cookie.split(';')[0].split('=');
      if (value) jar.set(name,value); else jar.delete(name);
    }
    const result = (res.headers.get('content-type')||'').includes('json') ? await res.json() : await res.text();
    return {status:res.status,result,headers:res.headers};
  };
}
async function scenario(t, options) {
  const {url,stop} = await fixture(options);
  t.after(stop);
  return {url, makeVisitor:() => browser(url), async demo(id) {
    const req = browser(url);
    assert.equal((await req('/api/demo','POST',{id})).status,200);
    return req;
  }};
}

test('公開ルームの発見、参加後の履歴、退出後のアクセス範囲',async t => {
  const {demo,makeVisitor} = await scenario(t);
  const guest = makeVisitor();
  const aki = await demo('aki');
  const mina = await demo('mina');
  assert.equal((await guest('/api/discover')).status,401);
  const {result:{room}} = await aki('/api/rooms','POST',{title:'営業連絡',description:'日程を共有'});
  const roomUrl = '/api/rooms/'+room;
  const {result:{id}} = await aki(roomUrl+'/messages','POST',{body:'契約会議の持ち物'});
  const {result:found} = await mina('/api/discover?q='+encodeURIComponent('営業'));
  assert.equal(found.rooms[0].joined,0);
  assert.equal((await mina(roomUrl+'/messages')).status,404);
  assert.deepEqual((await mina('/api/search?q='+encodeURIComponent('契約会議'))).result,[]);
  assert.equal((await mina(roomUrl+'/join','POST')).status,200);
  assert.equal((await mina(roomUrl+'/messages')).result.rows[0].body,'契約会議の持ち物');
  assert.equal((await mina('/api/messages/'+id+'/save','POST',{enabled:true})).status,200);
  assert.equal((await mina('/api/saved')).result.length,1);
  assert.equal((await mina(roomUrl+'/leave','POST')).status,200);
  assert.equal((await mina(roomUrl+'/messages')).status,404);
  assert.deepEqual((await mina('/api/saved')).result,[]);
  assert.equal((await aki(roomUrl+'/leave','POST')).status,403);
});

test('1対1の参加者、管理権限、編集・削除に伴う表示更新',async t => {
  const {demo} = await scenario(t);
  const [aki,nao,mina] = await Promise.all(['aki','nao','mina'].map(demo));
  const [one,two] = await Promise.all([aki('/api/dm','POST',{peer:'nao'}),nao('/api/dm','POST',{peer:'aki'})]);
  const room = one.result.room;
  assert.equal(two.result.room,room);
  const chat = '/api/rooms/'+room;
  assert.equal((await mina(chat+'/join','POST')).status,404);
  assert.equal((await mina(chat+'/members')).status,404);
  const {result:{id}} = await aki(chat+'/messages','POST',{body:'個別の初稿'});
  const message = '/api/messages/'+id;
  assert.equal((await nao(message+'/edit','PATCH',{body:'改訂'})).status,403);
  assert.equal((await nao(message+'/delete','POST')).status,403);
  assert.equal((await aki(message+'/edit','PATCH',{body:'個別の更新'})).status,200);
  await nao(message+'/save','POST',{enabled:true});
  await nao(message+'/pin','POST',{enabled:true});
  await nao(message+'/reaction','POST',{enabled:true,emoji:'👍'});
  await nao(chat+'/messages','POST',{body:'確認しました',reply:id});
  assert.deepEqual((await mina('/api/search?q='+encodeURIComponent('個別の更新'))).result,[]);
  assert.equal((await nao(chat+'/pins')).result[0].id,id);
  assert.equal((await aki(message+'/delete','POST')).status,200);
  const {result:{rows}} = await nao(chat+'/messages');
  assert.equal(rows.find(row=>row.id===id).body,'');
  assert.equal(rows.at(-1).reply_body,null);
  assert.deepEqual((await nao(chat+'/pins')).result,[]);
  assert.deepEqual((await nao('/api/saved')).result,[]);
  assert.equal((await nao(message+'/reaction','POST',{enabled:true,emoji:'👍'})).status,404);
});

test('Google・LINEのコールバック後にセッションを発行し、ログアウトで終了する',async t => {
  const subjects = [];
  const providers = {
    enabled:['google','line'],
    async start(provider,callback,flow) {
      assert.ok(flow.verifier && flow.nonce);
      return callback+'?code='+provider+'&state='+flow.state;
    },
    async finish(provider,callback,url,flow) {
      assert.equal(url.searchParams.get('code'),provider);
      assert.equal(url.searchParams.get('state'),flow.state);
      assert.equal(url.pathname,new URL(callback).pathname);
      subjects.push(provider);
      return {sub:'provider-specific-fixture',name:provider};
    }
  };
  const {url,makeVisitor} = await scenario(t,{demo:false,workspaceCode:'team-code',providers});
  for (const provider of providers.enabled) {
    const req = makeVisitor();
    assert.equal((await req('/auth/'+provider+'/start','POST',{})).status,403);
    const start = await req('/auth/'+provider+'/start','POST',{code:'team-code'});
    const callback = start.result.location.slice(url.length);
    assert.equal((await req(callback)).headers.get('location'),'/');
    const me = (await req('/api/session')).result.me;
    assert.equal(me.provider,provider);
    assert.equal((await req(callback)).headers.get('location'),'/?login=cancelled');
    assert.equal((await req('/api/logout','POST')).status,200);
    assert.equal((await req('/api/inbox')).status,401);
  }
  assert.deepEqual(subjects,['google','line']);
});

test('体験モード用データベースを認証モードで開けない',async t => {
  const dir = await mkdtemp(join(tmpdir(),'relay-mode-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const db = join(dir,'chat.sqlite');
  const store = new Store(db,'demo');
  store.db.close();
  assert.throws(() => new Store(db,'live'),/separate database files/);
});

test('同じ下書きの再送は同じIDを返し、履歴は再起動後も保持される', async t => {
  const dir = await mkdtemp(join(tmpdir(),'relay-retry-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const dbFile = join(dir,'chat.sqlite');
  const first = await fixture({dbFile});
  const posted = {body:'障害時の確認メモ',request:'9a673976-828f-4d40-adf7-b893d3faee6b'};
  let mid;
  try {
    const req = browser(first.url);
    await req('/api/demo','POST',{id:'aki'});
    const sent = await req('/api/rooms/general/messages','POST',posted);
    assert.equal(sent.status,201);
    mid = sent.result.id;
  } finally { await first.stop(); }
  const second = await fixture({dbFile});
  try {
    const req = browser(second.url);
    await req('/api/demo','POST',{id:'aki'});
    const retried = await req('/api/rooms/general/messages','POST',posted);
    assert.equal(retried.status,200);
    assert.equal(retried.result.id,mid);
    const {result:{rows}} = await req('/api/rooms/general/messages');
    assert.equal(rows.filter(row=>row.body===posted.body).length,1);
  } finally { await second.stop(); }
});

test('古いメッセージを遡り、結果から移動できる。既読位置は後退しない',async t => {
  const {demo} = await scenario(t);
  const [poster,reader] = await Promise.all(['aki','nao'].map(demo));
  const room = '/api/rooms/general';
  const first = (await poster(room+'/messages','POST',{body:'4月分の共有資料'})).result.id;
  for (let index=0; index<54; index++) {
    assert.equal((await poster(room+'/messages','POST',{body:'更新 '+index})).status,201);
  }
  const recent = (await reader(room+'/messages')).result;
  assert.equal(recent.rows.length,50);
  assert.equal(recent.more,true);
  const page = (await reader(room+'/messages?before='+recent.rows[0].id)).result;
  assert.ok(page.rows.some(row=>row.id===first));
  const around = (await reader(room+'/messages?around='+first)).result;
  assert.ok(around.rows.some(row=>row.id===first));
  await reader(room+'/seen','POST',{id:recent.rows.at(-1).id});
  await reader(room+'/seen','POST',{id:first});
  assert.equal((await reader('/api/inbox')).result.find(row=>row.id==='general').unread,0);
});
