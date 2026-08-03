# Weighscale capture

Reads weight from a **Mettler Toledo IND570** over RS-232 in MT Standard
Continuous mode and shows it in a browser, latching a value once it holds
steady for five seconds.

![Weight captured](screenshots/weighbrdige%20data%20captured.png)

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

## How the data flows

The terminal talks continuously whether anyone is listening or not. Nothing
polls it and nothing asks it for a reading. Each stage below turns the previous
stage's output into something narrower, and the two impure ends are the serial
port and the browser.

```mermaid
flowchart LR
    subgraph HW["Hardware"]
        IND["IND570 terminal<br/>Continuous Output"]
        ADP["RS-232 to USB adapter<br/>9600 8N1"]
    end

    subgraph NODE["Node process"]
        SRC["source.js<br/>SerialSource"]
        SIM["source.js<br/>SimulatorSource"]
        FRM["framer.js<br/>Framer"]
        DEC["decode.js<br/>decodeFrame"]
        CAP["capture.js<br/>CaptureMachine"]
        SRV["server.js<br/>state + SSE"]
    end

    subgraph BR["Browser"]
        UI["app.js<br/>panel and frame log"]
    end

    IND -->|"about 20 frames per second"| ADP
    ADP -->|"raw bytes, any chunking"| SRC
    SRC -->|"Buffer chunks"| FRM
    SIM -.->|"npm run sim"| FRM
    FRM -->|"complete 17 byte frames"| DEC
    DEC -->|"reading object"| CAP
    CAP -->|"snapshot"| SRV
    SRV -->|"text/event-stream"| UI

    style SIM stroke-dasharray: 4 4
```

Only two of those stages hold logic worth testing, and both are pure functions
of their input: `decodeFrame` turns one frame into one reading, and
`CaptureMachine` turns a run of readings into a state. `SerialSource` and
`SimulatorSource` are interchangeable, so the whole chain below the source runs
identically with no hardware attached.

Each stage narrows what it hands on, and drops what fails its own check:

```mermaid
flowchart TD
    A["Byte stream from the port<br/>arbitrary chunk boundaries"]
    B{"STX at the head and<br/>CR at offset 16?"}
    C["Drop one byte<br/>count a resync"]
    D["One 17 byte frame"]
    E{"Status bytes pass<br/>b AND 0x60 equals 0x20?<br/>digit field non blank?"}
    F["Count an invalid frame<br/>keep the hex for the UI"]
    G["Reading:<br/>weight, counts, increment,<br/>unit, stable, net, flags"]
    H["CaptureMachine.update"]
    I["Snapshot pushed over SSE"]

    A --> B
    B -->|no| C
    C --> B
    B -->|yes| D
    D --> E
    E -->|no| F
    E -->|yes| G
    G --> H
    H --> I
```

The resync rule is the load bearing part of the framer: when STX and CR do not
line up it drops exactly one byte and tries again. It must never stall and
never desync permanently, which is why it never skips forward to the next STX
in bulk.

## Frame layout

17 bytes, checksum disabled:

```
 offset  0    1     2     3     4 .. 9      10 .. 15    16
        STX  SWA   SWB   SWC   WWWWWW      TTTTTT      CR
        02   status words      weight      tare        0d
```

Insignificant digits arrive as ASCII spaces, so a light load looks like
`"    90"` rather than `"000090"`. An entirely blank weight field is invalid
rather than zero.

Stride 18 on the wire means the checksum is still enabled. Stride 24 or 25
means the terminal is in Continuous Extended rather than Standard.

## From bytes to a decimal weight

The digit field carries no sign, no decimal point and no unit. All three live
in the status words, and putting them back is the whole of the conversion.

Take a real frame off the bench, the one visible in the frame log in the
screenshots below and asserted in `unit.test.js:42`, with 90 kg on the
platform:

```
02 29 30 20 20 20 20 20 39 30 20 20 20 20 30 30 0d
```

