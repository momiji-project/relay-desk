import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.mjs';
import { Store } from '../store.mjs';
import { fixture } from './support.mjs';
import pagesWorker from '../cloud/pages-worker.mjs';

function browser(url) {
  const jar=new Map();
  const request=async (route,method='GET',body) => {
    const headers={cookie:[...jar].map(([key,value])=>key+'='+value).join('; ')};
    if(method!=='GET') headers.Origin=url;
    if(body!==undefined) headers['Content-Type']='application/json';
    const response=await fetch(url+route,{
      method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:'manual'
    });
    for(const cookie of response.headers.getSetCookie()) {
      const [key,value]=cookie.split(';')[0].split('=');
      if(value) jar.set(key,value); else jar.delete(key);
    }
    return {
      status:response.status,
      result:(response.headers.get('content-type')||'').includes('json')?await response.json():await response.text()
    };
  };
  request.cookie=()=>[...jar].map(([key,value])=>key+'='+value).join('; ');
  return request;
}

const ownerEmail='platform-owner@gmail.com';
const providers={
  enabled:['google'],
  async start(_name,callback,flow) {
    return callback+'?code=owner-code&state='+flow.state;
  },
  async finish() {
    return {sub:'owner-business-invite-subject',email:ownerEmail,email_verified:true};
  }
};

async function authenticateOwner(request,url) {
  const start=await request('/auth/google/start','POST',{siteOwner:true});
  assert.equal(start.status,200);
  const callback=new URL(start.result.location);
  const result=await request(callback.pathname+callback.search);
  assert.equal(result.status,303);
  assert.equal(result.result,'');
}

async function persistedFixture(options={}) {
  const directory=await mkdtemp(join(tmpdir(),'towanote-owner-invite-'));
  const dbFile=join(directory,'test.sqlite');
  const provisional=createServer().listen(0,'127.0.0.1');
  await once(provisional,'listening');
  const port=provisional.address().port;
  await new Promise(resolve=>provisional.close(resolve));
  const url='http://127.0.0.1:'+port;
  const server=createApp({baseUrl:url,dbFile,demo:false,...options});
  server.listen(port,'127.0.0.1');
  await once(server,'listening');
  return {url,dbFile,async stop() {
    await new Promise(resolve=>{
      server.close(resolve);
      server.closeAllConnections();
    });
    await rm(directory,{recursive:true,force:true});
  }};
}

test('Pagesの管理画面は本番も体験版もHTMLを再検証して更新済みの配布物を読む',async ()=>{
  const origin='https://towanote.example';
  const routes=[];
  const env={BASE_URL:origin,DEMO_SIGNING_KEY:'test-demo-signing-key',
    ASSETS:{fetch(request) {
      routes.push(new URL(request.url).pathname);
      return new Response('console',{headers:{'Cache-Control':'public, max-age=14400'}});
    }}};
  for (const path of ['/owner','/manage','/demo/owner/','/demo/manage/']) {
    const response=await pagesWorker.fetch(new Request(origin+path),env);
    assert.equal(await response.text(),'console');
    assert.equal(response.headers.get('cache-control'),'no-cache');
  }
  assert.deepEqual(routes,['/owner','/manage','/owner','/manage']);
  const disabled=await pagesWorker.fetch(new Request(origin+'/demo/owner'),{...env,DEMO_SIGNING_KEY:''});
  assert.equal(disabled.status,503);
});

