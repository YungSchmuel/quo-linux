'use strict';
// Runs the real app against a local fake Quo that implements ?handlerUrl=tel:...
const http = require('http');
const { app, BrowserWindow } = require('electron');
app.commandLine.appendSwitch('no-sandbox');
const page = `<!doctype html><body><div id="app"></div><script>
for (let i = 0; i < 8; i++) document.getElementById('app').appendChild(document.createElement('button'));
const h = new URLSearchParams(location.search).get('handlerUrl');
window.coldPath = location.pathname;
if (h) { history.replaceState(null, '', '/inbox/PNpersonal/chats');
  const d = document.createElement('div'); d.setAttribute('role','dialog');
  const i = document.createElement('input'); i.value = new URL(h).pathname; d.appendChild(i); document.body.appendChild(d);
  window.opened = i.value; }
window.loadId = Math.random();
// Like Quo: listen for links through its desktop bridge when present.
if (window._e) window._e.on('open-url', (u) => { window.opened = new URL(u).pathname; window.viaBridge = true; window.pathAtDial = window.routed; });
window.addEventListener('popstate', () => { window.routed = location.pathname; });
window._e && window._e.invoke('command', { path: ['app', 'hasMicrophoneAccess'], args: [] }).then((v) => { window.mic = v; });
</script></body>`;
const server = http.createServer((_q, r) => { r.setHeader('content-type', 'text/html'); r.end(page); }).listen(0, '127.0.0.1', () => {
  process.env.QUO_LINUX_URL = `http://127.0.0.1:${server.address().port}/inbox/`;
  process.argv.push('tel:+1 (904) 555-0101'); // cold start with a link
  const fs = require('fs'); const path = require('path');
  const cfg = path.join(require('os').homedir(), '.config', 'Quo'); fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, 'settings.json'), JSON.stringify({ registered: true, dialLine: { inboxId: 'PNmain', section: 'chats', label: 'Main' } }));
  require('../src/main.js');
  const js = (s) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(s);
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  app.whenReady().then(async () => {
    await wait(3000);
    const cold = await js('window.opened');
    const loadId = await js('window.loadId');
    // Quo loads iframes (analytics, surveys); these must not break in-place dialing.
    await js(`document.body.appendChild(Object.assign(document.createElement('iframe'), { src: '/frame' })); true`);
    await wait(1000);
    app.emit('second-instance', {}, ['/usr/bin/quo-linux', 'tel:904-555-0202']); // already running
    await wait(3000);
    const warm = await js('window.opened');
    const noReload = (await js('window.loadId')) === loadId;
    const viaBridge = await js('window.viaBridge === true');
    const mic = await js('window.mic');
    const coldPath = (await js('window.coldPath'));
    const pathAtDial = await js('window.pathAtDial');
    console.log('URL', BrowserWindow.getAllWindows()[0].webContents.getURL(), await js('typeof window.__quoLinux'));
    console.log(JSON.stringify({ cold, warm, noReload, viaBridge, mic, pathAtDial }));
    const ok = cold === '+19045550101' && warm === '9045550202' && noReload && viaBridge && mic === true && pathAtDial === '/inbox/PNmain/chats';
    console.log(ok ? 'HANDLER E2E PASSED' : 'HANDLER E2E FAILED');
    app.exit(ok ? 0 : 1);
  });
});
