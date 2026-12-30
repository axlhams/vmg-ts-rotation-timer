// Loud zero-dependency Web Audio API alarm engine with dynamics compressor
// so rotation alerts cut clearly through studio/room background noise.

let sharedCtx = null;

function getAudioContext() {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedCtx || sharedCtx.state === 'closed') {
    sharedCtx = new AudioCtx();
  }
  if (sharedCtx.state === 'suspended') {
    sharedCtx.resume().catch(() => {});
  }
  return sharedCtx;
}

function createLoudMasterChain(ctx, volume = 1.0) {
  const safeVol = Math.max(0.05, Math.min(1.0, Number(volume) || 1.0));
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.setValueAtTime(-16, ctx.currentTime);
  comp.knee.setValueAtTime(10, ctx.currentTime);
  comp.ratio.setValueAtTime(10, ctx.currentTime);
  comp.attack.setValueAtTime(0.002, ctx.currentTime);
  comp.release.setValueAtTime(0.14, ctx.currentTime);

  const makeup = ctx.createGain();
  // Punchy gain normalized safely through the compressor + hard limiter feel.
  makeup.gain.setValueAtTime(safeVol * 1.15, ctx.currentTime);

  comp.connect(makeup);
  makeup.connect(ctx.destination);
  return comp;
}

function scheduleTone(ctx, dest, { type = 'square', freq, endFreq = null, start, duration, peak = 0.85 }) {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);
  if (endFreq && endFreq !== freq) {
    osc.frequency.exponentialRampToValueAtTime(endFreq, start + duration);
  }

  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.01, peak), start + 0.012);
  gain.gain.setValueAtTime(Math.max(0.01, peak * 0.9), start + Math.max(0.02, duration - 0.04));
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

  osc.connect(gain);
  gain.connect(dest);
  osc.start(start);
  osc.stop(start + duration + 0.02);
}

function playAlarmBurst(ctx, dest, t0) {
  // Alternating dual-harmonic broadcast alarm (loud & unmistakable).
  const seq = [
    { off: 0.0, f: 1046.5, d: 0.16 },
    { off: 0.19, f: 1396.9, d: 0.16 },
    { off: 0.38, f: 1046.5, d: 0.16 },
    { off: 0.57, f: 1568.0, d: 0.24 },
  ];
  seq.forEach((n) => {
    scheduleTone(ctx, dest, { type: 'square', freq: n.f, start: t0 + n.off, duration: n.d, peak: 0.68 });
    scheduleTone(ctx, dest, { type: 'sawtooth', freq: n.f / 2, start: t0 + n.off, duration: n.d, peak: 0.45 });
  });
  return 0.98;
}

function playBellBurst(ctx, dest, t0) {
  // Resonant bright desk bell with upper partials.
  [
    { f: 880, p: 0.85, d: 0.95 },
    { f: 1760, p: 0.42, d: 0.72 },
    { f: 2637, p: 0.28, d: 0.5 },
  ].forEach((h) => {
    scheduleTone(ctx, dest, { type: 'triangle', freq: h.f, start: t0, duration: h.d, peak: h.p });
  });
  return 1.05;
}

function playBeepBurst(ctx, dest, t0) {
  // Crisp triple broadcast cue beep.
  [0.0, 0.2, 0.4].forEach((off) => {
    scheduleTone(ctx, dest, { type: 'square', freq: 1244.5, start: t0 + off, duration: 0.13, peak: 0.72 });
  });
  return 0.72;
}

function playChimeBurst(ctx, dest, t0) {
  // Full clear rising triad chime (still audible through room noise).
  const notes = [587.33, 880.0, 1174.66];
  notes.forEach((f, idx) => {
    scheduleTone(ctx, dest, { type: 'triangle', freq: f, start: t0 + idx * 0.13, duration: 0.5, peak: 0.75 });
  });
  return 0.95;
}

export function playRotationSound({ preset = 'alarm', volume = 1.0, repeat = 2 } = {}) {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const dest = createLoudMasterChain(ctx, volume);
    const reps = Math.max(1, Math.min(3, Math.round(Number(repeat) || 1)));
    let cursor = ctx.currentTime + 0.02;

    for (let i = 0; i < reps; i += 1) {
      let len;
      switch (preset) {
        case 'bell':
          len = playBellBurst(ctx, dest, cursor);
          break;
        case 'beep':
          len = playBeepBurst(ctx, dest, cursor);
          break;
        case 'chime':
          len = playChimeBurst(ctx, dest, cursor);
          break;
        case 'alarm':
        default:
          len = playAlarmBurst(ctx, dest, cursor);
          break;
      }
      cursor += len + 0.14;
    }
  } catch (_) {
    // Ignore Web Audio errors on locked/headless devices.
  }
}

export function playPreWarningCue(volume = 1.0) {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const dest = createLoudMasterChain(ctx, Math.max(0.25, Number(volume) * 0.7));
    const t0 = ctx.currentTime + 0.01;
    scheduleTone(ctx, dest, { type: 'triangle', freq: 784, start: t0, duration: 0.14, peak: 0.6 });
    scheduleTone(ctx, dest, { type: 'triangle', freq: 987.77, start: t0 + 0.16, duration: 0.16, peak: 0.65 });
  } catch (_) {}
}
