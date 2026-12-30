'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const readline = require('readline');

const APP_VERSION = '1.0.0';
const STATE_VERSION = 1;
const MAX_LOG_ENTRIES = 200;
const MIN_DURATION_MINUTES = 0.1; // 6 seconds min (useful for testing)
const MAX_DURATION_MINUTES = 1440; // 24 hours max
const DEFAULT_HOST_NAMES = ['Rhea', 'Zoe', 'Luna', 'Freya'];

function makeId(prefix) {
  if (typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function clampDurationMinutes(value, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return fallback;
  }
  const rounded = Math.round(num * 100) / 100;
  return Math.max(MIN_DURATION_MINUTES, Math.min(MAX_DURATION_MINUTES, rounded));
}

function normalizeOverrideMinutes(value) {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return null;
  }
  const rounded = Math.round(num * 100) / 100;
  return Math.max(MIN_DURATION_MINUTES, Math.min(MAX_DURATION_MINUTES, rounded));
}

function sanitizeName(name) {
  if (typeof name !== 'string') return '';
  return name.trim().replace(/\s+/g, ' ').slice(0, 120);
}

function createHost(name, durationMinutes = null) {
  return {
    id: makeId('h'),
    name: sanitizeName(name),
    durationMinutes: normalizeOverrideMinutes(durationMinutes),
  };
}

function createDefaultState(now = Date.now()) {
  const defaultDurationMinutes = 25;
  const hosts = DEFAULT_HOST_NAMES.map((name) => createHost(name, null));
  const initialMs = Math.round(defaultDurationMinutes * 60 * 1000);

  return {
    version: STATE_VERSION,
    hosts,
    defaultDurationMinutes,
    activeIndex: 0,
    remainingMs: initialMs,
    remainingSeconds: Math.ceil(initialMs / 1000),
    running: false,
    targetEndAt: null,
    lastUpdatedAt: now,
    settings: {
      alwaysOnTop: true,
      audioEnabled: false, // Studio-safe: silent by default
      toastEnabled: false, // Studio-safe: visual-only in-app alert by default
      flashDurationSec: 4,
    },
    rotationLog: [],
  };
}

function getEffectiveDurationMs(state, host) {
  const minutes =
    host && host.durationMinutes != null && Number.isFinite(Number(host.durationMinutes)) && Number(host.durationMinutes) > 0
      ? Number(host.durationMinutes)
      : state.defaultDurationMinutes;
  return Math.max(1000, Math.round(minutes * 60 * 1000));
}

function appendLog(state, entry) {
  const record = {
    id: makeId('log'),
    timestamp: entry.timestamp || Date.now(),
    type: entry.type || 'info',
    fromHost: entry.fromHost || null,
    toHost: entry.toHost || null,
    note: entry.note || '',
  };
  state.rotationLog.unshift(record);
  if (state.rotationLog.length > MAX_LOG_ENTRIES) {
    state.rotationLog.length = MAX_LOG_ENTRIES;
  }
  return record;
}