test('サイトオーナーのBusiness招待は秘密値を公開せず、登録を原子的に一度だけ成立させる',async t=>{
  const bootstrap='legacy-private-bootstrap';
  const {url,dbFile,stop}=await persistedFixture({
    operatorBootstrapCode:bootstrap,siteOwnerEmail:ownerEmail,providers
  });
  t.after(stop);
  const anonymous=browser(url);
  assert.equal((await anonymous('/api/owner/business-invites')).status,401);
  assert.equal((await anonymous('/api/owner/business-invites','POST',{name:'不可',reason:'不可'})).status,401);

  const legacy=browser(url);
  const password='a sufficiently long test password';
  assert.equal((await legacy('/api/manage/register','POST',{
    email:'legacy@example.test',password,invite:bootstrap
  })).status,201);
  assert.equal((await legacy('/api/owner/business-invites','POST',{name:'不可',reason:'不可'})).status,401);

  const owner=browser(url);
  await authenticateOwner(owner,url);
  const createdAt=Date.now();
  const issued=await owner('/api/owner/business-invites','POST',{
    name:'原子登録Business',reason:'閉鎖招待の検証'
  });
  assert.equal(issued.status,201);
  assert.match(issued.result.id,/^[\w-]{1,64}$/);
  assert.ok(issued.result.expires-createdAt>=48*60*60*1000-2_000);
  assert.ok(issued.result.expires-createdAt<=48*60*60*1000+2_000);
  const invitationUrl=new URL(issued.result.url);
  assert.equal(invitationUrl.origin,url);
  assert.equal(invitationUrl.pathname,'/manage');
  const invite=new URLSearchParams(invitationUrl.hash.slice(1)).get('invite');
  assert.ok(invite);

  const listBefore=(await owner('/api/owner/business-invites')).result.items;
  const pending=listBefore.find(item=>item.id===issued.result.id);
  assert.deepEqual(pending,{
    id:issued.result.id,name:'原子登録Business',created:pending.created,
    expires:issued.result.expires,status:'pending',account:null
  });
  assert.equal(JSON.stringify(listBefore).includes(invite),false);
  assert.equal(JSON.stringify(listBefore).includes('legacy@example.test'),false);
  assert.equal((await owner('/api/owner/businesses')).result.items.length,0);

  assert.deepEqual((await anonymous('/api/manage/invitation','POST',{invite})).result,{
    ok:true,kind:'business-owner',businessName:'原子登録Business',expires:issued.result.expires
  });
  const duplicate=await anonymous('/api/manage/register','POST',{
    email:'legacy@example.test',password,invite
  });
  assert.equal(duplicate.status,409);
  assert.equal((await anonymous('/api/manage/invitation','POST',{invite})).status,200);
  assert.equal((await owner('/api/owner/businesses')).result.items.length,0);

  const first=browser(url);
  assert.equal((await first('/api/manage/register','POST',{
    email:'first-business@example.test',password,invite
  })).status,201);
  assert.deepEqual((await first('/api/manage/accounts')).result.accounts.map(item=>({name:item.name,role:item.role})),[
    {name:'原子登録Business',role:'owner'}
  ]);
  assert.equal((await anonymous('/api/manage/invitation','POST',{invite})).status,404);
  assert.equal((await owner('/api/owner/business-invites')).result.items
    .find(item=>item.id===issued.result.id).status,'claimed');
  assert.equal((await owner('/api/owner/businesses')).result.items[0].name,'原子登録Business');

  const racing=await owner('/api/owner/business-invites','POST',{
    name:'競合Business',reason:'同時登録の検証'
  });
  const racingInvite=new URLSearchParams(new URL(racing.result.url).hash.slice(1)).get('invite');
  const competitors=await Promise.all([
    browser(url)('/api/manage/register','POST',{email:'race@example.test',password,invite:racingInvite}),
    browser(url)('/api/manage/register','POST',{email:'race@example.test',password,invite:racingInvite})
  ]);
  assert.deepEqual(competitors.map(item=>item.status).sort((a,b)=>a-b),[201,403]);

  const revoked=await owner('/api/owner/business-invites','POST',{
    name:'取消Business',reason:'取消前提の検証'
  });
  const revokedInvite=new URLSearchParams(new URL(revoked.result.url).hash.slice(1)).get('invite');
  assert.equal((await owner('/api/owner/business-invites/'+revoked.result.id,'PATCH',{
    revoked:true,reason:'発行対象の変更'
  })).status,200);
  assert.equal((await anonymous('/api/manage/invitation','POST',{invite:revokedInvite})).status,404);
  assert.equal((await owner('/api/owner/business-invites/'+revoked.result.id,'PATCH',{
    revoked:true,reason:'二重取消'
  })).status,409);

  const expired=await owner('/api/owner/business-invites','POST',{
    name:'期限切れBusiness',reason:'期限判定の検証'
  });
  const expiredInvite=new URLSearchParams(new URL(expired.result.url).hash.slice(1)).get('invite');
  const probe=new Store(dbFile,'live');
  probe.run('UPDATE site_owner_business_invites SET expires=? WHERE id=?',Date.now()-1,expired.result.id);
  probe.db.close();
  assert.equal((await anonymous('/api/manage/invitation','POST',{invite:expiredInvite})).status,404);
  assert.equal((await anonymous('/api/manage/register','POST',{
    email:'expired@example.test',password,invite:expiredInvite
  })).status,403);
  assert.equal((await owner('/api/owner/business-invites')).result.items
    .find(item=>item.id===expired.result.id).status,'expired');

  const oldest=await owner('/api/owner/business-invites','POST',{
    name:'過去ページの有効な招待',reason:'ページをまたぐ取消の検証'
  });
  const pagination=new Store(dbFile,'live');
  const later=Date.now()+1_000;
  try {
    pagination.transaction(()=>{
      for (let index=0;index<201;index++) {
        pagination.run(`INSERT INTO site_owner_business_invites(id,hash,name,created,expires)
          VALUES (?,?,?,?,?)`,'page-invite-'+index,(index+1).toString(16).padStart(64,'0'),
        '試験用招待 '+index,later+index,later+60_000);
      }
    });
  } finally { pagination.db.close(); }
  const firstPage=(await owner('/api/owner/business-invites')).result;
  assert.equal(firstPage.items.length,50);
  assert.equal(firstPage.more,true);
  const oldPage=(await owner('/api/owner/business-invites?offset=200')).result;
  assert.equal(oldPage.items.find(item=>item.id===oldest.result.id)?.status,'pending');
  assert.equal((await owner('/api/owner/business-invites/'+oldest.result.id,'PATCH',{
    revoked:true,reason:'過去ページからの取り消し'
  })).status,200);

  const audit=(await owner('/api/owner/audit')).result.items;
  assert.ok(audit.some(item=>item.code==='invite-issued'));
  assert.ok(audit.some(item=>item.code==='invite-revoked'));
  assert.ok(audit.some(item=>item.code==='business-created'));
  const auditJson=JSON.stringify(audit);
  assert.equal(auditJson.includes(invite),false);
  assert.equal(auditJson.includes('first-business@example.test'),false);
});

