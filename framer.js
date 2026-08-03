'use strict';

const { Transform } = require('node:stream');
const { STX, CR, FRAME_LEN, OFF_CR } = require('./constants');

const MAX_BUFFER = 4096; // guard against an endless run of junk

/**
 * Serial delivers an arbitrary byte stream, not messages. A frame can arrive
 * split across two 'data' events, or several frames can arrive fused in one.
 * This buffers and emits only complete, plausibly-framed 17-byte records.
 *
 * Resync rule: the head must be STX and byte 16 must be CR. If not, drop one
 * byte and try again — never stall, never desync permanently.
 */
class Framer extends Transform {
  constructor() {
    super({ readableObjectMode: true });
    this.buf = Buffer.alloc(0);
    this.stats = { frames: 0, resyncs: 0, bytes: 0 };
  }

  _transform(chunk, _enc, cb) {
    this.stats.bytes += chunk.length;
    this.buf = Buffer.concat([this.buf, chunk]);

    if (this.buf.length > MAX_BUFFER) {
      this.stats.resyncs += 1;
      this.buf = this.buf.subarray(this.buf.length - FRAME_LEN);
    }

    for (;;) {
      const start = this.buf.indexOf(STX);

      if (start === -1) {
        if (this.buf.length > 0) this.stats.resyncs += 1;
        this.buf = Buffer.alloc(0);
        break;
      }

      if (start > 0) {
        this.stats.resyncs += 1;
        this.buf = this.buf.subarray(start);
      }

      if (this.buf.length < FRAME_LEN) break;

      if (this.buf[OFF_CR] === CR) {
        this.stats.frames += 1;
        this.push(Buffer.from(this.buf.subarray(0, FRAME_LEN)));
        this.buf = this.buf.subarray(FRAME_LEN);
      } else {
        // STX in the right place but no CR where it belongs — false start.
        this.stats.resyncs += 1;
        this.buf = this.buf.subarray(1);
      }
    }

    cb();
  }
}

module.exports = { Framer, MAX_BUFFER };