| Offset | Bytes | Field | Reads as |
|---|---|---|---|
| 0 | `02` | STX | start of frame |
| 1 | `29` | Status Word A | decimal point and increment |
| 2 | `30` | Status Word B | sign, motion, net, unit family |
| 3 | `20` | Status Word C | unit code, print request, expand |
| 4 to 9 | `20 20 20 20 39 30` | weight | `"    90"` |
| 10 to 15 | `20 20 20 20 30 30` | tare | `"    00"` |
| 16 | `0d` | CR | end of frame |

Every status byte carries bit 5 set and bit 6 clear, so a valid one always
lands in `0x20` to `0x3F`. That single check, `(b & 0x60) === 0x20`, is the
cheap sanity test on a frame.

### Status Word A, `0x29` = `0b0010_1001`

| Bits | Value | Meaning |
|---|---|---|
| 0 to 2 | `001` = 1 | decimal point code 1, format `XXXXX0` |
| 3 to 4 | `01` = 1 | build code 1 |
| 5 to 6 | `01` | always, the status byte marker |

Decimal point code 1 gives `decimals = max(0, code - 2) = 0`, so
`multiplier = 10^-0 = 1`. Build code 1 gives a step of 1, multiplied by the
display step of 10 that code 1 carries, so the increment is 10 counts.

### Status Word B, `0x30` = `0b0011_0000`

| Bit | Value | Meaning |
|---|---|---|
| 0 | 0 | gross, not net |
| 1 | 0 | positive |
| 2 | 0 | in range |
| 3 | 0 | stable, no motion |
| 4 | 1 | kilograms rather than pounds |

The same frame with motion reads `0x38`, bit 3 set. Both appear in the frame
log in the screenshots, as the load settles from `motion` to `stable`.

### Status Word C, `0x20` = `0b0010_0000`

| Bits | Value | Meaning |
|---|---|---|
| 0 to 2 | `000` | unit code 0, defer to Status Word B bit 4, so kg |
| 3 | 0 | no print request |
| 4 | 0 | expand x10 off |

### The arithmetic

```mermaid
flowchart TD
    W["weight field '    90'"]
    T["trim spaces, reject if blank<br/>or not all digits"]
    D["digits '90'"]
    P["parseInt base 10"]
    C["counts = 90<br/>integer at the scale's resolution"]
    S["Status Word B bit 1 = 0<br/>so leave positive"]
    A["Status Word A bits 0 to 2 = 1<br/>decimals = max of 0 and code minus 2 = 0<br/>multiplier = 10^-0 = 1"]
    R["weight = counts x multiplier<br/>rounded to decimals"]
    O["90 kg, increment 10 kg"]

    W --> T --> D --> P --> C
    C --> S --> R
    A --> R
    R --> O
```

Counts stay in the reading alongside the decimal weight, because every
stability comparison downstream runs on the integer, never on the decimal.

A second frame makes the decimal case concrete. With decimal point code 4,
format `XXXX.XX`, a field of `"  1234"` gives `decimals = 2`,
`multiplier = 0.01`, `counts = 1234` and a weight of 12.34 kg with a 0.01 kg
increment. The digit field is simply the display with the point taken out.

### The trap in the decimal point

The digit field is the display with the point removed and nothing else, so the
only scaling is putting the point back: `multiplier = 10^-decimals`. It is
never `10^(2 - code)`.

Codes 0 and 1, `XXXXX00` and `XXXXX0`, have no decimal point at all. They
describe a display whose last one or two digits are always zero, and those
zeros are transmitted in the field like any other digit. They are not an
instruction to multiply by 10 or 100. The frame above is exactly that case:
under the wrong rule, `10^(2 - 1) = 10`, and 90 kg reads as 900 kg. What those
codes do change is the step the display can move in, which is why the increment
carries the factor through `DISPLAY_STEP` and the value does not.

So a reading that is off by a factor of ten is a decimal point problem. Do not
correct it with a scaling constant anywhere downstream.

## What the capture machine does with the readings

A single frame is never a capture. The machine latches a value only after it
holds within one increment, with the scale reporting stable, for the whole hold
window on the wall clock.

