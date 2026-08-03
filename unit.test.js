'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { Framer } = require('./framer');
const { decodeFrame } = require('./decode');
const { encodeFrame } = require('./encode');
const { CaptureMachine, STATES } = require('./capture');

function collect(chunks) {
  const framer = new Framer();
  const out = [];
  framer.on('data', (f) => out.push(f));
  for (const c of chunks) framer.write(c);
  return { out, stats: framer.stats };
}

test('decodes a positive net weight with two decimals', () => {
  const r = decodeFrame(encodeFrame({ weight: 12.34, decimals: 2, kg: true, net: true }));
  assert.equal(r.valid, true);
  assert.equal(r.weight, 12.34);
  assert.equal(r.unit, 'kg');
  assert.equal(r.net, true);
  assert.equal(r.stable, true);
  assert.equal(r.increment, 0.01);
  assert.equal(r.format, 'XXXX.XX');
});

test('sign comes from status word B, not the digit field', () => {
  const r = decodeFrame(encodeFrame({ weight: -8.5, decimals: 2 }));
  assert.equal(r.weight, -8.5);
  assert.equal(r.negative, true);
  assert.match(r.weightField, /^\s*850$/);
});

// Captured off an IND570 with 90 kg on the platform. dp code 1 (XXXXX0), so
// the always-zero last digit arrives in the field and must not be multiplied
// back in — the earlier 10^(2-code) rule read this frame as 900 kg.
// encodeFrame cannot produce codes 0 or 1, so this has to be a raw buffer.
test('trailing-zero format is already scaled in the digit field', () => {
  const r = decodeFrame(Buffer.from('022930202020202039302020202030300d', 'hex'));
  assert.equal(r.valid, true);
  assert.equal(r.weight, 90);
  assert.equal(r.format, 'XXXXX0');
  assert.equal(r.decimals, 0);
  assert.equal(r.unit, 'kg');
  assert.equal(r.stable, true);
  assert.equal(r.expandX10, false);
  // The display can only move in tens, so that is the increment.
  assert.equal(r.increment, 10);
  assert.equal(r.incrementCounts, 10);
});

test('respects the decimal point code', () => {
  assert.equal(decodeFrame(encodeFrame({ weight: 1234, decimals: 0 })).weight, 1234);
  assert.equal(decodeFrame(encodeFrame({ weight: 1.2345, decimals: 4 })).weight, 1.2345);
});

test('flags motion and out of range', () => {
  const m = decodeFrame(encodeFrame({ weight: 5, motion: true }));
  assert.equal(m.stable, false);
  const o = decodeFrame(encodeFrame({ weight: 5, outOfRange: true }));
  assert.equal(o.outOfRange, true);
});

test('rejects a frame with a corrupt status byte', () => {
  const f = encodeFrame({ weight: 5 });
  f[2] = 0x7f;
  assert.equal(decodeFrame(f).valid, false);
});

test('framer reassembles a frame split across chunks', () => {
  const f = encodeFrame({ weight: 12.34 });
  const { out } = collect([f.subarray(0, 5), f.subarray(5, 11), f.subarray(11)]);
  assert.equal(out.length, 1);
  assert.equal(decodeFrame(out[0]).weight, 12.34);
});

test('framer splits several frames fused in one chunk', () => {
  const a = encodeFrame({ weight: 1.0 });
  const b = encodeFrame({ weight: 2.0 });
  const { out } = collect([Buffer.concat([a, b])]);
  assert.equal(out.length, 2);
  assert.equal(decodeFrame(out[1]).weight, 2.0);
});

test('framer resyncs after leading junk', () => {
  const f = encodeFrame({ weight: 7.5 });
  const { out, stats } = collect([Buffer.concat([Buffer.from([0xff, 0xaa, 0x13]), f])]);
  assert.equal(out.length, 1);
  assert.ok(stats.resyncs >= 1);
  assert.equal(decodeFrame(out[0]).weight, 7.5);
});

test('framer recovers when a byte is dropped mid-stream', () => {
  const a = encodeFrame({ weight: 1.0 });
  const b = encodeFrame({ weight: 2.0 });
  const truncated = Buffer.concat([a.subarray(0, 16), b]); // a loses its CR
  const { out } = collect([truncated]);
  assert.equal(out.length, 1);
  assert.equal(decodeFrame(out[0]).weight, 2.0);
});

test('empty scale stays idle and never captures zero', () => {
  const m = new CaptureMachine();
  let t = 0;
  for (let i = 0; i < 200; i += 1) {
    m.update(decodeFrame(encodeFrame({ weight: 0 })), (t += 50));
  }
  assert.equal(m.state, STATES.IDLE);
  assert.equal(m.snapshot().captured, null);
});

test('captures after the value holds for five seconds', () => {
  const m = new CaptureMachine({ holdMs: 5000 });
  let t = 0;

  for (let i = 0; i < 20; i += 1) {
    m.update(decodeFrame(encodeFrame({ weight: 5 + i, motion: true })), (t += 50));
  }
  assert.equal(m.state, STATES.CAPTURING);

  for (let i = 0; i < 80; i += 1) {
    m.update(decodeFrame(encodeFrame({ weight: 24.5 })), (t += 50));
  }
  assert.equal(m.state, STATES.CAPTURING, 'still short of five seconds');

  for (let i = 0; i < 40; i += 1) {
    m.update(decodeFrame(encodeFrame({ weight: 24.5 })), (t += 50));
  }
  assert.equal(m.state, STATES.CAPTURED);
  assert.equal(m.snapshot().captured, 24.5);
});

test('one increment of dither does not restart the hold timer', () => {
  const m = new CaptureMachine({ holdMs: 5000 });
  let t = 0;
  for (let i = 0; i < 140; i += 1) {
    const w = i % 3 === 0 ? 24.51 : 24.5;
    m.update(decodeFrame(encodeFrame({ weight: w })), (t += 50));
  }
  assert.equal(m.state, STATES.CAPTURED);
});

test('motion restarts the hold timer even when the value matches', () => {
  const m = new CaptureMachine({ holdMs: 5000 });
  let t = 0;
  for (let i = 0; i < 200; i += 1) {
    m.update(decodeFrame(encodeFrame({ weight: 24.5, motion: true })), (t += 50));
  }
  assert.equal(m.state, STATES.CAPTURING);
});

test('re-arms when the load changes after a capture', () => {
  const m = new CaptureMachine({ holdMs: 1000 });
  let t = 0;
  for (let i = 0; i < 40; i += 1) m.update(decodeFrame(encodeFrame({ weight: 10 })), (t += 50));
  assert.equal(m.state, STATES.CAPTURED);

  m.update(decodeFrame(encodeFrame({ weight: 18, motion: true })), (t += 50));
  assert.equal(m.state, STATES.CAPTURING);

  for (let i = 0; i < 40; i += 1) m.update(decodeFrame(encodeFrame({ weight: 18 })), (t += 50));
  assert.equal(m.snapshot().captured, 18);
  assert.equal(m.captureCount, 2);
});

test('goes to no data when frames stop arriving', () => {
  const m = new CaptureMachine({ staleMs: 1000 });
  m.update(decodeFrame(encodeFrame({ weight: 10 })), 1000);
  m.tick(1500);
  assert.notEqual(m.state, STATES.NO_DATA);
  m.tick(3000);
  assert.equal(m.state, STATES.NO_DATA);
});
