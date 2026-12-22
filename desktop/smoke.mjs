// Run after the root build. Only the native bridge is stubbed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { requestIpc } from '../dist/platform/ipc.js';

const root = mkdtempSync(join(tmpdir(), 'ca-renderer-'));
const data = join(root, 'data'),
  repo = join(root, 'repo'),
  host = join(root, 'claude');
const profile = join(root, 'chrome');
const chrome =
  process.env.CHROME_PATH ||
  {
    win32: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  }[process.platform] ||
  'google-chrome';
const errors = [];
let browser, ws, daemon, exited;
async function until(test, hint) {
  const limit = Date.now() + 15000;
  while (Date.now() < limit) {
    assert.deepEqual(errors, []);
    if (await test()) return;
    await sleep(80);
  }
  throw Error('Timed out waiting for ' + hint);
}
async function openPage(connection) {
  browser = spawn(
    chrome,
    [
      '--headless=new',
      '--no-first-run',
      '--disable-background-networking',
      '--disable-default-apps',
      '--disable-gpu',
      ...(process.env.CA_SINGLE_PROCESS ? ['--single-process', '--in-process-gpu', '--js-flags=--jitless'] : []),
      '--window-size=1440,900',
      '--user-data-dir=' + profile,
      '--remote-debugging-port=0',
      'about:blank',
    ],
    { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
  );
  browser.once('error', (e) => errors.push(e.message));
  exited = new Promise((resolve) => browser.once('close', resolve));
  let stderr = '';
  browser.stderr.on('data', (buf) => {
    if (process.env.DEBUG_BROWSER) process.stderr.write(buf);
    stderr = (stderr + buf).slice(-1200);
  });
  const portFile = join(profile, 'DevToolsActivePort');
  await until(() => {
    if (browser.exitCode !== null) throw Error('Chrome exited: ' + stderr);
    return existsSync(portFile);
  }, 'Chrome debugger');
  const port = parseInt(readFileSync(portFile, 'utf8'), 10);
  const tabs = await (
    await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(6000) })
  ).json();
  ws = new WebSocket(tabs.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await once(ws, 'open', { signal: AbortSignal.timeout(5000) });
  let seq = 0, loaded = false;
  const calls = new Map();
  ws.onclose = () => {
    for (const { reject } of calls.values()) reject(Error('Browser disconnected'));
  };
  ws.onmessage = ({ data }) => {
    const { id, result, error, method, params } = JSON.parse(data);
    if (method === 'Page.loadEventFired') loaded = true;
    if (method === 'Runtime.exceptionThrown')
      errors.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text);
    if (method === 'Runtime.consoleAPICalled' && params.type === 'error')
      errors.push(params.args.map((a) => a.value));
    if (method === 'Log.entryAdded' && params.entry.level === 'error') errors.push(params.entry.text);
    if (!calls.has(id)) return;
    const { resolve, reject } = calls.get(id);
    calls.delete(id);
    if (error) reject(Error(error.message));
    else resolve(result);
  };
  const call = (method, params) =>
    new Promise((resolve, reject) => {
      calls.set(++seq, { resolve, reject });
      setTimeout(
        () => reject(Error('Browser timeout: ' + method + ' ' + (params?.expression || ''))),
        8000,
      ).unref();
      ws.send(JSON.stringify({ id: seq, method, params }));
    });
  await call('Page.enable');
  await call('Runtime.enable');
  await call('Log.enable');
  const source =
    'window.desktop={getConnection:async()=>(' +
    JSON.stringify(connection) +
    '),pickFolder:async()=>' +
    JSON.stringify(repo) +
    ',copyText:text=>window.copied=text};window.confirm=()=>true';
  await call('Page.addScriptToEvaluateOnNewDocument', { source });
  await call('Page.navigate', { url: new URL('./renderer/index.html', import.meta.url).href });
  await until(() => loaded, 'renderer navigation');
  async function evaluate(expression) {
    const { result, exceptionDetails } = await call('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails) throw Error(exceptionDetails.exception.description);
    return result.value;
  }
  return { evaluate, call };
}
try {
  mkdirSync(repo);
  mkdirSync(join(host, 'projects'), { recursive: true });
  const runtime = process.env.CA_TEST_ELECTRON ? createRequire(import.meta.url)('electron') : process.execPath;
  daemon = spawn(
    runtime,
    [
      fileURLToPath(new URL('../dist/cli.js', import.meta.url)),
      'start',
      '--data-dir',
      data,
      '--provider',
      'mock',
      '--agent',
      'claude',
      '--poll-ms',
      '50',
    ],
    {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLAUDE_CONFIG_DIR: host },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  const file = join(data, 'run', 'ui.json');
  await until(() => existsSync(file), 'daemon');
  const { url, token } = JSON.parse(readFileSync(file));
  const anonymous = await fetch(url + '/api/status', { headers: { Origin: 'null' } });
  assert.equal(anonymous.status, 401);
  const foreign = await fetch(url + '/api/status', {
    method: 'OPTIONS',
    headers: { Origin: 'https://example.org' },
  });
  assert.equal(foreign.headers.get('Access-Control-Allow-Origin'), null);
  const api = async (path, body) => {
    const res = await fetch(url + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token },
      body: JSON.stringify(body),
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  const { evaluate, call } = await openPage({ url, token, platform: process.platform });
  const wait = (expr) => until(() => evaluate(expr), expr);
  const click = (sel) => evaluate('document.querySelector(' + JSON.stringify(sel) + ').click()');
  await wait('!!document.querySelector("#first")');
  assert.equal(await evaluate('document.querySelectorAll(".lane").length'), 5);
  await click('#first');
  await click('#pick');
  await wait('!!document.querySelector("#mPath").value');
  await click('#mOk');
  await wait('document.querySelector("#projName").textContent==="repo"');
  const [{ id }] = await api('projects');
  const base = 'projects/' + id;
  await wait('!mutating');
  await click('#hookBtn');
  await click('[data-copy]');
  assert.deepEqual(JSON.parse(await evaluate('window.copied')), (await api('status')).hooks.claude);
  await click('#shClose');
  await click('.lane[data-a=codex]');
  await until(async () => !(await api('projects'))[0].agents.includes('codex'), 'lane patch');
  await wait('!mutating');
  await click('#daemonBtn');
  await until(async () => (await api('status')).paused, 'pause');
  await wait('document.querySelector("#daemonTxt").textContent.includes("暂停")');
  await api('daemon/resume', {});
  await wait('document.querySelector("#daemonTxt").textContent.includes("运行")');
  await click('#editBtn');
  await evaluate('document.querySelector("#ed").value="# Summary\\n- First"');
  await click('#editBtn');
  await wait('document.querySelector("#doc")?.textContent.includes("First")');
  assert.equal(
    (await api(base + '/snapshot')).docs.find((d) => d.path === 'OVERVIEW.md').content,
    '# Summary\n- First',
  );
  await api(base + '/doc', { path: 'nested/test.md', content: '# Changed over SSE\n- <b>literal</b>' });
  await wait('document.querySelector("#doc")?.textContent.includes("<b>literal</b>")');
  await wait('document.querySelector("#docTabs").textContent.includes(".cold-start.txt")');
  const claim = await requestIpc(data, { op: 'claim', agent: 'claude', cwd: repo, sessionId: 'target' }, 3000);
  await click('[data-t=briefs]');
  await wait('!!document.querySelector(".br-row")');
  await click('.br-row');
  assert.equal(await evaluate('document.querySelector(".payload pre").textContent'), claim.body);
  assert.match(claim.body, /<context-agent-note/);
  appendFileSync(
    join(host, 'projects', 'target.jsonl'),
    JSON.stringify({
      sessionId: 'target',
      cwd: repo,
      uuid: 'echo',
      hookAdditionalContext: claim.body,
    }) + '\n',
  );
  await wait('!!document.querySelector(".br-row .s-echoed")');
  const turn = (role, content) =>
    appendFileSync(
      join(host, 'projects', 'test.jsonl'),
      JSON.stringify({
        sessionId: 'source',
        cwd: repo,
        uuid: role,
        message: { role, content, stop_reason: role === 'assistant' ? 'end_turn' : null },
      }) + '\n',
    );
  await click('[data-t=turns]');
  turn('user', 'must use real SSE');
  await wait('document.querySelector(".tr-row")?.textContent.includes("进行中")');
  await wait('hits.some(h=>h.o.kind==="turn"&&h.o.end==null)');
  turn('assistant', 'done');
  await wait('document.querySelector(".tr-row")?.textContent.includes("已整理")');
  await wait('hits.some(h=>h.o.kind==="curate"&&h.o.end!=null)');
  await click('[data-t=feed]');
  await evaluate(
    'document.querySelector(".ev[data-r^=\\\"t:\\\"]").dispatchEvent(new MouseEvent("mouseover",{bubbles:true}))',
  );
  await wait('hover===view.turns[0].id');
  await evaluate(
    '(()=>{const h=hits.find(h=>h.o.kind==="turn"),r=cv.getBoundingClientRect();cv.dispatchEvent(new MouseEvent("mousemove",{clientX:r.left+(h.x1+h.x2)/2,clientY:r.top+(h.y1+h.y2)/2}))})()',
  );
  await wait('!!document.querySelector(".ev.hl")');
  await click('#cv');
  await wait('!!document.querySelector(".tr-row.hl")');
  await click('[data-t=feed]');
  await evaluate('document.querySelector("#cv").dispatchEvent(new WheelEvent("wheel",{deltaY:140}))');
  await wait('document.querySelector("#nowBtn").classList.contains("show")');
  await click('#nowBtn');
  await click('[data-w="30"]');
  await wait('win===30&&viewOff===0');
  await wait('document.querySelector("#left").textContent.includes("整理记忆")');
  if (process.env.CA_SCREENSHOT)
    writeFileSync(process.env.CA_SCREENSHOT, Buffer.from((await call('Page.captureScreenshot')).data, 'base64'));
  await evaluate('cv.dispatchEvent(new MouseEvent("mouseleave"))');
  await click('#settingsBtn');
  await wait('document.querySelector("#sheet").getBoundingClientRect().right<=innerWidth+1');
  await click('#agents [data-a=codex]');
  await until(async () => (await api('projects'))[0].agents.includes('codex'), 'settings patch');
  await wait('!mutating');
  await click('#addPath');
  await evaluate(
    'document.querySelector("#paths .path:last-child input").value=' + JSON.stringify(join(root, 'worktree')),
  );
  await click('#apply');
  await until(async () => (await api('projects'))[0].paths.length === 2, 'path patch');
  await wait('!mutating && !document.querySelector("#sheet").classList.contains("show")');
  await click('#settingsBtn');
  await click('#rmProj');
  await wait('!!document.querySelector("#first")');
  assert.deepEqual(await api('projects'), []);
  assert.deepEqual(errors, []);
  console.log('Desktop renderer smoke passed (real daemon, HTTP, SSE, zero browser errors).');
} finally {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id: 0, method: 'Browser.close' }));
  if (browser?.pid && browser.exitCode === null) {
    await Promise.race([exited, sleep(1500, undefined, { ref: false })]);
    if (browser.exitCode === null) {
      browser.kill();
      await exited;
    }
  }
  if (daemon?.pid && daemon.exitCode === null) {
    const exit = once(daemon, 'exit');
    await requestIpc(data, { op: 'stop' }, 2000).catch(() => {});
    await Promise.race([exit, sleep(2000, undefined, { ref: false })]);
    if (daemon.exitCode === null) {
      daemon.kill();
      await exit;
    }
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
