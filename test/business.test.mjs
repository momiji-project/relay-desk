import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './support.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../store.mjs';
import { createBusiness } from '../business.mjs';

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

async function scenario(t,options) {
  const {url,stop} = await fixture(options);
  t.after(stop);
  const makeVisitor = () => browser(url);
  const demo = async id => {
    const request = makeVisitor();
    assert.equal((await request('/api/demo','POST',{id})).status,200);
    return request;
  };
  const operator = makeVisitor();
  assert.equal((await operator('/api/manage/demo','POST',{username:'admin',password:'0000'})).status,200);
  const accounts = (await operator('/api/manage/accounts')).result.accounts;
  return {url,operator,account:accounts[0].id,accounts,demo,makeVisitor};
}

test('配信確認は対象集合に固定され、購読停止後の古い確認では送信しない',async t => {
  const {operator,account,demo} = await scenario(t);
  const [aki,nao] = await Promise.all([demo('aki'),demo('nao')]);
  const contact = request => request('/api/official-accounts/'+account+'/contact','POST',{});
  const first = (await contact(aki)).result.room;
  const second = (await contact(nao)).result.room;
  assert.equal((await aki('/api/inbox')).result.find(row=>row.id===first).business,true);
  assert.equal((await nao('/api/inbox')).result.find(row=>row.id===second).business,true);

  const endpoint = '/api/manage/accounts/'+account+'/campaigns';
  const draft = await operator(endpoint,'POST',{
    body:'配信テスト',card:{url:'https://example.test/notice',label:'詳細を見る',image:'',alt:''},
    audience:{kind:'all-direct'}
  });
  assert.equal(draft.status,201);
  const id = draft.result.campaign.id;
  const preview = await operator(endpoint+'/'+id+'/preview','POST');
  assert.equal(preview.result.count,2);
  assert.deepEqual(preview.result.rooms.map(room=>room.id).sort(),[first,second].sort());

  const menu = '/api/rooms/'+second+'/business-menu';
  assert.deepEqual((await nao(menu)).result.items,[]);
  assert.equal((await nao(menu)).result.subscribed,true);
  assert.equal((await nao(menu,'PATCH',{subscribed:false})).result.subscribed,false);
  assert.equal((await operator(endpoint+'/'+id+'/send','POST',{token:preview.result.token})).status,409);
  const fresh = await operator(endpoint+'/'+id+'/preview','POST');
  assert.equal(fresh.result.count,1);
  const sent = await operator(endpoint+'/'+id+'/send','POST',{token:fresh.result.token});
  assert.equal(sent.result.campaign.status,'sent');
  assert.equal(sent.result.campaign.count,1);
  assert.deepEqual((await operator(endpoint+'/'+id+'/send','POST',{token:fresh.result.token})).result,sent.result);

  const firstHistory = (await aki('/api/rooms/'+first+'/messages')).result.rows;
  assert.equal(firstHistory.filter(row=>row.business?.campaign===id).length,1);
  assert.equal(firstHistory.find(row=>row.business?.campaign===id).business.card.url,'https://example.test/notice');
  assert.equal((await nao('/api/rooms/'+second+'/messages')).result.rows.some(row=>row.business?.campaign===id),false);
  const listing = (await operator(endpoint)).result;
  assert.equal(listing.historyCount,1);
  assert.equal(listing.campaigns[0].count,1);
});

