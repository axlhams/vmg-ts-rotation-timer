import {
  DEFAULT_HOST_NAMES,
  formatCountdown,
  formatClockTime,
  formatMinutesLabel,
  getEffectiveDurationMs,
  computeLiveRemainingMs,
  parseHostImportText,
  exportHostsAsJson,
  exportHostsAsTxt,
  buildWindowTitle,
  logBadgeLabel,
  escapeHtml,
} from './state.js';

const hasTauri = Boolean(
  window.__TAURI__ && window.__TAURI__.core && typeof window.__TAURI__.core.invoke === 'function'
);
const tauriInvoke = hasTauri ? window.__TAURI__.core.invoke : null;
const tauriWindow =
  hasTauri && window.__TAURI__.window && typeof window.__TAURI__.window.getCurrentWindow === 'function'
    ? window.__TAURI__.window.getCurrentWindow()
    : null;
const tauriNotification = hasTauri && window.__TAURI__.notification ? window.__TAURI__.notification : null;

const BROWSER_STORAGE_KEY = 'vmg_ts_rotation_timer_preview_v1';

// App runtime state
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
let activeTab = 'hosts';
let searchQuery = '';
let lastRolloverAttemptAt = 0;
let lastPeriodicSyncAt = 0;
let audioCtx = null;

