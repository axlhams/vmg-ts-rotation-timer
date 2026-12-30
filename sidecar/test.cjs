'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  createDefaultState,
  sanitizeState,
  applyCommand,
  reconcile,
  saveStateAtomic,
  loadState,
} = require('./index.cjs');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

test('default state starts with Rhea, Zoe, Luna, Freya at 25m with loud alarm & auto-restore', () => {
  const s = createDefaultState(1000);
  assert.deepStrictEqual(
    s.hosts.map((h) => h.name),
    ['Rhea', 'Zoe', 'Luna', 'Freya']
  );
  assert.strictEqual(s.defaultDurationMinutes, 25);
  assert.strictEqual(s.remainingSeconds, 25 * 60);
  assert.strictEqual(s.running, false);
  assert.strictEqual(s.loopEnabled, true);
  assert.strictEqual(s.settings.autoRestoreOnRotate, true);
  assert.strictEqual(s.settings.flashTaskbar, true);
  assert.strictEqual(s.settings.audioEnabled, true);
  assert.strictEqual(s.settings.audioPreset, 'alarm');
  assert.strictEqual(s.settings.audioVolume, 1.0);
  assert.strictEqual(s.settings.alwaysOnTop, true);
});

test('wall-clock delta handles single rollover, turn counter, and infinite loop wraparound', () => {
  const t0 = 1_000_000;
  const s = createDefaultState(t0);
  applyCommand(s, 'start', {}, t0);
  assert.strictEqual(s.running, true);
  assert.strictEqual(s.activeIndex, 0);

  const t1 = t0 + 25 * 60 * 1000 + 10_000;
  const r1 = reconcile(s, t1);
  assert.strictEqual(r1.transitions.length, 1);
  assert.strictEqual(r1.transitions[0].fromHost, 'Rhea');
  assert.strictEqual(r1.transitions[0].toHost, 'Zoe');
  assert.strictEqual(s.hosts[0].completedTurns, 1);
  assert.strictEqual(s.totalRotations, 1);
  assert.strictEqual(s.activeIndex, 1);
  assert.strictEqual(s.remainingSeconds, 25 * 60 - 10);

  // Advance 3 full turns (75m) => Zoe -> Luna -> Freya -> Rhea
  const t2 = t1 + 75 * 60 * 1000;
  const r2 = reconcile(s, t2);
  assert.strictEqual(s.hosts[s.activeIndex].name, 'Rhea');
  assert.strictEqual(s.remainingSeconds, 25 * 60 - 10);
  assert.strictEqual(s.totalRotations, 4);
  assert.ok(r2.transitions.length >= 1);
});

test('sleep catch-up handles multi-day downtime in O(N) and tracks turns', () => {
  const t0 = 1_000_000;
  const s = createDefaultState(t0);
  applyCommand(s, 'start', {}, t0);

  // Sleep for 10 days (144 full 100-min cycles) + 30 minutes.
  const t1 = t0 + (144 * 100 + 30) * 60 * 1000;
  const r = reconcile(s, t1);
  assert.strictEqual(s.hosts[s.activeIndex].name, 'Zoe');
  assert.strictEqual(s.remainingSeconds, 20 * 60);
  assert.strictEqual(s.hosts[0].completedTurns, 145);
  assert.strictEqual(s.hosts[1].completedTurns, 144);
  assert.ok(r.transitions.length >= 1);
  assert.ok(s.rotationLog.length <= 250);
});

test('per-host override duration, note, and -1m/+5m/pause/resume/prev/next work accurately', () => {
  const t0 = 5_000_000;
  const s = createDefaultState(t0);
  const rheaId = s.hosts[0].id;
  applyCommand(s, 'update_host', { id: rheaId, durationMinutes: 10, note: 'PK Slot' }, t0);
  assert.strictEqual(s.remainingSeconds, 10 * 60);
  assert.strictEqual(s.hosts[0].note, 'PK Slot');

  applyCommand(s, 'start', {}, t0);
  applyCommand(s, 'add_minutes', { minutes: 5 }, t0 + 60_000); // 9m + 5m = 14m
  assert.strictEqual(s.remainingSeconds, 14 * 60);
  applyCommand(s, 'add_minutes', { minutes: -1 }, t0 + 60_000); // 13m
  assert.strictEqual(s.remainingSeconds, 13 * 60);

  applyCommand(s, 'pause', {}, t0 + 120_000); // 12m left
  assert.strictEqual(s.running, false);
  assert.strictEqual(s.remainingSeconds, 12 * 60);

  // Wait 1 hour paused -> remaining time must NOT drift.
  reconcile(s, t0 + 3_720_000);
  assert.strictEqual(s.remainingSeconds, 12 * 60);

  // Prev wraps from index 0 (Rhea) to last (Freya, default 25m).
  applyCommand(s, 'prev', {}, t0 + 3_720_000);
  assert.strictEqual(s.hosts[s.activeIndex].name, 'Freya');
  assert.strictEqual(s.remainingSeconds, 25 * 60);

  // Next wraps from Freya back to Rhea (override 10m).
  applyCommand(s, 'next', {}, t0 + 3_720_000);
  assert.strictEqual(s.hosts[s.activeIndex].name, 'Rhea');
  assert.strictEqual(s.remainingSeconds, 10 * 60);
});

