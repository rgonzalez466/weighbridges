#!/usr/bin/env node
'use strict';

// Phase 0: dump raw bytes from the port, no parsing, no assumptions.
// Confirms baud, frame length, STX/CR placement and the real output rate.
//
//   node tools/hexdump.js --port COM3 --baud 9600
//   node tools/hexdump.js --list

const args = { port: 'COM3', baud: 9600, list: false, seconds: 0 };
for (let i = 2; i < process.argv.length; i += 1) {
  const a = process.argv[i];
  if (a === '--list' || a === '-l') args.list = true;
  else if (a === '--port' || a === '-p') args.port = process.argv[++i];
  else if (a === '--baud' || a === '-b') args.baud = Number(process.argv[++i]);
  else if (a === '--seconds') args.seconds = Number(process.argv[++i]);
}

let SerialPort;
try {
  ({ SerialPort } = require('serialport'));
} catch (err) {
  console.error('serialport is not installed. Run: npm install');
  process.exit(1);
}

if (args.list) {
  SerialPort.list().then((ports) => {
    if (!ports.length) return console.log('No serial ports found.');
    for (const p of ports) {
      console.log(`${p.path}\t${p.manufacturer || ''} ${p.friendlyName || ''}`.trim());
    }
  });
  return;
}

const printable = (b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.');

let buf = Buffer.alloc(0);
let total = 0;
let stxCount = 0;
const started = Date.now();
const strides = new Map();
let lastStxAt = null;

const port = new SerialPort({
  path: args.port,
  baudRate: args.baud,
  dataBits: 8,
  parity: 'none',
  stopBits: 1,
});

port.on('open', () => {
  console.log(`Open ${args.port} @ ${args.baud} 8N1. Ctrl-C to stop.\n`);
});

port.on('error', (err) => {
  console.error(`${args.port}: ${err.message}`);
  process.exit(1);
});

port.on('data', (chunk) => {
  total += chunk.length;

  for (let i = 0; i < chunk.length; i += 1) {
    if (chunk[i] === 0x02) {
      stxCount += 1;
      const pos = total - chunk.length + i;
      if (lastStxAt !== null) {
        const stride = pos - lastStxAt;
        strides.set(stride, (strides.get(stride) || 0) + 1);
      }
      lastStxAt = pos;
    }
  }

  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 17) {
    const line = buf.subarray(0, 17);
    buf = buf.subarray(17);
    const hex = Array.from(line).map((b) => b.toString(16).padStart(2, '0')).join(' ');
    const asc = Array.from(line).map(printable).join('');
    console.log(`${hex}  |${asc}|`);
  }
});

function summary() {
  const secs = (Date.now() - started) / 1000;
  console.log('\n--- summary ---');
  console.log(`bytes:        ${total} (${(total / secs).toFixed(0)}/s)`);
  console.log(`STX markers:  ${stxCount} (${(stxCount / secs).toFixed(1)} frames/s)`);
  if (!stxCount) {
    console.log('No STX (0x02) seen. Wrong baud, wrong wiring, or the port is not set to Continuous Output.');
  }
  const top = [...strides.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  for (const [stride, n] of top) {
    const note = stride === 17 ? '  <- standard continuous, checksum off'
      : stride === 18 ? '  <- standard continuous, checksum ON'
      : stride === 24 || stride === 25 ? '  <- continuous EXTENDED, not standard'
      : '';
    console.log(`stride ${stride} bytes: ${n}${note}`);
  }
  process.exit(0);
}

process.on('SIGINT', summary);
if (args.seconds > 0) setTimeout(summary, args.seconds * 1000);
