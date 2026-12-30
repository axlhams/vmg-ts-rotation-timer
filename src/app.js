import {
  DEFAULT_HOST_NAMES,
  formatCountdown,
  formatClockTime,
  formatShortClock,
  formatMinutesLabel,
  formatDurationSummary,
  getEffectiveDurationMs,
  computeLiveRemainingMs,
  computeScheduleEtas,
  parseHostImportText,
  exportHostsAsJson,
  exportHostsAsTxt,
  buildWindowTitle,
  logBadgeLabel,
  escapeHtml,
} from './state.js';
import { playRotationSound, playPreWarningCue } from './audio.js';

const hasTauri = Boolean(
  window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function'
);
const tauriInvoke = hasTauri ? window.__TAURI__.core.invoke : null;
const tauriWindow =
  hasTauri && window.__TAURI__.window && typeof window.__TAURI__.window.getCurrentWindow === 'function'
    ? window.__TAURI__.window.getCurrentWindow()
    : null;
const tauriNotification = hasTauri && window.__TAURI__.notification ? window.__TAURI__.notification : null;

const BROWSER_STORAGE_KEY = 'vmg_ts_rotation_timer_preview_v2';
const MINI_SIZE = { width: 205, height: 88 };
const DEFAULT_FULL_SIZE = { width: 376, height: 520 };

// Runtime state
let appState = null;
let clockOffsetMs = 0;
let dataFilePath = '-';
let sidecarMode = hasTauri ? 'connecting' : 'browser-preview';
let isSyncing = false;
let lastRenderedTitle = '';
let flashTimerId = null;
let alertBannerTimerId = null;
let editingHostId = null;
let draggedHostId = null;
let confirmClearUntil = 0;
let confirmResetDefaultsUntil = 0;
let confirmClearTimer = null;
let confirmResetTimer = null;
let searchQuery = '';
let lastRolloverAttemptAt = 0;
let lastPeriodicSyncAt = 0;
let lastPreWarnKey = '';
let lastFullSize = { ...DEFAULT_FULL_SIZE };
let isMiniMode = false;
let lastBorderlessApplied = null;

// DOM refs
const el = {
  appShell: document.getElementById('appShell'),
  dragRegion: document.getElementById('dragRegion'),
  statusDot: document.getElementById('statusDot'),
  soundQuickBtn: document.getElementById('soundQuickBtn'),
  soundQuickIcon: document.getElementById('soundQuickIcon'),
  miniBtn: document.getElementById('miniBtn'),
  pinBtn: document.getElementById('pinBtn'),
  pinLabel: document.getElementById('pinLabel'),
  drawerBtn: document.getElementById('drawerBtn'),
  hostCountBadge: document.getElementById('hostCountBadge'),
  alertBanner: document.getElementById('alertBanner'),

  heroArea: document.getElementById('heroArea'),
  miniPrevBtn: document.getElementById('miniPrevBtn'),
  miniToggleBtn: document.getElementById('miniToggleBtn'),
  miniNextBtn: document.getElementById('miniNextBtn'),
  miniExpandBtn: document.getElementById('miniExpandBtn'),

  nowBadge: document.getElementById('nowBadge'),
  loopBadge: document.getElementById('loopBadge'),
  heroPos: document.getElementById('heroPos'),
  activeHostName: document.getElementById('activeHostName'),
  activeHostNote: document.getElementById('activeHostNote'),
  countdownDisplay: document.getElementById('countdownDisplay'),
  progressFill: document.getElementById('progressFill'),
  nextHostName: document.getElementById('nextHostName'),
  etaEndTag: document.getElementById('etaEndTag'),
  durationTag: document.getElementById('durationTag'),

  toggleBtn: document.getElementById('toggleBtn'),
  prevBtn: document.getElementById('prevBtn'),
  nextBtn: document.getElementById('nextBtn'),
  minus1Btn: document.getElementById('minus1Btn'),
  plus1Btn: document.getElementById('plus1Btn'),
  plus5Btn: document.getElementById('plus5Btn'),
  resetBtn: document.getElementById('resetBtn'),

  drawer: document.getElementById('drawer'),
  tabBtns: Array.from(document.querySelectorAll('.tab-btn')),
  tabHosts: document.getElementById('tab-hosts'),
  tabLog: document.getElementById('tab-log'),
  tabSettings: document.getElementById('tab-settings'),

  addHostForm: document.getElementById('addHostForm'),
  addHostName: document.getElementById('addHostName'),
  addHostMin: document.getElementById('addHostMin'),
  addHostNote: document.getElementById('addHostNote'),
  cycleStatsText: document.getElementById('cycleStatsText'),
  rotationStatsText: document.getElementById('rotationStatsText'),
  searchRow: document.getElementById('searchRow'),
  searchHostInput: document.getElementById('searchHostInput'),
  hostList: document.getElementById('hostList'),

  importBox: document.getElementById('importBox'),
  importText: document.getElementById('importText'),
  importFileInput: document.getElementById('importFileInput'),
  importAppendBtn: document.getElementById('importAppendBtn'),
  importReplaceBtn: document.getElementById('importReplaceBtn'),
  importCancelBtn: document.getElementById('importCancelBtn'),

  openImportBtn: document.getElementById('openImportBtn'),
  exportJsonBtn: document.getElementById('exportJsonBtn'),
  exportTxtBtn: document.getElementById('exportTxtBtn'),
  clearHostsBtn: document.getElementById('clearHostsBtn'),

  logList: document.getElementById('logList'),
  resetFirstBtn: document.getElementById('resetFirstBtn'),
  resetStatsBtn: document.getElementById('resetStatsBtn'),
  clearLogBtn: document.getElementById('clearLogBtn'),

  defaultDurationInput: document.getElementById('defaultDurationInput'),
  saveDurationBtn: document.getElementById('saveDurationBtn'),
  applyAllDurationBtn: document.getElementById('applyAllDurationBtn'),
  applyCurrentCheck: document.getElementById('applyCurrentCheck'),
  loopEnabledToggle: document.getElementById('loopEnabledToggle'),

  audioToggle: document.getElementById('audioToggle'),
  audioPresetSelect: document.getElementById('audioPresetSelect'),
  testSoundBtn: document.getElementById('testSoundBtn'),
  audioVolumeRange: document.getElementById('audioVolumeRange'),
  audioVolumeVal: document.getElementById('audioVolumeVal'),
  audioRepeatSelect: document.getElementById('audioRepeatSelect'),

  autoRestoreToggle: document.getElementById('autoRestoreToggle'),
  flashTaskbarToggle: document.getElementById('flashTaskbarToggle'),
  alwaysOnTopToggle: document.getElementById('alwaysOnTopToggle'),
  borderlessToggle: document.getElementById('borderlessToggle'),
  toastToggle: document.getElementById('toastToggle'),
  preWarningSelect: document.getElementById('preWarningSelect'),
  flashSecInput: document.getElementById('flashSecInput'),
  testAlertBtn: document.getElementById('testAlertBtn'),
  opacityRange: document.getElementById('opacityRange'),
  opacityVal: document.getElementById('opacityVal'),
  sidecarModeBadge: document.getElementById('sidecarModeBadge'),
  dataFilePath: document.getElementById('dataFilePath'),
  resetDefaultsBtn: document.getElementById('resetDefaultsBtn'),

  footerStatus: document.getElementById('footerStatus'),
  footerSaved: document.getElementById('footerSaved'),
};