function sanitizeState(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') {
    return createDefaultState(now);
  }

  const defaultDurationMinutes = clampDurationMinutes(raw.defaultDurationMinutes, 25);

  const hosts = Array.isArray(raw.hosts)
    ? raw.hosts
        .map((item) => {
          if (typeof item === 'string') {
            const clean = sanitizeName(item);
            return clean ? createHost(clean, null) : null;
          }
          if (!item || typeof item !== 'object') return null;
          const clean = sanitizeName(item.name);
          if (!clean) return null;
          return {
            id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : makeId('h'),
            name: clean,
            durationMinutes: normalizeOverrideMinutes(item.durationMinutes),
          };
        })
        .filter(Boolean)
    : DEFAULT_HOST_NAMES.map((name) => createHost(name, null));

  const activeIndex =
    hosts.length === 0
      ? 0
      : Math.max(0, Math.min(hosts.length - 1, Math.floor(Number(raw.activeIndex) || 0)));

  const currentDurMs =
    hosts.length > 0 ? getEffectiveDurationMs({ defaultDurationMinutes }, hosts[activeIndex]) : 0;

  let remainingMs;
  if (Number.isFinite(Number(raw.remainingMs)) && Number(raw.remainingMs) >= 0) {
    remainingMs = Math.round(Number(raw.remainingMs));
  } else if (Number.isFinite(Number(raw.remainingSeconds)) && Number(raw.remainingSeconds) >= 0) {
    remainingMs = Math.round(Number(raw.remainingSeconds) * 1000);
  } else {
    remainingMs = currentDurMs;
  }

  const running = Boolean(raw.running) && hosts.length > 0;
  let targetEndAt = null;
  if (running) {
    if (Number.isFinite(Number(raw.targetEndAt))) {
      targetEndAt = Math.round(Number(raw.targetEndAt));
    } else {
      targetEndAt = now + remainingMs;
    }
  }

  const rawSettings = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
  const flashRaw = Number(rawSettings.flashDurationSec);
  const flashDurationSec = Number.isFinite(flashRaw) ? Math.max(1, Math.min(15, Math.round(flashRaw))) : 4;

  const rotationLog = Array.isArray(raw.rotationLog)
    ? raw.rotationLog
        .slice(0, MAX_LOG_ENTRIES)
        .filter((e) => e && typeof e === 'object')
        .map((e) => ({
          id: typeof e.id === 'string' ? e.id : makeId('log'),
          timestamp: Number.isFinite(Number(e.timestamp)) ? Number(e.timestamp) : now,
          type: typeof e.type === 'string' ? e.type : 'info',
          fromHost: typeof e.fromHost === 'string' ? e.fromHost : null,
          toHost: typeof e.toHost === 'string' ? e.toHost : null,
          note: typeof e.note === 'string' ? e.note.slice(0, 200) : '',
        }))
    : [];

  return {
    version: STATE_VERSION,
    hosts,
    defaultDurationMinutes,
    activeIndex,
    remainingMs,
    remainingSeconds: hosts.length === 0 ? 0 : Math.ceil(remainingMs / 1000),
    running,
    targetEndAt,
    lastUpdatedAt: Number.isFinite(Number(raw.lastUpdatedAt)) ? Number(raw.lastUpdatedAt) : now,
    settings: {
      alwaysOnTop: rawSettings.alwaysOnTop !== false,
      audioEnabled: rawSettings.audioEnabled === true,
      toastEnabled: rawSettings.toastEnabled === true,
      flashDurationSec,
    },
    rotationLog,
  };
}

/**
 * Reconciles timer state against wall-clock `now` (Date.now()).
 * Handles window backgrounding, CPU lag, and multi-hour PC sleep in O(N).
 */
