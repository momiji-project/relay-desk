import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './support.mjs';

function browser(url) {
  const jar = new Map();
  const request = async (route,method='GET',body,extra={}) => {
    const headers = {cookie:[...jar].map(([key,value])=>key+'='+value).join('; '),...extra};
    if (method !== 'GET' && !headers.Origin) headers.Origin = url;
    if (body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
    const payload = headers['Content-Type'] === 'application/json' ? JSON.stringify(body) : body;
    const response = await fetch(url+route,{method,headers,body:payload,redirect:'manual'});
    for (const cookie of response.headers.getSetCookie()) {
      const [name,value] = cookie.split(';')[0].split('=');
      if (value) jar.set(name,value); else jar.delete(name);
    }
    const result = (response.headers.get('content-type') || '').includes('json') ?
      await response.json() : await response.text();
    return {status:response.status,result};
  };
  request.cookie = () => [...jar].map(([key,value])=>key+'='+value).join('; ');
  return request;
}

const empty = {officialLineUrl:'',statusUrl:'',revision:0};
const configured = {
  officialLineUrl:'https://line.me/R/ti/p/%40towanote_demo',
  statusUrl:'https://status.towanote.example/service/availability'
};

test('継続連絡先はサイトオーナーだけが競合なく更新し、URLを監査へ記録しない',async t=>{
  const {url,stop} = await fixture();
  t.after(stop);
  const visitor = browser(url);
  const owner = browser(url);
  assert.deepEqual((await visitor('/api/session')).result.recovery,{officialLineUrl:'',statusUrl:''});
  assert.equal((await visitor('/api/owner/recovery')).status,401);
  assert.equal((await visitor('/api/owner/recovery','PUT',{...empty})).status,401);
  assert.equal((await owner('/api/owner/demo','POST',{})).status,200);
  assert.deepEqual((await owner('/api/owner/recovery')).result,empty);
  assert.equal((await owner('/api/owner/recovery','PUT',{...empty},{Origin:'https://cross-site.example'})).status,403);

  const invalid = [
    {officialLineUrl:'http://lin.ee/TowaDemo',statusUrl:configured.statusUrl,revision:0},
    {officialLineUrl:'https://lin.ee.evil.example/TowaDemo',statusUrl:configured.statusUrl,revision:0},
    {officialLineUrl:'https://line.me/R/ti/p/%40towanote?email=private',statusUrl:configured.statusUrl,revision:0},
    {officialLineUrl:'https://line.me/R/ti/p/@towanote',statusUrl:configured.statusUrl,revision:0},
    {officialLineUrl:configured.officialLineUrl,statusUrl:'https://127.0.0.1/status',revision:0},
    {officialLineUrl:configured.officialLineUrl,statusUrl:'https://user@status.example/public',revision:0},
    {officialLineUrl:configured.officialLineUrl,statusUrl:'https://status.example:8443/public',revision:0},
    {officialLineUrl:configured.officialLineUrl,statusUrl:'https://status.example:443',revision:0},
    {officialLineUrl:configured.officialLineUrl,statusUrl:'https://status.example/public?address=private',revision:0},
    {officialLineUrl:configured.officialLineUrl,statusUrl:'https://status.example?',revision:0},
    {officialLineUrl:configured.officialLineUrl,statusUrl:'https://status.example#',revision:0},
    {officialLineUrl:configured.officialLineUrl,statusUrl:'https://status.local/public',revision:0},
    {officialLineUrl:configured.officialLineUrl,statusUrl:'https://status.example/private%2Fmail',revision:0}
  ];
  for (const value of invalid) assert.equal((await owner('/api/owner/recovery','PUT',value)).status,400);
  assert.deepEqual((await owner('/api/owner/recovery')).result,empty);
  assert.equal((await owner('/api/owner/audit?q=recovery-updated')).result.items.length,0);

  const first = await owner('/api/owner/recovery','PUT',{...configured,revision:0});
  assert.deepEqual(first,{status:200,result:{...configured,revision:1}});
  const auditAfterFirst = (await owner('/api/owner/audit?q=recovery-updated')).result.items;
  assert.equal(auditAfterFirst.length,1);
  assert.deepEqual(auditAfterFirst[0],{
    kind:'owner',target:'site',code:'recovery-updated',reason:'継続連絡先設定を更新',at:auditAfterFirst[0].at
  });
  assert.equal(JSON.stringify(auditAfterFirst).includes('line.me'),false);
  assert.equal(JSON.stringify(auditAfterFirst).includes('status.towanote.example'),false);

  assert.deepEqual((await owner('/api/owner/recovery','PUT',{...configured,revision:1})).result,
    {...configured,revision:1});
  assert.equal((await owner('/api/owner/audit?q=recovery-updated')).result.items.length,1);

  const stale = await owner('/api/owner/recovery','PUT',{
    officialLineUrl:'https://lin.ee/TowaDemo',statusUrl:'',revision:0
  });
  assert.equal(stale.status,409);
  assert.deepEqual((await owner('/api/owner/recovery')).result,{...configured,revision:1});

  assert.deepEqual((await visitor('/api/session')).result.recovery,configured);
  const member = browser(url);
  assert.equal((await member('/api/demo','POST',{id:'aki'})).status,200);
  const contact = (await member('/api/contact')).result;
  assert.deepEqual(contact.recovery,configured);
  assert.deepEqual(Object.keys(contact).sort(),[
    'deliveryAvailable','email','outage','pendingEmail','recovery','updates','verified'
  ]);

  const shortLink = await owner('/api/owner/recovery','PUT',{
    officialLineUrl:'https://lin.ee/TowaDemo',statusUrl:'',revision:1
  });
  assert.deepEqual(shortLink.result,{officialLineUrl:'https://lin.ee/TowaDemo',statusUrl:'',revision:2});
  const cleared = await owner('/api/owner/recovery','PUT',{officialLineUrl:'',statusUrl:'',revision:2});
  assert.deepEqual(cleared.result,{officialLineUrl:'',statusUrl:'',revision:3});
  assert.equal((await owner('/api/owner/audit?q=recovery-updated')).result.items.length,3);
});

test('継続連絡先はワークスペースごとに初期化され、デモ間で共有されない',async t=>{
  const first = await fixture();
  const second = await fixture();
  t.after(()=>Promise.all([first.stop(),second.stop()]));
  const firstOwner = browser(first.url);
  const secondOwner = browser(second.url);
  await firstOwner('/api/owner/demo','POST',{});
  await secondOwner('/api/owner/demo','POST',{});
  assert.equal((await firstOwner('/api/owner/recovery','PUT',{...configured,revision:0})).status,200);
  assert.deepEqual((await secondOwner('/api/owner/recovery')).result,empty);
  assert.deepEqual((await browser(second.url)('/api/session')).result.recovery,{officialLineUrl:'',statusUrl:''});
  assert.deepEqual((await secondOwner('/api/owner/recovery','PUT',{
    officialLineUrl:'',statusUrl:'https://status.example.com',revision:0
  })).result,{officialLineUrl:'',statusUrl:'https://status.example.com/',revision:1});
});

test('継続連絡先の書込はbody待機後にオーナーセッションを再確認する',async t=>{
  const {url,stop} = await fixture();
  t.after(stop);
  const owner = browser(url);
  await owner('/api/owner/demo','POST',{});
  const encoder = new TextEncoder();
  let finish;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('{"officialLineUrl":"https://lin.ee/TowaDemo",'));
      finish = () => {
        controller.enqueue(encoder.encode('"statusUrl":"https://status.example/public","revision":0}'));
        controller.close();
      };
    }
  });
  const pending = fetch(url+'/api/owner/recovery',{
    method:'PUT',duplex:'half',body,
    headers:{Origin:url,'Content-Type':'application/json',cookie:owner.cookie()}
  });
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal((await owner('/api/owner/logout','POST',{})).status,200);
  finish();
  assert.equal((await pending).status,401);
  await owner('/api/owner/demo','POST',{});
  assert.deepEqual((await owner('/api/owner/recovery')).result,empty);
  assert.equal((await owner('/api/owner/audit?q=recovery-updated')).result.items.length,0);
});
