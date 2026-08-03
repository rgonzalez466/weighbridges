'use strict';

const STATES = {
  NO_DATA: 'NO_DATA',
  IDLE: 'IDLE',
  CAPTURING: 'CAPTURING',
  CAPTURED: 'CAPTURED',
  ERROR: 'ERROR',
};

const DEFAULTS = {
  holdMs: 5000,            // how long the value must hold to count as captured
  toleranceIncrements: 1,  // dither allowed while holding
  reArmIncrements: 3,      // movement needed to leave CAPTURED
  minCaptureIncrements: 5, // an empty scale reads 0 and must not "capture"
  staleMs: 1000,           // no frames for this long -> NO_DATA
};

/**
 * Drives the capture lifecycle from a stream of decoded readings.
 *
 * All comparisons run on integer scale counts, never on the decimal weight —
 * 24.51 - 24.50 is not exactly 0.01 in binary floating point, so a decimal
 * comparison against a one-increment tolerance would reject its own dither.
 *
 * A reading only holds the timer open if it is within tolerance of the
 * candidate AND the scale reports stable (Status Word B bit 3 clear).
 * Timing is wall-clock, not frame count — the terminal's output rate varies.
 */
class CaptureMachine {
  constructor(options = {}) {
    this.cfg = { ...DEFAULTS, ...options };
    this.state = STATES.NO_DATA;
    this.reading = null;    // most recent valid reading (live display)
    this.captured = null;   // latched value, in counts
    this.candidate = null;  // value the hold timer is running against, in counts
    this.since = 0;
    this.lastFrameAt = 0;
    this.errorReason = null;
    this.captureCount = 0;
  }

  /** Convert scale counts back to a display weight. */
  toWeight(counts) {
    const r = this.reading;
    if (counts === null || !r) return null;
    return Number((counts * r.multiplier).toFixed(r.decimals));
  }

  /** Call on every decoded frame. Returns the current snapshot. */
  update(reading, now = Date.now()) {
    if (!reading || !reading.valid) return this.snapshot(now);

    this.lastFrameAt = now;
    this.reading = reading;

    const inc = reading.incrementCounts || 1;
    const tolerance = this.cfg.toleranceIncrements * inc;
    const reArm = this.cfg.reArmIncrements * inc;
    const minCapture = this.cfg.minCaptureIncrements * inc;
    const counts = reading.counts;

    if (reading.outOfRange || reading.zeroNotCaptured) {
      this.errorReason = reading.outOfRange ? 'Out of range' : 'Zero not captured';
      this.state = STATES.ERROR;
      this.candidate = null;
      return this.snapshot(now);
    }
    this.errorReason = null;

    // Empty scale sits at zero indefinitely — that is idle, not a capture.
    if (Math.abs(counts) < minCapture) {
      this.state = STATES.IDLE;
      this.candidate = null;
      this.captured = null;
      return this.snapshot(now);
    }

    if (this.state === STATES.CAPTURED) {
      if (Math.abs(counts - this.captured) > reArm) {
        this.state = STATES.CAPTURING;
        this.candidate = counts;
        this.since = now;
      }
      return this.snapshot(now);
    }

    const settled =
      this.candidate !== null &&
      Math.abs(counts - this.candidate) <= tolerance &&
      reading.stable;

    if (!settled) {
      this.state = STATES.CAPTURING;
      this.candidate = counts;
      this.since = now;
      return this.snapshot(now);
    }

    if (now - this.since >= this.cfg.holdMs) {
      this.state = STATES.CAPTURED;
      this.captured = this.candidate;
      this.captureCount += 1;
    } else {
      this.state = STATES.CAPTURING;
    }

    return this.snapshot(now);
  }

  /** Call on a timer so an unplugged cable shows up instead of a frozen number. */
  tick(now = Date.now()) {
    if (this.lastFrameAt && now - this.lastFrameAt > this.cfg.staleMs) {
      this.state = STATES.NO_DATA;
      this.candidate = null;
    }
    return this.snapshot(now);
  }

  markDisconnected() {
    this.state = STATES.NO_DATA;
    this.candidate = null;
    this.lastFrameAt = 0;
  }

  snapshot(now = Date.now()) {
    const r = this.reading;
    const elapsed = this.candidate !== null ? now - this.since : 0;
    return {
      state: this.state,
      weight: r ? r.weight : null,
      decimals: r ? r.decimals : 2,
      unit: r ? r.unit : '',
      increment: r ? r.increment : null,
      net: r ? r.net : false,
      stable: r ? r.stable : false,
      expandX10: r ? r.expandX10 : false,
      raw: r ? r.raw : null,
      weightField: r ? r.weightField : null,
      captured: this.toWeight(this.captured),
      candidate: this.toWeight(this.candidate),
      holdElapsedMs: this.state === STATES.CAPTURING ? Math.min(elapsed, this.cfg.holdMs) : 0,
      holdMs: this.cfg.holdMs,
      errorReason: this.errorReason,
      captureCount: this.captureCount,
      ts: now,
    };
  }
}

module.exports = { CaptureMachine, STATES, DEFAULTS };