test('single-pass mode stops cleanly after last host finishes', () => {
  const t0 = 2_000_000;
  const s = createDefaultState(t0);
  applyCommand(s, 'set_loop_mode', { loopEnabled: false }, t0);
  applyCommand(s, 'jump_to', { index: 3 }, t0); // Freya
  applyCommand(s, 'start', {}, t0);
  const r = reconcile(s, t0 + 26 * 60 * 1000);
  assert.strictEqual(s.running, false);
  assert.strictEqual(s.remainingSeconds, 0);
  assert.strictEqual(r.transitions[0].completed, true);
  assert.strictEqual(s.hosts[3].completedTurns, 1);
});

test('supports 150+ unlimited hosts, reorder preserves active host, and delete works safely', () => {
  const t0 = 10_000;
  const s = createDefaultState(t0);
  const many = Array.from({ length: 150 }, (_, i) => ({ name: `Host ${i + 1}` }));
  applyCommand(s, 'import_hosts', { hosts: many, mode: 'replace' }, t0);
  assert.strictEqual(s.hosts.length, 150);

  applyCommand(s, 'jump_to', { index: 120 }, t0);
  const activeId = s.hosts[s.activeIndex].id;
  assert.strictEqual(s.hosts[s.activeIndex].name, 'Host 121');

  applyCommand(s, 'reorder_host', { fromIndex: 120, toIndex: 0 }, t0);
  assert.strictEqual(s.hosts[s.activeIndex].id, activeId);
  assert.strictEqual(s.activeIndex, 0);

  applyCommand(s, 'delete_host', { id: activeId }, t0);
  assert.strictEqual(s.hosts.length, 149);
  assert.strictEqual(s.activeIndex, 0);
});

test('empty queue stays safe and does not crash', () => {
  const t0 = 10_000;
  const s = createDefaultState(t0);
  applyCommand(s, 'clear_hosts', {}, t0);
  assert.strictEqual(s.hosts.length, 0);
  assert.strictEqual(s.running, false);
  assert.strictEqual(s.remainingSeconds, 0);
  assert.throws(() => applyCommand(s, 'start', {}, t0));
  applyCommand(s, 'add_host', { name: 'Solo' }, t0);
  assert.strictEqual(s.hosts.length, 1);
  assert.strictEqual(s.remainingSeconds, 25 * 60);
});

test('backward-compatible v1.0 JSON migrates safely and corrupt JSON recovers', () => {
  const v1 = {
    version: 1,
    hosts: [{ id: 'h1', name: 'Rhea', durationMinutes: 20 }],
    defaultDurationMinutes: 25,
    activeIndex: 0,
    remainingSeconds: 1200,
    running: false,
    settings: { alwaysOnTop: true, audioEnabled: false },
  };
  const migrated = sanitizeState(v1, 9000);
  assert.strictEqual(migrated.version, 2);
  assert.strictEqual(migrated.settings.audioEnabled, false); // preserves saved user preference
  assert.strictEqual(migrated.settings.autoRestoreOnRotate, true);
  assert.strictEqual(migrated.settings.audioPreset, 'alarm');
  assert.strictEqual(migrated.hosts[0].note, '');
  assert.strictEqual(migrated.hosts[0].completedTurns, 0);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vmg-timer-test-'));
  const file = path.join(tmpDir, 'state.json');
  try {
    const t0 = Date.now();
    const s = createDefaultState(t0);
    applyCommand(s, 'add_host', { name: 'Mika', durationMinutes: 15, note: 'Malam' }, t0);
    saveStateAtomic(file, s);

    const loaded = loadState(file, t0 + 1000);
    assert.strictEqual(loaded.recovered, false);
    assert.strictEqual(loaded.state.hosts.length, 5);
    assert.strictEqual(loaded.state.hosts[4].name, 'Mika');
    assert.strictEqual(loaded.state.hosts[4].note, 'Malam');

    fs.writeFileSync(file, '{broken-json', 'utf8');
    const recovered = loadState(file, t0 + 2000);
    assert.strictEqual(recovered.recovered, true);
    assert.deepStrictEqual(
      recovered.state.hosts.map((h) => h.name),
      ['Rhea', 'Zoe', 'Luna', 'Freya']
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

console.log(`\nAll ${passed} test(s) passed.`);
