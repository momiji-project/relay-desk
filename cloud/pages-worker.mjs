const cookieName = '__Host-relay_sandbox';
const lifetime = 60 * 60;
const encode = value => new TextEncoder().encode(value);
const toHex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2,'0')).join('');
const fromHex = hex => Uint8Array.from(hex.match(/../g), byte => Number.parseInt(byte,16));

function localError(status,error) {
  return Response.json({error},{status,headers:{'Cache-Control':'no-store'}});
}
function forward(request, url, mode) {
  const headers = new Headers(request.headers);
  headers.set('x-relay-mode',mode);
  headers.set('x-relay-ip',request.headers.get('cf-connecting-ip') || 'local');
  const body = ['GET','HEAD'].includes(request.method) ? undefined : request.body;
  return new Request(url,{method:request.method,headers,body,redirect:'manual'});
}
function cookie(request) {
  return (request.headers.get('cookie') || '').split(';').map(value=>value.trim())
    .find(value=>value.startsWith(cookieName+'='))?.slice(cookieName.length+1);
}
async function sandbox(request,env) {
  const key = await crypto.subtle.importKey('raw',encode(env.DEMO_SIGNING_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
  const match = cookie(request)?.match(/^([a-f0-9-]{36})\.(\d{10})\.([a-f0-9]{64})$/);
  const now = Math.floor(Date.now()/1000);
  if (match && Number(match[2]) > now && await crypto.subtle.verify('HMAC',key,fromHex(match[3]),encode(match[1]+'.'+match[2]))) {
    return {id:match[1]};
  }
  const gate = env.RELAY_WORKSPACE.getByName('demo-admission');
  const check = await gate.fetch(new Request(new URL('/internal/demo',request.url),{
    headers:{'x-relay-mode':'gate','x-relay-ip':request.headers.get('cf-connecting-ip') || 'local'}
  }));
  if (!check.ok) return null;
  const id = crypto.randomUUID();
  const value = id+'.'+(now+lifetime);
  const signature = toHex(await crypto.subtle.sign('HMAC',key,encode(value)));
  return {id,value:value+'.'+signature};
}
function isSameOrigin(request,url) {
  return ['GET','HEAD'].includes(request.method) || request.headers.get('origin') === url.origin;
}

async function consolePage(request,url,env) {
  const isDemo=url.pathname.startsWith('/demo/');
  if (isDemo && !env.DEMO_SIGNING_KEY) return localError(503,'公開体験版は準備中です。');
  const assetRequest=isDemo
    ? new Request(new URL(url.pathname.slice(5).replace(/\/$/,''),url),request)
    : request;
  const response=await env.ASSETS.fetch(assetRequest);
  const headers=new Headers(response.headers);
  headers.set('Cache-Control','no-cache');
  return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
}

export default { async fetch(request,env) {
  const url = new URL(request.url);
  if (env.BASE_URL && url.origin !== env.BASE_URL) {
    if (['GET','HEAD'].includes(request.method)) return Response.redirect(env.BASE_URL+url.pathname+url.search,302);
    return localError(421,'公開URLから開き直してください。');
  }
  if (url.pathname === '/demo' || url.pathname === '/demo/') {
    if (!env.DEMO_SIGNING_KEY) return localError(503,'公開体験版は準備中です。');
    return env.ASSETS.fetch(new Request(new URL('/',url),request));
  }
  if (/^\/(?:demo\/)?(?:manage|owner)\/?$/.test(url.pathname)) return consolePage(request,url,env);
  const isDemo = url.pathname.startsWith('/demo/api/');
  if (!isDemo && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/auth/')) {
    return env.ASSETS.fetch(request);
  }
  if (!isSameOrigin(request,url)) return localError(403,'操作元を確認できません。');
  if (!isDemo) {
    return env.RELAY_WORKSPACE.getByName('live').fetch(forward(request,url,'live'));
  }
  if (!env.DEMO_SIGNING_KEY) return localError(503,'公開体験版は準備中です。');
  if (request.method==='POST' && url.pathname==='/demo/api/manage/demo') {
    const credentials=await request.clone().json().catch(()=>null);
    if (credentials?.username!=='admin' || credentials.password!=='0000') {
      return localError(401,'ユーザー名またはパスワードを確認してください。');
    }
  }
  const access = await sandbox(request,env);
  if (!access) return localError(429,'現在体験アクセスが集中しています。少し時間をおいてお試しください。');
  url.pathname = url.pathname.slice('/demo'.length);
  const response = await env.RELAY_WORKSPACE.getByName('demo-'+access.id)
    .fetch(forward(request,url,'demo'));
  if (!access.value) return response;
  const withCookie = new Response(response.body,response);
  withCookie.headers.append('Set-Cookie',
    `${cookieName}=${access.value}; Path=/; Max-Age=${lifetime}; HttpOnly; Secure; SameSite=Lax`);
  return withCookie;
}};