test('リッチメニューのエリア、表示期間、背景画像の所属・保持条件が連動する',async t=>{
  const temp=await mkdtemp(join(tmpdir(),'towanote-rich-menu-'));
  const dbFile=join(temp,'db.sqlite');
  try {
    const {operator,account,demo}=await scenario(t,{dbFile,media:false});
    const settings='/api/manage/accounts/'+account+'/menu';
    const aki=await demo('aki');
    const nao=await demo('nao');
    const official=(await aki('/api/official-accounts/'+account+'/contact','POST',{})).result.room;
    const menu='/api/rooms/'+official+'/business-menu';
    const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
    const asset=(await operator('/api/manage/accounts/'+account+'/assets','POST',pixel,{'Content-Type':'image/png'})).result.id;
    const assetUrl='/api/business/assets/'+asset;
    const value={title:'メニューの検証',layout:'banner',background:asset,enabled:true,openByDefault:true,items:[
      {action:'link',label:'案内',url:'https://example.test/article'},
      {action:'text',label:'ご相談',text:'こんにちは'},
      {action:'none',label:'装飾'}
    ]};
    assert.equal((await operator(settings,'PATCH',{...value,items:value.items.slice(0,2)})).status,400);
    assert.equal((await operator(settings,'PATCH',{...value,background:'unowned'})).status,404);
    assert.equal((await operator(settings,'PATCH',{...value,startsAt:Date.now()+60_000})).status,200);
    assert.deepEqual((await aki(menu)).result.items,[]);
    assert.equal((await aki(assetUrl)).status,404);
    assert.equal((await operator(settings,'PATCH',value)).status,200);
    const visible=(await aki(menu)).result;
    assert.equal(visible.title,value.title);
    assert.deepEqual(visible.items.map(item=>item.action),['link','text','none']);
    assert.equal(visible.background,asset);
    assert.equal(visible.openByDefault,true);
    assert.equal((await aki(assetUrl)).status,200);
    assert.equal((await nao(assetUrl)).status,404);
    const store=new Store(dbFile,'demo');
    try {
      store.run('UPDATE business_assets SET created=1 WHERE id=?',asset);
      await createBusiness({store}).sweep();
    } finally { store.db.close(); }
    assert.equal((await aki(assetUrl)).status,200);
    assert.equal((await operator(settings,'PATCH',{...value,enabled:false})).status,200);
    assert.equal((await aki(assetUrl)).status,404);
  } finally {
    t.after(()=>rm(temp,{recursive:true,force:true}));
  }
});

test('アカウント境界・一般DM境界・画像の受信者境界を越えない',async t => {
  const {operator,account,demo} = await scenario(t);
  const [aki,nao,mina] = await Promise.all([demo('aki'),demo('nao'),demo('mina')]);
  const official = (await aki('/api/official-accounts/'+account+'/contact','POST',{})).result.room;
  const privateRoom = (await aki('/api/dm','POST',{peer:'nao'})).result.room;
  const endpoint = '/api/manage/accounts/'+account+'/campaigns';
  assert.equal((await operator(endpoint,'POST',{
    body:'漏れてはいけない',card:{},audience:{kind:'direct',room:privateRoom}
  })).status,404);

  const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  const upload = await operator('/api/manage/accounts/'+account+'/assets','POST',pixel,{'Content-Type':'image/png'});
  assert.equal(upload.status,201);
  const asset = upload.result.id;
  const menu = await operator('/api/manage/accounts/'+account+'/menu','PATCH',{items:[{
    label:'作品一覧',url:'https://example.test/menu',image:asset,alt:'作品一覧'
  }]});
  assert.equal(menu.result.imageEnabled,true);
  assert.equal((await aki('/api/business/assets/'+asset)).status,200);
  assert.equal((await nao('/api/business/assets/'+asset)).status,404);
  await operator('/api/manage/accounts/'+account+'/menu','PATCH',{items:[]});
  assert.equal((await aki('/api/business/assets/'+asset)).status,404);
  await operator('/api/manage/accounts/'+account+'/menu','PATCH',{items:[{
    label:'作品一覧',url:'https://example.test/menu',image:asset,alt:'作品一覧'
  }]});
  const draft = await operator(endpoint,'POST',{
    body:'画像付き案内',card:{url:'https://example.test/item',label:'作品',image:asset,alt:'作品の案内画像'},
    audience:{kind:'direct',room:official}
  });
  const id = draft.result.campaign.id;
  const preview = await operator(endpoint+'/'+id+'/preview','POST');
  await operator(endpoint+'/'+id+'/send','POST',{token:preview.result.token});
  const row = (await aki('/api/rooms/'+official+'/messages')).result.rows.find(item=>item.business?.campaign===id);
  assert.equal(row.business.card.image,asset);
  assert.equal((await aki('/api/business/assets/'+asset)).status,200);
  assert.equal((await nao('/api/business/assets/'+asset)).status,404);
  assert.equal((await mina('/api/business/assets/'+asset)).status,404);

  const group = (await operator('/api/manage/accounts/'+account+'/groups','POST',{title:'会員案内',description:'',visibility:'public'})).result.room;
  assert.equal((await aki('/api/rooms/'+group+'/join','POST')).status,200);
  assert.equal((await aki('/api/rooms/'+group+'/business-menu')).result.subscribed,null);
  assert.equal((await aki('/api/rooms/'+group+'/business-menu','PATCH',{subscribed:false})).status,403);
  assert.equal((await aki('/api/inbox')).result.find(item=>item.id===group).business,true);
  const groupDraft = (await operator(endpoint,'POST',{
    body:'グループ配信',card:{},audience:{kind:'group',room:group}
  })).result.campaign;
  const groupPreview = await operator(endpoint+'/'+groupDraft.id+'/preview','POST');
  assert.equal(groupPreview.result.count,1);
  assert.equal(groupPreview.result.rooms[0].count,1);
  await aki('/api/rooms/'+group+'/leave','POST');
  assert.equal((await operator(endpoint+'/'+groupDraft.id+'/send','POST',{token:groupPreview.result.token})).status,409);
});

