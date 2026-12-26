import { createHash, createPublicKey, randomBytes, randomUUID, verify, type JsonWebKey } from 'node:crypto';
import { createServer } from 'node:http';
import { credentials, updateCredentials, type Tokens } from '../store/credentials.js';
import { clientId, readConfig, saveConfig } from '../store/config.js';

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const registration = 'dynamic_agent_client';
const random = () => randomBytes(32).toString('base64url');

async function exchange(fields: Record<string, string>, signal: AbortSignal) {
  const res = await fetch(issuer + '/api/accounts/oauth/token', {
    method: 'POST', body: new URLSearchParams({ ...fields, resource }), redirect: 'error', signal,
  });
  if (!res.ok) throw Error('OpenAI token exchange failed');
  const data = await res.json();
  if (typeof data.access_token !== 'string' || !data.access_token ||
      !Number.isFinite(data.expires_in) || data.expires_in <= 0 ||
      (data.refresh_token !== undefined && (typeof data.refresh_token !== 'string' || !data.refresh_token)) ||
      (data.scope !== undefined && !data.scope.split(' ').includes('chatgpt.tokens.use.direct')))
    throw Error('Invalid OpenAI authorization');
  return data;
}

async function identity(jwt: string, id: string, nonce: string, signal: AbortSignal) {
  const parts = jwt.split('.');
  const decode = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString());
  const header = decode(parts[0]);
  if (parts.length !== 3 || header.alg !== 'RS256' || !header.kid) throw Error();
  const res = await fetch(issuer + '/.well-known/jwks.json', { redirect: 'error', signal });
  if (!res.ok) throw Error();
  const key = (await res.json()).keys.find((k: JsonWebKey) => k.kid === header.kid && k.kty === 'RSA');
  if (!key || !verify('RSA-SHA256', Buffer.from(parts.slice(0, 2).join('.')),
    createPublicKey({ key, format: 'jwk' }), Buffer.from(parts[2], 'base64url'))) throw Error();
  const claims = decode(parts[1]);
  if (claims.iss !== issuer || ![claims.aud].flat().includes(id) ||
      (claims.azp !== undefined && claims.azp !== id) ||
      !Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now() ||
      claims.nonce !== nonce || typeof claims.sub !== 'string' || !claims.sub) throw Error();
  return claims.sub as string;
}

export function oauthStatus(dir: string) {
  const { oauth } = credentials(dir);
  return { connected: !!oauth, expiresAt: oauth?.expiresAt ?? null,
    hasClientId: !!(readConfig(dir).model?.oauthClientId || process.env.UNUS_OPENAI_OAUTH_CLIENT_ID) };
}

