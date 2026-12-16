'use strict';

const {
  app, BrowserWindow, Menu, Tray, shell, session, ipcMain, nativeImage, Notification, clipboard,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { findPhoneLinkInArgv } = require('./util');

const QUO_URL = process.env.QUO_LINUX_URL || 'https://my.quo.com/inbox/';
const QUO_HOSTS = [new RegExp(`^${new URL(QUO_URL).hostname.replace(/\./g, '\\.')}$`, 'i'), /(^|\.)quo\.com$/i, /(^|\.)openphone\.com$/i, /(^|\.)openphone\.co$/i];
// Sign-in providers that need to open inside the app, not in the browser.
const AUTH_HOSTS = [
  /(^|\.)accounts\.google\.com$/i, /(^|\.)google\.com$/i, /(^|\.)googleusercontent\.com$/i,
  /(^|\.)login\.microsoftonline\.com$/i, /(^|\.)live\.com$/i, /(^|\.)apple\.com$/i,
  /(^|\.)challenges\.cloudflare\.com$/i, /(^|\.)okta\.com$/i, /(^|\.)auth0\.com$/i, /(^|\.)appleid\.apple\.com$/i, /(^|\.)clerk\.[a-z]+$/i,
];
const ICON = path.join(__dirname, '..', 'build', 'icon.png');

app.setName('Quo');
// Applies everywhere, including web workers, so every part of the page reports the same browser.
app.userAgentFallback = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome.split('.')[0]}.0.0.0 Safari/537.36`;
// Wayland app_id / notification grouping must match the installed .desktop file.
if (app.setDesktopName) app.setDesktopName('quo-linux.desktop');
// Matches StartupWMClass in the .desktop file so the dock groups windows correctly.
app.commandLine.appendSwitch('class', 'quo-linux');
// Lets PipeWire/PulseAudio pick devices properly and enables echo cancellation in WebRTC.
app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer,AudioServiceOutOfProcess');

// ---------- settings ----------
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const DEFAULTS = {
  audioInput: 'default',
  audioOutput: 'default',
  autoCall: false,       // press Enter in the dialer after filling the number
  closeToTray: true,
};
let settings = { ...DEFAULTS };
function loadSettings() {
  try { settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; } catch { /* first run */ }
}
function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
  } catch (e) { console.error('Could not save settings', e); }
}

// ---------- single instance + tel: links ----------
let win = null;
let tray = null;
let quitting = false;
let pendingDial = findPhoneLinkInArgv(process.argv);
let rendererReady = false;
const startHidden = process.argv.includes('--hidden');
let audioDevices = { inputs: [], outputs: [] };

if (!app.requestSingleInstanceLock()) {
  // Another Quo is already running; it receives our argv via 'second-instance'.
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const link = findPhoneLinkInArgv(argv);
    if (link && !win) { dial(link); return; }
    showWindow();
    if (link) dial(link);
  });
  app.whenReady().then(start);
}

function hostMatches(url, list) {
  try { const h = new URL(url).hostname; return list.some((re) => re.test(h)); } catch { return false; }
}

function showWindow() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// Quo's web app opens its dialer with the number filled in when it starts with
// ?handlerUrl=tel:<number>. That's the same route Quo's own browser protocol
// handler uses, so it behaves like the Windows app.
function handlerUrl(number) {
  const line = settings.dialLine;
  const path = line ? `/inbox/${encodeURIComponent(line.inboxId)}/${encodeURIComponent(line.section)}` : '/';
  return `${new URL(QUO_URL).origin}${path}?handlerUrl=${encodeURIComponent(`tel:${number}`)}`;
}

// The dialer calls from whichever line (inbox) is open in Quo. This lets the
// user pin the line phone links should use, e.g. the main line.
async function captureDialLine() {
  if (!win) return;
  const [pathname, title] = await win.webContents.executeJavaScript('[location.pathname, document.title]');
  const m = /^\/inbox\/([^/]+)\/([^/]+)/.exec(pathname);
  if (!m) { notify('Open the line you want in Quo first (click it in the sidebar), then try again.'); return; }
  const label = String(title || '').replace(/\s*[|\u2013-]\s*Quo\s*$/i, '').slice(0, 40) || 'selected line';
  settings.dialLine = { inboxId: decodeURIComponent(m[1]), section: decodeURIComponent(m[2]), label };
  saveSettings();
  buildMenus();
  notify(`Phone links will now call from: ${label}`);
}
let pendingAutoCall = false;

function dial(link) {
  console.log('[quo-linux] dial', link.number);
  if (!win) { pendingDial = link; createWindow(); return; }
  if (rendererReady && !settings.safeMode) {
    // The page decides: reopen Quo with the number, or use the dialer in place during a call.
    win.webContents.send('quo:dial', {
      ...link, autoCall: settings.autoCall, handlerUrl: handlerUrl(link.number), line: settings.dialLine || null,
    });
    return;
  }
  pendingAutoCall = settings.autoCall;
  win.loadURL(handlerUrl(link.number));
}

// ---------- window ----------
function chromeUserAgent() {
  // Present as regular Chrome so Quo and Google sign-in don't reject the app.
  // Real Chrome only reports the major version ("Chrome/142.0.0.0"); a full
  // version number is a tell-tale sign of an embedded browser to Cloudflare.
  const major = process.versions.chrome.split('.')[0];
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

function createWindow() {
  // Forget the saved position if that monitor is gone, so the window can't open off-screen.
  if (settings.bounds && settings.bounds.x !== undefined) {
    const { screen } = require('electron');
    const b = settings.bounds;
    const onScreen = screen.getAllDisplays().some(({ workArea: a }) =>
      b.x < a.x + a.width && b.x + b.width > a.x && b.y < a.y + a.height && b.y + b.height > a.y);
    if (!onScreen) settings.bounds = { width: b.width, height: b.height };
  }
  win = new BrowserWindow({
    width: settings.bounds?.width || 1280,
    height: settings.bounds?.height || 860,
    x: settings.bounds?.x,
    y: settings.bounds?.y,
    // Small enough to sit in a corner as a compact dialer. Quo's page scrolls
    // below its own layout width; Ctrl+- zooms out to fit more.
    minWidth: 280,
    minHeight: 240,
    title: 'Quo',
    icon: ICON,
    show: !startHidden || !!pendingDial,
    autoHideMenuBar: false,
    webPreferences: {
      partition: 'persist:quo',
      // Safe mode loads Quo with nothing of ours injected (for troubleshooting sign-in).
      preload: settings.safeMode ? undefined : path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: true,
      backgroundThrottling: false, // keep incoming-call ringing working while hidden
    },
  });

  win.webContents.setUserAgent(chromeUserAgent());
  if (pendingDial) {
    pendingAutoCall = settings.autoCall;
    win.loadURL(handlerUrl(pendingDial.number));
    pendingDial = null;
  } else {
    win.loadURL(QUO_URL);
  }

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (hostMatches(url, QUO_HOSTS) || hostMatches(url, AUTH_HOSTS) || url === 'about:blank') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520, height: 720, icon: ICON, autoHideMenuBar: true,
          webPreferences: { partition: 'persist:quo', sandbox: true, contextIsolation: true },
        },
      };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (e, url) => {
    if (!hostMatches(url, QUO_HOSTS) && !hostMatches(url, AUTH_HOSTS)) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });

  // Only a real page load resets readiness. ('did-start-loading' also fires for
  // Quo's many iframes, which left the app thinking the page was never ready
  // and made it reload Quo for every phone link.)
  win.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) rendererReady = false;
  });

  win.on('close', (e) => {
    if (!quitting && settings.closeToTray && tray) {
      e.preventDefault();
      win.hide();
    }
  });
  // Remember size and position between launches.
  let boundsTimer = null;
  const rememberBounds = () => {
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (!win || win.isMaximized() || win.isMinimized() || win.isFullScreen()) return;
      settings.bounds = win.getBounds();
      saveSettings();
    }, 500);
  };
  win.on('resize', rememberBounds);
  win.on('move', rememberBounds);

  win.on('closed', () => { win = null; rendererReady = false; });

  // Unread count shows up in the page title, e.g. "(3) Quo"
  win.on('page-title-updated', (_e, title) => {
    const m = title.match(/^\((\d+)\)/);
    const count = m ? Number(m[1]) : 0;
    app.setBadgeCount(count);
    if (tray) tray.setToolTip(count ? `Quo (${count} unread)` : 'Quo');
  });
}

// ---------- permissions ----------
function setupSession() {
  const ses = session.fromPartition('persist:quo');
  ses.setUserAgent(chromeUserAgent());
  const allowed = new Set([
    'media', 'audioCapture', 'notifications', 'clipboard-read', 'clipboard-sanitized-write',
    'speaker-selection', 'fullscreen', 'idle-detection',
  ]);
  // Things that need the user's trust: only Quo itself gets these.
  const sensitive = new Set([
    'media', 'audioCapture', 'videoCapture', 'notifications', 'geolocation', 'midi', 'midiSysex',
    'hid', 'serial', 'usb', 'bluetooth', 'display-capture', 'openExternal', 'pointerLock', 'keyboardLock',
  ]);
  const isQuo = (url) => hostMatches(url, QUO_HOSTS);
  ses.setPermissionRequestHandler((wc, permission, cb, details) => {
    const origin = details.requestingUrl || wc.getURL();
    if (permission === 'media') {
      // Audio only, Quo only; no camera or screen capture.
      const types = details.mediaTypes || [];
      return cb(isQuo(origin) && types.every((t) => t === 'audio'));
    }
    if (isQuo(origin)) return cb(allowed.has(permission) || !sensitive.has(permission));
    // Third-party frames (e.g. Cloudflare's human check) get ordinary browser
    // behaviour for harmless things like storage access, but nothing sensitive.
    cb(!sensitive.has(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission, origin) => {
    if (isQuo(origin)) return allowed.has(permission) || !sensitive.has(permission);
    return !sensitive.has(permission);
  });
}

// ---------- menus ----------
function deviceSubmenu(kind) {
  const list = kind === 'input' ? audioDevices.inputs : audioDevices.outputs;
  const key = kind === 'input' ? 'audioInput' : 'audioOutput';
  const items = [{
    label: 'System default',
    type: 'radio',
    checked: settings[key] === 'default' || !list.some((d) => d.deviceId === settings[key]),
    click: () => setAudio(key, 'default'),
  }];
  for (const d of list) {
    if (d.deviceId === 'default' || d.deviceId === 'communications') continue;
    items.push({
      label: d.label || `${kind === 'input' ? 'Microphone' : 'Speaker'} ${d.deviceId.slice(0, 6)}`,
      type: 'radio',
      checked: settings[key] === d.deviceId,
      click: () => setAudio(key, d.deviceId),
    });
  }
  items.push({ type: 'separator' }, { label: 'Refresh device list', click: () => requestDevices() });
  return items;
}

function setAudio(key, deviceId) {
  settings[key] = deviceId;
  saveSettings();
  if (win) win.webContents.send('quo:audio', { input: settings.audioInput, output: settings.audioOutput });
  buildMenus();
}

function requestDevices() {
  if (win && rendererReady) win.webContents.send('quo:list-devices');
}

function buildMenus() {
  const audioMenu = [
    { label: 'Microphone', submenu: deviceSubmenu('input') },
    { label: 'Speaker / Headset', submenu: deviceSubmenu('output') },
  ];

  const template = [
    {
      label: 'Quo',
      submenu: [
        { label: 'Dial number from clipboard', accelerator: 'CmdOrCtrl+Shift+D', click: dialFromClipboard },
        { type: 'separator' },
        {
          label: 'Phone links call from',
          submenu: [
            {
              label: settings.dialLine ? `Pinned line: ${settings.dialLine.label}` : 'Whichever line is open',
              enabled: false,
            },
            { type: 'separator' },
            { label: 'Pin the line that is open now', click: () => captureDialLine().catch((e) => notify(e.message)) },
            {
              label: 'Unpin (use whichever line is open)',
              enabled: !!settings.dialLine,
              click: () => { delete settings.dialLine; saveSettings(); buildMenus(); },
            },
          ],
        },
        {
          label: 'Auto-call after opening a tel: link',
          type: 'checkbox',
          checked: settings.autoCall,
          click: (i) => { settings.autoCall = i.checked; saveSettings(); },
        },
        {
          label: 'Keep running in tray when closed',
          type: 'checkbox',
          checked: settings.closeToTray,
          click: (i) => { settings.closeToTray = i.checked; saveSettings(); },
        },
        {
          label: 'Start at login',
          type: 'checkbox',
          checked: isAutostartEnabled(),
          click: (i) => setAutostart(i.checked),
        },
        {
          label: 'Set as default app for phone links',
          click: () => registerTelHandler(true),
        },
        {
          label: 'Safe mode (no tel:/audio features, for sign-in trouble)',
          type: 'checkbox',
          checked: !!settings.safeMode,
          click: (i) => { settings.safeMode = i.checked; saveSettings(); quitting = true; app.relaunch(); app.exit(0); },
        },
        { type: 'separator' },
        { label: 'Quit Quo', accelerator: 'CmdOrCtrl+Q', click: () => { quitting = true; app.quit(); } },
      ],
    },
    { role: 'editMenu' },
    { label: 'Audio', submenu: audioMenu },
    {
      label: 'View',
      submenu: [
        { label: 'Back', accelerator: 'Alt+Left', click: () => win && win.webContents.navigationHistory.goBack() },
        { label: 'Home', click: () => win && win.loadURL(QUO_URL) },
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));

  if (tray) {
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Show Quo', click: showWindow },
      { label: 'Dial number from clipboard', click: dialFromClipboard },
      { type: 'separator' },
      ...audioMenu,
      { type: 'separator' },
      { label: 'Quit', click: () => { quitting = true; app.quit(); } },
    ]));
  }
}

function dialFromClipboard() {
  const { parsePhoneLink } = require('./util');
  const text = clipboard.readText().trim();
  const link = parsePhoneLink(text.startsWith('tel:') ? text : `tel:${text}`);
  showWindow();
  if (link) dial(link); else notify('Clipboard does not contain a phone number.');
}

function notify(body) {
  if (Notification.isSupported()) new Notification({ title: 'Quo', body, icon: ICON }).show();
}

// ---------- autostart ----------
const autostartFile = path.join(os.homedir(), '.config', 'autostart', 'quo-linux.desktop');
function isAutostartEnabled() { return fs.existsSync(autostartFile); }
function setAutostart(on) {
  try {
    if (!on) { fs.rmSync(autostartFile, { force: true }); return; }
    // Packaged installs (Arch, deb) put a launcher in /usr/bin; system Electron's execPath isn't us.
    const exec = process.env.FLATPAK_ID ? `flatpak run ${process.env.FLATPAK_ID}`
      : process.env.APPIMAGE || (fs.existsSync('/usr/bin/quo-linux') ? '/usr/bin/quo-linux' : process.execPath);
    fs.mkdirSync(path.dirname(autostartFile), { recursive: true });
    fs.writeFileSync(autostartFile, [
      '[Desktop Entry]', 'Type=Application', 'Name=Quo',
      `Exec=${process.env.FLATPAK_ID ? exec : `"${exec}"`} --hidden`, 'Icon=quo-linux', 'X-GNOME-Autostart-enabled=true', '',
    ].join('\n'));
  } catch (e) { notify(`Could not change autostart: ${e.message}`); }
}

// ---------- tel: handler registration ----------
const DESKTOP_ID = 'quo-linux.desktop';
function registerTelHandler(verbose) {
  const { execFile } = require('child_process');
  const run = (cmd, args) => new Promise((res) => execFile(cmd, args, (err) => res(!err)));
  (async () => {
    try {
      const appsDir = path.join(os.homedir(), '.local', 'share', 'applications');
      if (process.env.APPIMAGE) {
        // AppImages don't install a .desktop file, so write one for the current user.
        const iconDir = path.join(os.homedir(), '.local', 'share', 'icons', 'hicolor', '512x512', 'apps');
        fs.mkdirSync(appsDir, { recursive: true });
        fs.mkdirSync(iconDir, { recursive: true });
        fs.copyFileSync(ICON, path.join(iconDir, 'quo-linux.png'));
        fs.writeFileSync(path.join(appsDir, DESKTOP_ID), [
          '[Desktop Entry]', 'Name=Quo', 'GenericName=Business Phone', 'Comment=Quo calls and texts',
          `Exec="${process.env.APPIMAGE}" %U`, 'Icon=quo-linux', 'Type=Application', 'Terminal=false',
          'Categories=Network;Telephony;', 'StartupWMClass=quo-linux',
          'MimeType=x-scheme-handler/tel;x-scheme-handler/callto;', '',
        ].join('\n'));
        await run('update-desktop-database', [appsDir]);
      }
      let ok = (await run('xdg-mime', ['default', DESKTOP_ID, 'x-scheme-handler/tel']))
        && (await run('xdg-mime', ['default', DESKTOP_ID, 'x-scheme-handler/callto']));
      if (!ok) ok = writeMimeappsList(['x-scheme-handler/tel', 'x-scheme-handler/callto']);
      if (ok) { settings.registered = true; saveSettings(); }
      if (verbose || !ok) {
        notify(ok ? 'Quo now opens phone links.'
          : 'Could not set Quo as the phone link handler. Run: xdg-mime default quo-linux.desktop x-scheme-handler/tel');
      }
    } catch (e) { notify(`Could not register phone links: ${e.message}`); }
  })();
}

// Fallback when xdg-mime isn't installed: edit ~/.config/mimeapps.list directly.
function writeMimeappsList(types) {
  try {
    const file = path.join(os.homedir(), '.config', 'mimeapps.list');
    let lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
    let start = lines.findIndex((l) => l.trim() === '[Default Applications]');
    if (start === -1) { lines.push('[Default Applications]'); start = lines.length - 1; }
    lines = lines.filter((l, i) => i <= start || !types.some((t) => l.startsWith(`${t}=`)) || !inSection(lines, i, start));
    lines.splice(start + 1, 0, ...types.map((t) => `${t}=${DESKTOP_ID}`));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, lines.join('\n').replace(/\n*$/, '\n'));
    return true;
  } catch { return false; }
}
function inSection(lines, i, start) {
  for (let j = i; j > start; j--) if (/^\[.*\]$/.test(lines[j].trim())) return false;
  return true;
}

// ---------- IPC from preload ----------
ipcMain.handle('quo:get-audio', () => ({ input: settings.audioInput, output: settings.audioOutput }));
ipcMain.on('quo:ready', (e) => {
  if (!win || e.sender !== win.webContents) return;
  rendererReady = true;
  requestDevices();
  if (pendingDial) { const d = pendingDial; pendingDial = null; dial(d); }
  if (pendingAutoCall) { pendingAutoCall = false; win.webContents.send('quo:autocall'); }
});
ipcMain.on('quo:devices', (e, devices) => {
  if (!win || e.sender !== win.webContents) return;
  audioDevices = devices;
  buildMenus();
});
// Window commands from Quo's desktop bridge (see preload.js).
ipcMain.handle('quo:win', (e, name, arg) => {
  if (!win || e.sender !== win.webContents) return undefined;
  switch (name) {
    case 'show': case 'focus': case 'restore': showWindow(); return undefined;
    case 'minimize': win.minimize(); return undefined;
    case 'maximize': win.maximize(); return undefined;
    case 'unmaximize': win.unmaximize(); return undefined;
    case 'close': win.close(); return undefined;
    case 'isMaximized': return win.isMaximized();
    case 'isMinimized': return win.isMinimized();
    case 'isFullScreen': return win.isFullScreen();
    case 'badge': app.setBadgeCount(arg); return undefined;
    case 'openExternal':
      if (/^(https?|mailto):/i.test(arg)) shell.openExternal(arg);
      return undefined;
    default: return undefined;
  }
});
ipcMain.on('quo:dial-failed', (_e, number) => {
  clipboard.writeText(number);
  notify(`Couldn't open the dialer automatically. ${number} is copied, paste it into the dialer.`);
});

// ---------- startup ----------
function start() {
  loadSettings();
  setupSession();

  // Make Quo the handler for tel: links the first time it runs. Inside a
  // Flatpak the exported .desktop file handles this, and xdg-mime can't reach the host.
  if (!settings.registered && !process.env.FLATPAK_ID) registerTelHandler(false);

  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 22, height: 22 }));
  tray.setToolTip('Quo');
  tray.on('click', showWindow);

  createWindow();
  buildMenus();
}

app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { if (!tray) app.quit(); });
