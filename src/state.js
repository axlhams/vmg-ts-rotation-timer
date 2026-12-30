// Pure helpers shared by the UI (formatting, ETA schedules, import/export parsing, and wall-clock math).

export const DEFAULT_HOST_NAMES = ['Rhea', 'Zoe', 'Luna', 'Freya'];

export function formatCountdown(totalSeconds) {
  const safe = Math.max(0, Math.ceil(Number(totalSeconds) || 0));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n) => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

export function formatClockTime(timestamp) {
  const d = new Date(Number(timestamp) || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatShortClock(timestamp) {
  const d = new Date(Number(timestamp) || Date.now());
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatMinutesLabel(minutes) {
  const num = Number(minutes);
  if (!Number.isFinite(num) || num <= 0) return '';
  return Number.isInteger(num) ? `${num}m` : `${Math.round(num * 100) / 100}m`;
}

export function formatDurationSummary(totalMs) {
  const mins = Math.max(0, Math.round(totalMs / 60000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m > 0) return `${h}j ${m}m`;
  if (h > 0) return `${h}j`;
  return `${m}m`;
}

export function getEffectiveDurationMs(state, host) {
  const mins =
    host && host.durationMinutes != null && Number(host.durationMinutes) > 0
      ? Number(host.durationMinutes)
      : Number(state.defaultDurationMinutes) || 25;
  return Math.max(1000, Math.round(mins * 60 * 1000));
}

export function computeLiveRemainingMs(state, now = Date.now(), clockOffsetMs = 0) {
  if (!state || !Array.isArray(state.hosts) || state.hosts.length === 0) return 0;
  if (!state.running || !Number.isFinite(Number(state.targetEndAt))) {
    return Math.max(0, Number(state.remainingMs) || 0);
  }
  const serverNow = now + clockOffsetMs;
  return Math.max(0, Number(state.targetEndAt) - serverNow);
}

/**
 * Computes estimated start/end wall-clock timestamps for every host in queue order
 * starting from the currently active host.
 */
export function computeScheduleEtas(state, remainingMs, now = Date.now()) {
  const map = new Map();
  if (!state || !Array.isArray(state.hosts) || state.hosts.length === 0) {
    return { map, totalCycleMs: 0 };
  }

  const count = state.hosts.length;
  let totalCycleMs = 0;
  for (let i = 0; i < count; i += 1) {
    totalCycleMs += getEffectiveDurationMs(state, state.hosts[i]);
  }

  let cursor = now;
  for (let offset = 0; offset < count; offset += 1) {
    const idx = (state.activeIndex + offset) % count;
    const host = state.hosts[idx];
    const dur = offset === 0 ? Math.max(0, remainingMs) : getEffectiveDurationMs(state, host);
    const startAt = cursor;
    const endAt = cursor + dur;
    map.set(host.id, { startAt, endAt, offset });
    cursor = endAt;
  }
  return { map, totalCycleMs };
}

/**
 * Parses imported host text in either:
 * - JSON array of strings or objects (`{ name, durationMinutes?, note? }`)
 * - JSON object with `.hosts` array
 * - Plain text one host per line (`Name`, `Name | 15`, or `Name | 15 | Shift malam`)
 */
export function parseHostImportText(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return [];

  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && Array.isArray(parsed.hosts)
          ? parsed.hosts
          : null;
      if (list) {
        return list
          .map((item) => {
            if (typeof item === 'string') {
              const name = item.trim();
              return name ? { name, durationMinutes: null, note: '' } : null;
            }
            if (item && typeof item === 'object' && typeof item.name === 'string') {
              const name = item.name.trim();
              if (!name) return null;
              const d = Number(item.durationMinutes);
              return {
                name,
                durationMinutes: Number.isFinite(d) && d > 0 ? d : null,
                note: typeof item.note === 'string' ? item.note.trim().slice(0, 80) : '',
              };
            }
            return null;
          })
          .filter(Boolean);
      }
    } catch (_) {
      // Fall through to line parser.
    }
  }

  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const parts = line.split(/[|,]/);
      const name = (parts[0] || '').trim();
      if (!name) return null;
      let durationMinutes = null;
      let note = '';
      if (parts.length > 1) {
        const rawDur = String(parts[1]).replace(/m(in)?$/i, '').trim();
        const parsedNum = Number(rawDur);
        if (rawDur !== '' && Number.isFinite(parsedNum) && parsedNum > 0) {
          durationMinutes = parsedNum;
        } else if (parts.length === 2) {
          note = rawDur.slice(0, 80);
        }
      }
      if (parts.length > 2) {
        note = parts.slice(2).join(' ').trim().slice(0, 80);
      }
      return { name, durationMinutes, note };
    })
    .filter(Boolean);
}

export function exportHostsAsJson(state) {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      defaultDurationMinutes: state.defaultDurationMinutes,
      loopEnabled: state.loopEnabled !== false,
      totalRotations: state.totalRotations || 0,
      hosts: state.hosts.map((h) => ({
        name: h.name,
        durationMinutes: h.durationMinutes,
        note: h.note || '',
        completedTurns: h.completedTurns || 0,
      })),
    },
    null,
    2
  );
}

export function exportHostsAsTxt(state) {
  return state.hosts
    .map((h) => {
      const parts = [h.name];
      if (h.durationMinutes != null) parts.push(String(h.durationMinutes));
      if (h.note) {
        if (parts.length === 1) parts.push('');
        parts.push(h.note);
      }
      return parts.join(' | ');
    })
    .join('\n');
}

export function buildWindowTitle(state, remainingMs) {
  if (!state || !Array.isArray(state.hosts) || state.hosts.length === 0) {
    return 'VMG TS Rotation Timer';
  }
  const active = state.hosts[state.activeIndex] || state.hosts[0];
  const isLastSinglePass = state.loopEnabled === false && state.activeIndex === state.hosts.length - 1;
  const next = isLastSinglePass ? null : state.hosts[(state.activeIndex + 1) % state.hosts.length];
  const clock = formatCountdown(Math.ceil(remainingMs / 1000));
  const prefix = state.running ? `[${clock}]` : `[PAUSED ${clock}]`;
  const nextText = next ? ` → ${next.name}` : ' (END)';
  return `${prefix} ${active.name}${nextText} | VMG TS`;
}

export function logBadgeLabel(type) {
  switch (type) {
    case 'auto':
      return 'AUTO';
    case 'complete':
      return 'DONE';
    case 'skip':
      return 'SKIP';
    case 'prev':
      return 'PREV';
    case 'jump':
      return 'JUMP';
    case 'adjust':
      return 'TIME';
    case 'reset':
      return 'RESET';
    case 'import':
      return 'IMP';
    case 'clear':
      return 'CLR';
    case 'recovery':
      return 'REC';
    default:
      return 'INFO';
  }
}

export function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
