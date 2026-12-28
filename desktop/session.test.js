// Opt-in integration test. Real main/preload handlers and TS API, with an
// in-process Electron event fixture. Requires built Python and frontend deps.
const assert = require('node:assert/strict');
const {EventEmitter, once} = require('node:events');
const {spawn} = require('node:child_process');
const {createRequire} = require('node:module');
const {compileFunction} = require('node:vm');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const {setTimeout:delay} = require('node:timers/promises');
const test = require('node:test');

test('frozen session, expiry, reload, cancellation and death', {timeout:120000}, async t => {
  const handlers = new Map();
  const app = Object.assign(new EventEmitter(), {whenReady:async()=>{}, quit(){}});
  const frame = {};
  const wc = Object.assign(new EventEmitter(), {mainFrame:frame, isDestroyed:()=>false,
    setWindowOpenHandler(){}, send:channel=>ipcRenderer.emit(channel)});
  const event = {sender:wc,senderFrame:frame};
  const ipcRenderer = Object.assign(new EventEmitter(), {
    invoke:(channel,...args) => handlers.get(channel)(event,...args)
  });
  let bridge, child, starts=0;
  class BrowserWindow extends EventEmitter {
    webContents = wc;
    loadURL(url) { frame.url = url; wc.emit('did-navigate',{},url); }
  }
  const electron = {app, BrowserWindow, ipcMain:{handle:(name, handler)=>handlers.set(name,handler)},
    ipcRenderer, contextBridge:{exposeInMainWorld:(_,value)=>{bridge=value;}}};
  const modules = name => {
    if (name === 'electron') return electron;
    if (name !== 'node:child_process') return require(name);
    return {spawn(exe,args,opts) {
      starts++;
      child = spawn(exe,args,{
        ...opts, env:{...process.env,TOKEN_MAP_TTL_SECONDS:'3'}
      });
      return child;
    }};
  };
  const run = name => compileFunction(readFileSync(path.join(__dirname,name),'utf8'),
    ['require','__dirname','process'])(modules,__dirname,{isMainFrame:true, platform:process.platform});
  t.after(()=>app.emit('before-quit'));
  run('main.js');
  await delay(0);
  run('preload.js');
  const frontend = createRequire(path.resolve(__dirname,'../frontend/package.json'));
  const code = frontend('esbuild').transformSync(
    readFileSync(path.resolve(__dirname,'../frontend/src/services/api.ts'),'utf8'),
    {loader:'ts',format:'cjs',define:{'import.meta.env.VITE_BACKEND_URL':'undefined'}}).code;
  const mod = {};
  const win = {location:{protocol:'file:'},electron:bridge};
  compileFunction(code,['require','module','window'])(frontend,mod,win);
  const {apiService:api,SessionExpired,ReplyMismatch,ExportUnavailable} = mod.exports;
  win.electron = undefined;
  await assert.rejects(api.checkHealth(), /Local processing stopped/);
  assert.equal(starts,0);
  win.electron = bridge;
  assert.equal(handlers.get('rf-open')({...event,senderFrame:{url:frame.url}}),null);
  assert.equal(handlers.get('rf-open')({...event,sender:{}}),null);
  const source = ' \t😀e\u0301\r\nqzxv synthetic@example.com [OLD_1]\r\nsynthetic@example.com\u00a0 \r\n';
  const scan = await api.sanitize(source);
  assert.equal(scan.tokens.length,2);
  assert.ok(scan.tokens[0].token === scan.tokens[1].token);
  const id = scan.token_map_id;
  const start = source.indexOf('qzxv');
  const edited = await api.manualTokenize(id,'qzxv','ITEM',start,start+4,source,scan.tokens);
  assert.equal(edited.revision,2);
  await assert.rejects(api.prepare(id,1,source,scan.tokens));
  const snapshot = await api.prepare(id,2,source,edited.tokens);
  const first = await api.sessionStatus(id);
  assert.ok(first.revision===2 && first.retained[0]===snapshot.namespace);
  const reverted = await api.revertToken(id,edited.tokens[0].token,source,edited.tokens);
  assert.equal(reverted.revision,3);
  const restore = () => api.detokenize(id,snapshot.namespace,'reply\r\n'+snapshot.payload);
  await assert.rejects(api.detokenize(id,snapshot.namespace,'[OTHER_1]'),ReplyMismatch);
  assert.ok((await restore()).detokenized_text === 'reply\r\n'+source);
  const recent = [];
  for(let i=0;i<10;i++) recent.push((await api.prepare(id,3,source,reverted.tokens)).namespace);
  const retained = await api.retainedExports(id);
  assert.ok(retained.length === recent.length && retained.every((ns,i)=>ns===recent[i]));
  await assert.rejects(restore(),ExportUnavailable);
  const live = await api.sessionStatus(id);
  assert.equal(live.retained.length,10);
  await delay(live.expires_in_ms+80);
  await assert.rejects(api.sessionStatus(id),SessionExpired);
  await assert.rejects(api.detokenize(id,recent[9],'reply'),SessionExpired);
  const exited = once(child,'close');
  wc.emit('did-start-navigation',{isMainFrame:true,isSameDocument:false});
  wc.emit('did-navigate',{},frame.url);
  await exited;
  assert.equal(await bridge.health(),null);
  run('preload.js');
  win.electron=bridge;
  const pending = api.sanitize(source);
  await delay(0);
  assert.equal(starts,2);
  const stopped = once(child,'close');
  await bridge.cancel();
  await assert.rejects(pending);
  await stopped;
  let lost=0;
  bridge.onLoss(()=>lost++);
  const interrupted = api.sanitize(source);
  await delay(0);
  assert.equal(starts,3);
  child.kill('SIGKILL');
  await assert.rejects(interrupted);
  assert.equal(lost,1);
  await assert.rejects(restore(),SessionExpired);
  assert.equal(starts,3);
});
