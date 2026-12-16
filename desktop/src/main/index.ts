// Windows, tray, shortcuts and the one IPC door. It never sends input to the
// desktop: only the native host does, behind its own checks.
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, Menu, nativeImage, Notification, powerMonitor, protocol, safeStorage, screen, session, shell, systemPreferences, Tray } from 'electron'
import { writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, normalize, sep } from 'node:path'
import { Request, type Settings, type State } from '../shared/types'
import { Engine } from './engine'
import { redact } from './redact'
import { History, Log, SettingsStore, Vault } from './store'
import { checks, notes, speechModel } from './tools'

const dev = !app.isPackaged
const win = process.platform === 'win32'
const ORIGIN = 'tiller://app/'
const ARM_MS = 500 // a click already on its way never approves anything

app.setName('Tiller')
app.setAppUserModelId('app.tiller.desktop')
if (dev && process.env.TILLER_DATA) app.setPath('userData', process.env.TILLER_DATA)
if (!app.requestSingleInstanceLock()) app.exit()
protocol.registerSchemesAsPrivileged([{ scheme: 'tiller', privileges: { standard: true, secure: true, supportFetchAPI: true } }])

let engine: Engine
let quitting = false
let tray: Tray | null = null
const windows: Record<'main' | 'companion' | 'overlay' | 'confirm', BrowserWindow | null> = { main: null, companion: null, overlay: null, confirm: null }

const asset = (name: string) => (dev ? join(app.getAppPath(), 'assets', name) : join(process.resourcesPath, name))

function paths() {
  const data = app.getPath('userData')
  if (!dev) {
    const r = process.resourcesPath
    return { python: join(r, 'python', 'python.exe'), pythonArgs: ['-P', '-m', 'freefall.cli'], host: join(r, 'bin', 'freefall-windows.exe'), hostArgs: ['--host'], data }
  }
  const root = join(app.getAppPath(), '..')
  return {
    python: process.env.FREEFALL_PYTHON ?? join(root, win ? '.venv/Scripts/python.exe' : '.venv/bin/python'),
    pythonArgs: ['-P', '-m', 'freefall.cli'],
    host: join(root, `clients/target/debug/freefall-windows${win ? '.exe' : ''}`),
    hostArgs: win && !process.env.TILLER_FAKE ? ['--host'] : ['--host', '--fake'],
    data,
  }
}

// ---- windows

function open(view: keyof typeof windows, o: Electron.BrowserWindowConstructorOptions): BrowserWindow {
  const w = new BrowserWindow({
    show: false, backgroundColor: '#0c1a1d', title: 'Tiller', icon: asset('icon.png'), ...o,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
      devTools: dev, spellcheck: false, backgroundThrottling: view !== 'companion', // it plays and records sound
    },
  })
  // The agent never sees, and so never reads or aims at, Tiller's own windows.
  w.setContentProtection(true)
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.webContents.on('will-navigate', (e) => e.preventDefault())
  w.webContents.on('render-process-gone', (_, d) => {
    engine.log.write('window crashed', { view, reason: d.reason })
    if (!quitting) w.webContents.reload()
  })
  void w.loadURL(`${ORIGIN}index.html#${view}`)
  windows[view] = w
  return w
}

const floating: Electron.BrowserWindowConstructorOptions = {
  frame: false, transparent: true, backgroundColor: '#00000000', resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
  skipTaskbar: true, alwaysOnTop: true, hasShadow: false,
}

function showMain(page?: string): void {
  let w = windows.main
  if (!w) {
    w = open('main', { width: 1080, height: 740, minWidth: 820, minHeight: 560, autoHideMenuBar: true })
    w.once('ready-to-show', () => w!.show())
    w.on('close', (e) => {
      if (quitting) return
      e.preventDefault() // it stays in the tray; Quit is there
      w!.hide()
    })
  } else {
    if (w.isMinimized()) w.restore()
    w.show()
    w.focus()
  }
  if (page) w.webContents.send('page', page)
}