test('Business作品案内はアカウント境界・停止状態・URL制約を守り利用者側へ反映する',async t => {
  const temp=await mkdtemp(join(tmpdir(),'towanote-business-articles-'));
  const dbFile=join(temp,'db.sqlite');
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const {operator,account,accounts,demo}=await scenario(t,{dbFile});
  const other=accounts.find(item=>item.id!==account).id;
  const member=await demo('aki');
  const outsider=await demo('nao');
  const room=(await operator('/api/manage/accounts/'+account+'/groups','POST',{
    title:'作品案内ルーム',description:'',visibility:'public'
  })).result.room;
  assert.equal((await member('/api/rooms/'+room+'/join','POST')).status,200);
  const business='/api/manage/accounts/'+account+'/groups/'+room+'/articles';
  const publicArticles='/api/rooms/'+room+'/articles';
  assert.deepEqual((await operator(business)).result,{items:[],canManage:true});
  assert.equal((await member(publicArticles)).result.items[0].id,'sample-article');
  assert.equal((await operator(business,'POST',{title:'HTTP',url:'http://codoc.jp/items/1'})).status,400);
  assert.equal((await operator(business,'POST',{title:'別ホスト',url:'https://example.test/items/1'})).status,400);
  assert.equal((await operator(business,'POST',{title:'認証情報',url:'https://user:pass@codoc.jp/items/1'})).status,400);
  const created=await operator(business,'POST',{title:'限定記事',url:'https://codoc.jp/items/1'});
  assert.equal(created.status,201);
  assert.equal(created.result.article.provider,'codoc');
  assert.equal((await operator(business,'POST',{title:'重複',url:'https://codoc.jp/items/1'})).status,409);
  assert.equal((await operator('/api/manage/accounts/'+other+'/groups/'+room+'/articles')).status,404);
  assert.deepEqual((await member(publicArticles)).result.items.map(item=>item.id),[created.result.article.id]);

  const database=new Store(dbFile,'demo');
  try {
    database.run('INSERT INTO site_owner_paused_groups VALUES (?,?,?)',room,'test',Date.now());
    assert.equal((await outsider('/api/rooms/'+room+'/join','POST')).status,403);
    assert.equal((await operator(business)).status,200);
    const whileGroupPaused=await operator(business,'POST',{title:'停止中ルームの作品',url:'https://codoc.jp/items/2'});
    assert.equal(whileGroupPaused.status,201);
    assert.equal((await operator(business+'/'+whileGroupPaused.result.article.id,'PATCH',{remove:true})).status,200);
    database.run('DELETE FROM site_owner_paused_groups WHERE room=?',room);
    database.run('INSERT INTO site_owner_paused_businesses VALUES (?,?,?)',account,'test',Date.now());
    assert.deepEqual((await operator(business)).result,{
      items:[created.result.article],canManage:true,publishingPaused:true
    });
    assert.equal((await operator(business,'POST',{title:'停止中の新規作品',url:'https://codoc.jp/items/3'})).status,409);
    assert.equal((await operator(business+'/'+created.result.article.id,'PATCH',{remove:true})).status,200);
    database.run('DELETE FROM site_owner_paused_businesses WHERE account=?',account);
  } finally { database.db.close(); }

  assert.deepEqual((await operator(business)).result,{items:[],canManage:true});
  assert.equal((await member(publicArticles)).result.items[0].id,'sample-article');
});

test('agentは配信設定を参照できるが変更・送信はできない',async t => {
  const bootstrap = 'TowaNote-business-owner-bootstrap';
  const {url,stop} = await fixture({demo:false,operatorBootstrapCode:bootstrap});
  t.after(stop);
  const owner = browser(url);
  const agent = browser(url);
  const password = 'a unique synthetic passphrase';
  assert.equal((await owner('/api/manage/register','POST',{
    email:'business-owner@example.test',password,invite:bootstrap
  })).status,201);
  const account = (await owner('/api/manage/accounts','POST',{name:'配信窓口'})).result.account.id;
  const invitation = (await owner('/api/manage/accounts/'+account+'/invites','POST',{role:'agent'})).result.url;
  const invite = new URLSearchParams(new URL(invitation).hash.slice(1)).get('invite');
  assert.equal((await agent('/api/manage/register','POST',{
    email:'business-agent@example.test',password,invite
  })).status,201);
  const root = '/api/manage/accounts/'+account;
  assert.equal((await agent(root+'/campaigns')).status,200);
  assert.equal((await agent(root+'/menu')).status,200);
  assert.equal((await agent(root+'/campaigns','POST',{
    body:'禁止される下書き',card:{},audience:{kind:'all-direct'}
  })).status,403);
  assert.equal((await agent(root+'/menu','PATCH',{items:[]})).status,403);
  const room=(await owner(root+'/groups','POST',{title:'共同運用ルーム',description:''})).result.room;
  const articles=root+'/groups/'+room+'/articles';
  assert.deepEqual((await agent(articles)).result,{items:[],canManage:false});
  assert.equal((await agent(articles,'POST',{title:'変更不可',url:'https://codoc.jp/items/agent'})).status,403);
});

