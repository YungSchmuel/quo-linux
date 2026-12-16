'use strict';
// Loads the real preload into a fake Quo page and checks dialing + audio patches.
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
app.commandLine.appendSwitch('no-sandbox');
let failedNumber = null;
ipcMain.handle('quo:get-audio', () => ({ input: 'default', output: 'default' }));
ipcMain.on('quo:dial-failed', (_e, n) => { failedNumber = n; });
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: {
    preload: path.join(__dirname, '..', 'src', 'preload.js'), sandbox: true, contextIsolation: true } });
  const ready = new Promise((r) => ipcMain.once('quo:ready', r));
  await win.loadFile(path.join(__dirname, 'fake-quo.html'));
  await ready;
  const js = (s) => win.webContents.executeJavaScript(s);
  const results = {};
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const isNative = `/native code/.test(navigator.mediaDevices.getUserMedia.toString()) && /native code/.test(HTMLMediaElement.prototype.play.toString())`;
  results.nativeBeforeLoad = await js(isNative);
  await wait(4500);
  results.patched = await js(`!!window.__quoLinuxInstalled && !/native code/.test(navigator.mediaDevices.getUserMedia.toString())`);
  win.webContents.send('quo:dial', { number: '+15551234567', autoCall: true });
  await new Promise((r) => setTimeout(r, 2500));
  results.value = await js(`(document.querySelector('[role=dialog] input')||{}).value`);
  results.calls = await js(`window.calls`);
  results.searchUntouched = await js(`document.querySelector('input[placeholder=Search]').value === ''`);
  results.failedNumber = failedNumber;
  // A Cloudflare check appearing must put the native APIs back.
  await js(`(() => { const i = document.createElement('input'); i.type = 'hidden'; i.name = 'cf-turnstile-response'; i.id = 'cf'; document.body.appendChild(i); })()`);
  await wait(1500);
  results.nativeDuringCloudflare = await js(isNative) && await js(`window.AudioContext.toString().includes('native code') && window.RTCPeerConnection.toString().includes('native code')`);
  await js(`document.getElementById('cf').remove()`);
  await wait(4500);
  results.repatched = await js(`!/native code/.test(navigator.mediaDevices.getUserMedia.toString())`);
  console.log(JSON.stringify(results));
  const ok = results.nativeBeforeLoad && results.nativeDuringCloudflare && results.repatched && results.patched && results.value === '+15551234567' && results.calls[0] === '+15551234567' && results.searchUntouched && !failedNumber;
  console.log(ok ? 'E2E PASSED' : 'E2E FAILED');
  app.exit(ok ? 0 : 1);
});
