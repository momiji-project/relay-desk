import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fixture } from './support.mjs';

function browser(url) {
  const jar=new Map();
  return async (route,method='GET',body) => {
    const headers={cookie:[...jar].map(([key,value])=>key+'='+value).join('; ')};
    if(method!=='GET')headers.Origin=url;
    if(body!==undefined)headers['Content-Type']='application/json';
    const response=await fetch(url+route,{
      method,headers,body:body===undefined?undefined:JSON.stringify(body),redirect:'manual'
    });
    for(const cookie of response.headers.getSetCookie()){
      const [key,value]=cookie.split(';')[0].split('=');
      if(value)jar.set(key,value);else jar.delete(key);
    }
    return{
      status:response.status,
      result:(response.headers.get('content-type')||'').includes('json')?await response.json():await response.text()
    };
  };
}

test('運営者登録は非公開の招待URLで確認し、招待は競合時も一度だけ消費する',async t=>{
  const bootstrap='private-first-operator-setup-code';
  const {url,stop}=await fixture({demo:false,operatorBootstrapCode:bootstrap});
  t.after(stop);
  const owner=browser(url),first=browser(url),second=browser(url);
  const manage='/api/manage';
  const password='a synthetic operator passphrase';

  const session=await owner(manage+'/session');
  assert.deepEqual(Object.keys(session.result).sort(),['demo','me']);
  assert.equal(session.result.me,null);

  const invalid=await owner(manage+'/invitation','POST',{invite:'invalid-code'});
  const missing=await owner(manage+'/invitation','POST',{});
  assert.equal(invalid.status,404);
  assert.equal(missing.status,404);
  assert.equal(invalid.result.error,missing.result.error);

  assert.equal((await owner(manage+'/invitation','POST',{invite:bootstrap})).status,200);
  assert.equal((await owner(manage+'/register','POST',{
    email:'owner@example.test',password,invite:bootstrap
  })).status,201);
  assert.equal((await first(manage+'/invitation','POST',{invite:bootstrap})).status,404);

  const created=await owner(manage+'/accounts','POST',{name:'TowaNote 運営'});
  const account=created.result.account.id;
  const issued=await owner(manage+'/accounts/'+account+'/invites','POST',{});
  assert.equal(issued.status,201);
  assert.equal('code' in issued.result,false);
  const invitationUrl=new URL(issued.result.url);
  assert.equal(invitationUrl.origin,url);
  assert.equal(invitationUrl.pathname,'/manage');
  const invite=new URLSearchParams(invitationUrl.hash.slice(1)).get('invite');
  assert.ok(invite);
  assert.equal((await first(manage+'/invitation','POST',{invite})).status,200);

  const attempts=await Promise.all([
    first(manage+'/register','POST',{email:'first@example.test',password,invite}),
    second(manage+'/register','POST',{email:'second@example.test',password,invite})
  ]);
  assert.deepEqual(attempts.map(item=>item.status).sort((a,b)=>a-b),[201,403]);
  const rejected=attempts.find(item=>item.status===403);
  assert.equal(rejected.result.error,invalid.result.error);
  assert.equal((await browser(url)(manage+'/invitation','POST',{invite})).status,404);
});

test('公開管理ページは招待検証後だけ登録画面を開く',async()=>{
  const [html,script]=await Promise.all([
    readFile(process.cwd()+'/public/manage.html','utf8'),
    readFile(process.cwd()+'/public/manage.js','utf8')
  ]);
  assert.equal(html.includes('register-tab'),false);
  assert.equal(html.includes('bootstrap-note'),false);
  assert.equal(script.includes('session.bootstrap'),false);
  const verification=script.indexOf("await api('/invitation','POST',{invite})");
  const reveal=script.indexOf("$('invite-registration').hidden=false");
  assert.ok(verification>=0&&reveal>verification);
});
