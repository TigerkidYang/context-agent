const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  ipcMain,
  shell,
  dialog,
  clipboard,
  nativeTheme,
} = require('electron');
const { spawn } = require('node:child_process');
const { readFile } = require('node:fs/promises');
const { homedir } = require('node:os');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { setTimeout: delay } = require('node:timers/promises');

const dataDir = resolve(process.env.UNUS_DATA_DIR || join(homedir(), '.unus'));
const page = join(__dirname, 'renderer', 'index.html');
const daemon = join(app.isPackaged ? process.resourcesPath : resolve(__dirname, '..'), 'dist', 'cli.js');
let win,
  tray,
  connecting,
  quitting = false;

async function request({ url, token }, path, method = 'GET') {
  const res = await fetch(url + '/api/' + path, {
    method,
    headers: { Authorization: 'Bearer ' + token },
    redirect: 'error',
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) throw Error('Unus HTTP ' + res.status);
  return res.json();
}

async function discover() {
  try {
    const { url, token, port, pid } = JSON.parse(await readFile(join(dataDir, 'run', 'ui.json'), 'utf8'));
    if (!Number.isInteger(port) || url !== 'http://127.0.0.1:' + port || !/^[a-f0-9]{64}$/.test(token)) return;
    const connection = { url, token, platform: process.platform };
    const status = await request(connection, 'status');
    if (status.running && status.pid === pid) return { connection, status };
  } catch {
    // Missing, stale or being replaced during a daemon restart.
  }
}

async function start() {
  const existing = await discover();
  if (existing) return existing;
  const child = spawn(process.execPath, [daemon, 'start', '--data-dir', dataDir], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'ignore', 'pipe'],
    detached: true,
    windowsHide: true,
  });
  let failure, exited;
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => {
    stderr = (stderr + chunk).slice(-4096);
  });
  child.stderr.unref();
  child.once('exit', (code, signal) => {
    exited = signal ?? code;
  });
  child.once('error', (error) => {
    failure = error;
  });
  child.unref();
  // Another process may win the daemon lock. Always verify the published endpoint.
  const deadline = Date.now() + 15000;
  do {
    await delay(200);
    const ready = await discover();
    if (ready) return ready;
    if (failure) throw failure;
    if (exited != null) throw Error('Unus exited (' + exited + ')\n' + stderr.trim());
  } while (Date.now() < deadline);
  if (stderr.trim()) throw Error(stderr.trim());
  throw Error('Cannot connect to Unus. Check dist/cli.js and the data directory, and make sure --no-ui is off.');
}

function connect() {
  connecting ??= start().finally(() => {
    connecting = undefined;
  });
  return connecting;
}

function show() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function installBridge() {
  const handle = (name, fn) =>
    ipcMain.handle('unus:' + name, (event, ...args) => {
      if (
        event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame ||
        event.senderFrame.url !== pathToFileURL(page).href
      )
        throw Error('Unknown sender');
      return fn(...args);
    });
  const connection = async () => (await connect()).connection;
  handle('open-oauth', value => {
    const url = new URL(value);
    if (url.origin !== 'https://auth.openai.com' || url.username || url.password ||
        url.pathname !== '/api/accounts/authorize') throw Error('Invalid sign-in URL');
    return shell.openExternal(url.href);
  });
  handle('get-connection', connection);
  handle('reconnect', connection);
  handle('pick-folder', async () => {
    const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  });
  handle('copy-text', (text) => {
    if (typeof text !== 'string') throw TypeError('Expected text');
    clipboard.writeText(text);
  });
}

// Transparent 32px rendition of the header mark. macOS tints the template automatically.
const icon = nativeImage.createFromDataURL(
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAjElEQVR4nO2W4QrAIAiEc+z9X9n9qeHAQd1FNub9DNQvq7NS/i7xFlVVhxOJuLmGAJDCLMjBFmR109rdI+1E48M7kAAJkAAnm8BzzzdH9fwBBkBsu8VYkPAjgADYoWXjwzswfRx3F673ILwDDwCpWgkAFZv5c9rrCBIgAXrFPtWthhFtOiOesNrkvqELuNE0N4BrDQkAAAAASUVORK5CYII=',
);
function trayIcon() {
  if (process.platform === 'darwin') {
    const template = icon.resize({ width: 16 });
    template.setTemplateImage(true);
    return template;
  }
  if (nativeTheme.shouldUseDarkColors) return icon;
  const pixels = icon.toBitmap();
  for (let i = 0; i < pixels.length; i += 4) pixels.fill(0, i, i + 3);
  return nativeImage.createFromBitmap(pixels, icon.getSize());
}
async function trayMenu() {
  const current = await discover();
  if (quitting) return;
  const paused = current?.status.paused;
  tray.popUpContextMenu(
    Menu.buildFromTemplate([
      { label: 'Show main window', click: show },
      {
        label: paused ? 'Resume Unus' : 'Pause Unus',
        enabled: !!current,
        click: async () => {
          try {
            await request(current.connection, paused ? 'daemon/resume' : 'daemon/pause', 'POST');
          } catch {
            show();
            dialog.showErrorBox('Unus', 'Unus disconnected. Please try again.');
          }
        },
      },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1050,
    minHeight: 680,
    backgroundColor: '#09090b',
    titleBarStyle: 'hidden',
    autoHideMenuBar: true,
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 16, y: 16 } }
      : { titleBarOverlay: { color: '#09090b', symbolColor: '#a0a0a9', height: 46 } }),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      win.hide();
    }
  });
  installBridge();
  tray = new Tray(trayIcon());
  nativeTheme.on('updated', () => tray.setImage(trayIcon()));
  tray.setToolTip('Unus');
  tray.on('click', process.platform === 'darwin' ? trayMenu : show);
  tray.on('right-click', trayMenu);
  win.loadFile(page);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', show);
  app.on('activate', show);
  app.on('before-quit', () => {
    quitting = true;
  });
  app.whenReady().then(createWindow);
}