// DOM refs
const el = {
  appShell: document.getElementById('appShell'),
  dragRegion: document.getElementById('dragRegion'),
  statusDot: document.getElementById('statusDot'),
  pinBtn: document.getElementById('pinBtn'),
  pinLabel: document.getElementById('pinLabel'),
  drawerBtn: document.getElementById('drawerBtn'),
  hostCountBadge: document.getElementById('hostCountBadge'),
  alertBanner: document.getElementById('alertBanner'),

  nowBadge: document.getElementById('nowBadge'),
  heroPos: document.getElementById('heroPos'),
  activeHostName: document.getElementById('activeHostName'),
  countdownDisplay: document.getElementById('countdownDisplay'),
  progressFill: document.getElementById('progressFill'),
  nextHostName: document.getElementById('nextHostName'),
  durationTag: document.getElementById('durationTag'),

  toggleBtn: document.getElementById('toggleBtn'),
  prevBtn: document.getElementById('prevBtn'),
  nextBtn: document.getElementById('nextBtn'),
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
  clearLogBtn: document.getElementById('clearLogBtn'),

  defaultDurationInput: document.getElementById('defaultDurationInput'),
  saveDurationBtn: document.getElementById('saveDurationBtn'),
  applyCurrentCheck: document.getElementById('applyCurrentCheck'),
  alwaysOnTopToggle: document.getElementById('alwaysOnTopToggle'),
  audioToggle: document.getElementById('audioToggle'),
  toastToggle: document.getElementById('toastToggle'),
  flashSecInput: document.getElementById('flashSecInput'),
  testAlertBtn: document.getElementById('testAlertBtn'),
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

/* ---------- Browser preview fallback adapter (when opened without Tauri) ---------- */
function makeBrowserDefaultState(now = Date.now()) {
  const defaultDurationMinutes = 25;
  const ms = defaultDurationMinutes * 60 * 1000;
  return {
    version: 1,
    hosts: DEFAULT_HOST_NAMES.map((name, i) => ({
      id: `h_prev_${i}_${now.toString(36)}`,
      name,
      durationMinutes: null,
    })),
    defaultDurationMinutes,
    activeIndex: 0,
    remainingMs: ms,
    remainingSeconds: Math.ceil(ms / 1000),
    running: false,
    targetEndAt: null,
    lastUpdatedAt: now,
    settings: {
      alwaysOnTop: true,
      audioEnabled: false,
      toastEnabled: false,
      flashDurationSec: 4,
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
  if (state.rotationLog.length > 200) state.rotationLog.length = 200;
}

function browserReconcile(state, now) {
  const transitions = [];
  if (state.hosts.length === 0) {
    state.activeIndex = 0;
    state.running = false;
    state.targetEndAt = null;
    state.remainingMs = 0;
    state.remainingSeconds = 0;
    return transitions;
  }
  if (!state.running || !Number.isFinite(Number(state.targetEndAt))) return transitions;
  const delta = state.targetEndAt - now;
  if (delta > 0) {
    state.remainingMs = delta;
    state.remainingSeconds = Math.ceil(delta / 1000);
    return transitions;
  }
  let elapsedPast = now - state.targetEndAt;
  const durations = state.hosts.map((h) => getEffectiveDurationMs(state, h));
  const fullCycle = durations.reduce((a, b) => a + b, 0);
  const firstFrom = state.hosts[state.activeIndex];
  state.activeIndex = (state.activeIndex + 1) % state.hosts.length;
  if (fullCycle > 0 && elapsedPast >= fullCycle) {
    elapsedPast %= fullCycle;
  }
  while (elapsedPast >= durations[state.activeIndex]) {
    elapsedPast -= durations[state.activeIndex];
    state.activeIndex = (state.activeIndex + 1) % state.hosts.length;
  }
  state.remainingMs = durations[state.activeIndex] - elapsedPast;
  state.remainingSeconds = Math.ceil(state.remainingMs / 1000);
  state.targetEndAt = now + state.remainingMs;
  const to = state.hosts[state.activeIndex];
  const next = state.hosts[(state.activeIndex + 1) % state.hosts.length];
  browserAppendLog(state, { timestamp: now, type: 'auto', fromHost: firstFrom.name, toHost: to.name, note: 'Auto' });
  transitions.push({ type: 'auto', fromHost: firstFrom.name, toHost: to.name, nextHost: next.name });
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
    s.activeIndex = ((idx % s.hosts.length) + s.hosts.length) % s.hosts.length;
    const to = s.hosts[s.activeIndex];
    const next = s.hosts[(s.activeIndex + 1) % s.hosts.length];
    const d = getEffectiveDurationMs(s, to);
    s.remainingMs = d;
    s.remainingSeconds = Math.ceil(d / 1000);
    s.targetEndAt = s.running ? now + d : null;
    browserAppendLog(s, { timestamp: now, type, fromHost: from?.name, toHost: to.name, note });
    transitions.push({ type, fromHost: from?.name, toHost: to.name, nextHost: next.name });
  };

  switch (cmd) {
    case 'get_state':
      break;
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
        s.running = false;
        s.targetEndAt = null;
      }
      break;
    case 'toggle':
      if (s.running) return browserCall('pause');
      return browserCall('start');
    case 'next':
      switchIdx(s.activeIndex + 1, 'skip', 'Manual next');
      break;
    case 'prev':
      switchIdx(s.activeIndex - 1, 'prev', 'Manual prev');
      break;
    case 'jump_to':
      switchIdx(payload.index ?? s.hosts.findIndex((h) => h.id === payload.id), 'jump', 'Manual jump');
      break;
    case 'add_minutes': {
      if (!s.hosts.length) break;
      const delta = (Number(payload.minutes) || 5) * 60 * 1000;
      const base = s.running ? Math.max(0, s.targetEndAt - now) : s.remainingMs;
      s.remainingMs = Math.max(1000, base + delta);
      s.remainingSeconds = Math.ceil(s.remainingMs / 1000);
      if (s.running) s.targetEndAt = now + s.remainingMs;
      browserAppendLog(s, { timestamp: now, type: 'adjust', fromHost: active?.name, toHost: active?.name, note: `+${payload.minutes || 5}m` });
      break;
    }
    case 'reset': {
      if (!s.hosts.length) break;
      if (payload.toFirst) s.activeIndex = 0;
      const cur = s.hosts[s.activeIndex];
      const d = getEffectiveDurationMs(s, cur);
      s.remainingMs = d;
      s.remainingSeconds = Math.ceil(d / 1000);
      if (s.running) s.targetEndAt = now + d;
      browserAppendLog(s, { timestamp: now, type: 'reset', fromHost: cur.name, toHost: cur.name, note: payload.toFirst ? 'Reset #1' : 'Reset' });
      break;
    }
    case 'set_default_duration': {
      const m = Number(payload.minutes);
      if (!Number.isFinite(m) || m < 0.1 || m > 1440) throw new Error('Durasi tidak valid (0.1–1440m).');
      s.defaultDurationMinutes = Math.round(m * 100) / 100;
      if (payload.applyToCurrent && active && active.durationMinutes == null) {
        const d = getEffectiveDurationMs(s, active);
        s.remainingMs = d;
        s.remainingSeconds = Math.ceil(d / 1000);
        if (s.running) s.targetEndAt = now + d;
      }
      break;
    }
    case 'add_host': {
      const name = String(payload.name || '').trim();
      if (!name) throw new Error('Nama host wajib diisi.');
      const dm = payload.durationMinutes > 0 ? Number(payload.durationMinutes) : null;
      const wasEmpty = s.hosts.length === 0;
      s.hosts.push({ id: `h_${now}_${Math.random().toString(36).slice(2, 6)}`, name, durationMinutes: dm });
      if (wasEmpty) {
        s.activeIndex = 0;
        const d = getEffectiveDurationMs(s, s.hosts[0]);
        s.remainingMs = d;
        s.remainingSeconds = Math.ceil(d / 1000);
      }
      break;
    }
    case 'update_host': {
      const h = s.hosts.find((x) => x.id === payload.id);
      if (!h) throw new Error('Host tidak ditemukan.');
      if (payload.name !== undefined) h.name = String(payload.name).trim() || h.name;
      if (payload.durationMinutes !== undefined) {
        h.durationMinutes = payload.durationMinutes > 0 ? Number(payload.durationMinutes) : null;
        if (h === active && !s.running) {
          const d = getEffectiveDurationMs(s, h);
          s.remainingMs = d;
          s.remainingSeconds = Math.ceil(d / 1000);
        }
      }
      break;
    }
    case 'delete_host': {
      const idx = s.hosts.findIndex((x) => x.id === payload.id);
      if (idx === -1) break;
      const wasActive = idx === s.activeIndex;
      s.hosts.splice(idx, 1);
      if (!s.hosts.length) {
        s.activeIndex = 0; s.running = false; s.targetEndAt = null; s.remainingMs = 0; s.remainingSeconds = 0;
      } else if (wasActive) {
        s.activeIndex = idx % s.hosts.length;
        const d = getEffectiveDurationMs(s, s.hosts[s.activeIndex]);
        s.remainingMs = d; s.remainingSeconds = Math.ceil(d / 1000);
        s.targetEndAt = s.running ? now + d : null;
      } else if (idx < s.activeIndex) {
        s.activeIndex -= 1;
      }
      break;
    }
    case 'reorder_host': {
      const { fromIndex, toIndex } = payload;
      const activeId = s.hosts[s.activeIndex]?.id;
      const [moved] = s.hosts.splice(fromIndex, 1);
      s.hosts.splice(toIndex, 0, moved);
      s.activeIndex = Math.max(0, s.hosts.findIndex((h) => h.id === activeId));
      break;
    }
    case 'import_hosts': {
      const created = (payload.hosts || []).map((x, i) => ({
        id: `h_imp_${now}_${i}`,
        name: String(x.name || '').trim(),
        durationMinutes: x.durationMinutes > 0 ? Number(x.durationMinutes) : null,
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
        s.hosts = created;
        s.activeIndex = 0;
        s.running = false;
        s.targetEndAt = null;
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
    case 'update_settings':
      Object.assign(s.settings, payload);
      break;
    case 'clear_log':
      s.rotationLog = [];
      break;
    default:
      break;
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
    let res;
    if (hasTauri) {
      res = await tauriInvoke('sidecar_call', { cmd, payload });
    } else {
      res = browserCall(cmd, payload);
    }

    if (res && res.serverNow) {
      clockOffsetMs = res.serverNow - Date.now();
    }
    if (res && res.dataFile) {
      dataFilePath = res.dataFile;
    }
    if (res && res.state) {
      appState = res.state;
      await applyAlwaysOnTop(appState.settings.alwaysOnTop);
      renderAll();
      if (cmd !== 'get_state') {
        el.footerSaved.textContent = `Saved ${formatClockTime(Date.now()).slice(0, 5)}`;
      }
    }
    if (res && Array.isArray(res.transitions) && res.transitions.length > 0) {
      const latest = res.transitions[res.transitions.length - 1];
      triggerRotationAlert(latest);
    }
    return res;
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    setFooter(msg, 'error');
    return null;
  } finally {
    if (cmd === 'get_state') isSyncing = false;
  }
}

async function applyAlwaysOnTop(enabled) {
  const on = Boolean(enabled);
  el.pinBtn.classList.toggle('active', on);
  el.pinLabel.textContent = on ? 'PIN' : 'UNPIN';
  el.alwaysOnTopToggle.checked = on;

  if (tauriWindow && typeof tauriWindow.setAlwaysOnTop === 'function') {
    try {
      await tauriWindow.setAlwaysOnTop(on);
    } catch (_) {
      // Ignore if window permission isn't available.
    }
  }
}

async function updateWindowTitle(title) {
  if (title === lastRenderedTitle) return;
  lastRenderedTitle = title;
  document.title = title;
  if (tauriWindow && typeof tauriWindow.setTitle === 'function') {
    try {
      await tauriWindow.setTitle(title);
    } catch (_) {}
  }
}

/* ---------- Studio-Safe Alerts ---------- */
function playSoftChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!audioCtx) audioCtx = new AudioCtx();
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.14);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.07, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.38);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + 0.4);
  } catch (_) {}
}