function setFooter(msg, tone = '') {
  el.footerStatus.textContent = msg;
  el.footerStatus.classList.remove('error', 'ok');
  if (tone) el.footerStatus.classList.add(tone);
}

/* ---------- Browser preview fallback adapter ---------- */
function makeBrowserDefaultState(now = Date.now()) {
  const defaultDurationMinutes = 25;
  const ms = defaultDurationMinutes * 60 * 1000;
  return {
    version: 2,
    hosts: DEFAULT_HOST_NAMES.map((name, i) => ({
      id: `h_prev_${i}_${now.toString(36)}`,
      name,
      durationMinutes: null,
      note: '',
      completedTurns: 0,
    })),
    defaultDurationMinutes,
    activeIndex: 0,
    remainingMs: ms,
    remainingSeconds: Math.ceil(ms / 1000),
    running: false,
    targetEndAt: null,
    lastUpdatedAt: now,
    loopEnabled: true,
    totalRotations: 0,
    sessionStartedAt: now,
    settings: {
      alwaysOnTop: true,
      autoRestoreOnRotate: true,
      flashTaskbar: true,
      audioEnabled: true,
      audioPreset: 'alarm',
      audioVolume: 1.0,
      audioRepeat: 2,
      toastEnabled: false,
      flashDurationSec: 5,
      preWarningSec: 60,
      opacity: 1.0,
      borderless: false,
    },
    rotationLog: [],
  };
}

