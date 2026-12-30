// Pure helpers shared by the UI (formatting, import/export parsing, and wall-clock preview).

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

export function formatMinutesLabel(minutes) {
  const num = Number(minutes);
  if (!Number.isFinite(num) || num <= 0) return '';
  return Number.isInteger(num) ? `${num}m` : `${Math.round(num * 100) / 100}m`;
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
 * Parses imported host text in either:
 * - JSON array of strings (`["Rhea", "Zoe"]`)
 * - JSON array of objects (`[{ "name": "Rhea", "durationMinutes": 20 }]`)
 * - JSON object with `.hosts` array (`{ "hosts": [...] }`)
 * - Plain text one host per line (supports optional `Name, 15` or `Name | 15`)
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
              return name ? { name, durationMinutes: null } : null;
            }
            if (item && typeof item === 'object' && typeof item.name === 'string') {
              const name = item.name.trim();
              if (!name) return null;
              const d = Number(item.durationMinutes);
              return {
                name,
                durationMinutes: Number.isFinite(d) && d > 0 ? d : null,
              };
            }
            return null;
          })
          .filter(Boolean);
      }
    } catch (_) {
      // Fall through to line-by-line parser if JSON parse fails.
    }
  }

  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      // Optional inline duration syntax: "Rhea | 20" or "Rhea, 20"
      const parts = line.split(/[|,]/);
      const name = (parts[0] || '').trim();
      if (!name) return null;
      let durationMinutes = null;
      if (parts.length > 1) {
        const parsedNum = Number(String(parts[1]).replace(/m(in)?$/i, '').trim());
        if (Number.isFinite(parsedNum) && parsedNum > 0) {
          durationMinutes = parsedNum;
        }
      }
      return { name, durationMinutes };
    })
    .filter(Boolean);
}

export function exportHostsAsJson(state) {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      defaultDurationMinutes: state.defaultDurationMinutes,
      hosts: state.hosts.map((h) => ({
        name: h.name,
        durationMinutes: h.durationMinutes,
      })),
    },
    null,
    2
  );
}

export function exportHostsAsTxt(state) {
  return state.hosts
    .map((h) => (h.durationMinutes != null ? `${h.name} | ${h.durationMinutes}` : h.name))
    .join('\n');
}

export function buildWindowTitle(state, remainingMs) {
  if (!state || !Array.isArray(state.hosts) || state.hosts.length === 0) {
    return 'VMG TS Rotation Timer';
  }
  const active = state.hosts[state.activeIndex] || state.hosts[0];
  const next = state.hosts[(state.activeIndex + 1) % state.hosts.length];
  const clock = formatCountdown(Math.ceil(remainingMs / 1000));
  const prefix = state.running ? `[${clock}]` : `[PAUSED ${clock}]`;
  return `${prefix} NOW: ${active.name} → NEXT: ${next.name} | VMG TS`;
}

export function logBadgeLabel(type) {
  switch (type) {
    case 'auto':
      return 'AUTO';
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