async function sendOptionalToast(title, body) {
  if (!tauriNotification) return;
  try {
    let granted = await tauriNotification.isPermissionGranted();
    if (!granted) {
      const perm = await tauriNotification.requestPermission();
      granted = perm === 'granted';
    }
    if (granted) {
      tauriNotification.sendNotification({ title, body });
    }
  } catch (_) {}
}

function triggerRotationAlert(transition, forceTest = false) {
  if (!appState) return;
  const flashSec = Math.max(1, Math.min(15, Number(appState.settings.flashDurationSec) || 4));
  const nowHost = transition.toHost || '-';
  const nextHost = transition.nextHost || '-';

  // Visual border flash (studio-safe default)
  el.appShell.classList.add('state-flash');
  el.statusDot.classList.add('flash');
  if (flashTimerId) clearTimeout(flashTimerId);
  flashTimerId = setTimeout(() => {
    el.appShell.classList.remove('state-flash');
    el.statusDot.classList.remove('flash');
  }, flashSec * 1000);

  // Banner strip: NOW + NEXT
  const prefix = forceTest ? 'TEST • ' : '';
  el.alertBanner.textContent = `${prefix}NOW: ${nowHost}  •  NEXT: ${nextHost}`;
  el.alertBanner.classList.remove('hidden');
  if (alertBannerTimerId) clearTimeout(alertBannerTimerId);
  alertBannerTimerId = setTimeout(() => {
    el.alertBanner.classList.add('hidden');
  }, (flashSec + 1) * 1000);

  // Optional audio (default OFF)
  if (appState.settings.audioEnabled) {
    playSoftChime();
  }

  // Optional native Windows toast (default OFF)
  if (appState.settings.toastEnabled) {
    sendOptionalToast(
      `NOW: ${nowHost}`,
      `NEXT: ${nextHost}${transition.skippedCycles ? ` (catch-up ${transition.skippedCycles}x)` : ''}`
    );
  }
}