function browserLoad() {
  try {
    const raw = localStorage.getItem(BROWSER_STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  const fresh = makeBrowserDefaultState();
  browserSave(fresh);
  return fresh;
}

function browserSave(state) {
  try {
    localStorage.setItem(BROWSER_STORAGE_KEY, JSON.stringify(state));
  } catch (_) {}
}

function browserAppendLog(state, entry) {
  state.rotationLog.unshift({
    id: `l_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: entry.timestamp || Date.now(),
    type: entry.type || 'info',
    fromHost: entry.fromHost || null,
    toHost: entry.toHost || null,
    note: entry.note || '',
  });
  if (state.rotationLog.length > 250) state.rotationLog.length = 250;
}

function browserReconcile(state, now) {
  const transitions = [];
  if (state.hosts.length === 0) {
    state.activeIndex = 0; state.running = false; state.targetEndAt = null; state.remainingMs = 0; state.remainingSeconds = 0;
    return transitions;
  }
  if (!state.running || !Number.isFinite(Number(state.targetEndAt))) return transitions;
  const delta = state.targetEndAt - now;
  if (delta > 0) {
    state.remainingMs = delta; state.remainingSeconds = Math.ceil(delta / 1000);
    return transitions;
  }
  let elapsedPast = now - state.targetEndAt;
  const durations = state.hosts.map((h) => getEffectiveDurationMs(state, h));
  const firstFrom = state.hosts[state.activeIndex];
  firstFrom.completedTurns = (firstFrom.completedTurns || 0) + 1;
  state.totalRotations = (state.totalRotations || 0) + 1;
  if (state.loopEnabled === false && state.activeIndex === state.hosts.length - 1) {
    state.running = false; state.targetEndAt = null; state.remainingMs = 0; state.remainingSeconds = 0;
    browserAppendLog(state, { timestamp: now, type: 'complete', fromHost: firstFrom.name, note: 'Single Pass selesai' });
    transitions.push({ type: 'complete', fromHost: firstFrom.name, toHost: firstFrom.name, nextHost: null, completed: true });
    return transitions;
  }
  state.activeIndex = (state.activeIndex + 1) % state.hosts.length;
  const fullCycle = durations.reduce((a, b) => a + b, 0);
  if (state.loopEnabled !== false && fullCycle > 0 && elapsedPast >= fullCycle) {
    const cycles = Math.floor(elapsedPast / fullCycle);
    elapsedPast %= fullCycle;
    state.hosts.forEach((h) => { h.completedTurns = (h.completedTurns || 0) + cycles; });
    state.totalRotations += cycles * state.hosts.length;
  }
  while (elapsedPast >= durations[state.activeIndex]) {
    elapsedPast -= durations[state.activeIndex];
    state.hosts[state.activeIndex].completedTurns = (state.hosts[state.activeIndex].completedTurns || 0) + 1;
    state.totalRotations += 1;
    state.activeIndex = (state.activeIndex + 1) % state.hosts.length;
  }
  state.remainingMs = durations[state.activeIndex] - elapsedPast;
  state.remainingSeconds = Math.ceil(state.remainingMs / 1000);
  state.targetEndAt = now + state.remainingMs;
  const to = state.hosts[state.activeIndex];
  const next = state.loopEnabled === false && state.activeIndex === state.hosts.length - 1 ? null : state.hosts[(state.activeIndex + 1) % state.hosts.length];
  browserAppendLog(state, { timestamp: now, type: 'auto', fromHost: firstFrom.name, toHost: to.name, note: 'Auto' });
  transitions.push({ type: 'auto', fromHost: firstFrom.name, toHost: to.name, nextHost: next ? next.name : null });
  return transitions;
}

function browserCall(cmd, payload = {}) {
  const now = Date.now();
  const s = appState || browserLoad();
  const transitions = browserReconcile(s, now);
  const active = s.hosts[s.activeIndex];

  const switchIdx = (idx, type, note) => {
    if (!s.hosts.length) return;
    const from = s.hosts[s.activeIndex];
    if (type === 'skip' && from) {
      from.completedTurns = (from.completedTurns || 0) + 1;
      s.totalRotations = (s.totalRotations || 0) + 1;
    }
    s.activeIndex = ((idx % s.hosts.length) + s.hosts.length) % s.hosts.length;
    const to = s.hosts[s.activeIndex];
    const next = s.loopEnabled === false && s.activeIndex === s.hosts.length - 1 ? null : s.hosts[(s.activeIndex + 1) % s.hosts.length];
    const d = getEffectiveDurationMs(s, to);
    s.remainingMs = d; s.remainingSeconds = Math.ceil(d / 1000);
    s.targetEndAt = s.running ? now + d : null;
    browserAppendLog(s, { timestamp: now, type, fromHost: from?.name, toHost: to.name, note });
    transitions.push({ type, fromHost: from?.name, toHost: to.name, nextHost: next ? next.name : null });
  };

  switch (cmd) {
    case 'get_state': break;
    case 'start':
    case 'resume':
      if (!s.hosts.length) throw new Error('Daftar host kosong.');
      s.running = true;
      if (s.remainingMs <= 0) s.remainingMs = getEffectiveDurationMs(s, active);
      s.targetEndAt = now + s.remainingMs;
      break;
    case 'pause':
      if (s.running) {
        s.remainingMs = Math.max(0, s.targetEndAt - now);
        s.remainingSeconds = Math.ceil(s.remainingMs / 1000);
        s.running = false; s.targetEndAt = null;
      }
      break;
    case 'toggle':
      return s.running ? browserCall('pause') : browserCall('start');
    case 'next': switchIdx(s.activeIndex + 1, 'skip', 'Manual next'); break;
    case 'prev': switchIdx(s.activeIndex - 1, 'prev', 'Manual prev'); break;
    case 'jump_to': switchIdx(payload.index ?? s.hosts.findIndex((h) => h.id === payload.id), 'jump', 'Manual jump'); break;
    case 'add_minutes': {
      if (!s.hosts.length) break;
      const mins = Number(payload.minutes) || 5;
      const base = s.running ? Math.max(0, s.targetEndAt - now) : s.remainingMs;
      s.remainingMs = Math.max(1000, base + mins * 60 * 1000);
      s.remainingSeconds = Math.ceil(s.remainingMs / 1000);
      if (s.running) s.targetEndAt = now + s.remainingMs;
      browserAppendLog(s, { timestamp: now, type: 'adjust', fromHost: active?.name, toHost: active?.name, note: `${mins > 0 ? '+' : ''}${mins}m` });
      break;
    }
    case 'reset': {
      if (!s.hosts.length) break;
      if (payload.toFirst) s.activeIndex = 0;
      const cur = s.hosts[s.activeIndex];
      const d = getEffectiveDurationMs(s, cur);
      s.remainingMs = d; s.remainingSeconds = Math.ceil(d / 1000);
      if (s.running) s.targetEndAt = now + d;
      browserAppendLog(s, { timestamp: now, type: 'reset', fromHost: cur.name, toHost: cur.name, note: payload.toFirst ? 'Reset #1' : 'Reset' });
      break;
    }
    case 'set_loop_mode': s.loopEnabled = Boolean(payload.loopEnabled); break;
    case 'reset_stats':
      s.hosts.forEach((h) => { h.completedTurns = 0; });
      s.totalRotations = 0; s.sessionStartedAt = now;
      break;
    case 'set_default_duration': {
      const m = Number(payload.minutes);
      if (!Number.isFinite(m) || m < 0.1 || m > 1440) throw new Error('Durasi tidak valid.');
      s.defaultDurationMinutes = Math.round(m * 100) / 100;
      if (payload.applyToCurrent && active && active.durationMinutes == null) {
        const d = getEffectiveDurationMs(s, active);
        s.remainingMs = d; s.remainingSeconds = Math.ceil(d / 1000);
        if (s.running) s.targetEndAt = now + d;
      }
      break;
    }
    case 'apply_duration_all': {
      const m = Number(payload.minutes);
      if (!Number.isFinite(m) || m < 0.1 || m > 1440) throw new Error('Durasi tidak valid.');
      s.defaultDurationMinutes = Math.round(m * 100) / 100;
      s.hosts.forEach((h) => { h.durationMinutes = null; });
      if (s.hosts.length) {
        const d = getEffectiveDurationMs(s, s.hosts[s.activeIndex]);
        s.remainingMs = d; s.remainingSeconds = Math.ceil(d / 1000);
        if (s.running) s.targetEndAt = now + d;
      }
      break;
    }
    case 'add_host': {
      const name = String(payload.name || '').trim();
      if (!name) throw new Error('Nama host wajib diisi.');
      const dm = payload.durationMinutes > 0 ? Number(payload.durationMinutes) : null;
      const wasEmpty = s.hosts.length === 0;
      s.hosts.push({ id: `h_${now}_${Math.random().toString(36).slice(2, 6)}`, name, durationMinutes: dm, note: String(payload.note || '').trim(), completedTurns: 0 });
      if (wasEmpty) {
        s.activeIndex = 0;
        const d = getEffectiveDurationMs(s, s.hosts[0]);
        s.remainingMs = d; s.remainingSeconds = Math.ceil(d / 1000);
      }
      break;
    }
    case 'update_host': {
      const h = s.hosts.find((x) => x.id === payload.id);
      if (!h) throw new Error('Host tidak ditemukan.');
      if (payload.name !== undefined) h.name = String(payload.name).trim() || h.name;
      if (payload.note !== undefined) h.note = String(payload.note || '').trim().slice(0, 80);
      if (payload.durationMinutes !== undefined) {
        h.durationMinutes = payload.durationMinutes > 0 ? Number(payload.durationMinutes) : null;
        if (h === active && !s.running) {
          const d = getEffectiveDurationMs(s, h);
          s.remainingMs = d; s.remainingSeconds = Math.ceil(d / 1000);
        }
      }
      break;
    }
    case 'delete_host': {
      const idx = s.hosts.findIndex((x) => x.id === payload.id);
      if (idx === -1) break;
      const wasActive = idx === s.activeIndex;
      s.hosts.splice(idx, 1);
      if (!s.hosts.length) { s.activeIndex = 0; s.running = false; s.targetEndAt = null; s.remainingMs = 0; s.remainingSeconds = 0; }
      else if (wasActive) {
        s.activeIndex = idx % s.hosts.length;
        const d = getEffectiveDurationMs(s, s.hosts[s.activeIndex]);
        s.remainingMs = d; s.remainingSeconds = Math.ceil(d / 1000);
        s.targetEndAt = s.running ? now + d : null;
      } else if (idx < s.activeIndex) s.activeIndex -= 1;
      break;
    }
    case 'reorder_host': {
      const activeId = s.hosts[s.activeIndex]?.id;
      const [moved] = s.hosts.splice(payload.fromIndex, 1);
      s.hosts.splice(payload.toIndex, 0, moved);
      s.activeIndex = Math.max(0, s.hosts.findIndex((h) => h.id === activeId));
      break;
    }
    case 'import_hosts': {
      const created = (payload.hosts || []).map((x, i) => ({
        id: `h_imp_${now}_${i}`,
        name: String(x.name || '').trim(),
        durationMinutes: x.durationMinutes > 0 ? Number(x.durationMinutes) : null,
        note: String(x.note || '').trim().slice(0, 80),
        completedTurns: 0,
      })).filter((x) => x.name);
      if (!created.length) throw new Error('Tidak ada nama host valid.');
      if (payload.mode === 'append') {
        const wasEmpty = s.hosts.length === 0;
        s.hosts.push(...created);
        if (wasEmpty) {
          s.activeIndex = 0;
          const d = getEffectiveDurationMs(s, s.hosts[0]);
          s.remainingMs = d; s.remainingSeconds = Math.ceil(d / 1000);
        }
      } else {
        s.hosts = created; s.activeIndex = 0; s.running = false; s.targetEndAt = null;
        const d = getEffectiveDurationMs(s, s.hosts[0]);
        s.remainingMs = d; s.remainingSeconds = Math.ceil(d / 1000);
      }
      break;
    }
    case 'clear_hosts':
      s.hosts = []; s.activeIndex = 0; s.running = false; s.targetEndAt = null; s.remainingMs = 0; s.remainingSeconds = 0;
      break;
    case 'reset_defaults': {
      const fresh = makeBrowserDefaultState(now);
      browserSave(fresh);
      return { state: fresh, transitions: [], dataFile: 'localStorage (preview)', serverNow: now };
    }
    case 'update_settings': Object.assign(s.settings, payload); break;
    case 'clear_log': s.rotationLog = []; break;
    default: break;
  }

  s.lastUpdatedAt = now;
  browserSave(s);
  return { state: s, transitions, dataFile: 'localStorage (preview)', serverNow: now };
}

/* ---------- Unified RPC bridge ---------- */
async function callSidecar(cmd, payload = {}) {
  if (isSyncing && cmd === 'get_state') return null;
  if (cmd === 'get_state') isSyncing = true;

  try {
    const res = hasTauri
      ? await tauriInvoke('sidecar_call', { cmd, payload })
      : browserCall(cmd, payload);

    if (res && res.serverNow) clockOffsetMs = res.serverNow - Date.now();
    if (res && res.dataFile) dataFilePath = res.dataFile;
    if (res && res.state) {
      appState = res.state;
      await applyWindowPreferences(appState.settings);
      renderAll();
      if (cmd !== 'get_state') {
        el.footerSaved.textContent = `Saved ${formatShortClock(Date.now())}`;
      }
    }
    if (res && Array.isArray(res.transitions) && res.transitions.length > 0) {
      const latest = res.transitions[res.transitions.length - 1];
      triggerRotationAlert(latest);
    }
    return res;
  } catch (err) {
    setFooter(err && err.message ? err.message : String(err), 'error');
    return null;
  } finally {
    if (cmd === 'get_state') isSyncing = false;
  }
}

async function applyWindowPreferences(settings) {
  if (!settings) return;
  const pinOn = Boolean(settings.alwaysOnTop);
  el.pinBtn.classList.toggle('active', pinOn);
  el.pinLabel.textContent = pinOn ? 'PIN' : 'FREE';

  const soundOn = Boolean(settings.audioEnabled);
  el.soundQuickBtn.classList.toggle('sound-on', soundOn);
  el.soundQuickIcon.textContent = soundOn ? 'SFX' : 'MUTE';

  // Opacity
  const op = Math.max(0.55, Math.min(1.0, Number(settings.opacity) || 1.0));
  document.documentElement.style.opacity = String(op);

  if (tauriWindow && typeof tauriWindow.setAlwaysOnTop === 'function') {
    try { await tauriWindow.setAlwaysOnTop(pinOn); } catch (_) {}
  }

  const borderless = Boolean(settings.borderless);
  if (hasTauri && borderless !== lastBorderlessApplied) {
    lastBorderlessApplied = borderless;
    try { await tauriInvoke('set_window_decorations', { enabled: !borderless }); } catch (_) {}
  }
}

async function revealWindowOnAlert() {
  if (!hasTauri || !appState) return;
  const { autoRestoreOnRotate, flashTaskbar, alwaysOnTop } = appState.settings;
  if (!autoRestoreOnRotate && !flashTaskbar) return;
  try {
    await tauriInvoke('reveal_window', {
      autoRestore: Boolean(autoRestoreOnRotate),
      flashTaskbar: Boolean(flashTaskbar),
      alwaysOnTop: Boolean(alwaysOnTop),
    });
  } catch (_) {}
}

async function toggleMiniMode() {
  const targetMini = !isMiniMode;
  if (!hasTauri) {
    el.appShell.classList.toggle('layout-mini', targetMini);
    isMiniMode = targetMini;
    el.miniBtn.classList.toggle('active', isMiniMode);
    return;
  }
  try {
    if (targetMini) {
      if (window.innerWidth > 240 && window.innerHeight > 200) {
        lastFullSize = { width: window.innerWidth, height: window.innerHeight };
      }
      await tauriInvoke('set_window_logical_size', MINI_SIZE);
    } else {
      await tauriInvoke('set_window_logical_size', {
        width: Math.max(320, lastFullSize.width || DEFAULT_FULL_SIZE.width),
        height: Math.max(360, lastFullSize.height || DEFAULT_FULL_SIZE.height),
      });
    }
  } catch (_) {}
}

async function updateWindowTitle(title) {
  if (title === lastRenderedTitle) return;
  lastRenderedTitle = title;
  document.title = title;
  if (tauriWindow && typeof tauriWindow.setTitle === 'function') {
    try { await tauriWindow.setTitle(title); } catch (_) {}
  }
}

/* ---------- Alerts (Auto-restore + Loud Sound + Flash + Optional Toast) ---------- */
async function sendOptionalToast(title, body) {
  if (!tauriNotification) return;
  try {
    let granted = await tauriNotification.isPermissionGranted();
    if (!granted) {
      granted = (await tauriNotification.requestPermission()) === 'granted';
    }
    if (granted) tauriNotification.sendNotification({ title, body });
  } catch (_) {}
}

function triggerRotationAlert(transition, forceTest = false) {
  if (!appState) return;
  const flashSec = Math.max(1, Math.min(15, Number(appState.settings.flashDurationSec) || 5));
  const nowHost = transition.toHost || '-';
  const nextHost = transition.completed ? 'SELESAI' : transition.nextHost || '-';

  // 1. Auto-unminimize + bring window to front + flash taskbar
  if (transition.type === 'auto' || transition.type === 'complete' || forceTest) {
    revealWindowOnAlert();
  }

  // 2. Visual border flash
  el.appShell.classList.add('state-flash');
  el.statusDot.classList.add('flash');
  if (flashTimerId) clearTimeout(flashTimerId);
  flashTimerId = setTimeout(() => {
    el.appShell.classList.remove('state-flash');
    el.statusDot.classList.remove('flash');
  }, flashSec * 1000);

  // 3. Banner strip
  const prefix = forceTest ? 'TEST • ' : transition.completed ? 'DONE • ' : '';
  el.alertBanner.textContent = `${prefix}NOW: ${nowHost}  •  NEXT: ${nextHost}`;
  el.alertBanner.classList.remove('hidden');
  if (alertBannerTimerId) clearTimeout(alertBannerTimerId);
  alertBannerTimerId = setTimeout(() => {
    el.alertBanner.classList.add('hidden');
  }, (flashSec + 1) * 1000);

  // 4. Loud multi-tone alarm (only on auto/complete/test so manual prev/next stays crisp)
  if (appState.settings.audioEnabled && (transition.type === 'auto' || transition.type === 'complete' || forceTest)) {
    playRotationSound({
      preset: appState.settings.audioPreset || 'alarm',
      volume: appState.settings.audioVolume ?? 1.0,
      repeat: appState.settings.audioRepeat ?? 2,
    });
  }

  // 5. Optional Windows toast
  if (appState.settings.toastEnabled && (transition.type === 'auto' || transition.type === 'complete' || forceTest)) {
    sendOptionalToast(
      transition.completed ? 'Shift Selesai' : `NOW: ${nowHost}`,
      transition.completed ? `Host terakhir: ${nowHost}` : `NEXT: ${nextHost}`
    );
  }
}

/* ---------- Responsive layout observer (enables true Mini HUD resize) ---------- */
function syncResponsiveLayout() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const mini = h <= 185 || w <= 245;
  const compact = !mini && (h <= 285 || w <= 290);

  isMiniMode = mini;
  el.appShell.classList.toggle('layout-mini', mini);
  el.appShell.classList.toggle('layout-compact', compact);
  el.miniBtn.classList.toggle('active', mini);
}

if (typeof ResizeObserver === 'function') {
  const ro = new ResizeObserver(() => syncResponsiveLayout());
  ro.observe(document.documentElement);
}
window.addEventListener('resize', syncResponsiveLayout);

/* ---------- Rendering ---------- */
function renderHeroTick() {
  if (!appState) return;
  const hasHosts = appState.hosts.length > 0;
  const remainingMs = computeLiveRemainingMs(appState, Date.now(), clockOffsetMs);
  const remainingSec = Math.ceil(remainingMs / 1000);

  el.loopBadge.textContent = appState.loopEnabled !== false ? 'LOOP' : '1×';

  if (!hasHosts) {
    el.activeHostName.textContent = 'Queue kosong';
    el.activeHostNote.classList.add('hidden');
    el.nextHostName.textContent = '-';
    el.etaEndTag.textContent = '-';
    el.heroPos.textContent = '0 / 0';
    el.durationTag.textContent = '-';
    el.countdownDisplay.textContent = '00:00';
    el.countdownDisplay.className = 'countdown empty';
    el.progressFill.style.width = '0%';
    el.progressFill.classList.remove('warning');
    el.toggleBtn.textContent = 'Start';
    el.toggleBtn.classList.remove('running');
    [el.toggleBtn, el.prevBtn, el.nextBtn, el.minus1Btn, el.plus1Btn, el.plus5Btn, el.resetBtn].forEach((b) => { b.disabled = true; });
    el.statusDot.classList.remove('running', 'warning');
    el.appShell.classList.remove('state-warning');
    updateWindowTitle('VMG TS Rotation Timer');
    return;
  }

  const active = appState.hosts[appState.activeIndex] || appState.hosts[0];
  const isLastSinglePass = appState.loopEnabled === false && appState.activeIndex === appState.hosts.length - 1;
  const nextIdx = (appState.activeIndex + 1) % appState.hosts.length;
  const next = isLastSinglePass ? null : appState.hosts[nextIdx];
  const totalDurMs = getEffectiveDurationMs(appState, active);
  const pct = Math.max(0, Math.min(100, (remainingMs / totalDurMs) * 100));
  const preWarnSec = Number(appState.settings.preWarningSec) || 0;
  const isWarning = appState.running && preWarnSec > 0 && remainingSec <= preWarnSec && remainingSec > 0;

  el.activeHostName.textContent = active.name;
  el.activeHostName.title = active.name;
  if (active.note) {
    el.activeHostNote.textContent = `• ${active.note}`;
    el.activeHostNote.classList.remove('hidden');
  } else {
    el.activeHostNote.classList.add('hidden');
  }

  el.nextHostName.textContent = next
    ? (nextIdx === 0 && appState.hosts.length > 1 ? `${next.name} ↻` : next.name)
    : 'Selesai (1×)';
  el.heroPos.textContent = `${appState.activeIndex + 1} / ${appState.hosts.length}`;
  el.etaEndTag.textContent = appState.running ? `Selesai ${formatShortClock(Date.now() + remainingMs)}` : 'Paused';
  el.durationTag.textContent =
    active.durationMinutes != null
      ? `${formatMinutesLabel(active.durationMinutes)}★`
      : formatMinutesLabel(appState.defaultDurationMinutes);

  el.countdownDisplay.textContent = formatCountdown(remainingSec);
  el.countdownDisplay.classList.toggle('warning', isWarning);
  el.countdownDisplay.classList.toggle('paused', !appState.running);
  el.countdownDisplay.classList.remove('empty');

  el.progressFill.style.width = `${pct.toFixed(2)}%`;
  el.progressFill.classList.toggle('warning', isWarning);
  el.appShell.classList.toggle('state-warning', isWarning);
  el.statusDot.classList.toggle('running', appState.running && !isWarning);
  el.statusDot.classList.toggle('warning', isWarning);

  [el.toggleBtn, el.prevBtn, el.nextBtn, el.minus1Btn, el.plus1Btn, el.plus5Btn, el.resetBtn].forEach((b) => { b.disabled = false; });

  if (appState.running) {
    el.toggleBtn.textContent = 'Pause';
    el.toggleBtn.classList.add('running');
    el.miniToggleBtn.textContent = '⏸';
  } else {
    el.toggleBtn.textContent = remainingMs < totalDurMs && remainingMs > 0 ? 'Resume' : 'Start';
    el.toggleBtn.classList.remove('running');
    el.miniToggleBtn.textContent = '▶';
  }

  updateWindowTitle(buildWindowTitle(appState, remainingMs));

  // Optional one-shot pre-warning cue beep when crossing preWarningSec threshold.
  if (isWarning && appState.settings.audioEnabled) {
    const preKey = `${active.id}_${appState.targetEndAt}`;
    if (lastPreWarnKey !== preKey && remainingSec <= preWarnSec && remainingSec >= preWarnSec - 3) {
      lastPreWarnKey = preKey;
      playPreWarningCue(appState.settings.audioVolume ?? 1.0);
    }
  }

  const now = Date.now();
  if (appState.running && remainingMs <= 0 && !isSyncing && now - lastRolloverAttemptAt > 350) {
    lastRolloverAttemptAt = now;
    callSidecar('get_state');
  }
}

function renderHostList() {
  if (!appState) return;
  const hosts = appState.hosts;
  const remainingMs = computeLiveRemainingMs(appState, Date.now(), clockOffsetMs);
  const { map: etaMap, totalCycleMs } = computeScheduleEtas(appState, remainingMs, Date.now());

  el.hostCountBadge.textContent = String(hosts.length);
  el.cycleStatsText.textContent = `Total putaran: ${formatDurationSummary(totalCycleMs)}`;
  el.rotationStatsText.textContent = `Rotasi: ${appState.totalRotations || 0}×`;
  el.searchRow.classList.toggle('hidden', hosts.length <= 6 && !searchQuery);

  if (hosts.length === 0) {
    el.hostList.innerHTML = '<div class="empty-state">Belum ada host. Tambah host di atas atau Import TXT/JSON.</div>';
    return;
  }

  const query = searchQuery.trim().toLowerCase();
  const nextIdx = (appState.activeIndex + 1) % hosts.length;
  const frag = document.createDocumentFragment();
  let visibleCount = 0;

  hosts.forEach((host, idx) => {
    if (query && !host.name.toLowerCase().includes(query) && !(host.note || '').toLowerCase().includes(query)) return;
    visibleCount += 1;

    const item = document.createElement('div');
    item.className = 'host-item';
    if (idx === appState.activeIndex) item.classList.add('active');
    else if (idx === nextIdx && hosts.length > 1) item.classList.add('next');
    item.dataset.id = host.id;
    item.dataset.index = String(idx);

    if (editingHostId === host.id) {
      item.classList.add('editing');
      const nameInput = document.createElement('input');
      nameInput.className = 'input'; nameInput.type = 'text'; nameInput.value = host.name; nameInput.maxLength = 120;

      const minInput = document.createElement('input');
      minInput.className = 'input'; minInput.type = 'number'; minInput.step = 'any'; minInput.min = '0.1'; minInput.max = '1440';
      minInput.placeholder = `${appState.defaultDurationMinutes}m`;
      minInput.value = host.durationMinutes != null ? String(host.durationMinutes) : '';

      const noteInput = document.createElement('input');
      noteInput.className = 'input'; noteInput.type = 'text'; noteInput.maxLength = 80;
      noteInput.placeholder = 'Catatan'; noteInput.value = host.note || '';

      const saveBtn = document.createElement('button');
      saveBtn.className = 'mini-btn'; saveBtn.type = 'button'; saveBtn.title = 'Simpan'; saveBtn.textContent = '✓';

      const cancelBtn = document.createElement('button');
      cancelBtn.className = 'mini-btn'; cancelBtn.type = 'button'; cancelBtn.title = 'Batal'; cancelBtn.textContent = '✕';

      const commitEdit = async () => {
        const cleanName = nameInput.value.trim();
        if (!cleanName) return;
        const rawMin = minInput.value.trim();
        editingHostId = null;
        await callSidecar('update_host', {
          id: host.id,
          name: cleanName,
          durationMinutes: rawMin === '' ? null : Number(rawMin),
          note: noteInput.value.trim(),
        });
      };

      saveBtn.addEventListener('click', commitEdit);
      cancelBtn.addEventListener('click', () => { editingHostId = null; renderHostList(); });
      const onKey = (ev) => {
        if (ev.key === 'Enter') commitEdit();
        if (ev.key === 'Escape') { editingHostId = null; renderHostList(); }
      };
      [nameInput, minInput, noteInput].forEach((inp) => inp.addEventListener('keydown', onKey));

      item.append(nameInput, minInput, noteInput, saveBtn, cancelBtn);
      frag.appendChild(item);
      requestAnimationFrame(() => nameInput.focus());
      return;
    }

    item.draggable = !query;
    item.addEventListener('dragstart', (ev) => {
      draggedHostId = host.id;
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', String(idx));
    });
    item.addEventListener('dragover', (ev) => {
      if (!draggedHostId || draggedHostId === host.id) return;
      ev.preventDefault(); item.classList.add('drag-over');
    });
    item.addEventListener('dragleave', () => item.classList.remove('drag-over'));
    item.addEventListener('drop', async (ev) => {
      ev.preventDefault(); item.classList.remove('drag-over');
      const fromIndex = appState.hosts.findIndex((h) => h.id === draggedHostId);
      draggedHostId = null;
      if (fromIndex !== -1 && fromIndex !== idx) {
        await callSidecar('reorder_host', { fromIndex, toIndex: idx });
      }
    });
    item.addEventListener('dragend', () => { draggedHostId = null; item.classList.remove('drag-over'); });

    const handle = document.createElement('span');
    handle.className = 'drag-handle'; handle.textContent = '⋮⋮';

    const indexEl = document.createElement('span');
    indexEl.className = 'host-index'; indexEl.textContent = `#${idx + 1}`;

    const mainCol = document.createElement('div');
    mainCol.className = 'host-main-col';
    const nameEl = document.createElement('span');
    nameEl.className = 'host-name'; nameEl.textContent = host.name;
    nameEl.title = `${host.name} (double-click untuk edit)`;
    nameEl.addEventListener('dblclick', () => { editingHostId = host.id; renderHostList(); });

    const subEl = document.createElement('span');
    subEl.className = 'host-sub';
    const eta = etaMap.get(host.id);
    const parts = [];
    if (eta && appState.running) parts.push(`${formatShortClock(eta.startAt)}→${formatShortClock(eta.endAt)}`);
    if (host.completedTurns > 0) parts.push(`×${host.completedTurns}`);
    subEl.textContent = parts.join(' • ');
    if (host.note) {
      const noteSpan = document.createElement('span');
      noteSpan.className = 'host-sub-note';
      noteSpan.textContent = parts.length ? ` • ${host.note}` : host.note;
      subEl.appendChild(noteSpan);
    }
    mainCol.append(nameEl);
    if (parts.length || host.note) mainCol.append(subEl);

    const durEl = document.createElement('span');
    durEl.className = `host-dur${host.durationMinutes != null ? ' custom' : ''}`;
    durEl.textContent = formatMinutesLabel(host.durationMinutes ?? appState.defaultDurationMinutes);

    const jumpBtn = document.createElement('button');
    jumpBtn.className = 'mini-btn'; jumpBtn.type = 'button'; jumpBtn.textContent = '▶'; jumpBtn.title = 'Aktifkan sekarang';
    jumpBtn.addEventListener('click', () => callSidecar('jump_to', { id: host.id }));

    const upBtn = document.createElement('button');
    upBtn.className = 'mini-btn'; upBtn.type = 'button'; upBtn.textContent = '▲'; upBtn.title = 'Naik'; upBtn.disabled = idx === 0;
    upBtn.addEventListener('click', () => callSidecar('reorder_host', { fromIndex: idx, toIndex: idx - 1 }));

    const downBtn = document.createElement('button');
    downBtn.className = 'mini-btn'; downBtn.type = 'button'; downBtn.textContent = '▼'; downBtn.title = 'Turun'; downBtn.disabled = idx === hosts.length - 1;
    downBtn.addEventListener('click', () => callSidecar('reorder_host', { fromIndex: idx, toIndex: idx + 1 }));

    const editBtn = document.createElement('button');
    editBtn.className = 'mini-btn'; editBtn.type = 'button'; editBtn.textContent = '✎'; editBtn.title = 'Edit';
    editBtn.addEventListener('click', () => { editingHostId = host.id; renderHostList(); });

    const delBtn = document.createElement('button');
    delBtn.className = 'mini-btn del'; delBtn.type = 'button'; delBtn.textContent = '×'; delBtn.title = 'Hapus';
    delBtn.addEventListener('click', () => callSidecar('delete_host', { id: host.id }));

    item.append(handle, indexEl, mainCol, durEl, jumpBtn, upBtn, downBtn, editBtn, delBtn);
    frag.appendChild(item);
  });

  if (visibleCount === 0) {
    el.hostList.innerHTML = '<div class="empty-state">Tidak ada host cocok dengan pencarian.</div>';
    return;
  }

  el.hostList.innerHTML = '';
  el.hostList.appendChild(frag);
}

function renderLogList() {
  if (!appState) return;
  const logs = appState.rotationLog || [];
  if (logs.length === 0) {
    el.logList.innerHTML = '<div class="empty-state">Belum ada riwayat rotasi.</div>';
    return;
  }

  el.logList.innerHTML = logs
    .map((entry) => {
      const time = formatClockTime(entry.timestamp);
      const badge = logBadgeLabel(entry.type);
      const cls = ['auto', 'complete', 'skip', 'prev', 'jump'].includes(entry.type) ? entry.type : '';
      let text = '';
      if (entry.fromHost && entry.toHost && entry.fromHost !== entry.toHost) {
        text = `${entry.fromHost} → ${entry.toHost}`;
      } else if (entry.toHost) {
        text = `${entry.toHost}${entry.note ? ` (${entry.note})` : ''}`;
      } else {
        text = entry.note || '-';
      }
      return `
        <div class="log-item" title="${escapeHtml(entry.note || text)}">
          <span class="log-time">${escapeHtml(time)}</span>
          <span class="log-badge ${cls}">${escapeHtml(badge)}</span>
          <span class="log-text">${escapeHtml(text)}</span>
        </div>`;
    })
    .join('');
}

function renderSettings() {
  if (!appState) return;
  const s = appState.settings;
  if (document.activeElement !== el.defaultDurationInput) {
    el.defaultDurationInput.value = String(appState.defaultDurationMinutes);
  }
  el.loopEnabledToggle.checked = appState.loopEnabled !== false;

  el.audioToggle.checked = Boolean(s.audioEnabled);
  el.audioPresetSelect.value = s.audioPreset || 'alarm';
  const volPct = Math.round((Number(s.audioVolume) || 1) * 100);
  el.audioVolumeRange.value = String(volPct);
  el.audioVolumeVal.textContent = `${volPct}%`;
  el.audioRepeatSelect.value = String(s.audioRepeat || 2);

  el.autoRestoreToggle.checked = s.autoRestoreOnRotate !== false;
  el.flashTaskbarToggle.checked = s.flashTaskbar !== false;
  el.alwaysOnTopToggle.checked = Boolean(s.alwaysOnTop);
  el.borderlessToggle.checked = Boolean(s.borderless);
  el.toastToggle.checked = Boolean(s.toastEnabled);
  el.preWarningSelect.value = String(s.preWarningSec ?? 60);
  if (document.activeElement !== el.flashSecInput) {
    el.flashSecInput.value = String(s.flashDurationSec || 5);
  }
  const opPct = Math.round((Number(s.opacity) || 1) * 100);
  el.opacityRange.value = String(opPct);
  el.opacityVal.textContent = `${opPct}%`;

  el.sidecarModeBadge.textContent = sidecarMode;
  el.dataFilePath.textContent = dataFilePath;
}

function renderAll() {
  renderHeroTick();
  renderHostList();
  renderLogList();
  renderSettings();
}

function downloadTextFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------- Events ---------- */
function setTab(name) {
  el.tabBtns.forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === name));
  el.tabHosts.classList.toggle('hidden', name !== 'hosts');
  el.tabLog.classList.toggle('hidden', name !== 'log');
  el.tabSettings.classList.toggle('hidden', name !== 'settings');
}
el.tabBtns.forEach((btn) => btn.addEventListener('click', () => setTab(btn.dataset.tab)));

