const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('node:url');
const { launchBackend } = require('./backend');

let mainWindow;
let backend;
const isDev = !app.isPackaged;
const renderer = isDev ? 'http://localhost:5173/' :
  pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).href;

function getBackendPath() {
  if (isDev) {
    // Development: use the built backend from ../backend/dist
    return path.join(__dirname, '..', 'backend', 'dist', 'redactflow-backend', 'redactflow-backend.exe');
  } else {
    // Production: backend is bundled in resources
    return path.join(process.resourcesPath, 'backend', 'redactflow-backend.exe');
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
    icon: path.join(__dirname, 'assets', 'icons', 'android-chrome-512x512.png')
  });

  mainWindow.loadURL(renderer);
  if (isDev) mainWindow.webContents.openDevTools();

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

ipcMain.handle('get-backend-session', event => {
  if (!mainWindow || event.sender !== mainWindow.webContents ||
      !event.senderFrame || event.senderFrame !== event.sender.mainFrame ||
      event.senderFrame.url !== renderer) return null;
  return backend?.current() ?? null;
});

app.whenReady().then(async () => {
  try {
    if (app.isPackaged) {
      const network = session.defaultSession;
      await network.setProxy({ mode: 'direct' });
      network.webRequest.onBeforeRequest(
        { urls: ['http://*/*', 'https://*/*'] },
        ({ url }, callback) => {
          const current = backend?.current();
          callback({ cancel: !current || !url.startsWith(`http://127.0.0.1:${current.port}/api/`) });
        }
      );
    }
    const child = spawn(getBackendPath(), [], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    child.stderr.resume();
    backend = launchBackend(child);
    await backend.ready;
    if (backend.current()) createWindow();
    else app.quit();
  } catch {
    console.error('Failed to start backend.');
    app.quit();
  }
});

// End the session on last window close, including on macOS.
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => backend?.stop());