/* ---------- Rendering ---------- */
function renderHeroTick() {
  if (!appState) return;
  const hasHosts = appState.hosts.length > 0;
  const remainingMs = computeLiveRemainingMs(appState, Date.now(), clockOffsetMs);
  const remainingSec = Math.ceil(remainingMs / 1000);

  if (!hasHosts) {
    el.activeHostName.textContent = 'Queue kosong';
    el.nextHostName.textContent = '-';
    el.heroPos.textContent = '0 / 0';
    el.durationTag.textContent = '-';
    el.countdownDisplay.textContent = '00:00';
    el.countdownDisplay.className = 'countdown empty';
    el.progressFill.style.width = '0%';
    el.progressFill.classList.remove('warning');
    el.toggleBtn.textContent = 'Start';
    el.toggleBtn.classList.remove('running');
    el.toggleBtn.disabled = true;
    el.prevBtn.disabled = true;
    el.nextBtn.disabled = true;
    el.plus5Btn.disabled = true;
    el.resetBtn.disabled = true;
    el.statusDot.classList.remove('running', 'warning');
    el.appShell.classList.remove('state-warning');
    updateWindowTitle('VMG TS Rotation Timer');
    return;
  }

  const active = appState.hosts[appState.activeIndex] || appState.hosts[0];
  const nextIdx = (appState.activeIndex + 1) % appState.hosts.length;
  const next = appState.hosts[nextIdx];
  const totalDurMs = getEffectiveDurationMs(appState, active);
  const pct = Math.max(0, Math.min(100, (remainingMs / totalDurMs) * 100));
  const isWarning = appState.running && remainingSec <= 60 && remainingSec > 0;

  el.activeHostName.textContent = active.name;
  el.activeHostName.title = active.name;
  el.nextHostName.textContent = nextIdx === 0 && appState.hosts.length > 1 ? `${next.name} ↻` : next.name;
  el.heroPos.textContent = `${appState.activeIndex + 1} / ${appState.hosts.length}`;
  el.durationTag.textContent =
    active.durationMinutes != null
      ? `${formatMinutesLabel(active.durationMinutes)} ★`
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

  el.toggleBtn.disabled = false;
  el.prevBtn.disabled = false;
  el.nextBtn.disabled = false;
  el.plus5Btn.disabled = false;
  el.resetBtn.disabled = false;

  if (appState.running) {
    el.toggleBtn.textContent = 'Pause';
    el.toggleBtn.classList.add('running');
  } else {
    el.toggleBtn.textContent = remainingMs < totalDurMs && remainingMs > 0 ? 'Resume' : 'Start';
    el.toggleBtn.classList.remove('running');
  }

  updateWindowTitle(buildWindowTitle(appState, remainingMs));

  // Trigger authoritative sidecar rollover as soon as wall-clock hits 0.
  const now = Date.now();
  if (appState.running && remainingMs <= 0 && !isSyncing && now - lastRolloverAttemptAt > 400) {
    lastRolloverAttemptAt = now;
    callSidecar('get_state');
  }
}