function showCompanion(focus = true): void {
  let w = windows.companion
  if (!w) {
    const { workArea: a } = screen.getPrimaryDisplay()
    const width = 440
    w = open('companion', { ...floating, width, height: 84, x: Math.round(a.x + (a.width - width) / 2), y: a.y + a.height - 100 })
    w.setAlwaysOnTop(true, 'floating')
    w.on('close', (e) => {
      if (quitting) return
      e.preventDefault()
      w!.hide()
    })
    w.once('ready-to-show', () => engine.state.settings.onboarded && w!.showInactive())
  } else if (focus) {
    w.show()
    w.focus()
  } else w.showInactive()
}

/** Give the keyboard back to the program the user was in. */
function yieldFocus(from: BrowserWindow | null): void {
  if (!win || !from?.isFocused()) return
  if (from === windows.companion) {
    from.hide()
    from.showInactive()
  } else if (from === windows.main && engine.state.settings.mode === 'drive') from.minimize()
}

function openOverlay(): void {
  const w = open('overlay', { ...floating, focusable: false, width: 100, height: 100 })
  w.setIgnoreMouseEvents(true)
  w.setAlwaysOnTop(true, 'screen-saver')
}

let asked: { id: string; at: number } | null = null

/** Physical desktop pixels to the overlay's own coordinates. */
const dipPoint = (x: number, y: number) => (win ? screen.screenToDipPoint({ x, y }) : { x, y })
function draw(d: Record<string, any> | null): void {
  const w = windows.overlay
  if (!w) return
  // Nothing is drawn over a question.
  if (!d || asked) {
    w.webContents.send('draw', null)
    w.hide()
    return
  }
  const [x, y] = d.kind === 'target' ? [d.x, d.y] : [d.region[0], d.region[1]]
  const p = dipPoint(x, y)
  const { bounds } = screen.getDisplayNearestPoint({ x: Math.round(p.x), y: Math.round(p.y) })
  w.setBounds(bounds)
  if (!w.isVisible()) w.showInactive()
  const at = { x: p.x - bounds.x, y: p.y - bounds.y }
  if (d.kind === 'target') {
    w.webContents.send('draw', { kind: 'target', ...at, acting: d.acting })
    return
  }
  const far = dipPoint(d.region[0] + d.region[2], d.region[1] + d.region[3])
  w.webContents.send('draw', { kind: 'shape', verb: d.verb, args: d.args, rect: d.rect, ...at, sx: (far.x - p.x) / d.frame[0], sy: (far.y - p.y) / d.frame[1] })
}

function answer(id: string, approved: boolean): void {
  if (approved && (asked?.id !== id || Date.now() - asked.at < ARM_MS)) return
  engine.answer(id, approved)
}
/** Its own window that never takes the keyboard, so answering does not change
 * which program is in front. */
function syncConfirm(s: State): void {
  const q = s.question
  if (q?.id === asked?.id) return
  globalShortcut.unregister('Control+Shift+Y')
  globalShortcut.unregister('Control+Shift+N')
  asked = q && { id: q.id, at: Date.now() }
  const w = windows.confirm
  if (!q) {
    w?.hide()
    return
  }
  draw(null)
  globalShortcut.register('Control+Shift+Y', () => answer(q.id, true))
  globalShortcut.register('Control+Shift+N', () => answer(q.id, false))
  const { workArea: a } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  w?.setBounds({ x: Math.round(a.x + (a.width - 480) / 2), y: Math.round(a.y + a.height * 0.2), width: 480, height: 360 })
  w?.setAlwaysOnTop(true, 'screen-saver')
  w?.showInactive()
  w?.moveTop()
  notify('Tiller needs your answer', 'Nothing happens until you allow it.')
}

function notify(title: string, body: string): void {
  if (Notification.isSupported() && !windows.main?.isFocused()) new Notification({ title, body, silent: true }).show()
}

// ---- shortcuts, tray, start with Windows

