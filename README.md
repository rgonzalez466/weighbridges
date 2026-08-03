# Weighscale capture

Reads weight from a **Mettler Toledo IND570** over RS-232 in MT Standard
Continuous mode and shows it in a browser, latching a value once it holds
steady for five seconds.

## Terminal setup (IND570)

| Where | Setting | Value |
|---|---|---|
| Communication → Connections | COM1 assignment | Continuous Output |
| Communication → Connections | Checksum | Disabled |
| Communication → Serial → COM1 | Baud | 9600 |
| Communication → Serial → COM1 | Data bits / Parity | 8 / None |
| Communication → Serial → COM1 | Flow control | None |
| Communication → Serial → COM1 | Interface | RS-232 |

The terminal's TXD must reach the adapter's RXD. If the cable is
straight-through rather than crossed you get silence, not garbage.

## Run

```bash
npm install

node hexdump.js --list                # confirm the adapter is COM3
node hexdump.js -p COM3 --seconds 10  # verify the wire format first
npm start -- --port COM3              # http://localhost:3000
npm run sim                           # no hardware needed
npm test
```

Everything sits in one folder, so run the commands from the project root.
`npm start` takes its own flags after `--`, which is what separates them from
npm's.

Options: `--port COM3` `--baud 9600` `--http 3000` `--hold 5000` `--simulate`

## Verify before trusting it

1. `hexdump.js` should report **stride 17 bytes** and roughly 20 frames/s.
   Stride 18 means checksum is still on; 24 or 25 means the port is set to
   Continuous Extended, not Standard.
2. Place a known test weight and compare the browser reading to the terminal
   display digit for digit. A mismatch by a factor of ten is a decimal-point
   problem, not a scaling constant to fudge. `node hexdump.js -p COM3 --decode
   --seconds 10` prints the decimal-point code, the raw digit field and the
   multiplier next to each frame, and summarises the distinct interpretations
   seen, which is enough to tell a misread status byte from a terminal that is
   configured differently than assumed.
3. Unplug the adapter mid-run — the panel should fall to "No data" within a
   second and recover on its own when you plug it back in.

## Layout

Flat, one folder, no subdirectories.

```
server.js            Express + EJS, pushes state to the browser over SSE
constants.js         Frame offsets and the status byte sanity check
framer.js            Byte stream -> complete 17-byte frames, with resync
decode.js            Frame -> reading (pure)
capture.js           Capture state machine (pure, injectable clock)
encode.js            Frame builder, used by the simulator and tests
source.js            Serial port with reconnect + hardware-free simulator
hexdump.js           Phase 0 raw byte dump
index.ejs            Page template, rendered by server.js
app.js style.css     Browser assets, served by name from server.js
unit.test.js         Unit tests
```

## How it decides

- **Sign** comes from Status Word B bit 1, never from the digit field.
- **Decimal point** comes from Status Word A bits 0–2.
- Stability comparisons run on **integer scale counts**, not decimals —
  `24.51 - 24.50` is not exactly `0.01` in binary floating point.
- The hold timer uses **wall-clock time**, not a frame count, because the
  terminal's output rate varies.
- A reading holds the timer open only if it is within one increment of the
  candidate **and** the scale reports stable (Status Word B bit 3 clear).
- An empty scale reads zero indefinitely, so a capture only arms above five
  increments. Below that the panel shows "Ready".
- Leaving a captured state needs three increments of movement, so normal
  dither doesn't flicker the display.

Tuning lives in `DEFAULTS` at the top of `capture.js`.