function renderHostList() {
  if (!appState) return;
  const hosts = appState.hosts;
  el.hostCountBadge.textContent = String(hosts.length);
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
    if (query && !host.name.toLowerCase().includes(query)) return;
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
      nameInput.className = 'input';
      nameInput.type = 'text';
      nameInput.value = host.name;
      nameInput.maxLength = 120;

      const minInput = document.createElement('input');
      minInput.className = 'input';
      minInput.type = 'number';
      minInput.step = 'any';
      minInput.min = '0.1';
      minInput.max = '1440';
      minInput.placeholder = `${appState.defaultDurationMinutes}m`;
      minInput.value = host.durationMinutes != null ? String(host.durationMinutes) : '';

      const saveBtn = document.createElement('button');
      saveBtn.className = 'mini-btn';
      saveBtn.type = 'button';
      saveBtn.title = 'Simpan';
      saveBtn.textContent = '✓';

      const cancelBtn = document.createElement('button');
      cancelBtn.className = 'mini-btn';
      cancelBtn.type = 'button';
      cancelBtn.title = 'Batal';
      cancelBtn.textContent = '✕';

      const commitEdit = async () => {
        const cleanName = nameInput.value.trim();
        if (!cleanName) return;
        const rawMin = minInput.value.trim();
        const durationMinutes = rawMin === '' ? null : Number(rawMin);
        editingHostId = null;
        await callSidecar('update_host', { id: host.id, name: cleanName, durationMinutes });
      };

      saveBtn.addEventListener('click', commitEdit);
      cancelBtn.addEventListener('click', () => {
        editingHostId = null;
        renderHostList();
      });
      const onKey = (ev) => {
        if (ev.key === 'Enter') commitEdit();
        if (ev.key === 'Escape') {
          editingHostId = null;
          renderHostList();
        }
      };
      nameInput.addEventListener('keydown', onKey);
      minInput.addEventListener('keydown', onKey);

      item.append(nameInput, minInput, saveBtn, cancelBtn);
      frag.appendChild(item);
      requestAnimationFrame(() => nameInput.focus());
      return;
    }

    // Drag & drop reorder
    item.draggable = !query;
    item.addEventListener('dragstart', (ev) => {
      draggedHostId = host.id;
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', String(idx));
    });
    item.addEventListener('dragover', (ev) => {
      if (!draggedHostId || draggedHostId === host.id) return;
      ev.preventDefault();
      item.classList.add('drag-over');
    });
    item.addEventListener('dragleave', () => {
      item.classList.remove('drag-over');
    });
    item.addEventListener('drop', async (ev) => {
      ev.preventDefault();
      item.classList.remove('drag-over');
      const fromIndex = appState.hosts.findIndex((h) => h.id === draggedHostId);
      draggedHostId = null;
      if (fromIndex !== -1 && fromIndex !== idx) {
        await callSidecar('reorder_host', { fromIndex, toIndex: idx });
      }
    });
    item.addEventListener('dragend', () => {
      draggedHostId = null;
      item.classList.remove('drag-over');
    });

    const handle = document.createElement('span');
    handle.className = 'drag-handle';
    handle.textContent = '⋮⋮';
    handle.title = query ? 'Kosongkan pencarian untuk drag' : 'Drag untuk urutkan';

    const indexEl = document.createElement('span');
    indexEl.className = 'host-index';
    indexEl.textContent = `#${idx + 1}`;

    const nameEl = document.createElement('span');
    nameEl.className = 'host-name';
    nameEl.textContent = host.name;
    nameEl.title = `${host.name} (double-click untuk edit)`;
    nameEl.addEventListener('dblclick', () => {
      editingHostId = host.id;
      renderHostList();
    });

    const durEl = document.createElement('span');
    durEl.className = `host-dur${host.durationMinutes != null ? ' custom' : ''}`;
    durEl.textContent = formatMinutesLabel(host.durationMinutes ?? appState.defaultDurationMinutes);
    durEl.title = host.durationMinutes != null ? 'Durasi khusus host' : 'Mengikuti durasi global';

    const jumpBtn = document.createElement('button');
    jumpBtn.className = 'mini-btn';
    jumpBtn.type = 'button';
    jumpBtn.textContent = '▶';
    jumpBtn.title = 'Aktifkan host ini sekarang';
    jumpBtn.addEventListener('click', () => callSidecar('jump_to', { id: host.id }));

    const upBtn = document.createElement('button');
    upBtn.className = 'mini-btn';
    upBtn.type = 'button';
    upBtn.textContent = '▲';
    upBtn.title = 'Pindah naik';
    upBtn.disabled = idx === 0;
    upBtn.addEventListener('click', () => callSidecar('reorder_host', { fromIndex: idx, toIndex: idx - 1 }));

    const downBtn = document.createElement('button');
    downBtn.className = 'mini-btn';
    downBtn.type = 'button';
    downBtn.textContent = '▼';
    downBtn.title = 'Pindah turun';
    downBtn.disabled = idx === hosts.length - 1;
    downBtn.addEventListener('click', () => callSidecar('reorder_host', { fromIndex: idx, toIndex: idx + 1 }));

    const editBtn = document.createElement('button');
    editBtn.className = 'mini-btn';
    editBtn.type = 'button';
    editBtn.textContent = '✎';
    editBtn.title = 'Edit nama / durasi host';
    editBtn.addEventListener('click', () => {
      editingHostId = host.id;
      renderHostList();
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'mini-btn del';
    delBtn.type = 'button';
    delBtn.textContent = '×';
    delBtn.title = 'Hapus host';
    delBtn.addEventListener('click', () => callSidecar('delete_host', { id: host.id }));

    item.append(handle, indexEl, nameEl, durEl, jumpBtn, upBtn, downBtn, editBtn, delBtn);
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

  const html = logs
    .map((entry) => {
      const time = formatClockTime(entry.timestamp);
      const badge = logBadgeLabel(entry.type);
      const cls = ['auto', 'skip', 'prev', 'jump'].includes(entry.type) ? entry.type : '';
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

  el.logList.innerHTML = html;
}

function renderSettings() {
  if (!appState) return;
  if (document.activeElement !== el.defaultDurationInput) {
    el.defaultDurationInput.value = String(appState.defaultDurationMinutes);
  }
  el.alwaysOnTopToggle.checked = Boolean(appState.settings.alwaysOnTop);
  el.audioToggle.checked = Boolean(appState.settings.audioEnabled);
  el.toastToggle.checked = Boolean(appState.settings.toastEnabled);
  if (document.activeElement !== el.flashSecInput) {
    el.flashSecInput.value = String(appState.settings.flashDurationSec || 4);
  }
  el.sidecarModeBadge.textContent = sidecarMode;
  el.dataFilePath.textContent = dataFilePath;
}

function renderAll() {
  renderHeroTick();
  renderHostList();
  renderLogList();
  renderSettings();
}

/* ---------- Download helper ---------- */
function downloadTextFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------- Drawer & tab wiring ---------- */
function setTab(name) {
  activeTab = name;
  el.tabBtns.forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === name));
  el.tabHosts.classList.toggle('hidden', name !== 'hosts');
  el.tabLog.classList.toggle('hidden', name !== 'log');
  el.tabSettings.classList.toggle('hidden', name !== 'settings');
}

el.tabBtns.forEach((btn) => {
  btn.addEventListener('click', () => setTab(btn.dataset.tab));
});

el.drawerBtn.addEventListener('click', () => {
  const opening = el.drawer.classList.contains('hidden');
  el.drawer.classList.toggle('hidden', !opening);
  el.drawerBtn.classList.toggle('active', opening);
});

el.dragRegion.addEventListener('mousedown', (ev) => {
  if (ev.button !== 0 || !tauriWindow || typeof tauriWindow.startDragging !== 'function') return;
  tauriWindow.startDragging().catch(() => {});
});

el.pinBtn.addEventListener('click', async () => {
  if (!appState) return;
  await callSidecar('update_settings', { alwaysOnTop: !appState.settings.alwaysOnTop });
});

/* ---------- Primary timer controls ---------- */
el.toggleBtn.addEventListener('click', () => callSidecar('toggle'));
el.prevBtn.addEventListener('click', () => callSidecar('prev'));
el.nextBtn.addEventListener('click', () => callSidecar('next'));
el.plus5Btn.addEventListener('click', () => callSidecar('add_minutes', { minutes: 5 }));
el.resetBtn.addEventListener('click', () => callSidecar('reset', { toFirst: false }));

/* ---------- Host queue management ---------- */
el.addHostForm.addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const name = el.addHostName.value.trim();
  if (!name) return;
  const rawMin = el.addHostMin.value.trim();
  const durationMinutes = rawMin === '' ? null : Number(rawMin);
  const res = await callSidecar('add_host', { name, durationMinutes });
  if (res) {
    el.addHostName.value = '';
    el.addHostMin.value = '';
    el.addHostName.focus();
  }
});

