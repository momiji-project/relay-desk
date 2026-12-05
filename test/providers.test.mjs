import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeProviders } from '../providers.mjs';

const credentials = {id:'1234567890',secret:'test-secret',allowed:true};
const callback = 'https://towanote.example/auth/line/callback';
const callbackUrl = new URL(callback+'?code=test-code');
const flow = {nonce:'test-nonce',verifier:'test-verifier'};

test('LINE exchanges the authorization code and verifies the ID token', async t => {
  const requests = [];
  t.mock.method(globalThis,'fetch',async (url,options) => {
    assert.equal(options.method,'POST');
    assert.equal(options.redirect,'manual');
    requests.push([url,Object.fromEntries(options.body)]);
    if (requests.length === 1) return Response.json({id_token:'test-token'});
    return Response.json({
      iss:'https://access.line.me', aud:credentials.id, exp:Math.floor(Date.now()/1000)+60,
      nonce:flow.nonce, sub:'test-user'
    });
  });
  const providers = makeProviders({line:credentials});
  assert.deepEqual(await providers.finish('line',callback,callbackUrl,flow),{sub:'test-user'});
  assert.deepEqual(requests,[
    ['https://api.line.me/oauth2/v2.1/token',{
      grant_type:'authorization_code', code:'test-code', redirect_uri:callback,
      client_id:credentials.id, client_secret:credentials.secret, code_verifier:flow.verifier
    }],
    ['https://api.line.me/oauth2/v2.1/verify',{
      id_token:'test-token', client_id:credentials.id, nonce:flow.nonce
    }]
  ]);
});

test('LINE rejects a redirect from the token endpoint', async t => {
  const fetch = t.mock.method(globalThis,'fetch',async (url,options) => {
    assert.equal(options.redirect,'manual');
    return Response.redirect('https://example.invalid/',307);
  });
  const providers = makeProviders({line:credentials});
  await assert.rejects(providers.finish('line',callback,callbackUrl,flow),/LINE rejected the request/);
  assert.equal(fetch.mock.callCount(),1);
});