el.drawerBtn.addEventListener('click', () => {
  const opening = el.drawer.classList.contains('hidden');
  el.drawer.classList.toggle('hidden', !opening);
  el.drawerBtn.classList.toggle('active', opening);
});

// Drag anywhere on topbar brand OR Mini HUD background
el.dragRegion.addEventListener('mousedown', (ev) => {
  if (ev.button !== 0 || !tauriWindow || typeof tauriWindow.startDragging !== 'function') return;
  tauriWindow.startDragging().catch(() => {});
});
el.heroArea.addEventListener('mousedown', (ev) => {
  if (!isMiniMode || ev.button !== 0) return;
  if (ev.target && ev.target.closest('button')) return;
  if (tauriWindow && typeof tauriWindow.startDragging === 'function') {
    tauriWindow.startDragging().catch(() => {});
  }
});

// Double-click countdown toggles Mini HUD
el.countdownDisplay.addEventListener('dblclick', () => toggleMiniMode());
el.miniBtn.addEventListener('click', () => toggleMiniMode());
el.miniExpandBtn.addEventListener('click', () => toggleMiniMode());
el.miniPrevBtn.addEventListener('click', () => callSidecar('prev'));
el.miniToggleBtn.addEventListener('click', () => callSidecar('toggle'));
el.miniNextBtn.addEventListener('click', () => callSidecar('next'));