el.searchHostInput.addEventListener('input', () => {
  searchQuery = el.searchHostInput.value;
  renderHostList();
});

el.openImportBtn.addEventListener('click', () => {
  el.importBox.classList.toggle('hidden');
  if (!el.importBox.classList.contains('hidden')) {
    el.importText.focus();
  }
});

el.importCancelBtn.addEventListener('click', () => {
  el.importBox.classList.add('hidden');
});

el.importFileInput.addEventListener('change', async (ev) => {
  const file = ev.target.files && ev.target.files[0];
  if (!file) return;
  try {
    const text = await file.text();
    el.importText.value = text;
    setFooter(`Loaded ${file.name} — klik Append/Replace`, 'ok');
  } catch (err) {
    setFooter(`Gagal baca file: ${err.message}`, 'error');
  } finally {
    ev.target.value = '';
  }
});

async function runImport(mode) {
  const parsed = parseHostImportText(el.importText.value);
  if (parsed.length === 0) {
    setFooter('Tidak ada nama host valid untuk di-import.', 'error');
    return;
  }
  const res = await callSidecar('import_hosts', { hosts: parsed, mode });
  if (res) {
    el.importText.value = '';
    el.importBox.classList.add('hidden');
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
    confirmClearTimer = setTimeout(() => {
      el.clearHostsBtn.textContent = 'Clear';
    }, 3000);
    return;
  }
  confirmClearUntil = 0;
  el.clearHostsBtn.textContent = 'Clear';
  await callSidecar('clear_hosts');
});

