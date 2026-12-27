const { app, BrowserWindow, ipcMain, session } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');
const { launchBackend, operations, CAP, validInput } = require('./backend');

const renderer = pathToFileURL(app.isPackaged
  ? path.join(__dirname, 'renderer', 'index.html')
  : path.join(__dirname, '..', 'frontend', 'dist', 'index.html')).href;

function startWorker(onLoss) {
  const directory = app.isPackaged ? path.join(process.resourcesPath, 'backend')
    : path.join(__dirname, '..', 'backend', 'dist', 'redactflow-backend');
  const name = process.platform === 'win32' ? 'redactflow-backend.exe' : 'redactflow-backend';
  const child = spawn(path.join(directory, name), [], {
    cwd: directory, stdio: ['pipe','pipe','ignore'], windowsHide: true
  });
  return launchBackend(child, onLoss);
}

function bind(win) {
  const contents = win.webContents;
  let generation, worker, scanning = false;
  function stop() {
    const previous = worker;
    worker = null;
    scanning = false;
    previous?.stop();
  }
  function reset() {
    generation = null;
    stop();
  }
  function allowed(event) {
    return generation && !contents.isDestroyed() && event.sender === contents &&
      event.senderFrame && event.senderFrame === contents.mainFrame && event.senderFrame.url === renderer;
  }
  contents.on('did-start-navigation', ({isMainFrame, isSameDocument}) => {
    if (isMainFrame && !isSameDocument) reset();
  });
  contents.on('did-navigate', (_, url) => {
    reset();
    if (url === renderer) generation = randomUUID();
  });
  contents.on('will-navigate', event => event.preventDefault());
  contents.setWindowOpenHandler(() => ({action:'deny'}));
  contents.on('render-process-gone', reset);
  win.on('closed', reset);
  app.on('before-quit', reset);

  ipcMain.handle('rf-open', event => allowed(event) ? generation : null);
  for (const op of [...operations, 'cancel']) {
    ipcMain.handle('rf-' + op, async (event, epoch, json) => {
      if (!allowed(event) || epoch !== generation || typeof json !== 'string' ||
          json.length > CAP || Buffer.byteLength(json) > CAP) return null;
      if (op === 'cancel') {
        if (scanning) stop();
        return null;
      }
      let input;
      try { input = JSON.parse(json); } catch { return null; }
      if (!validInput(op, input)) return {status:422, data:{code:'INVALID_REQUEST'}};
      // A scan begins a new single-document session. Never retry an edit or
      // restore in a replacement worker, including after cancellation or reload.
      if (scanning) return null;
      if (op === 'scan' || (op === 'health' && !worker)) {
        stop();
        const next = startWorker(() => {
          if (worker !== next) return;
          stop();
          if (!contents.isDestroyed()) contents.send('rf-lost');
        });
        worker = next;
        scanning = op === 'scan';
      }
      const current = worker;
      if (!current) return {status:404, data:{code:'TOKEN_MAP_NOT_FOUND'}};
      try {
        if (!await current.ready || worker !== current || epoch !== generation || !allowed(event)) return null;
        const result = await current.call(op, input);
        return worker === current && epoch === generation && allowed(event) ? result : null;
      } finally {
        if (worker === current && op === 'scan') scanning = false;
      }
    });
  }
}

if (app.isPackaged) {
  app.commandLine.appendSwitch('no-proxy-server');
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');
  app.commandLine.appendSwitch('disable-background-networking');
}
app.whenReady().then(async () => {
  if (app.isPackaged) {
    session.defaultSession.webRequest.onBeforeRequest(
      {urls:['http://*/*','https://*/*','ws://*/*','wss://*/*']}, (_, reply) => reply({cancel:true}));
  }
  const win = new BrowserWindow({
    width:1400, height:900,
    webPreferences:{ preload:path.join(__dirname,'preload.js'), nodeIntegration:false, contextIsolation:true, sandbox:true },
    icon:path.join(__dirname,'assets','icons','android-chrome-512x512.png')
  });
  bind(win);
  await win.loadURL(renderer);
}).catch(() => app.quit());
app.on('window-all-closed', () => app.quit());
