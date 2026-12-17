# Runtime Events

Structured events are the only channel through which simulated hardware
state leaves the execution engine (decision D-019). The browser derives the
board view exclusively from these events.

## Transport

```text
C# peripheral models ──JSON lines──▶ $TM4C_EVENT_LOG (per-session file)
                                         │  tailed by renode-session.js
CPU fault registers ──Renode Monitor──▶ orchestrator
                                         │
                                         ▼
                       Server-Sent Events: GET /api/sessions/:id/events
```

## Common fields (model events)

| Field | Type | Meaning |
|---|---|---|
| `type` | string | Event kind (below) |
| `sequence` | integer | Strictly increasing within one Renode process |
| `virtualTimeNs` | string | Emulation virtual time in nanoseconds (decimal string, 64-bit safe) |

Timestamps are synchronized at translation-block boundaries, so two writes a
few instructions apart can share a timestamp. At the configured 11 MIPS one
instruction is about 91 ns.

## Model event types

| Type | Emitted by | Key fields |
|---|---|---|
| `port-snapshot` | GPIO, on power-on and reset | `peripheral`, `cause` (`power-on`/`reset`), `pins[]` {`pinId`, `level`, `state`, `drive`} |
| `digital-pin-changed` | GPIO, only when a pin's resolved state changes; a pin changing more than 500 times in 5 ms: its latest state once per 5 ms and at the end of each run step | `pin` {`partId`, `pinId`}, `level` (1/0/null), `state` (`high`/`low`/`floating`/`conflict`), `drive` (`output`/`pull-up`/`pull-down`/`external`/`conflict`/`none`), `update` (per-port number shared by all changes from one register write or external drive), `updateIndex`, `updateSize` |
| `pin-changes-summarized` | GPIO, once per pin since reset, when the limit above is first reached | `pin` {`partId`, `pinId`}, `detail` |
| `clock-gate-changed` | SYSCTL | `peripheral` (e.g. `GPIOF`, `TIMER1`), `enabled` |
| `system-clock-changed` | SYSCTL, on reset and whenever RCC/RCC2 change the clock | `hz`, `source` (`PIOSC`, `MOSC`, `PLL(MOSC)`, …), `pll`, `divisor`, `cause` (`reset`/`clock-register`/`pll-powered`) |
| `clock-configuration-warning` | SYSCTL | `detail`, `rcc`, `rcc2` — e.g. above 80 MHz, PLL selected while powered down |
| `adc-sequence-complete` | ADC, per processor- or timer-triggered sequence (first one only for continuous mode); an unchanged result at most every 5 ms | `peripheral`, `sequencer`, `trigger`, `samples[]` {`step`, `input` (`AIN0`…/`TS`), `volts`, `code`} |
| `adc-input-warning` | ADC, once per input | `peripheral`, `input`, `kind` (`unconnected`/`not-analog`/`over-range`), `detail` |
| `timer-started` | GPTM, when `TnEN` is set | `peripheral` (e.g. `TIMER1A`), `width` (16/32), `mode`, `direction`, `intervalLoad`, `prescale`, `periodClocks`, `clockHz` |
| `interrupt-line-changed` | GPIO, GPTM (`TIMERnA`/`TIMERnB`), ADC (`ADCnSSm`, at most one assert/clear pair every 5 ms) | `peripheral`, `asserted`, `mis` |
| `bus-fault` | GPIO, GPTM, ADC (unclocked access) | `peripheral`, `address`, `access`, `value`, `reason` |
| `unsupported-register-access` | SYSCTL (first access per register/direction since reset), GPIO, GPTM, ADC | `peripheral`, `address`, `offset`, `access`, `value`, `reason` |
| `unimplemented-peripheral-access` | Placeholder regions (UART, wide timers, SSI, …) | `peripheral`, `address`, `access`, `reason` — first access per register/direction |
| `unsupported-feature` | GPIO (AFSEL, AMSEL, ADC/DMA triggers), GPTM (capture, PWM, RTC, …), ADC (triggers, differential, comparators), SYSCTL (`clock-propagation`; `module`: the clock of a module without a model, such as `UART0`, was enabled) | `peripheral`, `feature`, `detail` |
| `commit-protected-write-ignored` | GPIO (GPIOCR) | `peripheral`, `register`, `bits`, `reason` |
| `locked-register-write-ignored` | GPIO (GPIOLOCK) | `peripheral`, `register`, `value` |
| `floating-input-read` | GPIO | `peripheral`, `bits`, `reason` |

## Orchestrator-generated events

| Type | Source | Key fields |
|---|---|---|
| `cpu-fault` | SCB registers after a run step | `exception` (`HardFault`, …), `pc`, `cfsr`, `hfsr`, `bfar` (only if BFARVALID) |

## Session messages (SSE envelope)

| `type` | Meaning |
|---|---|
| `simulator-event` | Wraps one event above in `event` |
| `session-status` | `state` (`starting`/`paused`/`running`/`stopped`/`error`), `virtualTimeNs`, optional `realTimeFactor`, `message` |
| `mcu-reset` | `machine Reset` completed |
| `board-input` | SW1/SW2 pressed or released |
| `engine-log` | Renode warning/error text — display only |
| `session-limit` | Wall-time or virtual-time limit reached |
| `messages-missed` | A page connected again after more messages than the server keeps: `count` of them are gone |

Every message carries `id`: 1, 2, 3, … within its session. The stream starts
with the messages kept so far (the newest 10,000), or with those after number
N for `GET /api/sessions/:id/events?after=N`. A page whose connection breaks
asks `GET /api/sessions/:id` until it answers: 200 means the session goes on,
and the page follows it from its last `id`; 404 means it ended. While no page
is connected, the simulation waits once 5,000 messages are unseen.

## Example

```json
{"type":"clock-gate-changed","sequence":7,"virtualTimeNs":"625","peripheral":"GPIOF","enabled":true}
{"type":"digital-pin-changed","sequence":8,"virtualTimeNs":"1500","pin":{"partId":"board1","pinId":"PF1"},"level":0,"state":"low","drive":"output"}
{"type":"digital-pin-changed","sequence":9,"virtualTimeNs":"1500","pin":{"partId":"board1","pinId":"PF1"},"level":1,"state":"high","drive":"output"}
```