/* ---------- Log actions ---------- */
el.resetFirstBtn.addEventListener('click', () => callSidecar('reset', { toFirst: true }));
el.clearLogBtn.addEventListener('click', () => callSidecar('clear_log'));

/* ---------- Settings actions ---------- */
el.saveDurationBtn.addEventListener('click', async () => {
  const minutes = Number(el.defaultDurationInput.value);
  const res = await callSidecar('set_default_duration', {
    minutes,
    applyToCurrent: el.applyCurrentCheck.checked,
  });
  if (res) {
    setFooter(`Durasi global diset ke ${minutes}m`, 'ok');
  }
});

el.alwaysOnTopToggle.addEventListener('change', () => {
  callSidecar('update_settings', { alwaysOnTop: el.alwaysOnTopToggle.checked });
});

el.audioToggle.addEventListener('change', () => {
  callSidecar('update_settings', { audioEnabled: el.audioToggle.checked });
});

el.toastToggle.addEventListener('change', () => {
  callSidecar('update_settings', { toastEnabled: el.toastToggle.checked });
});

el.flashSecInput.addEventListener('change', () => {
  callSidecar('update_settings', { flashDurationSec: Number(el.flashSecInput.value) });
});

el.testAlertBtn.addEventListener('click', () => {
  if (!appState) return;
  const active = appState.hosts[appState.activeIndex];
  const next = appState.hosts.length ? appState.hosts[(appState.activeIndex + 1) % appState.hosts.length] : null;
  triggerRotationAlert(
    {
      toHost: active ? active.name : 'Rhea',
      nextHost: next ? next.name : 'Zoe',
    },
    true
  );
});

