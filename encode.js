'use strict';

const { STX, CR, FRAME_LEN } = require('./constants');

const BUILD_BITS = { 1: 0x08, 2: 0x10, 5: 0x18 };

/**
 * Build a 17-byte MT Standard Continuous frame (checksum disabled).
 * Mirrors what the IND570 puts on the wire — used by the simulator and tests.
 */
function encodeFrame({
  weight = 0,
  decimals = 2,
  buildCode = 1,
  kg = true,
  net = true,
  motion = false,
  outOfRange = false,
  zeroNotCaptured = false,
  tare = null,
} = {}) {
  const dpCode = decimals + 2;
  if (dpCode < 0 || dpCode > 7) throw new RangeError(`decimals ${decimals} out of range`);

  const swa = 0x20 | (BUILD_BITS[buildCode] || 0x08) | dpCode;
  const swb =
    0x20 |
    (net ? 0x01 : 0) |
    (weight < 0 ? 0x02 : 0) |
    (outOfRange ? 0x04 : 0) |
    (motion ? 0x08 : 0) |
    (kg ? 0x10 : 0) |
    (zeroNotCaptured ? 0x40 : 0);
  const swc = 0x20;

  const digits = (val) =>
    String(Math.round(Math.abs(val) * Math.pow(10, decimals))).padStart(6, ' ').slice(-6);

  const buf = Buffer.alloc(FRAME_LEN, 0x20);
  buf[0] = STX;
  buf[1] = swa;
  buf[2] = swb;
  buf[3] = swc;
  buf.write(digits(weight), 4, 6, 'ascii');
  buf.write(tare === null ? '      ' : digits(tare), 10, 6, 'ascii');
  buf[16] = CR;
  return buf;
}

module.exports = { encodeFrame };