function reconcile(state, now = Date.now()) {
  const transitions = [];

  if (state.hosts.length === 0) {
    state.activeIndex = 0;
    state.running = false;
    state.targetEndAt = null;
    state.remainingMs = 0;
    state.remainingSeconds = 0;
    state.lastUpdatedAt = now;
    return { state, transitions, changed: false };
  }

  if (state.activeIndex < 0 || state.activeIndex >= state.hosts.length) {
    state.activeIndex = 0;
  }

  if (!state.running) {
    state.remainingMs = Math.max(0, Math.round(state.remainingMs));
    state.remainingSeconds = Math.ceil(state.remainingMs / 1000);
    state.targetEndAt = null;
    state.lastUpdatedAt = now;
    return { state, transitions, changed: false };
  }

  if (!Number.isFinite(state.targetEndAt)) {
    state.targetEndAt = now + Math.max(0, state.remainingMs);
  }

  let delta = state.targetEndAt - now;
  if (delta > 0) {
    state.remainingMs = delta;
    state.remainingSeconds = Math.ceil(delta / 1000);
    state.lastUpdatedAt = now;
    return { state, transitions, changed: false };
  }

  // One or more rotations elapsed since last tick / sleep.
  let rolloverAt = state.targetEndAt;
  let elapsedPast = now - rolloverAt;
  const hostCount = state.hosts.length;

  // Complete the active host that just finished.
  const firstFrom = state.hosts[state.activeIndex];
  const firstNextIdx = (state.activeIndex + 1) % hostCount;
  const firstTo = state.hosts[firstNextIdx];
  state.activeIndex = firstNextIdx;

  // Compute full cycle duration to skip arbitrarily long sleeps in O(N).
  const durationsMs = state.hosts.map((h) => getEffectiveDurationMs(state, h));
  const fullCycleMs = durationsMs.reduce((sum, d) => sum + d, 0);
  let skippedCycles = 0;

  if (fullCycleMs > 0 && elapsedPast >= fullCycleMs) {
    skippedCycles = Math.floor(elapsedPast / fullCycleMs);
    elapsedPast -= skippedCycles * fullCycleMs;
    rolloverAt += skippedCycles * fullCycleMs;
  }

  if (skippedCycles > 0) {
    appendLog(state, {
      timestamp: rolloverAt,
      type: 'auto',
      fromHost: firstFrom.name,
      toHost: state.hosts[state.activeIndex].name,
      note: `Sleep/background catch-up: +${skippedCycles} full cycle(s)`,
    });
  } else {
    appendLog(state, {
      timestamp: rolloverAt,
      type: 'auto',
      fromHost: firstFrom.name,
      toHost: firstTo.name,
      note: 'Auto-rotation',
    });
  }

  let lastTransition = {
    type: 'auto',
    timestamp: rolloverAt,
    fromHost: firstFrom.name,
    toHost: firstTo.name,
    nextHost: state.hosts[(state.activeIndex + 1) % hostCount].name,
    skippedCycles,
  };
  transitions.push(lastTransition);

  // Consume any remaining partial-cycle elapsed turns.
  let safety = 0;
  while (safety < hostCount + 2) {
    safety += 1;
    const curDurMs = durationsMs[state.activeIndex];
    if (elapsedPast < curDurMs) {
      state.remainingMs = curDurMs - elapsedPast;
      state.remainingSeconds = Math.ceil(state.remainingMs / 1000);
      state.targetEndAt = now + state.remainingMs;
      break;
    }

    const fromHost = state.hosts[state.activeIndex];
    elapsedPast -= curDurMs;
    rolloverAt += curDurMs;
    state.activeIndex = (state.activeIndex + 1) % hostCount;
    const toHost = state.hosts[state.activeIndex];
    const nextHost = state.hosts[(state.activeIndex + 1) % hostCount];

    appendLog(state, {
      timestamp: rolloverAt,
      type: 'auto',
      fromHost: fromHost.name,
      toHost: toHost.name,
      note: 'Auto-rotation (catch-up)',
    });

    lastTransition = {
      type: 'auto',
      timestamp: rolloverAt,
      fromHost: fromHost.name,
      toHost: toHost.name,
      nextHost: nextHost.name,
      skippedCycles: 0,
    };
    transitions.push(lastTransition);
  }

  state.lastUpdatedAt = now;
  return { state, transitions, changed: true };
}

function getActiveHost(state) {
  if (state.hosts.length === 0) return null;
  return state.hosts[state.activeIndex] || state.hosts[0];
}

function getNextHost(state) {
  if (state.hosts.length === 0) return null;
  return state.hosts[(state.activeIndex + 1) % state.hosts.length];
}

function switchToIndex(state, targetIndex, type, now, note = '') {
  const transitions = [];
  if (state.hosts.length === 0) {
    return transitions;
  }

  const normalized = ((targetIndex % state.hosts.length) + state.hosts.length) % state.hosts.length;
  const fromHost = getActiveHost(state);
  state.activeIndex = normalized;
  const toHost = getActiveHost(state);
  const nextHost = getNextHost(state);
  const durMs = getEffectiveDurationMs(state, toHost);

  state.remainingMs = durMs;
  state.remainingSeconds = Math.ceil(durMs / 1000);
  if (state.running) {
    state.targetEndAt = now + durMs;
  } else {
    state.targetEndAt = null;
  }
  state.lastUpdatedAt = now;

  appendLog(state, {
    timestamp: now,
    type,
    fromHost: fromHost ? fromHost.name : null,
    toHost: toHost ? toHost.name : null,
    note,
  });

  transitions.push({
    type,
    timestamp: now,
    fromHost: fromHost ? fromHost.name : null,
    toHost: toHost ? toHost.name : null,
    nextHost: nextHost ? nextHost.name : null,
    skippedCycles: 0,
  });

  return transitions;
}