test('Business招待の書込はbody待機後にもサイトオーナーセッションを再確認し、demoでは閉じる',async t=>{
  const {url,stop}=await fixture({demo:false,siteOwnerEmail:ownerEmail,providers});
  t.after(stop);
  const owner=browser(url);
  await authenticateOwner(owner,url);
  const cookie=owner.cookie();
  const encoder=new TextEncoder();
  let finish;
  const body=new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('{"name":"中断対象Business",'));
      finish=()=>{
        controller.enqueue(encoder.encode('"reason":"セッション失効検証"}'));
        controller.close();
      };
    }
  });
  const pending=fetch(url+'/api/owner/business-invites',{
    method:'POST',duplex:'half',redirect:'manual',body,
    headers:{Origin:url,'Content-Type':'application/json',cookie}
  });
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal((await owner('/api/owner/logout','POST',{})).status,200);
  finish();
  const aborted=await pending;
  assert.equal(aborted.status,401);
  await authenticateOwner(owner,url);
  assert.equal((await owner('/api/owner/business-invites')).result.items.length,0);

  const demoFixture=await fixture();
  t.after(demoFixture.stop);
  const demoOwner=browser(demoFixture.url);
  assert.equal((await demoOwner('/api/owner/demo','POST',{})).status,200);
  assert.equal((await demoOwner('/api/owner/business-invites')).status,404);
  assert.equal((await demoOwner('/api/owner/business-invites','POST',{
    name:'demo',reason:'demo'
  })).status,404);
  assert.equal((await demoOwner('/api/owner/business-invites/not-found','PATCH',{
    revoked:true,reason:'demo'
  })).status,404);
});