el.resetDefaultsBtn.addEventListener('click', async () => {
  const now = Date.now();
  if (now > confirmResetDefaultsUntil) {
    confirmResetDefaultsUntil = now + 3500;
    el.resetDefaultsBtn.textContent = 'Klik lagi untuk Reset Default';
    if (confirmResetTimer) clearTimeout(confirmResetTimer);
    confirmResetTimer = setTimeout(() => {
      el.resetDefaultsBtn.textContent = 'Reset Default (Rhea, Zoe, Luna, Freya)';
    }, 3500);
    return;
  }
  confirmResetDefaultsUntil = 0;
  el.resetDefaultsBtn.textContent = 'Reset Default (Rhea, Zoe, Luna, Freya)';
  await callSidecar('reset_defaults');
  setFooter('Default dikembalikan (Rhea, Zoe, Luna, Freya • 25m)', 'ok');
});

/* ---------- Keyboard shortcuts (ignored while typing) ---------- */
document.addEventListener('keydown', (ev) => {
  const tag = ev.target && ev.target.tagName ? ev.target.tagName.toLowerCase() : '';
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

  if (ev.code === 'Space') {
    ev.preventDefault();
    callSidecar('toggle');
  } else if (ev.altKey && ev.code === 'ArrowRight') {
    ev.preventDefault();
    callSidecar('next');
  } else if (ev.altKey && ev.code === 'ArrowLeft') {
    ev.preventDefault();
    callSidecar('prev');
  } else if (ev.altKey && (ev.code === 'Equal' || ev.key === '+')) {
    ev.preventDefault();
    callSidecar('add_minutes', { minutes: 5 });
  } else if (ev.altKey && ev.code === 'KeyR') {
    ev.preventDefault();
    callSidecar('reset', { toFirst: false });
  }
});

/* ---------- Wake/focus wall-clock reconciliation ---------- */
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    callSidecar('get_state');
  }
});

window.addEventListener('focus', () => {
  callSidecar('get_state');
});

/* ---------- Smooth UI tick loop (wall-clock delta) ---------- */
setInterval(() => {
  renderHeroTick();
  // Periodic sanity sync every 15s while running (catches any missed sleep edge).
  if (appState && appState.running && Date.now() - lastPeriodicSyncAt > 15000) {
    lastPeriodicSyncAt = Date.now();
    callSidecar('get_state');
  }
}, 200);

/* ---------- Bootstrap ---------- */
async function init() {
  if (hasTauri) {
    try {
      const info = await tauriInvoke('sidecar_info');
      sidecarMode = info && info.mode ? info.mode : 'sidecar';
      if (info && !info.connected) {
        setFooter(info.error || 'Sidecar tidak aktif', 'error');
      }
    } catch (_) {
      sidecarMode = 'tauri-sidecar';
    }
  } else {
    sidecarMode = 'browser-preview';
  }

  const res = await callSidecar('get_state');
  if (res) {
    setFooter(
      hasTauri ? 'Sidecar aktif • Visual-only (studio-safe)' : 'Preview Browser (localStorage)',
      hasTauri ? 'ok' : ''
    );
  }
}

init();