test('公開デモの画像予約はアカウント単位の10MiB上限を競合前に確保する',async t => {
  const {operator,account} = await scenario(t);
  const png = Buffer.alloc(2*1024*1024);
  Buffer.from('89504e470d0a1a0a','hex').copy(png);
  const endpoint = '/api/manage/accounts/'+account+'/assets';
  for (let index=0; index<5; index++) {
    assert.equal((await operator(endpoint,'POST',png,{'Content-Type':'image/png'})).status,201);
  }
  assert.equal((await operator(endpoint,'POST',Buffer.from('89504e470d0a1a0a','hex'),{
    'Content-Type':'image/png'
  })).status,413);
});

test('外部画像保存の失敗は非公開のまま保持し削除を再試行する',async t => {
  const temp=await mkdtemp(join(tmpdir(),'towanote-business-asset-failure-'));
  const dbFile=join(temp,'db.sqlite');
  t.after(()=>rm(temp,{recursive:true,force:true}));
  let allowDelete=false;
  let failedId='';
  const media={
    async put(id) {
      failedId=id;
      throw new Error('synthetic upload failure');
    },
    async get() { throw new Error('an incomplete asset must not be read'); },
    async delete(id) {
      assert.equal(id,failedId);
      if (!allowDelete) throw new Error('synthetic cleanup failure');
    }
  };
  const {operator,account}=await scenario(t,{dbFile,media});
  const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
  const failed=await operator('/api/manage/accounts/'+account+'/assets','POST',pixel,{'Content-Type':'image/png'});
  assert.equal(failed.status,500);
  assert.equal((await operator('/api/manage/accounts/'+account+'/assets/'+failedId)).status,404);

  const database=new Store(dbFile,'demo');
  try {
    assert.deepEqual({...database.get('SELECT id,ready,body FROM business_assets WHERE id=?',failedId)}, {
      id:failedId,ready:2,body:null
    });
    allowDelete=true;
    await createBusiness({store:database,media}).sweep();
    assert.equal(database.get('SELECT 1 FROM business_assets WHERE id=?',failedId),undefined);
  } finally { database.db.close(); }
});

test('外部ストレージ削除中は未使用画像を隠し、設定の欠落で参照を失わない',async t => {
  const temp=await mkdtemp(join(tmpdir(),'towanote-business-asset-sweep-'));
  const dbFile=join(temp,'db.sqlite');
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const deleted=[];
  let allowDelete=false;
  const media={
    async put() {},
    async get() { return null; },
    async delete(id) {
      if (!allowDelete) throw new Error('synthetic provider failure');
      deleted.push(id);
    }
  };
  const {operator,account}=await scenario(t,{dbFile,media});
  const database=new Store(dbFile,'demo');
  try {
    const readyId='ready-asset';
    const pendingId='pending-asset';
    database.run('INSERT INTO business_assets VALUES (?,?,?,?,?,1,NULL)',readyId,account,'image/png',8,1);
    database.run('INSERT INTO business_assets VALUES (?,?,?,?,?,0,NULL)',pendingId,account,'image/png',8,1);
    await createBusiness({store:database}).sweep();
    assert.equal(database.get('SELECT ready FROM business_assets WHERE id=?',readyId)?.ready,1);
    const business=createBusiness({store:database,media});
    await business.sweep();
    assert.deepEqual(database.all('SELECT id,ready FROM business_assets ORDER BY id').map(row=>({...row})),[
      {id:pendingId,ready:2},{id:readyId,ready:2}
    ]);
    allowDelete=true;
    await business.sweep();
    assert.deepEqual(deleted.sort(),[pendingId,readyId]);
    assert.deepEqual(database.all('SELECT id FROM business_assets WHERE id IN (?,?)',pendingId,readyId),[]);
  } finally { database.db.close(); }
});