function applyCommand(state, cmd, payload = {}, now = Date.now()) {
  const rec = reconcile(state, now);
  const transitions = [...rec.transitions];
  let dirty = rec.changed;

  switch (cmd) {
    case 'get_state': {
      break;
    }

    case 'start':
    case 'resume': {
      if (state.hosts.length === 0) {
        throw new Error('Host queue is empty. Add at least one host first.');
      }
      if (!state.running) {
        if (state.remainingMs <= 0) {
          state.remainingMs = getEffectiveDurationMs(state, getActiveHost(state));
        }
        state.running = true;
        state.targetEndAt = now + state.remainingMs;
        state.remainingSeconds = Math.ceil(state.remainingMs / 1000);
        state.lastUpdatedAt = now;
        dirty = true;
      }
      break;
    }

    case 'pause': {
      if (state.running) {
        state.remainingMs = Math.max(0, state.targetEndAt - now);
        state.remainingSeconds = Math.ceil(state.remainingMs / 1000);
        state.running = false;
        state.targetEndAt = null;
        state.lastUpdatedAt = now;
        dirty = true;
      }
      break;
    }

    case 'toggle': {
      if (state.running) {
        state.remainingMs = Math.max(0, state.targetEndAt - now);
        state.remainingSeconds = Math.ceil(state.remainingMs / 1000);
        state.running = false;
        state.targetEndAt = null;
        state.lastUpdatedAt = now;
        dirty = true;
      } else {
        if (state.hosts.length === 0) {
          throw new Error('Host queue is empty. Add at least one host first.');
        }
        if (state.remainingMs <= 0) {
          state.remainingMs = getEffectiveDurationMs(state, getActiveHost(state));
        }
        state.running = true;
        state.targetEndAt = now + state.remainingMs;
        state.remainingSeconds = Math.ceil(state.remainingMs / 1000);
        state.lastUpdatedAt = now;
        dirty = true;
      }
      break;
    }

    case 'next': {
      if (state.hosts.length === 0) break;
      const t = switchToIndex(state, state.activeIndex + 1, 'skip', now, 'Manual next');
      transitions.push(...t);
      dirty = true;
      break;
    }

    case 'prev': {
      if (state.hosts.length === 0) break;
      const t = switchToIndex(state, state.activeIndex - 1, 'prev', now, 'Manual previous');
      transitions.push(...t);
      dirty = true;
      break;
    }

    case 'jump_to': {
      if (state.hosts.length === 0) break;
      let idx = -1;
      if (typeof payload.id === 'string') {
        idx = state.hosts.findIndex((h) => h.id === payload.id);
      } else if (Number.isFinite(Number(payload.index))) {
        idx = Math.floor(Number(payload.index));
      }
      if (idx < 0 || idx >= state.hosts.length) {
        throw new Error('Invalid host index.');
      }
      const t = switchToIndex(state, idx, 'jump', now, 'Manual jump');
      transitions.push(...t);
      dirty = true;
      break;
    }

    case 'add_minutes': {
      if (state.hosts.length === 0) break;
      const minutes = Number(payload.minutes);
      const deltaMinutes = Number.isFinite(minutes) && minutes !== 0 ? minutes : 5;
      const deltaMs = Math.round(deltaMinutes * 60 * 1000);
      const baseRemaining = state.running ? Math.max(0, state.targetEndAt - now) : state.remainingMs;
      const nextRemaining = Math.max(1000, baseRemaining + deltaMs);
      state.remainingMs = nextRemaining;
      state.remainingSeconds = Math.ceil(nextRemaining / 1000);
      if (state.running) {
        state.targetEndAt = now + nextRemaining;
      }
      state.lastUpdatedAt = now;
      const active = getActiveHost(state);
      appendLog(state, {
        timestamp: now,
        type: 'adjust',
        fromHost: active ? active.name : null,
        toHost: active ? active.name : null,
        note: `${deltaMinutes > 0 ? '+' : ''}${deltaMinutes}m`,
      });
      dirty = true;
      break;
    }

    case 'reset': {
      if (state.hosts.length === 0) break;
      const toFirst = Boolean(payload.toFirst);
      if (toFirst) {
        state.activeIndex = 0;
      }
      const active = getActiveHost(state);
      const durMs = getEffectiveDurationMs(state, active);
      state.remainingMs = durMs;
      state.remainingSeconds = Math.ceil(durMs / 1000);
      if (payload.pause === true) {
        state.running = false;
        state.targetEndAt = null;
      } else if (state.running) {
        state.targetEndAt = now + durMs;
      }
      state.lastUpdatedAt = now;
      appendLog(state, {
        timestamp: now,
        type: 'reset',
        fromHost: active ? active.name : null,
        toHost: active ? active.name : null,
        note: toFirst ? 'Reset queue to #1' : 'Reset timer',
      });
      dirty = true;
      break;
    }

    case 'set_default_duration': {
      const nextDefault = clampDurationMinutes(payload.minutes, null);
      if (nextDefault === null) {
        throw new Error(`Duration must be between ${MIN_DURATION_MINUTES} and ${MAX_DURATION_MINUTES} minutes.`);
      }
      state.defaultDurationMinutes = nextDefault;
      if (payload.applyToCurrent && state.hosts.length > 0) {
        const active = getActiveHost(state);
        if (active && active.durationMinutes == null) {
          const durMs = getEffectiveDurationMs(state, active);
          state.remainingMs = durMs;
          state.remainingSeconds = Math.ceil(durMs / 1000);
          if (state.running) {
            state.targetEndAt = now + durMs;
          }
        }
      }
      state.lastUpdatedAt = now;
      dirty = true;
      break;
    }

    case 'add_host': {
      const name = sanitizeName(payload.name);
      if (!name) {
        throw new Error('Host name cannot be empty.');
      }
      const durationMinutes = normalizeOverrideMinutes(payload.durationMinutes);
      const host = createHost(name, durationMinutes);
      const wasEmpty = state.hosts.length === 0;
      state.hosts.push(host);
      if (wasEmpty) {
        state.activeIndex = 0;
        const durMs = getEffectiveDurationMs(state, host);
        state.remainingMs = durMs;
        state.remainingSeconds = Math.ceil(durMs / 1000);
        state.running = false;
        state.targetEndAt = null;
      }
      state.lastUpdatedAt = now;
      dirty = true;
      break;
    }

    case 'update_host': {
      const idx = state.hosts.findIndex((h) => h.id === payload.id);
      if (idx === -1) {
        throw new Error('Host not found.');
      }
      const host = state.hosts[idx];
      if (payload.name !== undefined) {
        const clean = sanitizeName(payload.name);
        if (!clean) {
          throw new Error('Host name cannot be empty.');
        }
        host.name = clean;
      }
      if (payload.durationMinutes !== undefined) {
        host.durationMinutes = normalizeOverrideMinutes(payload.durationMinutes);
        if (idx === state.activeIndex && payload.applyToCurrent !== false && !state.running) {
          const durMs = getEffectiveDurationMs(state, host);
          state.remainingMs = durMs;
          state.remainingSeconds = Math.ceil(durMs / 1000);
        }
      }
      state.lastUpdatedAt = now;
      dirty = true;
      break;
    }

    case 'delete_host': {
      const idx = state.hosts.findIndex((h) => h.id === payload.id);
      if (idx === -1) {
        throw new Error('Host not found.');
      }
      const wasActive = idx === state.activeIndex;
      state.hosts.splice(idx, 1);

      if (state.hosts.length === 0) {
        state.activeIndex = 0;
        state.running = false;
        state.targetEndAt = null;
        state.remainingMs = 0;
        state.remainingSeconds = 0;
      } else if (wasActive) {
        state.activeIndex = idx % state.hosts.length;
        const nextActive = getActiveHost(state);
        const durMs = getEffectiveDurationMs(state, nextActive);
        state.remainingMs = durMs;
        state.remainingSeconds = Math.ceil(durMs / 1000);
        state.targetEndAt = state.running ? now + durMs : null;
      } else if (idx < state.activeIndex) {
        state.activeIndex -= 1;
      }
      state.lastUpdatedAt = now;
      dirty = true;
      break;
    }

    case 'reorder_host': {
      const fromIndex = Math.floor(Number(payload.fromIndex));
      const toIndex = Math.floor(Number(payload.toIndex));
      if (
        !Number.isFinite(fromIndex) ||
        !Number.isFinite(toIndex) ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= state.hosts.length ||
        toIndex >= state.hosts.length
      ) {
        throw new Error('Invalid reorder indices.');
      }
      if (fromIndex !== toIndex) {
        const activeId = state.hosts[state.activeIndex]?.id;
        const [moved] = state.hosts.splice(fromIndex, 1);
        state.hosts.splice(toIndex, 0, moved);
        if (activeId) {
          const newIdx = state.hosts.findIndex((h) => h.id === activeId);
          if (newIdx !== -1) state.activeIndex = newIdx;
        }
        state.lastUpdatedAt = now;
        dirty = true;
      }
      break;
    }

    case 'import_hosts': {
      const mode = payload.mode === 'append' ? 'append' : 'replace';
      const incoming = Array.isArray(payload.hosts) ? payload.hosts : [];
      const created = incoming
        .map((item) => {
          if (typeof item === 'string') {
            const clean = sanitizeName(item);
            return clean ? createHost(clean, null) : null;
          }
          if (!item || typeof item !== 'object') return null;
          const clean = sanitizeName(item.name);
          if (!clean) return null;
          return createHost(clean, item.durationMinutes);
        })
        .filter(Boolean);

      if (created.length === 0) {
        throw new Error('No valid host names found to import.');
      }

      if (mode === 'replace') {
        state.hosts = created;
        state.activeIndex = 0;
        const durMs = getEffectiveDurationMs(state, state.hosts[0]);
        state.remainingMs = durMs;
        state.remainingSeconds = Math.ceil(durMs / 1000);
        state.running = false;
        state.targetEndAt = null;
      } else {
        const wasEmpty = state.hosts.length === 0;
        state.hosts.push(...created);
        if (wasEmpty) {
          state.activeIndex = 0;
          const durMs = getEffectiveDurationMs(state, state.hosts[0]);
          state.remainingMs = durMs;
          state.remainingSeconds = Math.ceil(durMs / 1000);
          state.running = false;
          state.targetEndAt = null;
        }
      }
      appendLog(state, {
        timestamp: now,
        type: 'import',
        note: `Imported ${created.length} host(s) (${mode})`,
      });
      state.lastUpdatedAt = now;
      dirty = true;
      break;
    }

    case 'clear_hosts': {
      state.hosts = [];
      state.activeIndex = 0;
      state.running = false;
      state.targetEndAt = null;
      state.remainingMs = 0;
      state.remainingSeconds = 0;
      state.lastUpdatedAt = now;
      appendLog(state, {
        timestamp: now,
        type: 'clear',
        note: 'Cleared host queue',
      });
      dirty = true;
      break;
    }

    case 'reset_defaults': {
      const defaults = createDefaultState(now);
      state.hosts = defaults.hosts;
      state.defaultDurationMinutes = defaults.defaultDurationMinutes;
      state.activeIndex = 0;
      state.remainingMs = defaults.remainingMs;
      state.remainingSeconds = defaults.remainingSeconds;
      state.running = false;
      state.targetEndAt = null;
      state.settings = defaults.settings;
      state.lastUpdatedAt = now;
      appendLog(state, {
        timestamp: now,
        type: 'reset',
        note: 'Restored default hosts & settings',
      });
      dirty = true;
      break;
    }

    case 'update_settings': {
      if (typeof payload.alwaysOnTop === 'boolean') {
        state.settings.alwaysOnTop = payload.alwaysOnTop;
      }
      if (typeof payload.audioEnabled === 'boolean') {
        state.settings.audioEnabled = payload.audioEnabled;
      }
      if (typeof payload.toastEnabled === 'boolean') {
        state.settings.toastEnabled = payload.toastEnabled;
      }
      if (payload.flashDurationSec !== undefined) {
        const val = Number(payload.flashDurationSec);
        if (Number.isFinite(val)) {
          state.settings.flashDurationSec = Math.max(1, Math.min(15, Math.round(val)));
        }
      }
      state.lastUpdatedAt = now;
      dirty = true;
      break;
    }

    case 'clear_log': {
      state.rotationLog = [];
      state.lastUpdatedAt = now;
      dirty = true;
      break;
    }

    default:
      throw new Error(`Unknown command: ${cmd}`);
  }

  return { state, transitions, dirty };
}