```mermaid
stateDiagram-v2
    [*] --> NO_DATA

    NO_DATA --> IDLE: valid frame arrives
    IDLE --> CAPTURING: load above 5 increments
    CAPTURING --> IDLE: load drops below 5 increments
    CAPTURING --> CAPTURING: value moved or motion reported, timer restarts
    CAPTURING --> CAPTURED: held within 1 increment and stable for holdMs
    CAPTURED --> CAPTURING: moved more than 3 increments
    CAPTURED --> IDLE: load removed

    CAPTURING --> ERROR: out of range or zero not captured
    CAPTURED --> ERROR: out of range or zero not captured
    ERROR --> CAPTURING: fault clears

    IDLE --> NO_DATA: no frames for staleMs
    CAPTURING --> NO_DATA: no frames for staleMs
    CAPTURED --> NO_DATA: no frames for staleMs
```

The three states you actually watch on the bench:

**Empty platform.** Zero reads forever on an idle scale, so a capture only arms
above five increments. Below that the panel sits at Ready.

![Ready, scale empty](screenshots/weighbridge%20at%20rest.png)

**Load applied, hold timer running.** The bar tracks progress towards the five
seconds. Any movement beyond one increment, or a single frame reporting motion,
restarts it, which is why the frame log shows the run of `motion` frames
settling to `stable` before the bar fills.

![Capturing weight](screenshots/weighbrdige%20capturing.png)

**Latched.** The value freezes, the capture count increments, and it takes
three increments of movement to leave the state, so normal dither does not
flicker the display.

![Weight captured](screenshots/weighbrdige%20data%20captured.png)

## Getting the state to the browser

The page renders once with an initial snapshot, then follows a single SSE
stream. There is no polling and no socket library.

```mermaid
sequenceDiagram
    participant S as source.js
    participant M as CaptureMachine
    participant V as server.js
    participant B as Browser

    B->>V: GET /
    V-->>B: index.ejs with initial payload
    B->>V: GET /events
    V-->>B: snapshot, then keep alive

    loop every frame, about 20 per second
        S->>V: frame
        V->>M: update with decoded reading
        M-->>V: snapshot
        alt state changed
            V-->>B: push immediately
        else same state
            V-->>B: push at most every 100 ms
        end
    end

    loop every 250 ms
        V->>M: tick, the watchdog
        M-->>V: NO_DATA if no frame for staleMs
        V-->>B: push on change
    end
```

The 100 ms throttle is display only. State changes force a push and the capture
timers run at full frame rate, so throttling must never move upstream of the
machine.

Three separate things hold up the rule that the browser shows No data rather
than a frozen number: the 250 ms watchdog in `server.js`, `staleMs` in
`CaptureMachine.tick()`, and `markDisconnected()` on a link status change.
Remove any one and a stale reading survives on screen. USB serial adapters drop
on sleep and unplug, so `SerialSource` reopens with backoff from 500 ms to a
10 s ceiling instead of letting the process die.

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

A green test suite is not evidence on its own here. `encode.js` and `decode.js`
agree with each other about the decimal point code no matter what the terminal
actually sends, and `encodeFrame` cannot even produce codes 0 or 1, which is
where the real bug was. Anything touching the decimal point, the increment or
the status words needs a raw captured frame asserted against a known test
weight, the way `unit.test.js:42` does for the 90 kg case.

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
screenshots/         Reference images of the running panel
```

## How it decides

- **Sign** comes from Status Word B bit 1, never from the digit field.
- **Decimal point** comes from Status Word A bits 0–2. The digit field is the
  display with the point taken out, so the only scaling is putting it back.
  Codes 0 and 1 (`XXXXX00`, `XXXXX0`) have no point at all — they mark a
  display whose last digits are always zero, those zeros are transmitted, and
  the value must not be multiplied. Only the increment takes the factor.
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

## Known open issue

`expandX10`, Status Word C bit 4, is decoded in `decode.js` and shown in the UI
at `app.js:46`, but the weight math never accounts for it. If the terminal's
expand mode transmits at ten times the normal resolution, that is an unhandled
factor of ten. It is still unconfirmed: the frame above, the one that exposed
the decimal point bug, had the bit clear, so it is not evidence either way.