function shortcuts(s: Settings): void {
  globalShortcut.unregisterAll()
  const failed: string[] = []
  const add = (keys: string, fn: () => void) => {
    if (!keys) return
    let ok = false
    try {
      ok = globalShortcut.register(keys, fn)
    } catch {
      // not a key combination
    }
    if (!ok) failed.push(keys)
  }
  add(s.shortcuts.talk, () => {
    // In Drive the agent's own keys could be this combination: no microphone then.
    if (engine.state.phase === 'executing' && engine.state.settings.mode === 'drive') return
    const hold = s.talkStyle === 'hold' && win // letting go is seen by the host
    if (engine.state.phase !== 'listening') {
      showCompanion(false)
      engine.startTalk()
    } else if (!hold) engine.endTalk()
  })
  add(s.shortcuts.show, () => (windows.companion?.isVisible() ? windows.companion.hide() : showCompanion()))
  add(s.shortcuts.stop, () => engine.stop())
  engine.patchState({ shortcutsFailed: failed })
}

function applyStartup(s: Settings): void {
  if (!dev) app.setLoginItemSettings({ openAtLogin: s.openAtLogin, path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: ['--hidden'] })
}

function makeTray(): void {
  const image = nativeImage.createFromPath(asset('icon.png')).resize({ width: 16, height: 16 })
  tray = new Tray(image)
  tray.setToolTip('Tiller')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Tiller', click: () => showMain() },
    { label: 'Show companion', click: () => showCompanion() },
    { type: 'separator' },
    { label: 'Stop everything', click: () => engine.stop() },
    { type: 'separator' },
    { label: 'Quit Tiller', click: () => app.quit() },
  ]))
  tray.on('click', () => showMain())
}

// ---- what a page may ask for

const PANELS = { microphone: 'ms-settings:privacy-microphone', freefall: 'https://github.com/walidboulanouar/freefall' }

async function handle(r: Request, from: BrowserWindow | null): Promise<unknown> {
  switch (r.do) {
    case 'submit':
      yieldFocus(from)
      return engine.submit(r.text)
    case 'stop': return engine.stop()
    // Only the question window may allow something; any window may refuse.
    case 'answer': return answer(r.id, r.approved && from !== null && from === windows.confirm)
    case 'settings': {
      await engine.change(r.patch)
      if (r.patch.shortcuts || r.patch.talkStyle) shortcuts(engine.state.settings)
      if (r.patch.openAtLogin !== undefined) applyStartup(engine.state.settings)
      if (r.patch.onboarded) showCompanion(false)
      return
    }
    case 'setKey': return engine.setKey(r.vendor, r.key)
    case 'deleteKey': return engine.setKey(r.vendor, null)
    case 'testModel': return engine.testModel()
    case 'reconnect': return engine.restart()
    case 'dismissProblem': return engine.patchState({ problem: null })
    case 'refreshApps': return engine.refreshApps()
    case 'lastFrame': return engine.lastFrame()
    case 'task': return engine.task(r.action, r.id)
    case 'talk': return r.on ? engine.startTalk() : engine.endTalk()
    case 'audio': return engine.audio(r.pcm)
    case 'audioDone': return engine.audioDone()
    case 'micFailed':
      engine.endTalk(false)
      return engine.patchState({ mic: micStatus(), problem: { code: 'mic', message: r.message, fix: 'voice' } })
    case 'live': return engine.live(r.on)
    case 'history': return engine.history.items
    case 'clearHistory':
      engine.history.clear()
      return engine.log.clear()
    case 'checks':
      engine.patchState({ mic: micStatus() })
      return checks(engine)
    case 'exportDiagnostics': return exportDiagnostics()
    case 'speechModel': return speechModel(engine, r.action, r.model)
    case 'notes': return notes(engine, r.action, r.app, r.text)
    case 'openPanel': return r.panel === 'logs' ? shell.openPath(engine.log.dir) : shell.openExternal(PANELS[r.panel])
    case 'size': {
      const w = windows.companion
      if (!w || from !== w) return
      const b = w.getBounds()
      const height = Math.round(r.height)
      w.setBounds({ ...b, y: b.y + b.height - height, height }) // grows upwards
      return
    }
    case 'window': return r.action === 'main' ? showMain(r.page) : windows.companion?.hide()
  }
}

const micStatus = () => (process.platform === 'linux' ? 'unknown' : systemPreferences.getMediaAccessStatus('microphone'))