export async function startLogin(dir: string, options: {
  clientId?: string; signal?: AbortSignal; timeoutMs?: number; model?: string;
} = {}) {
  const saved = readConfig(dir).model;
  const requested = clientId(options.clientId ?? process.env.UNUS_OPENAI_OAUTH_CLIENT_ID ??
    saved?.oauthClientId ?? registration);
  const existingHost = credentials(dir).hostId;
  const hostId = existingHost ?? randomUUID();
  if (!existingHost) updateCredentials(dir, { hostId });
  const state = random(), nonce = random(), verifier = random();
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 180_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  signal.throwIfAborted();
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw Error();
  const host = '127.0.0.1:' + address.port;
  const redirect_uri = 'http://' + host + '/auth/callback';
  const url = new URL('/api/accounts/authorize', issuer);
  url.search = new URLSearchParams({
    client_id: requested, ext_agent_host_id: hostId,
    ...(requested === registration ? { agent_name_hint: 'Unus' } : {}),
    response_type: 'code', redirect_uri, resource, state, nonce,
    scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  }).toString();
  let resolve!: () => void, reject!: (reason: Error) => void;
  const promise = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
  const abort = () => {
    server.closeAllConnections();
    reject(Error('Sign-in timed out or was canceled'));
  };
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  let claimed = false;
  server.on('request', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Connection', 'close');
    const page = (status: number, message: string) => {
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><title>Unus</title><body style="background:#09090b;color:white;font:16px system-ui;margin:12vh auto;max-width:32rem"><h1>Unus</h1><p>' + message + '</p></body>');
    };
    if (claimed || req.method !== 'GET' || req.headers.host !== host || !req.url?.startsWith('/auth/callback?'))
      return page(400, 'Invalid callback.');
    const params = new URLSearchParams(req.url.slice(req.url.indexOf('?') + 1));
    if (params.getAll('state').length !== 1 || params.get('state') !== state) return page(400, 'Invalid sign-in state.');
    claimed = true;
    try {
      const code = params.get('code');
      const id = clientId(params.get('client_id') ?? requested);
      if (!code || params.getAll('code').length !== 1 || params.getAll('client_id').length > 1 ||
          params.has('error') || id === registration || (requested !== registration && requested !== id))
        throw Error();
      const data = await exchange({ grant_type: 'authorization_code', client_id: id,
        code, redirect_uri, code_verifier: verifier }, signal);
      if (!data.refresh_token || !data.scope) throw Error();
      const subject = await identity(data.id_token, id, nonce, signal);
      signal.throwIfAborted();
      const previous = credentials(dir).oauth;
      if (previous?.clientId === id && previous.subject !== subject) throw Error();
      const config = readConfig(dir);
      config.model = { authMode: 'openai-oauth', backend: 'openai-responses', oauthClientId: id,
        model: options.model ?? (saved?.authMode === 'openai-oauth' ? saved.model : undefined) };
      updateCredentials(dir, { oauth: { clientId: id, subject, accessToken: data.access_token,
        refreshToken: data.refresh_token, expiresAt: Date.now() + data.expires_in * 1000 } });
      try {
        saveConfig(dir, config);
      } catch (error) {
        updateCredentials(dir, { oauth: previous });
        throw error;
      }
      page(200, 'Connected to ChatGPT. You can close this tab and return to Unus.');
      resolve();
    } catch {
      page(400, 'Sign-in failed. Check your client ID and plan permissions, then retry in Unus.');
      reject(Error('OpenAI sign-in failed'));
    }
  });
  const done = promise.finally(() => {
    signal.removeEventListener('abort', abort);
    server.close();
  });
  return { authorizeUrl: url.href, state, done };
}

const flights = new Map<string, Promise<string>>();
async function rotate(dir: string, old: Tokens) {
  const data = await exchange({ grant_type: 'refresh_token', client_id: old.clientId,
    refresh_token: old.refreshToken }, AbortSignal.timeout(15_000));
  const current = credentials(dir).oauth;
  if (!current || current.refreshToken !== old.refreshToken) throw Error('Session changed');
  updateCredentials(dir, { oauth: { ...old, accessToken: data.access_token,
    refreshToken: data.refresh_token ?? old.refreshToken, expiresAt: Date.now() + data.expires_in * 1000 } });
  return data.access_token as string;
}

export async function accessToken(dir: string, rejected?: string) {
  const old = credentials(dir).oauth;
  if (!old) throw Error('Sign in with ChatGPT first');
  if (rejected ? old.accessToken !== rejected : old.expiresAt > Date.now() + 60_000) return old.accessToken;
  let pending = flights.get(dir);
  if (!pending) {
    pending = rotate(dir, old).catch(() => { throw Error('OpenAI refresh failed'); })
      .finally(() => flights.delete(dir));
    flights.set(dir, pending);
  }
  return pending;
}

export async function logout(dir: string) {
  const old = credentials(dir).oauth;
  updateCredentials(dir, { oauth: undefined });
  if (!old) return;
  // Clear locally even if the network or revocation service is unavailable.
  try {
    const options = { redirect: 'error' as const, signal: AbortSignal.timeout(4000) };
    const discovery = await fetch(issuer + '/.well-known/openid-configuration', options);
    const url = new URL((await discovery.json()).revocation_endpoint);
    if (url.origin !== issuer) return;
    await fetch(url, { ...options, method: 'POST', body: new URLSearchParams({
      client_id: old.clientId, token_type_hint: 'refresh_token', token: old.refreshToken,
    }) });
  } catch { /* Local sign-out is complete. */ }
}
