'use strict';

const {
  STX, CR, FRAME_LEN,
  OFF_SWA, OFF_SWB, OFF_SWC, OFF_WEIGHT, OFF_TARE, OFF_CR,
  isStatusByte,
} = require('./constants');

// Status Word A bits 0-2: where the implied decimal point sits.
//
// The digit field is the displayed weight with the decimal point taken out,
// nothing more, so the only scaling needed is to put that point back:
// multiplier = 10^-decimals. Code 4 (XXXX.XX) -> 0.01.
//
// Codes 0 and 1 have no decimal point at all — they mark a display whose last
// one or two digits are always zero, and those zeros arrive in the field like
// any other digit. They are NOT a hint to multiply by 10 or 100. Confirmed on
// an IND570: code 1, field "    90", 90 kg on the platform. What does change
// with those codes is the step the display can move in, which is why the
// increment carries the factor and the value does not.
const DP_FORMAT = ['XXXXX00', 'XXXXX0', 'XXXXXX', 'XXXXX.X', 'XXXX.XX', 'XXX.XXX', 'XX.XXXX', 'X.XXXXX'];
const DISPLAY_STEP = [100, 10, 1, 1, 1, 1, 1, 1];

// Status Word A bits 3-4: increment size.
const BUILD_CODE = { 0: 1, 1: 1, 2: 2, 3: 5 };

// Status Word C bits 0-2: unit. 000 defers to Status Word B bit 4 (lb/kg).
const UNITS = [null, 'g', 't', 'oz', 'ozt', 'dwt', 'ton', 'custom'];

function round(value, decimals) {
  return Number(value.toFixed(decimals));
}

/**
 * Decode one 17-byte MT Standard Continuous frame.
 * Always returns an object; check `.valid` before trusting `.weight`.
 */
function decodeFrame(buf) {
  if (!Buffer.isBuffer(buf) || buf.length !== FRAME_LEN) {
    return { valid: false, reason: 'length', raw: null };
  }

  const raw = buf.toString('hex');

  if (buf[0] !== STX || buf[OFF_CR] !== CR) {
    return { valid: false, reason: 'framing', raw };
  }

  const swa = buf[OFF_SWA];
  const swb = buf[OFF_SWB];
  const swc = buf[OFF_SWC];

  if (!isStatusByte(swa) || !isStatusByte(swb) || !isStatusByte(swc)) {
    return { valid: false, reason: 'status', raw };
  }

  const dpCode = swa & 0x07;
  const decimals = Math.max(0, dpCode - 2);
  const multiplier = Math.pow(10, -decimals);
  const incrementCounts = BUILD_CODE[(swa >> 3) & 0x03] * DISPLAY_STEP[dpCode];
  const increment = round(incrementCounts * multiplier, decimals);

  const weightField = buf.toString('ascii', OFF_WEIGHT, OFF_TARE);
  const tareField = buf.toString('ascii', OFF_TARE, OFF_CR);
  const digits = weightField.trim();

  // Insignificant digits arrive as spaces. An entirely blank field is not zero.
  if (digits.length === 0 || !/^\d+$/.test(digits)) {
    return { valid: false, reason: 'digits', raw, weightField };
  }

  // The sign lives in Status Word B, never in the digit field.
  const negative = (swb & 0x02) !== 0;
  const counts = (negative ? -1 : 1) * parseInt(digits, 10);
  const weight = round(counts * multiplier, decimals);

  const kg = (swb & 0x10) !== 0;
  const unitCode = swc & 0x07;
  const unit = UNITS[unitCode] || (kg ? 'kg' : 'lb');

  return {
    valid: true,
    raw,
    weight,
    // Integer value at the scale's own resolution. All stability comparisons
    // use this — comparing decimals directly hits float error at 1 increment.
    counts,
    incrementCounts,
    multiplier,
    decimals,
    increment,
    unit,
    format: DP_FORMAT[dpCode],
    weightField,
    tareField,
    net: (swb & 0x01) !== 0,
    negative,
    outOfRange: (swb & 0x04) !== 0,
    motion: (swb & 0x08) !== 0,
    stable: (swb & 0x08) === 0,
    zeroNotCaptured: (swb & 0x40) !== 0,
    printRequest: (swc & 0x08) !== 0,
    expandX10: (swc & 0x10) !== 0,
    status: { swa, swb, swc },
    ts: Date.now(),
  };
}

/** Format a weight for display at the scale's own resolution. */
function formatWeight(weight, decimals) {
  if (weight === null || weight === undefined || Number.isNaN(weight)) return '--';
  return weight.toFixed(decimals);
}

module.exports = { decodeFrame, formatWeight, DP_FORMAT, UNITS };