/** A file the user saves and may send; nothing is uploaded. */
async function exportDiagnostics(): Promise<boolean> {
  const { filePath } = await dialog.showSaveDialog({ defaultPath: 'tiller-diagnostics.json' })
  if (!filePath) return false
  const { memory: _, excluded, saved, ...settings } = engine.state.settings
  writeFileSync(filePath, redact(JSON.stringify({ version: app.getVersion(), checks: checks(engine), settings: { ...settings, excluded: excluded.length, saved: saved.length }, problem: engine.state.problem }, null, 2)))
  return true
}

// ---- start and end

const TYPES: Record<string, string> = { html: 'text/html', js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml', png: 'image/png' }
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; media-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

void app.whenReady().then(() => {
  const root = join(app.getAppPath(), 'dist', 'renderer')
  protocol.handle('tiller', async (req) => {
    const u = new URL(req.url)
    const file = normalize(join(root, decodeURIComponent(u.pathname)))
    const type = TYPES[file.split('.').at(-1)!]
    if (u.host !== 'app' || !file.startsWith(root + sep) || !type) return new Response('not found', { status: 404 })
    const body = await readFile(file).catch(() => null)
    return new Response(body && new Uint8Array(body), { status: body ? 200 : 404, headers: { 'content-type': type, 'content-security-policy': CSP, 'x-content-type-options': 'nosniff' } })
  })
  // The companion records; nothing else is ever granted to a page.
  const mic = (wc: Electron.WebContents | null, permission: string, media?: string[]) =>
    permission === 'media' && wc !== null && wc === windows.companion?.webContents && !media?.includes('video')
  session.defaultSession.setPermissionRequestHandler((wc, p, done, d) => done(mic(wc, p, (d as { mediaTypes?: string[] }).mediaTypes)))
  session.defaultSession.setPermissionCheckHandler((wc, p) => mic(wc, p))

  const p = paths()
  engine = new Engine(
    p,
    new SettingsStore(join(p.data, 'settings.json')),
    new Vault(join(p.data, 'keys.json'), safeStorage),
    new History(join(p.data, 'history.json')),
    new Log(join(p.data, 'logs')),
    app.getVersion(),
  )
  engine.patchState({ mic: micStatus() })

  const ours = (e: Electron.IpcMainInvokeEvent) => {
    if (!e.senderFrame?.url.startsWith(ORIGIN)) throw new Error('refused')
  }
  ipcMain.handle('state', (e) => (ours(e), engine.state))
  ipcMain.handle('request', (e, raw) => {
    ours(e)
    const r = Request.safeParse(raw)
    if (!r.success) throw new Error('That value is not valid.')
    return handle(r.data, BrowserWindow.fromWebContents(e.sender))
  })

  let last: State['phase'] = 'starting'
  engine.on('state', (s: State) => {
    for (const v of ['main', 'companion', 'confirm'] as const) windows[v]?.webContents.send('state', s)
    syncConfirm(s)
    if (s.phase !== last) {
      last = s.phase
      tray?.setToolTip(s.sharing ? 'Tiller is looking at your screen' : 'Tiller')
      if (s.phase === 'completed') notify(s.verified ? 'Done' : 'Finished, not verified', s.detail)
      if (s.phase === 'error') notify('Tiller stopped', s.problem?.message ?? '')
    }
  })
  engine.on('draw', draw)
  for (const c of ['talk', 'voice', 'say'] as const) engine.on(c, (v) => windows.companion?.webContents.send(c, v))

  openOverlay()
  open('confirm', { ...floating, focusable: false, width: 480, height: 360 })
  showCompanion(false)
  if (!process.argv.includes('--hidden') || !engine.state.settings.onboarded) showMain()
  makeTray()
  shortcuts(engine.state.settings)
  applyStartup(engine.state.settings)
  // Nobody is there to take over: stop.
  powerMonitor.on('lock-screen', () => engine.stop())
  powerMonitor.on('suspend', () => engine.stop())
  app.on('activate', () => showMain())
  void engine.start()
})

app.on('second-instance', () => showMain())
app.on('window-all-closed', () => {})
app.on('before-quit', (e) => {
  if (quitting) return
  quitting = true
  e.preventDefault()
  globalShortcut.unregisterAll()
  const end = () => app.exit()
  setTimeout(end, 8000).unref()
  void engine.shutdown().then(end, end)
})
