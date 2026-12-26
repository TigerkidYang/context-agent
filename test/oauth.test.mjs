import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { startLogin, accessToken, logout } from '../dist/agent/oauth.js';
import { configuredProvider } from '../dist/agent/settings.js';
import { readConfig } from '../dist/store/config.js';
import { credentials, updateCredentials } from '../dist/store/credentials.js';
import { daemon } from '../dist/daemon.js';
import { requestIpc } from '../dist/platform/ipc.js';

function directory(t) {
  const dir = mkdtempSync(join(tmpdir(), 'unus-auth-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

test('CLI manual sign-in uses the environment or explicit public ID and handles denial', async t => {
  const dir = directory(t);
  for (const args of [[], ['--client-id', 'explicit']]) {
    const child = spawn(process.execPath, ['dist/cli.js', 'auth', 'login', 'openai', '--no-browser',
      '--data-dir', dir, ...args], { env: { ...process.env, UNUS_OPENAI_OAUTH_CLIENT_ID: 'environment' } });
    const exit = once(child, 'exit');
    try {
      for await (const line of createInterface({ input: child.stderr })) {
        if (!line.startsWith('https://')) continue;
        const url = new URL(line);
        assert.equal(url.origin, 'https://auth.openai.com');
        assert.equal(url.searchParams.get('client_id'), args.length ? 'explicit' : 'environment');
        const callback = new URL(url.searchParams.get('redirect_uri'));
        callback.searchParams.set('state', url.searchParams.get('state'));
        callback.searchParams.set('error', 'access_denied');
        assert.equal((await fetch(callback)).status, 400);
        break;
      }
      assert.equal((await exit)[0], 1);
      assert.equal(credentials(dir).oauth, undefined);
    } finally {
      if (child.exitCode === null) child.kill();
    }
  }
  const result = spawnSync(process.execPath, ['dist/cli.js', 'auth', 'logout', 'openai', '--data-dir', dir]);
  assert.equal(JSON.parse(result.stdout).connected, false);
});

test('PKCE rejects invalid IDs, cancellation, timeout and a substituted client', async t => {
  const dir = directory(t);
  await assert.rejects(startLogin(dir, { clientId: 'bad id' }), /Invalid OpenAI client ID/);
  const controller = new AbortController();
  const canceled = await startLogin(dir, { signal: controller.signal });
  controller.abort();
  await assert.rejects(canceled.done, /canceled/);
  await assert.rejects((await startLogin(dir, { timeoutMs: 30 })).done, /timed out/);
  const flow = await startLogin(dir, { clientId: 'mine' });
  const redirect = new URL(flow.authorizeUrl).searchParams.get('redirect_uri');
  await Promise.all([
    assert.rejects(flow.done, /failed/),
    fetch(redirect + '?state=' + flow.state + '&code=abc&client_id=other').then(r => assert.equal(r.status, 400)),
  ]);
  assert.equal(credentials(dir).oauth, undefined);
});

test('authenticated login, signed identity, rotation, streaming tools, isolation and logout', async t => {
  const dir = directory(t);
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const issuer = 'https://auth.openai.com';
  let params, revoked, reject = true, failStream = false, badNonce = false;
  const calls = [], grants = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const json = value => res.end(JSON.stringify(value));
    if (req.url === '/.well-known/jwks.json')
      return json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'one' }] });
    if (req.url === '/.well-known/openid-configuration')
      return json({ revocation_endpoint: issuer + '/revoke' });
    if (req.url === '/revoke') {
      revoked = new URLSearchParams(body).get('token');
      return res.end();
    }
    if (req.url === '/api/accounts/oauth/token') {
      const grant = Object.fromEntries(new URLSearchParams(body));
      grants.push(grant);
      const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url');
      const unsigned = encode({ alg: 'RS256', kid: 'one' }) + '.' + encode({
        iss: issuer, sub: 'subject', aud: 'issued', nonce: badNonce ? 'incorrect' : params.get('nonce'), exp: Date.now() / 1000 + 300,
      });
      const id_token = unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url');
      return json({ id_token, scope: 'chatgpt.tokens.use.direct', access_token: 'private-access-' + grants.length,
        refresh_token: 'private-refresh-' + grants.length, expires_in: grants.length === 1 ? 10 : 3600 });
    }
    if (req.url !== '/v1/responses') return res.writeHead(404).end();
    calls.push({ auth: req.headers.authorization, body: JSON.parse(body) });
    if (reject) {
      reject = false;
      return res.writeHead(401).end();
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = obj => res.write('data: ' + JSON.stringify(obj) + '\r\n\r\n');
    if (failStream) send({ type: 'error', message: 'private-error' });
    res.write(': heartbeat\r\n\r\nevent: response.output_item.done\r\nda');
    await sleep(5);
    res.write('ta: ' + JSON.stringify({ type: 'response.output_item.done', item: {
      type: 'function_call', call_id: 'c1', name: 'read_doc', arguments: '{"path":"a.md"}',
    } }) + '\r\n\r\n');
    send({ type: 'response.output_item.done', item: {
      type: 'message', content: [{ type: 'output_text', text: 'hello' }],
    } });
    send({ type: 'response.completed', response: {
      status: 'completed', usage: { input_tokens: 10, output_tokens: 5 },
    } });
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const original = global.fetch;
  const local = 'http://127.0.0.1:' + server.address().port;
  t.mock.method(global, 'fetch', (url, init) => {
    const u = new URL(url);
    if ([issuer, 'https://api.openai.com'].includes(u.origin)) return original(local + u.pathname, init);
    assert.equal(u.hostname, '127.0.0.1');
    return original(url, init);
  });
  const running = daemon(dir, [], 100);
  try {
    let ui;
    for (let i = 0; i < 100 && !ui; i++) {
      await sleep(20);
      try { ui = JSON.parse(readFileSync(join(dir, 'run/ui.json'))); } catch {}
    }
    const api = async (path, data) => {
      const res = await fetch(ui.url + '/api/' + path, { headers: { Authorization: 'Bearer ' + ui.token },
        method: data ? 'POST' : 'GET', body: JSON.stringify(data) });
      assert.equal(res.status, 200);
      return res.json();
    };
    const flow = await api('auth/openai/start', { clientId: 'dynamic_agent_client', model: 'test-model' });
    params = new URL(flow.authorizeUrl).searchParams;
    assert.equal(params.get('agent_name_hint'), 'Unus');
    assert.equal(params.get('code_challenge_method'), 'S256');
    const redirect = params.get('redirect_uri');
    assert.match(redirect, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
    assert.equal((await fetch(redirect + '?code=abc&state=incorrect')).status, 400);
    assert.equal(grants.length, 0);
    assert.equal((await fetch(redirect + '?code=abc&client_id=issued&state=' + flow.state)).status, 200);
    assert.equal(grants[0].grant_type, 'authorization_code');
    assert.equal(grants[0].client_id, 'issued');
    assert.equal(grants[0].redirect_uri, redirect);
    assert.equal(createHash('sha256').update(grants[0].code_verifier).digest('base64url'), params.get('code_challenge'));
    assert.equal((await api('status')).model, 'test-model');
    assert.equal((await api('model')).oauth.connected, true);
    const provider = configuredProvider(dir, readConfig(dir).model);
    await Promise.all([accessToken(dir), accessToken(dir), accessToken(dir)]);
    assert.equal(grants.length, 2);
    const req = { system: 'rules', messages: [], tools: [], maxOutputTokens: 50 };
    const reply = await provider.generate(req);
    assert.equal(grants.length, 3);
    assert.deepEqual(grants.slice(1).map(g => g.refresh_token), ['private-refresh-1', 'private-refresh-2']);
    assert.deepEqual(calls.map(c => c.auth), ['Bearer private-access-2', 'Bearer private-access-3']);
    assert.ok(calls.every(c => c.body.stream && !c.body.store && !('max_output_tokens' in c.body)));
    assert.equal(reply.text, 'hello');
    assert.equal(reply.raw.output.length, 2);
    assert.deepEqual(reply.usage, { inputTokens: 10, outputTokens: 5 });
    assert.deepEqual(reply.toolCalls, [{ id: 'c1', name: 'read_doc', args: { path: 'a.md' } }]);
    failStream = true;
    await assert.rejects(provider.generate(req), /^Error: Invalid provider response$/);
    const cli = spawnSync(process.execPath, ['dist/cli.js', 'auth', 'status', '--data-dir', dir]);
    assert.equal(JSON.parse(cli.stdout).connected, true);
    for (const value of [await api('model'), await api('status'), readConfig(dir), cli.stdout.toString()])
      assert.doesNotMatch(JSON.stringify(value), /private-|subject/);
    if (process.platform !== 'win32') {
      assert.equal(statSync(dir).mode & 0o777, 0o700);
      assert.equal(statSync(join(dir, 'secrets.json')).mode & 0o777, 0o600);
    }
    badNonce = true;
    const retry = await api('auth/openai/start', { clientId: 'issued' });
    params = new URL(retry.authorizeUrl).searchParams;
    assert.equal((await fetch(params.get('redirect_uri') + '?code=again&state=' + retry.state)).status, 400);
    assert.equal(credentials(dir).oauth.refreshToken, 'private-refresh-3');
    assert.equal((await api('auth/openai/logout', {})).oauth.connected, false);
    assert.equal(revoked, 'private-refresh-3');
    assert.equal(credentials(dir).oauth, undefined);
    assert.equal((await api('status')).provider, null);
    await assert.rejects(provider.generate(req), /Sign in/);
    badNonce = false;
    const stale = await startLogin(dir, { clientId: 'issued', model: 'stale' });
    params = new URL(stale.authorizeUrl).searchParams;
    const before = credentials(dir).oauthGeneration;
    const result = spawnSync(process.execPath, ['dist/cli.js', 'auth', 'logout', 'openai', '--data-dir', dir]);
    assert.equal(result.status, 0);
    assert.ok(credentials(dir).oauthGeneration > before);
    await Promise.all([
      assert.rejects(stale.done, /failed/),
      fetch(params.get('redirect_uri') + '?code=late&state=' + stale.state).then(r => assert.equal(r.status, 400)),
    ]);
    assert.equal(credentials(dir).oauth, undefined);
    assert.equal(readConfig(dir).model.model, 'test-model');
  } finally {
    server.close();
    await requestIpc(dir, { op: 'stop' }, 2000);
    await running;
  }
});

test('login rejects embedded secrets and a late refresh cannot replace a new session', async t => {
  const dir = directory(t);
  const oauth = { clientId: 'mine', subject: 's', accessToken: 'private-access',
    refreshToken: 'private-refresh', expiresAt: 0 };
  updateCredentials(dir, { oauth, api: { endpoint: 'endpoint', key: 'private-api' } });
  await assert.rejects(startLogin(dir, { clientId: 'prefix-private-api' }), /Credential/);
  await assert.rejects(startLogin(dir, { model: 'private-access' }), /Credential/);
  let release;
  t.mock.method(global, 'fetch', async url => {
    if (!url.endsWith('/token')) throw Error('offline');
    await new Promise(resolve => { release = resolve; });
    return Response.json({ access_token: 'stale', expires_in: 3600 });
  });
  const pending = accessToken(dir);
  await logout(dir);
  updateCredentials(dir, { oauth: { ...oauth, accessToken: 'new' } });
  release();
  await assert.rejects(pending, /refresh failed/);
  assert.equal(credentials(dir).oauth.accessToken, 'new');
  assert.equal(credentials(dir).api.key, 'private-api');
});

test('OAuth SSE requires a blank line, handles split CRLF and cancels oversized streams', async t => {
  const dir = directory(t);
  updateCredentials(dir, { oauth: { clientId: 'id', accessToken: 'private-access', expiresAt: Date.now() + 360000 } });
  const provider = configuredProvider(dir, { authMode: 'openai-oauth', backend: 'openai-responses' });
  const run = () => provider.generate({ system: '', messages: [], tools: [], maxOutputTokens: 2 });
  const frame = 'data: {"type":"response.completed","response":{"output":[]}}';
  let chunks, canceled = false;
  t.mock.method(global, 'fetch', async () => new Response(new ReadableStream({
    start(c) {
      for (const chunk of chunks) c.enqueue(Buffer.from(chunk));
      c.close();
    },
  })));
  for (const end of ['\r\r', '\n\n', '\r\n\r\n', '\n\r']) {
    chunks = [...frame + end];
    assert.equal((await run()).text, '');
  }
  for (const end of ['', '\r', '\r\n', '\n']) {
    chunks = [frame, end];
    await assert.rejects(run(), /Invalid provider response/);
  }
  t.mock.method(global, 'fetch', async () => new Response(new ReadableStream({
    start(c) { c.enqueue(Buffer.from('data: ' + 'x'.repeat(100000))); },
    cancel() { canceled = true; },
  })));
  await assert.rejects(run(), /Invalid provider response/);
  assert.equal(canceled, true);
});
