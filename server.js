'use strict';

const path = require('node:path');
const express = require('express');

const { decodeFrame } = require('./decode');
const { CaptureMachine, STATES } = require('./capture');
const { SerialSource, SimulatorSource } = require('./source');

function parseArgs(argv) {
  const args = { port: 'COM3', baud: 9600, http: 3000, hold: 5000, simulate: false };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--simulate' || a === '-s') args.simulate = true;
    else if (a === '--port' || a === '-p') args.port = argv[++i];
    else if (a === '--baud' || a === '-b') args.baud = Number(argv[++i]);
    else if (a === '--http') args.http = Number(argv[++i]);
    else if (a === '--hold') args.hold = Number(argv[++i]);
  }
  return args;
}

const args = parseArgs(process.argv);

const machine = new CaptureMachine({ holdMs: args.hold });
const source = args.simulate
  ? new SimulatorSource()
  : new SerialSource({ path: args.port, baudRate: args.baud });

let link = { connected: false, message: 'Starting...' };
let lastFrameLine = null;
let invalidFrames = 0;

source.on('status', (s) => {
  link = s;
  if (!s.connected) machine.markDisconnected();
  console.log(`[link] ${s.message}`);
  broadcast(true);
});

source.on('frame', (frame) => {
  const reading = decodeFrame(frame);

  lastFrameLine = {
    hex: frame.toString('hex').replace(/(..)/g, '$1 ').trim(),
    ascii: frame.toString('ascii').replace(/[\x00-\x1f]/g, '.'),
    weightField: reading.weightField || null,
    valid: reading.valid,
    reason: reading.reason || null,
  };

  if (!reading.valid) {
    invalidFrames += 1;
    return;
  }

  const before = machine.state;
  machine.update(reading);
  broadcast(machine.state !== before);
});

// ---------------------------------------------------------------- transport

const clients = new Set();
let lastPush = 0;
const PUSH_INTERVAL_MS = 100; // display throttle only — the timers run at full frame rate

function payload() {
  return {
    ...machine.snapshot(),
    link,
    frame: lastFrameLine,
    stats: { ...source.stats, invalid: invalidFrames },
  };
}

function broadcast(force = false) {
  const now = Date.now();
  if (!force && now - lastPush < PUSH_INTERVAL_MS) return;
  lastPush = now;
  const data = `data: ${JSON.stringify(payload())}\n\n`;
  for (const res of clients) res.write(data);
}

const app = express();
app.set('view engine', 'ejs');
app.set('views', __dirname);

// Everything lives in one folder, so serve the two browser assets by name
// rather than exposing __dirname wholesale.
app.get('/app.js', (req, res) => res.sendFile(path.join(__dirname, 'app.js')));
app.get('/style.css', (req, res) => res.sendFile(path.join(__dirname, 'style.css')));

app.get('/', (req, res) => {
  res.render('index', {
    portName: args.simulate ? 'simulator' : args.port,
    baud: args.baud,
    holdSeconds: args.hold / 1000,
    initial: payload(),
  });
});

app.get('/events', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  res.write(`data: ${JSON.stringify(payload())}\n\n`);
  clients.add(res);
  req.on('close', () => clients.delete(res));
});

app.get('/api/reading', (req, res) => res.json(payload()));

// Watchdog: an unplugged cable should show as no data, not a frozen number.
setInterval(() => {
  const before = machine.state;
  machine.tick();
  broadcast(machine.state !== before);
}, 250);

app.listen(args.http, () => {
  console.log(`[http] http://localhost:${args.http}`);
  console.log(`[scale] ${args.simulate ? 'simulator' : `${args.port} @ ${args.baud} 8N1`}, hold ${args.hold}ms`);
  source.start();
});

function shutdown() {
  console.log('\nStopping.');
  source.stop();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

module.exports = { STATES };