function resolveDataDir(argv = process.argv.slice(2)) {
  const flagIdx = argv.indexOf('--data-dir');
  if (flagIdx !== -1 && argv[flagIdx + 1]) {
    return path.resolve(argv[flagIdx + 1]);
  }
  if (process.env.VMG_DATA_DIR) {
    return path.resolve(process.env.VMG_DATA_DIR);
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'VMG-TS-Rotation-Timer');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'VMG-TS-Rotation-Timer');
  }
  const xdg = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(xdg, 'vmg-ts-rotation-timer');
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function loadState(dataFile, now = Date.now()) {
  if (!fs.existsSync(dataFile)) {
    const fresh = createDefaultState(now);
    saveStateAtomic(dataFile, fresh);
    return { state: fresh, recovered: false };
  }

  try {
    const rawText = fs.readFileSync(dataFile, 'utf8');
    const parsed = JSON.parse(rawText);
    const sanitized = sanitizeState(parsed, now);
    return { state: sanitized, recovered: false };
  } catch (err) {
    // Preserve corrupt file for inspection and recover cleanly.
    const backupFile = `${dataFile}.corrupt-${now}.json`;
    try {
      fs.copyFileSync(dataFile, backupFile);
    } catch (_) {
      // ignore backup failure
    }
    const fresh = createDefaultState(now);
    appendLog(fresh, {
      timestamp: now,
      type: 'recovery',
      note: 'Recovered from unreadable state file',
    });
    saveStateAtomic(dataFile, fresh);
    return { state: fresh, recovered: true, error: err.message };
  }
}