el.soundQuickBtn.addEventListener('click', () => {
  if (!appState) return;
  const nextVal = !appState.settings.audioEnabled;
  callSidecar('update_settings', { audioEnabled: nextVal });
  setFooter(nextVal ? 'Suara alarm AKTIF (100%)' : 'Mode silent aktif', nextVal ? 'ok' : '');
});

el.pinBtn.addEventListener('click', () => {
  if (!appState) return;
  callSidecar('update_settings', { alwaysOnTop: !appState.settings.alwaysOnTop });
});

// Controls
el.toggleBtn.addEventListener('click', () => callSidecar('toggle'));
el.prevBtn.addEventListener('click', () => callSidecar('prev'));
el.nextBtn.addEventListener('click', () => callSidecar('next'));
el.minus1Btn.addEventListener('click', () => callSidecar('add_minutes', { minutes: -1 }));
el.plus1Btn.addEventListener('click', () => callSidecar('add_minutes', { minutes: 1 }));
el.plus5Btn.addEventListener('click', () => callSidecar('add_minutes', { minutes: 5 }));
el.resetBtn.addEventListener('click', () => callSidecar('reset', { toFirst: false }));

// Host management
el.addHostForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const name = el.addHostName.value.trim();
  if (!name) return;
  const rawMin = el.addHostMin.value.trim();
  const res = await callSidecar('add_host', {
    name,
    durationMinutes: rawMin === '' ? null : Number(rawMin),
    note: el.addHostNote.value.trim(),
  });
  if (res) {
    el.addHostName.value = ''; el.addHostMin.value = ''; el.addHostNote.value = '';
    el.addHostName.focus();
  }
});

