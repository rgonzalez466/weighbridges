# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`weighscale` reads a Mettler Toledo IND570 terminal over RS-232 in MT Standard
Continuous mode (checksum disabled), decodes the stream, latches a weight once
it holds steady, and pushes state to a browser over Server Sent Events.

## Layout

Flat. Every file sits in the project root, there are no subdirectories, and
all requires are siblings. Earlier revisions used `src/`, `tools/`, `views/`,
`public/` and `test/`; if you see a path with any of those prefixes it is
stale, not a folder to create.

`server.js` sets `views` to `__dirname` so `res.render('index')` picks up
`index.ejs`, and serves `app.js` and `style.css` through named routes instead
of `express.static(__dirname)`, which would also hand out the source and
`package.json`. Adding a browser asset means adding a route.

## Commands

```bash
npm install
npm test                              # node --test unit.test.js
npm run sim                           # simulator, no hardware
npm start -- --port COM3              # http://localhost:3000
node hexdump.js --list                # enumerate serial ports
node hexdump.js -p COM3 --seconds 10
node hexdump.js -p COM3 --seconds 10 --decode   # + interpretation per frame
```

The bench adapter is COM3. `hexdump.js` runs standalone (its only dependency is
`serialport`), so it still works when `server.js` is broken, which makes it the
first thing to reach for when the panel shows nothing.

Server flags: `--port` `--baud` `--http` `--hold` `--simulate`.
No linter or build step. CommonJS, Node 18+, no test framework beyond
`node:test`.

## Architecture

One direction of flow, with the impure edges pushed to the ends:

```
SerialSource / SimulatorSource   source.js    bytes, reconnect with backoff
  -> Framer (Transform stream)   framer.js    bytes to 17 byte records
  -> decodeFrame                 decode.js    record to reading (pure)
  -> CaptureMachine              capture.js   readings to state (pure)
  -> server.js                   SSE broadcast + EJS render
```

`decode.js` and `capture.js` are pure and hold the logic worth testing.
`CaptureMachine.update()` and `.tick()` take `now` as an argument, so tests
drive time directly instead of sleeping. `encode.js` builds frames byte for
byte the way the terminal does and is the shared fixture for both the simulator
and the tests, which is why a change to `encode.js` can mask a decode bug in
both at once.

`SerialSource` and `SimulatorSource` are interchangeable: same events
(`frame`, `status`), same `stats` getter. Anything new that produces frames
should keep that shape.

`server.js` holds all module level state (link status, last frame line, invalid
count) and wires everything at load time. There is no factory, so it is not
importable for tests.

## Protocol decisions that are load bearing

These came from the wire, not from taste. Changing them silently breaks
readings on real hardware.

- Sign comes from Status Word B bit 1. The digit field is always unsigned.
- The decimal point is implied by Status Word A bits 0 to 2. The digit field is
  the display with the point removed and nothing else, so `multiplier` is
  `10^-decimals`, never `10^(2 - dpCode)`. Codes 0 and 1 (`XXXXX00`, `XXXXX0`)
  describe a display whose last digits are always zero; those zeros are
  transmitted, so the value is not scaled and only the increment carries the
  factor, via `DISPLAY_STEP`. Getting this wrong reads 90 kg as 900 kg.
- A reading off by a factor of ten is a decimal point bug. Do not correct it
  with a scaling constant anywhere downstream.
- All stability comparisons run on integer `counts` at the scale's own
  resolution, never on the decimal `weight`. Comparing decimals against a one
  increment tolerance fails on binary floating point error.
- The hold timer is wall clock. Frame rate varies, so counting frames is wrong.
- The framer resyncs by dropping a single byte when STX and CR do not line up.
  It must never stall and never desync permanently.
- Status bytes always satisfy `(b & 0x60) === 0x20`; that check is the cheap
  sanity test on a frame.
- An empty scale reads zero forever, so capture only arms above five
  increments, and leaving CAPTURED needs three increments of movement.

Capture tuning lives in `DEFAULTS` at the top of `capture.js`.

## Known open issue

`expandX10` (Status Word C bit 4) is decoded in `decode.js` and shown in the UI
at `app.js:37`, but the weight math never accounts for it. If the terminal's
expand mode transmits at ten times the normal resolution this is an unhandled
factor of ten. Still unconfirmed: the frame that exposed the decimal point bug
had the bit clear, so that bug is not evidence either way.

## Testing the decoder

The suite cannot detect a decimal point mapping error on its own.
`encode.js:22` uses `dpCode = decimals + 2` and `decode.js` inverts it, so
fixture and subject agree with each other no matter what the terminal actually
sends. `encodeFrame` cannot even produce codes 0 or 1, which is where the real
bug was, and it has no `expandX10` option.

So anything touching the decimal point, the increment, or the status words
needs a raw captured frame asserted against a known test weight, the way
`unit.test.js` does for the 90 kg case. `hexdump.js --decode` is how those
frames get captured. A green suite is not evidence here.

## Frame layout

17 bytes: `STX | SWA | SWB | SWC | weight[6] | tare[6] | CR`. Insignificant
digits arrive as spaces, and an entirely blank weight field is invalid rather
than zero. Stride 18 on the wire means checksum is still enabled; stride 24 or
25 means the terminal is in Continuous Extended, not Standard.

## Failure modes to preserve

The browser must show "No data" rather than a frozen number. That is held up
by three separate things: the 250 ms watchdog in `server.js`, `staleMs` in
`CaptureMachine.tick()`, and `markDisconnected()` on a link status change.
Removing any one of them leaves a stale reading on screen. USB serial adapters
drop on sleep and unplug, so `SerialSource` reopens with backoff instead of
letting the process die.

The SSE `PUSH_INTERVAL_MS` throttle is display only. State changes force a push
and the capture timers run at full frame rate; do not move throttling upstream
of the machine.