function saveStateAtomic(dataFile, state) {
  const dir = path.dirname(dataFile);
  ensureDir(dir);
  const tmpFile = `${dataFile}.${process.pid}.${Date.now()}.tmp`;
  const payload = JSON.stringify(state, null, 2);

  const fd = fs.openSync(tmpFile, 'w');
  try {
    fs.writeFileSync(fd, payload, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }

  let lastErr = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      fs.renameSync(tmpFile, dataFile);
      return;
    } catch (err) {
      lastErr = err;
      // On Windows, antivirus/indexers can briefly lock the target file.
      if (attempt < 3 && (err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'EBUSY')) {
        const waitUntil = Date.now() + 25 * (attempt + 1);
        while (Date.now() < waitUntil) {
          // short spin retry
        }
        continue;
      }
      break;
    }
  }

  try {
    fs.unlinkSync(tmpFile);
  } catch (_) {
    // ignore cleanup error
  }
  throw lastErr;
}

function startStdioServer(argv = process.argv.slice(2)) {
  const dataDir = resolveDataDir(argv);
  ensureDir(dataDir);
  const dataFile = path.join(dataDir, 'state.json');

  const loaded = loadState(dataFile, Date.now());
  let state = loaded.state;

  // Reconcile immediately in case the timer was running when the app closed.
  const startupRec = reconcile(state, Date.now());
  if (startupRec.changed) {
    saveStateAtomic(dataFile, state);
  }

  function respond(obj) {
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  }

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
    terminal: false,
  });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch (err) {
      respond({ id: null, ok: false, error: `Invalid JSON request: ${err.message}` });
      return;
    }

    const id = msg && msg.id !== undefined ? msg.id : null;
    const cmd = msg && typeof msg.cmd === 'string' ? msg.cmd : '';
    const payload = msg && msg.payload && typeof msg.payload === 'object' ? msg.payload : {};

    try {
      if (cmd === 'ping') {
        respond({
          id,
          ok: true,
          data: { status: 'ok', version: APP_VERSION, dataFile, serverNow: Date.now() },
        });
        return;
      }

      const now = Date.now();
      const result = applyCommand(state, cmd, payload, now);
      if (result.dirty) {
        saveStateAtomic(dataFile, state);
      }

      respond({
        id,
        ok: true,
        data: {
          state,
          transitions: result.transitions,
          dataFile,
          serverNow: now,
        },
      });
    } catch (err) {
      respond({
        id,
        ok: false,
        error: err && err.message ? err.message : String(err),
      });
    }
  });

  // Periodic checkpoint while running so remainingSeconds stays fresh even if killed abruptly.
  const checkpointTimer = setInterval(() => {
    try {
      if (!state.running) return;
      const now = Date.now();
      const rec = reconcile(state, now);
      if (rec.changed || now - state.lastUpdatedAt >= 5000) {
        saveStateAtomic(dataFile, state);
      }
    } catch (err) {
      process.stderr.write(`[vmg-sidecar] checkpoint error: ${err.message}\n`);
    }
  }, 5000);
  checkpointTimer.unref();

  let shuttingDown = false;
  const handleShutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(checkpointTimer);
    try {
      reconcile(state, Date.now());
      saveStateAtomic(dataFile, state);
    } catch (_) {
      // ignore exit save error
    }
    // Wait for buffered stdout responses to flush on Windows pipes before exiting.
    process.stdout.write('', () => process.exit(0));
    setTimeout(() => process.exit(0), 250).unref();
  };

  process.on('SIGINT', handleShutdown);
  process.on('SIGTERM', handleShutdown);
  rl.on('close', handleShutdown);
}

if (require.main === module) {
  startStdioServer();
}

module.exports = {
  APP_VERSION,
  DEFAULT_HOST_NAMES,
  createDefaultState,
  sanitizeState,
  getEffectiveDurationMs,
  reconcile,
  applyCommand,
  resolveDataDir,
  loadState,
  saveStateAtomic,
};
