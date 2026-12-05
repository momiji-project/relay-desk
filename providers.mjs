import * as oidc from 'openid-client';

const lineAuth = 'https://access.line.me/oauth2/v2.1/authorize';
const lineApi = 'https://api.line.me/oauth2/v2.1';
const supported = ['google', 'line'];

export function makeProviders(settings) {
  const enabled = supported.filter(name => settings[name]?.id && settings[name]?.secret &&
    (name !== 'line' || settings.line.allowed === true));
  let googleDiscovery;
  const google = () => googleDiscovery ??= oidc.discovery(
    new URL('https://accounts.google.com'),
    settings.google.id,
    settings.google.secret,
    oidc.ClientSecretPost(settings.google.secret)
  ).then(config => {
    config.timeout = 12;
    oidc.enableNonRepudiationChecks(config);
    return config;
  }).catch(error => {
    googleDiscovery = undefined;
    throw error;
  });

  return {
    enabled,
    async start(name, redirect, flow, options={}) {
      const params = new URLSearchParams({
        redirect_uri: redirect, response_type: 'code', scope: name === 'google' ? 'openid email' : 'openid',
        state: flow.state, nonce: flow.nonce, code_challenge_method: 'S256',
        code_challenge: await oidc.calculatePKCECodeChallenge(flow.verifier)
      });
      if (name === 'google' && options.selectAccount === true) params.set('prompt','select_account');
      if (name === 'google') return oidc.buildAuthorizationUrl(await google(), params).href;
      params.set('client_id', settings.line.id);
      return lineAuth + '?' + params;
    },
    async finish(name, redirect, url, flow) {
      if (name === 'google') {
        const tokens = await oidc.authorizationCodeGrant(await google(), url, {
          expectedState: flow.state, expectedNonce: flow.nonce,
          pkceCodeVerifier: flow.verifier, idTokenExpected: true
        });
        const claims = tokens.claims();
        return {sub:claims?.sub,email:claims?.email,email_verified:claims?.email_verified};
      }
      const credentials = settings.line;
      const token = await linePost('token', {
        grant_type: 'authorization_code', code: url.searchParams.get('code'),
        redirect_uri: redirect, client_id: credentials.id, client_secret: credentials.secret,
        code_verifier: flow.verifier
      });
      if (typeof token.id_token !== 'string' || !token.id_token) throw new Error('Missing LINE ID token');
      const claims = await linePost('verify', {
        id_token: token.id_token, client_id: credentials.id, nonce: flow.nonce
      });
      if (claims.iss !== 'https://access.line.me' || claims.aud !== credentials.id ||
          claims.nonce !== flow.nonce || !Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now()) {
        throw new Error('Unexpected LINE claims');
      }
      return {sub:claims.sub};
    }
  };
}

async function linePost(endpoint, fields) {
  // Workers supports manual redirects. Reject 3xx below before reading the response.
  const response = await fetch(lineApi + '/' + endpoint, {
    method: 'POST', body: new URLSearchParams(fields), redirect: 'manual', signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error('LINE rejected the request');
  return response.json();
}