el.searchHostInput.addEventListener('input', () => {
  searchQuery = el.searchHostInput.value;
  renderHostList();
});

el.openImportBtn.addEventListener('click', () => {
  el.importBox.classList.toggle('hidden');
  if (!el.importBox.classList.contains('hidden')) el.importText.focus();
});
el.importCancelBtn.addEventListener('click', () => el.importBox.classList.add('hidden'));

el.importFileInput.addEventListener('change', async (ev) => {
  const file = ev.target.files && ev.target.files[0];
  if (!file) return;
  try {
    el.importText.value = await file.text();
    setFooter(`Loaded ${file.name} — klik Append/Replace`, 'ok');
  } catch (err) {
    setFooter(`Gagal baca file: ${err.message}`, 'error');
  } finally {
    ev.target.value = '';
  }
});

async function runImport(mode) {
  const parsed = parseHostImportText(el.importText.value);
  if (!parsed.length) {
    setFooter('Tidak ada nama host valid untuk di-import.', 'error');
    return;
  }
  const res = await callSidecar('import_hosts', { hosts: parsed, mode });
  if (res) {
    el.importText.value = ''; el.importBox.classList.add('hidden');
    setFooter(`Import berhasil: ${parsed.length} host (${mode})`, 'ok');
  }
}
el.importAppendBtn.addEventListener('click', () => runImport('append'));
el.importReplaceBtn.addEventListener('click', () => runImport('replace'));

