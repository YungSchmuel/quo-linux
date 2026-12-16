'use strict';

// Sandboxed preload: only 'electron' can be required here, so everything that
// has to run inside the page lives in mainWorld() below.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('__quoLinux', {
  getAudio: () => ipcRenderer.invoke('quo:get-audio'),
  onAudio: (cb) => ipcRenderer.on('quo:audio', (_e, v) => cb(v)),
  onDial: (cb) => ipcRenderer.on('quo:dial', (_e, v) => cb(v)),
  onAutoCall: (cb) => ipcRenderer.on('quo:autocall', () => cb()),
  onListDevices: (cb) => ipcRenderer.on('quo:list-devices', () => cb()),
  sendDevices: (d) => ipcRenderer.send('quo:devices', d),
  dialFailed: (n) => ipcRenderer.send('quo:dial-failed', String(n)),
  ready: () => ipcRenderer.send('quo:ready'),
  win: (name, arg) => ipcRenderer.invoke('quo:win', String(name), arg),
});

// Runs in the page's own JS world, before Quo's scripts load, so the audio
// routing patches catch every getUserMedia / audio element / peer connection.
function mainWorld() {
  const bridge = window.__quoLinux;
  if (!bridge || window.__quoLinuxInstalled) return;
  window.__quoLinuxInstalled = true;

  const state = { input: 'default', output: 'default' };
  const log = (...a) => console.debug('[quo-linux]', ...a);

  // ---------------- audio output ----------------
  const mediaEls = new Set();   // WeakRef<HTMLMediaElement>
  const contexts = new Set();   // WeakRef<AudioContext>
  const sweep = (set) => { for (const r of set) if (!r.deref()) set.delete(r); };
  const trackEl = (el) => { if (!el.__quoTracked) { el.__quoTracked = true; mediaEls.add(new WeakRef(el)); } };
  const trackCtx = (c) => { if (!c.__quoTracked) { c.__quoTracked = true; contexts.add(new WeakRef(c)); } };
  // What the page asked for, unless the user picked a device in the Audio menu.
  const wantedSink = (requested) => (state.output !== 'default' ? state.output : (requested ?? ''));

  // Originals, kept so the patches can be removed again.
  const P = HTMLMediaElement.prototype;
  const elSetSink = P.setSinkId;
  const origPlay = P.play;
  const OrigAC = window.AudioContext;
  const acSetSink = OrigAC && OrigAC.prototype.setSinkId;
  const md = navigator.mediaDevices;
  const origGUM = md.getUserMedia.bind(md);
  const OrigPC = window.RTCPeerConnection;
  const peers = new Set(); // WeakRef<RTCPeerConnection>, for swapping the mic mid-call

  function applyOutput() {
    if (!patched) return;
    sweep(mediaEls); sweep(contexts);
    for (const r of mediaEls) {
      const el = r.deref();
      const want = wantedSink(el.__quoRequested);
      if (el.sinkId !== want) elSetSink.call(el, want).catch((e) => log('switch output failed', e));
    }
    for (const r of contexts) {
      const c = r.deref();
      if (c.state === 'closed') continue;
      acSetSink.call(c, wantedSink(c.__quoRequested)).catch((e) => log('switch ctx output failed', e));
    }
  }

  // Cloudflare's "Verify you are human" check fingerprints exactly these APIs
  // (audio, WebRTC, media devices) and fails if they've been modified. So the
  // patches only go in once Quo itself is loaded, and come out again whenever
  // a Cloudflare challenge shows up.
  let patched = false;
  function installPatches() {
    if (patched) return;
    patched = true;
    if (elSetSink) {
      P.setSinkId = function (id) {
        trackEl(this);
        this.__quoRequested = id;
        return elSetSink.call(this, wantedSink(id));
      };
      P.play = function (...args) {
        trackEl(this);
        const want = wantedSink(this.__quoRequested);
        if (this.sinkId !== want) elSetSink.call(this, want).catch((e) => log('setSinkId failed', e));
        return origPlay.apply(this, args);
      };
    }
    if (acSetSink) {
      OrigAC.prototype.setSinkId = function (id) {
        trackCtx(this);
        this.__quoRequested = id;
        return acSetSink.call(this, wantedSink(id));
      };
      window.AudioContext = new Proxy(OrigAC, {
        construct(target, args, newTarget) {
          const ctx = Reflect.construct(target, args, newTarget);
          trackCtx(ctx);
          if (state.output !== 'default') acSetSink.call(ctx, state.output).catch((e) => log('ctx sink failed', e));
          return ctx;
        },
      });
    }
    md.getUserMedia = async function (constraints) {
      let c = constraints;
      if (c && c.audio && state.input !== 'default') {
        const a = typeof c.audio === 'object' ? { ...c.audio } : {};
        a.deviceId = { exact: state.input };
        c = { ...c, audio: a };
      }
      try {
        return await origGUM(c);
      } catch (e) {
        // Chosen mic unplugged: fall back to whatever the page asked for.
        if (c !== constraints && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) {
          log('chosen mic unavailable, using default');
          return origGUM(constraints);
        }
        throw e;
      }
    };
    if (OrigPC) {
      window.RTCPeerConnection = new Proxy(OrigPC, {
        construct(target, args, newTarget) {
          const pc = Reflect.construct(target, args, newTarget);
          peers.add(new WeakRef(pc));
          return pc;
        },
      });
    }
    log('audio routing active');
    applyOutput();
    listDevices();
  }

  function removePatches() {
    if (!patched) return;
    patched = false;
    if (elSetSink) { P.setSinkId = elSetSink; P.play = origPlay; }
    if (acSetSink) { OrigAC.prototype.setSinkId = acSetSink; window.AudioContext = OrigAC; }
    delete md.getUserMedia; // falls back to the native prototype method
    if (OrigPC) window.RTCPeerConnection = OrigPC;
    log('audio routing paused for Cloudflare check');
  }

  const cloudflareOnPage = () => !!(
    window._cf_chl_opt || location.pathname.startsWith('/cdn-cgi/')
    || document.querySelector('input[name="cf-turnstile-response"], .cf-turnstile, #challenge-form, #challenge-stage, iframe[src*="challenges.cloudflare.com"]'));

  let quietTicks = 0;
  setInterval(() => {
    if (cloudflareOnPage()) { quietTicks = 0; removePatches(); return; }
    const appLoaded = document.readyState !== 'loading' && document.querySelectorAll('button').length > 5;
    if (!patched && appLoaded && ++quietTicks >= 3) installPatches();
  }, 1000);

  async function applyInputToLiveCalls() {
    sweep(peers);
    for (const r of peers) {
      const pc = r.deref();
      if (!pc || pc.connectionState === 'closed') continue;
      for (const sender of pc.getSenders()) {
        const old = sender.track;
        if (!old || old.kind !== 'audio' || old.readyState !== 'live') continue;
        try {
          const audio = state.input === 'default' ? true : { deviceId: { exact: state.input } };
          const stream = await origGUM({ audio });
          const fresh = stream.getAudioTracks()[0];
          // Quo mutes by disabling its own track; mirror that onto the new one.
          const original = old.__quoOriginal || old;
          fresh.__quoOriginal = original;
          fresh.enabled = original.enabled;
          await sender.replaceTrack(fresh);
          if (old.__quoOriginal) old.stop(); // a track we created earlier
          const timer = setInterval(() => {
            if (sender.track !== fresh || original.readyState === 'ended' || pc.connectionState === 'closed') {
              clearInterval(timer);
              if (sender.track !== fresh || pc.connectionState === 'closed') fresh.stop();
              return;
            }
            if (fresh.enabled !== original.enabled) fresh.enabled = original.enabled;
          }, 200);
          log('swapped mic on live call');
        } catch (e) { log('mic swap failed', e); }
      }
    }
  }

  // ---------------- device list for the Audio menu ----------------
  async function listDevices() {
    try {
      let devs = await md.enumerateDevices();
      if (!devs.some((d) => d.label)) {
        // Labels are hidden until mic permission is granted once.
        const s = await origGUM({ audio: true });
        s.getTracks().forEach((t) => t.stop());
        devs = await md.enumerateDevices();
      }
      const plain = (d) => ({ deviceId: d.deviceId, label: d.label });
      bridge.sendDevices({
        inputs: devs.filter((d) => d.kind === 'audioinput').map(plain),
        outputs: devs.filter((d) => d.kind === 'audiooutput').map(plain),
      });
    } catch (e) { log('enumerateDevices failed', e); }
  }
  md.addEventListener('devicechange', () => { if (patched) listDevices(); });
  bridge.onListDevices(() => { if (patched) listDevices(); });

  bridge.onAudio((s) => {
    const inputChanged = s.input !== state.input;
    Object.assign(state, s);
    applyOutput();
    if (inputChanged) applyInputToLiveCalls();
  });
  bridge.getAudio().then((s) => Object.assign(state, s));

  // ---------------- Quo desktop bridge ----------------
  // Quo's web app looks for window._e, the bridge its own desktop app
  // provides. With it, Quo takes tel: links through its 'open-url' event and
  // opens the dialer in place (no reload), just like the Windows app. Only the
  // commands listed here exist; Quo checks the schema and skips everything else.
  const listeners = new Map();
  const emit = (ev, data) => {
    for (const cb of listeners.get(ev) || []) { try { cb(data); } catch (e) { log('bridge listener failed', e); } }
  };
  const NativeNotification = window.Notification;
  const notes = new Map();
  const commands = {
    'app.hasMicrophoneAccess': () => true,
    'app.setBadgeCount': (n) => bridge.win('badge', Number(n) || 0),
    'app.registerTelProtocol': () => undefined,
    'app.unregisterTelProtocol': () => undefined,
    'app.createTray': () => undefined,
    'app.enableChatBot': () => undefined,
    'app.identify': () => undefined,
    'app.getStorageWipeMarker': () => null,
    // Quo's desktop app sends sign-in to the system browser and gets it back
    // through its own link scheme. Here, sign-in stays in the app window,
    // exactly like Quo's website does; other links open in the browser.
    'app.openExternal': (url) => {
      const u = String(url);
      let host = '';
      try { host = new URL(u).hostname; } catch { return undefined; }
      const signIn = /\/(authorize|login|oauth)/i.test(u)
        || /(^|\.)(quo\.com|openphone\.com|auth0\.com|okta\.com|accounts\.google\.com|appleid\.apple\.com)$/i.test(host);
      if (signIn) location.href = u;
      else bridge.win('openExternal', u);
      return undefined;
    },
    'notification.show': (o = {}) => {
      const id = o.id;
      try {
        const n = new NativeNotification(o.title || 'Quo', { body: o.body || '', icon: o.icon, tag: id, silent: true });
        notes.set(id, n);
        n.onshow = () => emit('notification', { type: 'show', id });
        n.onclick = () => { bridge.win('focus'); emit('notification', { type: 'click', id }); };
        n.onclose = () => { notes.delete(id); emit('notification', { type: 'close', id }); };
        n.onerror = (e) => emit('notification', { type: 'failed', id, error: e });
      } catch (error) { emit('notification', { type: 'failed', id, error }); }
    },
    'notification.close': (id) => { const n = notes.get(id); if (n) n.close(); },
    'window.show': () => bridge.win('show'),
    'window.focus': () => bridge.win('focus'),
    'window.restore': () => bridge.win('restore'),
    'window.minimize': () => bridge.win('minimize'),
    'window.maximize': () => bridge.win('maximize'),
    'window.unmaximize': () => bridge.win('unmaximize'),
    'window.close': () => bridge.win('close'),
    'window.isMaximized': () => bridge.win('isMaximized'),
    'window.isMinimized': () => bridge.win('isMinimized'),
    'window.isFullScreen': () => bridge.win('isFullScreen'),
    'window.onInitialized': () => undefined,
    'window.onFirstRender': () => undefined,
    'updater.checkForUpdate': () => null, // updates come from pacman
  };
  const schema = {};
  for (const path of Object.keys(commands)) {
    const parts = path.split('.');
    let node = schema;
    parts.forEach((part, i) => { node = node[part] = node[part] || (i === parts.length - 1 ? true : {}); });
  }
  window._e = {
    platform: 'linux',
    version: '1.0.8',
    schema,
    send: () => {},
    on: (ev, cb) => { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(cb); },
    off: (ev, cb) => { const set = listeners.get(ev); if (set) set.delete(cb); },
    invoke: async (_channel, { path = [], args = [] } = {}) => {
      const fn = commands[path.join('.')];
      return fn ? fn(...args) : undefined;
    },
  };
  const quoListensForLinks = () => (listeners.get('open-url') || new Set()).size > 0;

  // ---------------- dialing tel: links ----------------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function waitFor(fn, timeout, every = 100) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(every);
    }
    return null;
  }
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
  };
  const isTextField = (el) => el && (
    (el.tagName === 'INPUT' && /^(text|tel|search|)$/i.test(el.type)) ||
    el.tagName === 'TEXTAREA' || el.isContentEditable);
  const allFields = () => Array.from(document.querySelectorAll('input, textarea, [contenteditable="true"]'));

  function findDialerField(before) {
    const a = document.activeElement;
    if (isTextField(a) && visible(a) && !before.has(a)) return a;
    const fresh = allFields().filter((el) => isTextField(el) && visible(el) && !before.has(el));
    const hint = /number|phone|dial|call|name|search|contact/i;
    return fresh.find((el) => hint.test(`${el.placeholder || ''} ${el.getAttribute('aria-label') || ''}`))
      || fresh.find((el) => el.closest('[role="dialog"], [role="combobox"], [role="listbox"]'))
      || null;
  }

  function key(target, init, types = ['keydown', 'keyup']) {
    for (const type of types) {
      target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, composed: true, ...init }));
    }
  }

  function openDialerViaShortcut() {
    // Quo's "start a call" shortcut is Alt+C on Windows/Linux.
    const target = document.activeElement && document.activeElement !== document.body
      ? document.activeElement : document.body;
    if (target.blur && isTextField(target)) target.blur();
    key(document.body, { key: 'c', code: 'KeyC', keyCode: 67, which: 67, altKey: true });
  }

  function openDialerViaButton() {
    const btn = Array.from(document.querySelectorAll('button, [role="button"], a'))
      .find((b) => visible(b) && /dial|keypad/i.test(
        `${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.getAttribute('data-testid') || ''}`));
    if (btn) { btn.click(); return true; }
    return false;
  }

  function typeInto(el, text) {
    el.focus();
    if (el.isContentEditable || el.value === '') {
      // Behaves like real typing, which React/Vue inputs respond to.
      if (document.execCommand('insertText', false, text)) return;
    }
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // A call is live if a peer connection is up and sending microphone audio.
  function onActiveCall() {
    sweep(peers);
    for (const r of peers) {
      const pc = r.deref();
      if (!pc || pc.connectionState === 'closed' || pc.connectionState === 'failed') continue;
      if (pc.getSenders().some((s) => s.track && s.track.kind === 'audio' && s.track.readyState === 'live')) return true;
    }
    return false;
  }

  // After Quo opens its dialer with the number, press Enter to place the call.
  async function autoCallWhenDialerOpens() {
    const field = await waitFor(() => {
      const a = document.activeElement;
      return isTextField(a) && visible(a) && /\d{3}/.test(a.value || a.textContent || '') ? a : null;
    }, 30000, 200);
    if (!field) return;
    await sleep(800);
    key(field, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13 }, ['keydown', 'keypress', 'keyup']);
  }
  bridge.onAutoCall(autoCallWhenDialerOpens);
  try {
    if (sessionStorage.getItem('quoLinuxAutoCall') === '1') {
      sessionStorage.removeItem('quoLinuxAutoCall');
      window.addEventListener('DOMContentLoaded', autoCallWhenDialerOpens);
    }
  } catch { /* storage unavailable */ }

  let dialing = false;
  // Switch Quo to another line (inbox) without reloading: push the inbox URL
  // and let Quo's router pick it up, as the browser back button would.
  async function switchToLine(line) {
    if (!line || !line.inboxId) return;
    const m = /^\/inbox\/([^/]+)/.exec(location.pathname);
    if (m && decodeURIComponent(m[1]) === line.inboxId) return;
    const st = history.state || {};
    const next = { ...st, key: Math.random().toString(36).slice(2, 10), idx: typeof st.idx === 'number' ? st.idx + 1 : 0 };
    history.pushState(next, '', `/inbox/${encodeURIComponent(line.inboxId)}/${encodeURIComponent(line.section || 'chats')}`);
    window.dispatchEvent(new PopStateEvent('popstate', { state: next }));
    await sleep(600);
  }

  bridge.onDial(async ({ number, autoCall, handlerUrl, line }) => {
    // Normal case: reopen Quo through its own tel: handler, which opens the
    // dialer with the number filled in (what the Windows app does). Not during
    // a call, since reloading would drop it.
    if (quoListensForLinks()) {
      // Best path: hand the link to Quo the way its desktop app does. No reload.
      // Not during a call, though: switching lines then could disturb it.
      if (!onActiveCall()) await switchToLine(line);
      emit('open-url', `tel:${number}`);
      if (autoCall) autoCallWhenDialerOpens();
      return;
    }
    if (handlerUrl && !onActiveCall()) {
      try { if (autoCall) sessionStorage.setItem('quoLinuxAutoCall', '1'); } catch { /* ignore */ }
      location.href = handlerUrl;
      return;
    }
    if (dialing) return;
    dialing = true;
    try {
      // During a call: open the dialer in place with Quo's Alt+C shortcut.
      await waitFor(() => document.querySelectorAll('button').length > 5, 30000, 250);
      await sleep(400);

      const before = new Set(allFields());
      openDialerViaShortcut();
      let field = await waitFor(() => findDialerField(before), 2500);
      if (!field && openDialerViaButton()) field = await waitFor(() => findDialerField(before), 2500);
      if (!field) { bridge.dialFailed(number); return; }

      typeInto(field, number);
      if (autoCall) {
        await sleep(800);
        key(field, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13 }, ['keydown', 'keypress', 'keyup']);
      }
    } catch (e) {
      log('dial failed', e);
      bridge.dialFailed(number);
    } finally {
      dialing = false;
    }
  });

  window.addEventListener('DOMContentLoaded', () => bridge.ready());
}

contextBridge.executeInMainWorld({ func: mainWorld });
