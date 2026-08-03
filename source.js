'use strict';

const { EventEmitter } = require('node:events');
const { Framer } = require('./framer');
const { encodeFrame } = require('./encode');

/**
 * Wraps the serial port and hands out complete frames.
 *
 * Emits: 'frame' (Buffer), 'status' ({ connected, message }), 'error' (Error)
 * USB-serial adapters disappear on sleep, unplug, and driver hiccups, so the
 * port is reopened with backoff rather than crashing the process.
 */
class SerialSource extends EventEmitter {
  constructor({ path = 'COM3', baudRate = 9600 } = {}) {
    super();
    this.path = path;
    this.baudRate = baudRate;
    this.port = null;
    this.framer = null;
    this.retryMs = 500;
    this.stopped = false;
  }

  start() {
    this.stopped = false;
    this._open();
  }

  _open() {
    if (this.stopped) return;

    let SerialPort;
    try {
      ({ SerialPort } = require('serialport'));
    } catch (err) {
      this.emit('status', { connected: false, message: 'serialport module not installed — run npm install' });
      return;
    }

    this.emit('status', { connected: false, message: `Opening ${this.path}...` });

    this.port = new SerialPort(
      {
        path: this.path,
        baudRate: this.baudRate,
        dataBits: 8,
        parity: 'none',
        stopBits: 1,
        autoOpen: false,
      },
    );

    this.framer = new Framer();
    this.framer.on('data', (frame) => this.emit('frame', frame));

    this.port.open((err) => {
      if (err) {
        this.emit('status', { connected: false, message: `${this.path}: ${err.message}` });
        return this._retry();
      }
      this.retryMs = 500;
      this.emit('status', { connected: true, message: `${this.path} open at ${this.baudRate} 8N1` });
      this.port.pipe(this.framer);
    });

    this.port.on('error', (err) => {
      this.emit('status', { connected: false, message: `${this.path}: ${err.message}` });
    });

    this.port.on('close', () => {
      if (this.stopped) return;
      this.emit('status', { connected: false, message: `${this.path} closed` });
      this._retry();
    });
  }

  _retry() {
    if (this.stopped) return;
    if (this.port) {
      this.port.removeAllListeners();
      this.port = null;
    }
    const wait = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, 10000);
    setTimeout(() => this._open(), wait);
  }

  get stats() {
    return this.framer ? this.framer.stats : { frames: 0, resyncs: 0, bytes: 0 };
  }

  stop() {
    this.stopped = true;
    if (this.port && this.port.isOpen) this.port.close(() => {});
  }
}

/**
 * Produces the same frame stream without a scale attached, so the UI and the
 * capture logic can be exercised before the cable is anywhere near the bench.
 * Cycles: empty -> load applied (with motion) -> settles -> removed.
 */
class SimulatorSource extends EventEmitter {
  constructor({ hz = 20 } = {}) {
    super();
    this.hz = hz;
    this.timer = null;
    this.t = 0;
    this.target = 0;
    this.value = 0;
    this.phase = 'empty';
    this.phaseUntil = 2000;
    this._stats = { frames: 0, resyncs: 0, bytes: 0 };
  }

  start() {
    this.emit('status', { connected: true, message: 'Simulator running (no hardware)' });
    const step = 1000 / this.hz;
    this.timer = setInterval(() => this._tick(step), step);
  }

  _tick(step) {
    this.t += step;

    if (this.t >= this.phaseUntil) {
      if (this.phase === 'empty') {
        this.phase = 'loading';
        this.target = Number((5 + Math.random() * 45).toFixed(2));
        this.phaseUntil = this.t + 2500;
      } else if (this.phase === 'loading') {
        this.phase = 'settled';
        this.phaseUntil = this.t + 9000;
      } else if (this.phase === 'settled') {
        this.phase = 'unloading';
        this.target = 0;
        this.phaseUntil = this.t + 1500;
      } else {
        this.phase = 'empty';
        this.phaseUntil = this.t + 2500;
      }
    }

    const moving = this.phase === 'loading' || this.phase === 'unloading';
    if (moving) {
      this.value += (this.target - this.value) * 0.12 + (Math.random() - 0.5) * 0.4;
    } else {
      // A settled scale still dithers by about one increment.
      this.value = this.target + (Math.random() < 0.25 ? 0.01 : 0);
    }

    const frame = encodeFrame({
      weight: Math.max(0, Number(this.value.toFixed(2))),
      decimals: 2,
      kg: true,
      net: true,
      motion: moving,
    });

    this._stats.frames += 1;
    this._stats.bytes += frame.length;
    this.emit('frame', frame);
  }

  get stats() {
    return this._stats;
  }

  stop() {
    clearInterval(this.timer);
  }
}

module.exports = { SerialSource, SimulatorSource };
