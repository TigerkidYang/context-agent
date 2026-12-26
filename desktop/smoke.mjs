// Run after the root build. Only the native bridge is stubbed.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { requestIpc } from '../dist/platform/ipc.js';

const root = mkdtempSync(join(tmpdir(), 'unus-renderer-'));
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
      ...(process.env.UNUS_SMOKE_NO_SANDBOX === '1' ? ['--no-sandbox'] : []),
      '--no-first-run',
      '--disable-background-networking',
      '--disable-default-apps',
      '--disable-gpu',
      ...(process.env.UNUS_SINGLE_PROCESS
        ? ['--single-process', '--in-process-gpu', '--js-flags=--jitless']
        : []),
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
  let seq = 0,
    loaded = false;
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
  const runtime = process.env.UNUS_TEST_ELECTRON
    ? createRequire(import.meta.url)('electron')
    : process.execPath;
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
  assert.equal(await evaluate('document.documentElement.lang'), 'en');
  assert.equal(await evaluate('document.querySelector("#docsBtn").textContent'), 'Docs (0)');
  assert.doesNotMatch(await evaluate('document.body.innerText'), /\p{Script=Han}/u);
  assert.ok(await evaluate('document.querySelector("#daemonBtn").title.includes("mock")'));
  assert.ok(await evaluate(`(async () => {
    const stale = stream;
    window.desktop.reconnect = window.desktop.getConnection;
    const first = connect(true);
    const shared = first === connect(true);
    await first;
    stale.onerror();
    return shared && stream !== stale && stream.readyState !== EventSource.CLOSED;
  })()`));
  async function checkLanes(ids) {
    const expected = [...ids, 'unus'];
    await wait('JSON.stringify(Array.from(document.querySelectorAll(".lane"), el => el.dataset.a)) === ' +
      JSON.stringify(JSON.stringify(expected)));
    assert.ok(await evaluate('LI.unus === lanes.length - 1 && lanes.every(l => l.h >= 56)'));
  }
  await checkLanes([]);
  assert.equal(await evaluate('document.title'), 'Unus');
  assert.equal(await evaluate('document.querySelector(".lane:last-child .nm").textContent'), 'Unus');
  assert.equal(await evaluate('document.querySelector(".lane:last-child .badge").textContent'), 'UN');
  const panelIs = (mode) =>
    wait(
      `!document.querySelector('#panel').inert && document.querySelector('#panel').dataset.mode === "${mode}"`,
    );
  const escape = () => call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape' });
  const closed = () =>
    wait(
      'document.querySelector("#panel").inert && document.querySelector("#panel").getBoundingClientRect().left >= innerWidth - 1',
    );
  const capture = async (suffix = '') => {
    if (process.env.UNUS_SCREENSHOT) {
      const file = suffix
        ? process.env.UNUS_SCREENSHOT.replace(/\.png$/i, '') + suffix + '.png'
        : process.env.UNUS_SCREENSHOT;
      writeFileSync(file, Buffer.from((await call('Page.captureScreenshot')).data, 'base64'));
    }
  };
  await closed();
  await click('#model');
  await panelIs('model');
  await wait('document.querySelector("#subTab")');
  await click('#subTab');
  await wait('document.querySelector("#clientId") && document.querySelector("#applyModel").textContent === "Sign in with ChatGPT"');
  await click('#apiTab');
  await wait('document.querySelector("#protocol")?.options.length === 3');
  assert.ok(await evaluate('document.querySelector("#apiKey").type === "password" && document.querySelector("#details").scrollWidth <= document.querySelector("#details").clientWidth'));
  await escape();
  await closed();
  await wait(
    'document.querySelector("#sidebar").offsetWidth === 236 && document.querySelector(".top").offsetHeight === 46',
  );
  await click('#collapse');
  await wait('document.querySelector(".center").offsetWidth === innerWidth');
  await click('#expand');
  await wait('document.querySelector("#sidebar").getBoundingClientRect().left === 0');
  await click('#addProject');
  await click('#pick');
  await wait('!!document.querySelector("#mPath").value');
  await click('#mOk');
  await wait('document.querySelector("#projName").textContent==="repo"');
  const [{ id }] = await api('projects');
  const base = 'projects/' + id;
  await wait('!mutating');
  await wait('document.querySelector(".project").textContent.includes("repo")');
  await click('#hookBtn');
  await panelIs('hooks');
  const { agents: registry, hooks: push, mcp } = await api('status');
  const hooks = Object.keys(push).flatMap(id => [push[id], mcp[id]]);
  assert.equal(hooks.length, registry.length * 2);
  for (const [i, snippet] of hooks.entries()) {
    await click(`[data-copy="${i}"]`);
    assert.equal(await evaluate('window.copied'), typeof snippet === 'string' ? snippet : JSON.stringify(snippet, null, 2));
  }
  await escape();
  await closed();
  await click('.lane[data-a=antigravity]');
  await checkLanes(['claude', 'codex']);
  await wait('!mutating');
  await click('.lane[data-a=codex]');
  await checkLanes(['claude']);
  assert.ok(await evaluate(`(() => {
    const hidden = { agent: 'cursor', sessionId: 'hidden' };
    const p = projectView({ ...snapshot, turns: [hidden], briefs: [hidden],
      events: [{ ...hidden, type: 'turn_event' }], spans: [hidden] });
    return !p.turns.length && !p.dels.length && !p.events.some(e => e.who === 'cursor') && !p.spans.length;
  })()`));
  await until(async () => !(await api('projects'))[0].agents.includes('codex'), 'lane patch');
  await wait('!mutating');
  await click('#daemonBtn');
  await until(async () => (await api('status')).paused, 'pause');
  await wait('document.querySelector("#daemonTxt").textContent.includes("Paused")');
  await api('daemon/resume', {});
  await wait('document.querySelector("#daemonTxt").textContent.includes("running")');
  const openFile = async (path) => {
    await click('#docsBtn');
    await click(`#docTree [data-doc="${path}"]`);
  };
  const checkFiles = async () => {
    const paths = (await api(base + '/snapshot')).docs.map(d => d.path);
    assert.deepEqual(
      await evaluate('Array.from(document.querySelectorAll("#docTree [data-doc]"), el => el.dataset.doc).sort()'),
      paths.sort(),
    );
    assert.equal(await evaluate('document.querySelector("#docsBtn").textContent'), `Docs (${paths.length})`);
  };
  const createDoc = async (path, content) => {
    await click('#newDoc');
    await evaluate('document.querySelector("#newPath").value=' + JSON.stringify(path));
    await click('#newDocForm .line');
    await checkFiles();
    await evaluate('document.querySelector("#ed").value=' + JSON.stringify(content));
    await click('#editBtn');
    await wait('!editing && !!document.querySelector("#doc")');
    assert.equal(readFileSync(join(data, 'projects', id, path), 'utf8'), content);
    await checkFiles();
  };
  await click('#docsBtn');
  await panelIs('docs');
  await wait('document.querySelector("#panel").getBoundingClientRect().right <= innerWidth + 1');
  assert.equal(
    await evaluate('document.querySelector("#panel").offsetHeight'),
    await evaluate('innerHeight - 46'),
  );
  await checkFiles();
  assert.equal(await evaluate('document.querySelector("#panelTitle").textContent'), "Shared docs");
  await wait('document.querySelector("#docWrap").textContent.includes("No shared docs yet. Click + New to create one.")');
  await createDoc('notes/release.md', '# Release');
  const release = join(data, 'projects', id, 'notes/release.md');
  writeFileSync(release, '# Release\r\n');
  await evaluate('refresh()');
  await click('#editBtn');
  await click('#editBtn');
  await wait('!editing');
  assert.equal(readFileSync(release, 'utf8'), '# Release\r\n');
  await click('#treeToggle');
  await wait('document.querySelector("#docTree").hidden && document.querySelector("#doc").checkVisibility()');
  await click('#treeToggle');
  await createDoc('OVERVIEW.md', '# Summary');
  assert.equal(await evaluate('document.querySelector("#docTree").firstElementChild.dataset.doc'), 'OVERVIEW.md');
  await click('#editBtn');
  await evaluate('document.querySelector("#ed").value="# Summary\\n- First"');
  assert.equal(await evaluate('document.querySelector("#ed").value'), '# Summary\n- First');
  assert.equal(await evaluate('document.querySelector("#editBtn").textContent'), 'Save');
  await click('#editBtn');
  await wait('document.querySelector("#doc")?.textContent.includes("First")');
  assert.equal(
    (await api(base + '/snapshot')).docs.find((d) => d.path === 'OVERVIEW.md').content,
    '# Summary\n- First',
  );
  await click('#followBtn');
  await api(base + '/doc', { path: 'pitfalls.md', content: '- Before' });
  await wait('!!document.querySelector("#docTree .writing[data-doc=\\"pitfalls.md\\"]")');
  await wait('!!document.querySelector("#docsBtn.writing")');
  assert.equal(await evaluate('activeDoc'), 'OVERVIEW.md');
  await click('#followBtn');
  await api(base + '/doc', { path: 'nested/test.md', content: '# Changed over SSE\n- <b>literal</b>' });
  await wait('document.querySelector("#doc")?.textContent.includes("<b>literal</b>")');
  await checkFiles();
  const folder = '#docTree details[data-folder="nested/"]';
  const nested = `document.querySelector('${folder} [data-doc="nested/test.md"]')`;
  await wait(nested + '.checkVisibility()');
  await click(folder + ' summary');
  await wait(`!document.querySelector('${folder}').open && !${nested}.checkVisibility()`);
  await click(folder + ' summary');
  await wait(nested + '.checkVisibility()');
  await wait('document.querySelector("#docTree").lastElementChild.textContent.trim() === "Cold-start snapshot"');
  await click('#docTree [data-doc="pitfalls.md"]');
  await wait('activeDoc==="pitfalls.md"');
  await click('#closePanel');
  await closed();
  await api(base + '/doc', { path: 'pitfalls.md', content: '- After' });
  await wait('docByPath("pitfalls.md")?.content === "- After" && panel.inert');
  await openFile('pitfalls.md');
  await wait(
    'document.querySelector("#doc .struck")?.textContent.includes("Before") && document.querySelector("#doc .added")?.textContent.includes("After")',
  );
  await openFile('.cold-start.txt');
  await wait('!!document.querySelector(".cold") && document.querySelector("#editBtn").hidden');
  await click('#panelToggle');
  await closed();
  const claim = await requestIpc(
    data,
    { op: 'claim', agent: 'claude', cwd: repo, sessionId: 'target' },
    3000,
  );
  await click('[data-t=briefs]');
  await wait('!!document.querySelector(".br-row")');
  await click('.br-row');
  assert.equal(await evaluate('document.querySelector(".payload pre").textContent'), claim.body);
  await panelIs('brief');
  assert.match(
    await evaluate('document.querySelector("#briefMeta").textContent'),
    /Unus → Claude Code/,
  );
  await click('#copyBrief');
  assert.equal(await evaluate('window.copied'), claim.body);
  assert.match(claim.body, /<unus-note/);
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
  await wait('!!document.querySelector("#briefMeta .s-echoed")');
  await wait('panel.getBoundingClientRect().right<=innerWidth+1');
  assert.equal(await evaluate('document.querySelector("#briefMeta .s-echoed").textContent'), 'Delivered');
  assert.equal(await evaluate('document.querySelector(".payload pre").textContent'), claim.body);
  await capture('-brief');
  await click('#closePanel');
  await closed();
  // Exercise canvas hit testing using geometry produced by the real trace.
  async function clickTrace(condition) {
    await wait('hits.some(h => ' + condition + ')');
    await evaluate(`(() => {
      const h = hits.find(h => ${condition}), r = cv.getBoundingClientRect();
      const at = {clientX:r.left+(h.x1+h.x2)/2, clientY:r.top+(h.y1+h.y2)/2};
      cv.dispatchEvent(new MouseEvent('mousemove', at));
      cv.dispatchEvent(new MouseEvent('click', at));
      cv.dispatchEvent(new MouseEvent('mouseleave'));
    })()`);
  }
  await clickTrace('h.k==="del"');
  await panelIs('brief');
  assert.equal(await evaluate('document.querySelector(".payload pre").textContent'), claim.body);
  await escape();
  await closed();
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
  await openFile('pitfalls.md');
  await panelIs('docs');
  await click('[data-t=turns]');
  turn('user', 'must use real SSE');
  await wait('document.querySelector(".tr-row")?.textContent.includes("In progress")');
  await wait('hits.some(h=>h.o.kind==="turn"&&h.o.end==null)');
  turn('assistant', 'done');
  await wait('document.querySelector(".tr-row")?.textContent.includes("Curated")');
  await wait('hits.some(h=>h.o.kind==="curate"&&h.o.end!=null)');
  await wait('document.querySelector("#doc .added")?.textContent.includes("must use real SSE")');
  await escape();
  await closed();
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
  await wait('document.querySelector("#left").textContent.includes("Distilled context")');

  await evaluate('cv.dispatchEvent(new MouseEvent("mouseleave"))');
  await capture();
  await clickTrace('h.o.kind==="curate" && h.o.doc');
  await panelIs('docs');
  assert.equal(await evaluate('activeDoc'), await evaluate('view.spans.find(s=>s.kind==="curate").doc'));
  await click('.ev [data-doc="OVERVIEW.md"]');
  await wait('activeDoc==="OVERVIEW.md"');
  await panelIs('docs');
  await wait('document.querySelector("#panel").getBoundingClientRect().right <= innerWidth + 1');
  await capture('-docs');
  const size = (width, height) =>
    call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const mouse = (type, x, buttons) =>
    call('Input.dispatchMouseEvent', { type, x, y: 250, buttons, button: 'left', clickCount: 1 });
  const edge = await evaluate('panel.getBoundingClientRect().left');
  await mouse('mousePressed', edge, 1);
  await mouse('mouseMoved', edge - 40, 1);
  await mouse('mouseReleased', edge - 40, 0);
  await wait('panel.offsetWidth===540 && W===cv.offsetWidth');
  await size(1050, 680);
  await wait('innerWidth===1050 && W===cv.offsetWidth');
  assert.ok(
    await evaluate(`['.top','.center','#left','.trace-head','#docs'].every(s=>{
    const node=document.querySelector(s);
    return node.scrollWidth<=node.clientWidth;
  })`),
  );
  await capture('-compact');
  await size(1440, 900);
  await click('#editBtn');
  await evaluate('document.querySelector("#ed").value="unsaved draft"');
  await click('#hookBtn');
  await openFile('OVERVIEW.md');
  await wait('document.querySelector("#ed").value==="unsaved draft"');
  await click('#cancelEdit');
  await click('.ev[data-doc="nested/test.md"]');
  await wait('activeDoc==="nested/test.md"');
  await click('.ev[data-r^="b:"]');
  await panelIs('brief');
  await click('#settingsBtn');
  await panelIs('settings');
  await capture('-settings');
  for (const { id: agent } of registry) {
    if (agent === 'claude') continue;
    await click('#agents [data-a=' + agent + ']');
    await wait('!mutating && !!document.querySelector(".lane[data-a=' + agent + ']")');
  }
  await checkLanes(registry.map(a => a.id));
  await size(1050, 680);
  await wait('innerWidth===1050 && W===cv.offsetWidth');
  assert.ok(await evaluate(`(() => {
    const stage = document.querySelector('#stage');
    stage.scrollTop = stage.scrollHeight;
    const bottom = document.querySelector('.lane.unus').getBoundingClientRect().bottom;
    return bottom <= stage.getBoundingClientRect().bottom && LI.unus === lanes.length - 1;
  })()`));
  await size(1440, 900);
  await until(async () => (await api('projects'))[0].agents.includes('codex'), 'settings patch');
  await wait('!mutating');
  await click('#addPath');
  await click('#paths .path:last-child button');
  assert.equal(await evaluate('document.querySelector("#paths .path:last-child input").value'), repo);
  await evaluate(
    'document.querySelector("#paths .path:last-child input").value=' + JSON.stringify(join(root, 'worktree')),
  );
  await click('#apply');
  await until(async () => (await api('projects'))[0].paths.length === 2, 'path patch');
  await wait('!mutating');
  await closed();
  await click('#addProject');
  await evaluate('document.querySelector("#mName").value="second"');
  await evaluate('document.querySelector("#mPath").value=' + JSON.stringify(join(root, 'second')));
  await click('#mOk');
  await wait('!mutating && document.querySelector("#projName").textContent==="second"');
  await evaluate(`(() => {
    const current = document.querySelector('[aria-current="true"][data-project]');
    document.querySelector('[data-project="${id}"]').click();
    current.click();
    return queue;
  })()`);
  assert.equal(await evaluate('document.querySelector("#projName").textContent'), 'second');
  await click(`[data-project="${id}"]`);
  await wait('selectedId === ' + JSON.stringify(id) + ' && !initial');
  await click('#settingsBtn');
  await click('#rmProj');
  await wait('!mutating && document.querySelector("#projName").textContent==="second"');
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