el.exportJsonBtn.addEventListener('click', () => {
  if (!appState) return;
  downloadTextFile('vmg-hosts.json', exportHostsAsJson(appState), 'application/json;charset=utf-8');
  setFooter('Exported vmg-hosts.json', 'ok');
});
el.exportTxtBtn.addEventListener('click', () => {
  if (!appState) return;
  downloadTextFile('vmg-hosts.txt', exportHostsAsTxt(appState), 'text/plain;charset=utf-8');
  setFooter('Exported vmg-hosts.txt', 'ok');
});

el.clearHostsBtn.addEventListener('click', async () => {
  const now = Date.now();
  if (now > confirmClearUntil) {
    confirmClearUntil = now + 3000;
    el.clearHostsBtn.textContent = 'Yakin?';
    if (confirmClearTimer) clearTimeout(confirmClearTimer);
    confirmClearTimer = setTimeout(() => { el.clearHostsBtn.textContent = 'Clear'; }, 3000);
    return;
  }
  confirmClearUntil = 0; el.clearHostsBtn.textContent = 'Clear';
  await callSidecar('clear_hosts');
});

// Log actions
el.resetFirstBtn.addEventListener('click', () => callSidecar('reset', { toFirst: true }));
el.resetStatsBtn.addEventListener('click', () => callSidecar('reset_stats'));
el.clearLogBtn.addEventListener('click', () => callSidecar('clear_log'));

// Settings
el.saveDurationBtn.addEventListener('click', async () => {
  const minutes = Number(el.defaultDurationInput.value);
  if (await callSidecar('set_default_duration', { minutes, applyToCurrent: el.applyCurrentCheck.checked })) {
    setFooter(`Durasi global diset ke ${minutes}m`, 'ok');
  }
});
el.applyAllDurationBtn.addEventListener('click', async () => {
  const minutes = Number(el.defaultDurationInput.value);
  if (await callSidecar('apply_duration_all', { minutes })) {
    setFooter(`Semua host diseragamkan ${minutes}m`, 'ok');
  }
});
el.loopEnabledToggle.addEventListener('change', () => callSidecar('set_loop_mode', { loopEnabled: el.loopEnabledToggle.checked }));

el.audioToggle.addEventListener('change', () => callSidecar('update_settings', { audioEnabled: el.audioToggle.checked }));
el.audioPresetSelect.addEventListener('change', () => callSidecar('update_settings', { audioPreset: el.audioPresetSelect.value }));
el.audioRepeatSelect.addEventListener('change', () => callSidecar('update_settings', { audioRepeat: Number(el.audioRepeatSelect.value) }));
el.audioVolumeRange.addEventListener('input', () => {
  el.audioVolumeVal.textContent = `${el.audioVolumeRange.value}%`;
});
el.audioVolumeRange.addEventListener('change', () => {
  callSidecar('update_settings', { audioVolume: Number(el.audioVolumeRange.value) / 100 });
});
el.testSoundBtn.addEventListener('click', () => {
  if (!appState) return;
  playRotationSound({
    preset: el.audioPresetSelect.value,
    volume: Number(el.audioVolumeRange.value) / 100,
    repeat: Number(el.audioRepeatSelect.value),
  });
});

el.autoRestoreToggle.addEventListener('change', () => callSidecar('update_settings', { autoRestoreOnRotate: el.autoRestoreToggle.checked }));
el.flashTaskbarToggle.addEventListener('change', () => callSidecar('update_settings', { flashTaskbar: el.flashTaskbarToggle.checked }));
el.alwaysOnTopToggle.addEventListener('change', () => callSidecar('update_settings', { alwaysOnTop: el.alwaysOnTopToggle.checked }));
el.borderlessToggle.addEventListener('change', () => callSidecar('update_settings', { borderless: el.borderlessToggle.checked }));
el.toastToggle.addEventListener('change', () => callSidecar('update_settings', { toastEnabled: el.toastToggle.checked }));
el.preWarningSelect.addEventListener('change', () => callSidecar('update_settings', { preWarningSec: Number(el.preWarningSelect.value) }));
el.flashSecInput.addEventListener('change', () => callSidecar('update_settings', { flashDurationSec: Number(el.flashSecInput.value) }));

el.opacityRange.addEventListener('input', () => {
  const val = Number(el.opacityRange.value);
  el.opacityVal.textContent = `${val}%`;
  document.documentElement.style.opacity = String(val / 100);
});
el.opacityRange.addEventListener('change', () => {
  callSidecar('update_settings', { opacity: Number(el.opacityRange.value) / 100 });
});

el.testAlertBtn.addEventListener('click', () => {
  if (!appState) return;
  const active = appState.hosts[appState.activeIndex];
  const next = appState.hosts.length ? appState.hosts[(appState.activeIndex + 1) % appState.hosts.length] : null;
  triggerRotationAlert({ type: 'auto', toHost: active ? active.name : 'Rhea', nextHost: next ? next.name : 'Zoe' }, true);
});

el.resetDefaultsBtn.addEventListener('click', async () => {
  const now = Date.now();
  if (now > confirmResetDefaultsUntil) {
    confirmResetDefaultsUntil = now + 3500;
    el.resetDefaultsBtn.textContent = 'Klik lagi untuk Reset Default';
    if (confirmResetTimer) clearTimeout(confirmResetTimer);
    confirmResetTimer = setTimeout(() => { el.resetDefaultsBtn.textContent = 'Reset Default (Rhea, Zoe, Luna, Freya)'; }, 3500);
    return;
  }
  confirmResetDefaultsUntil = 0;
  el.resetDefaultsBtn.textContent = 'Reset Default (Rhea, Zoe, Luna, Freya)';
  await callSidecar('reset_defaults');
  setFooter('Default dikembalikan (v1.1)', 'ok');
});

/* ---------- Keyboard shortcuts ---------- */
document.addEventListener('keydown', (ev) => {
  const tag = ev.target && ev.target.tagName ? ev.target.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

  if (ev.code === 'Space') { ev.preventDefault(); callSidecar('toggle'); }
  else if (ev.altKey && ev.code === 'ArrowRight') { ev.preventDefault(); callSidecar('next'); }
  else if (ev.altKey && ev.code === 'ArrowLeft') { ev.preventDefault(); callSidecar('prev'); }
  else if (ev.altKey && (ev.code === 'Equal' || ev.key === '+')) { ev.preventDefault(); callSidecar('add_minutes', { minutes: 5 }); }
  else if (ev.altKey && (ev.code === 'Minus' || ev.key === '-')) { ev.preventDefault(); callSidecar('add_minutes', { minutes: -1 }); }
  else if (ev.altKey && ev.code === 'KeyR') { ev.preventDefault(); callSidecar('reset', { toFirst: false }); }
  else if (ev.altKey && ev.code === 'KeyM') { ev.preventDefault(); toggleMiniMode(); }
  else if (ev.altKey && ev.code === 'KeyS') { ev.preventDefault(); el.soundQuickBtn.click(); }
  else if (ev.altKey && ev.code === 'KeyP') { ev.preventDefault(); el.pinBtn.click(); }
});

/* ---------- Wake/focus reconciliation & tick ---------- */
document.addEventListener('visibilitychange', () => { if (!document.hidden) callSidecar('get_state'); });
window.addEventListener('focus', () => callSidecar('get_state'));

setInterval(() => {
  renderHeroTick();
  if (appState && appState.running && Date.now() - lastPeriodicSyncAt > 15000) {
    lastPeriodicSyncAt = Date.now();
    callSidecar('get_state');
  }
}, 200);

/* ---------- Bootstrap ---------- */
async function init() {
  syncResponsiveLayout();
  if (hasTauri) {
    try {
      const info = await tauriInvoke('sidecar_info');
      sidecarMode = info && info.mode ? info.mode : 'sidecar';
      if (info && !info.connected) setFooter(info.error || 'Sidecar tidak aktif', 'error');
    } catch (_) {
      sidecarMode = 'tauri-sidecar';
    }
  } else {
    sidecarMode = 'browser-preview';
  }

  const res = await callSidecar('get_state');
  if (res) {
    setFooter(hasTauri ? 'Sidecar aktif • v1.1 HUD' : 'Preview Browser (localStorage)', hasTauri ? 'ok' : '');
  }
}

init();
