<div align="center">

# TM4C123 Simulator

**Compile real C for the TM4C123GH6PM, execute the ELF on an emulated Cortex-M4F,
and watch it drive a simulated EK-TM4C123GXL LaunchPad and the circuit you wire to it.**

C source → `arm-none-eabi-gcc` → Cortex-M4 ELF → Renode → register-level TM4C123 models → browser

[![CI](https://github.com/Khaledbaniodeh/TM4C123-simulator/actions/workflows/ci.yml/badge.svg)](https://github.com/Khaledbaniodeh/TM4C123-simulator/actions/workflows/ci.yml)

[**Watch demo**](#watch-the-demo) · [**Quick start**](#quick-start) · [**Try examples**](#try-it-in-5-minutes) · [**Architecture**](#architecture) · [**Engineering feedback**](#feedback-requested-from-ti-engineers) · [**Limitations**](#limitations)

<img src="./docs/images/showcase-firmware-running.png" alt="The simulator running example A: the editor shows main.c, the status reads Running at 200 ms of virtual time, and the LaunchPad's red LED is lit because the firmware drove PF1 HIGH" width="100%">

<sub>The current interface, captured by the automated showcase test in CI: example A was compiled
with GCC and executed in Renode, and the red LED is lit because the firmware drove PF1 HIGH
through the GPIO model.</sub>

</div>

> [!IMPORTANT]
> **Independent educational prototype.** Not affiliated with, sponsored by, or endorsed by
> Texas Instruments, and not a TI product. Peripheral behavior is implemented from TI's public
> documentation and checked by automated tests; it has **not** been compared with a physical
> LaunchPad.

## At a glance

- **It runs the real firmware.** Your `main.c` is built by the pinned xPack `arm-none-eabi-gcc`
  15.2.1 and the ELF is executed by [Renode](https://renode.io/) 1.17.0 on a Cortex-M4F with
  NVIC. LEDs, the LCD and the pin table change only because the compiled code wrote to
  simulated registers. No source matching, no scripted animation.
- **It models selected TM4C123GH6PM peripherals at the register level** (C#, inside Renode):
  SYSCTL clock gating and the RCC/RCC2/PLL clock tree, GPIO ports A–F, SysTick, GPTM
  TIMER0–5 and ADC0/ADC1, with precise bus faults. UART, SSI, I2C and PWM are not modeled;
  accesses to them are reported, never silently accepted.
- **You can wire a circuit to it.** LEDs, resistors, pushbuttons, a potentiometer and an
  LCD1602 connect to the LaunchPad's 40 header pins. The firmware drives the outputs through
  the GPIO model, and buttons and the potentiometer become real inputs to the GPIO and ADC
  models.
- **It is tested on every pull request and every push to `main`.** The current baseline is **182 Node tests and
  141 Playwright browser tests**, all against the real toolchain and Renode
  ([latest `main` run](https://github.com/Khaledbaniodeh/TM4C123-simulator/actions/workflows/ci.yml?query=branch%3Amain)).
- **It runs locally.** A small Node.js server on `127.0.0.1` serves the workspace to your
  browser. There is no hosted version.

## Watch the demo

A 76-second single take of the current interface, recorded in GitHub Actions with real
pointer input in headless Chromium at 1280×720, with no cuts. It shows:

1. adding an LED and a resistor from the component library, and dragging them into place;
2. wiring PF1 → resistor → LED → GND;
3. zooming, panning and fitting the view;
4. pressing **Run**: GCC builds example A, Renode runs it, and both the on-board LED and the
   hand-wired LED light.

**Download:** the `new-ui-interaction` artifact (27.8 MB ZIP: MP4, WebM, stills and
frame-timing data) from
[workflow run 40521764767](https://github.com/Khaledbaniodeh/TM4C123-simulator/actions/runs/40521764767)
([direct download](https://github.com/Khaledbaniodeh/TM4C123-simulator/actions/runs/40521764767/artifacts/12741469384),
works only when signed in to GitHub).

> [!NOTE]
> This is a temporary GitHub Actions artifact: GitHub deletes it on **2027-01-25**, and
> downloading it requires a signed-in GitHub account. There is no permanent video link yet.
> It was recorded on `main` at `6e4f684`. Since then, only the Stop handling has changed
> (fix [#38](https://github.com/Khaledbaniodeh/TM4C123-simulator/pull/38)); the interface
> shown is the same.

## Quick start

The first setup downloads the pinned GCC and Renode toolchains into the project's own
`.tools/` folder and verifies each archive's SHA-256. Nothing is installed system-wide, and
no administrator rights are needed. If a step fails, see [Troubleshooting](#troubleshooting).

| Requirement | Details |
|---|---|
| Operating system | Windows 10/11 x64 or Linux x64. Toolchains are pinned for these two only; macOS is not supported. |
| Node.js | 20.11 or newer (`node --version`). Tested with 20.11.0, 22, 24 and 26. |
| Git | Any recent version, or [download the ZIP](#without-git) instead |
| Disk space | 2 GB free on Windows, 1.5 GB on Linux. Setup needs room for one archive while it extracts; afterwards the folder takes about 1.8 GB on Windows and 1.3 GB on Linux. |
| Download | About 15 MB for the clone, then about 440 MB (Windows) or 370 MB (Linux) of toolchains from the GCC and Renode GitHub releases |
| Rights | A standard user account; no administrator rights |
| Browser | A current Chrome or Edge |

**Windows (PowerShell)**

```powershell
git clone --single-branch https://github.com/Khaledbaniodeh/TM4C123-simulator.git
cd TM4C123-simulator
npm.cmd run setup:tools
npm.cmd ci
npm.cmd start
```

Type `npm.cmd`, not `npm`: Windows' default PowerShell policy stops `npm` with
"npm.ps1 cannot be loaded because running scripts is disabled", while `npm.cmd` always works.
Extraction uses the `tar.exe` built into Windows.

**Linux (bash)**

```bash
git clone --single-branch https://github.com/Khaledbaniodeh/TM4C123-simulator.git
cd TM4C123-simulator
npm run setup:tools
npm ci
npm start
```

`--single-branch` downloads only `main` (about 15 MB). Without it, Git also fetches every
other branch, including about 1.6 GB of CI screenshots.

| Step | What it does | What you see |
|---|---|---|
| `setup:tools` (once) | Downloads GCC 15.2.1 and Renode 1.17.0 into `.tools/`, checks each archive's SHA-256, extracts it and deletes the archive. Under a minute on a fast connection. | `[fetch]`, `[verify]  sha256 …`, `[extract]` and `[ok]` for each toolchain |
| `ci` (once) | Installs the test tooling (Playwright) into `node_modules/`. The simulator itself has no npm dependencies. | `added 3 packages` |
| `start` | Starts the local server, on `127.0.0.1` only | `TM4C123 Simulator running at http://127.0.0.1:5123/ (local trusted mode)` |

Then open **<http://127.0.0.1:5123/>** in Chrome or Edge and follow
[Try it in 5 minutes](#try-it-in-5-minutes). The first **Run** compiles `main.c` and starts
Renode, which takes a few seconds.

On Windows, type `npm.cmd` wherever this README says `npm`.

- **Stop:** press **Ctrl+C** in the terminal. The server stops the simulation, shuts Renode
  down and exits. With `npm.cmd`, Windows then asks `Terminate batch job (Y/N)?`. The
  simulator has already stopped, so answer `Y`.
- **Start again later:** open a terminal in the project folder and run `npm start`. Setup
  and `npm ci` are needed only once.
- **Another port:** `$env:PORT = 5200; npm.cmd start` in PowerShell, or `PORT=5200 npm start`
  in bash.
- **Check, repair or remove the toolchains:** `npm run check:tools` reports what is
  installed. `npm run setup:tools` installs anything missing or damaged and leaves the rest
  alone. The toolchains live only in the gitignored `.tools/` folder
  ([`tools.lock.json`](tools.lock.json) pins the versions and checksums); delete it, or the
  whole project folder, to uninstall.
- <a id="without-git"></a>**Without Git:** on the repository page choose **Code → Download
  ZIP**, extract it, open a terminal in the extracted `TM4C123-simulator-main` folder and
  continue with `npm run setup:tools`.

These steps were run on fresh GitHub-hosted machines on 2026-12-14: Windows Server 2022 and
2025 with Windows PowerShell 5.1, and Ubuntu 22.04 and 24.04, with Node.js 20.11.0, 22, 24
and 26, Chrome and Edge. Each machine installed everything, compiled and ran examples A and
F in Renode from the browser, stopped and ran again, shut down with Ctrl+C and started a
second time. The same audit also covered a standard Windows account, a user name with a
space, the default Restricted policy, the ZIP download, interrupted and damaged downloads,
and, on Linux, a full disk and no network
([first-run audit](https://github.com/Khaledbaniodeh/TM4C123-simulator/actions/runs/49369421899)). Desktop Windows 10/11 was not available there; Windows
Server 2022 and 2025 share their Windows PowerShell 5.1 and built-in `tar.exe`.

### Troubleshooting

| What you see | Cause | What to do |
|---|---|---|
| `npm.ps1 cannot be loaded because running scripts is disabled on this system` | PowerShell's default policy blocks npm's PowerShell wrapper | Type `npm.cmd` instead of `npm`. No policy change is needed. |
| `'git' is not recognized…` or `git: command not found` | Git is not installed | Install Git, or [download the ZIP](#without-git) |
| `'npm' is not recognized…` or `npm: command not found` | Node.js is not installed, or the terminal was opened before it was | Install the Node.js LTS from nodejs.org, then open a new terminal |
| `SyntaxError: Unexpected token '?'` or `fetch is not defined` | Node.js is too old. Ubuntu 22.04's `apt install nodejs` gives version 12. | `node --version` must show 20.11 or newer: install the LTS from nodejs.org |
| `npm error enoent Could not read package.json` | The terminal is not in the project folder | `cd TM4C123-simulator` first |
| `[error]   Could not download … (ENOTFOUND)`, or `EAI_AGAIN`, `ECONNREFUSED` | No connection to github.com: offline, or blocked by a proxy or firewall | Fix the connection and run `npm run setup:tools` again; finished toolchains are kept |
| `[error]   The download of … is damaged or incomplete, so it was deleted` | The transfer was cut short or altered | Run `npm run setup:tools` again |
| `[error]   Not enough free disk space`, or tar's `No space left on device` | The disk filled up during setup | Free space (see the requirements above) and run `npm run setup:tools` again. An archive that was already verified is kept and not downloaded twice. |
| Setup was interrupted: window closed, Ctrl+C, power loss | Setup stopped part-way | Run `npm run setup:tools` again. An unfinished toolchain is redone; finished ones are kept. |
| `[damaged] …: its executable is missing`, or Build/Run says `Could not start arm-none-eabi-gcc` or `Could not start Renode` | A toolchain file was deleted, or quarantined by antivirus software | Run `npm run setup:tools`: it reinstalls that toolchain. If the file disappears again, check your antivirus quarantine. |
| `Port 5123 on 127.0.0.1 is already in use` | The simulator is already running in another terminal, or another program uses the port | Open <http://127.0.0.1:5123/>, stop the other one with Ctrl+C, or use another port |
| `Terminate batch job (Y/N)?` after Ctrl+C | `npm.cmd` runs through the Windows command interpreter | The simulator has already stopped; answer `Y` |
| `… has no pinned build for darwin-arm64` (or `darwin-x64`) | macOS | Not supported; use Windows or Linux |

## Try it in 5 minutes

The examples below come with the app; pick them from the **Example** list in the top bar.
The list is grouped by ENCS4110 lab, Labs 5 to 9: each lab's own examples come first, in the
lab page's order, then the simulator's extras. Picking one loads all of its files and its
circuit, so the next step is **Run**.
The first **Run** compiles `main.c` and starts Renode, which takes a few seconds.

**1. Lab 5, Extra: Red LED on (C)** (example A, PF1). It is loaded when the app opens.

- **Do:** press **Run**.
- **Expect:**
  - The editor badge changes to **Built**, and the status reads **Running**, with virtual
    time advancing.
  - The LaunchPad's RGB LED glows red, and the bottom bar shows `PF1 → HIGH (GPIO output)`.
  - Open the **Inspector** with the button at the right end of the circuit toolbar.
    **Pins** lists PF1 HIGH, driven by GPIO output.
- **Then:** press **Stop**.

**2. Lab 6, Extra: External LED and button on PA7 and PA6** (example F). It loads a wired circuit: an LED and a
220 Ω resistor on PA7 (J1 pin 10), and a pushbutton from PA6 (J1 pin 9) to GND.

- **Do:** press **Run**, then press and hold the pushbutton on the canvas.
- **Expect:**
  - The firmware reads PA6 LOW and drives PA7 HIGH: the external LED lights.
  - Release the button and the firmware turns the LED off.
- **Then:** press **Stop**.

**3. Lab 9, Extra: Potentiometer picks the LED colour** (example M, AIN0, ADC0 SS3). A potentiometer wiper is wired to
PE3/AIN0.

- **Do:** press **Run**, then click the potentiometer. The Inspector opens on it with a
  **Position** slider; drag it. The knob, the percentage and the firmware follow while you
  drag.
- **Expect:** the firmware samples the wiper every 10 ms and picks the LED colour from the
  12-bit result: green below 1/3 of full scale, blue in the middle, red above 2/3.
  - At 95%, **Pins** shows PE3 at 3.135 V (`pot1 → AIN0`), and the LED is red.

**Also try example L** (LCD1602 on Port B, 4-bit mode). Line 1 reads `Hello, TM4C123!`.
Line 2 shows a custom CGRAM heart and a counter. This firmware busy-waits on SysTick, so it
runs well below real time (see [Limitations](#limitations)).

Each of these flows is also an automated test in
[`e2e/showcase.spec.js`](e2e/showcase.spec.js) that runs in CI. For a guided 10-minute
presentation, see [`docs/SHOWCASE_DEMO.md`](docs/SHOWCASE_DEMO.md).

## Gallery

| | |
|---|---|
| <img src="./docs/images/showcase-external-button.png" alt="Example F running: the external pushbutton is held, so the firmware drives PA7 HIGH and the external LED wired through a 220 ohm resistor is lit"> | <img src="./docs/images/showcase-adc-potentiometer.png" alt="Example M running: the potentiometer is at 95 percent, 3.135 V on PE3/AIN0, and the firmware lights the red LED; the Inspector shows the Position slider and the live pin table"> |
| **External button and LED** on J1: holding the button lights the LED through the firmware (example F) | **Potentiometer → ADC0** on PE3/AIN0; the firmware picks the LED colour from the 12-bit result (example M) |
| <img src="./docs/images/showcase-lcd1602.png" alt="Example L running: an LCD1602 wired to the LaunchPad shows Hello, TM4C123! on line 1 and LCD1602 with a heart character and n=0 on line 2"> | <img src="./docs/images/showcase-drag-to-connect.png" alt="A wire from header pin J2.3 to an LED, created by dragging from pin to pin and routed clear of the other pins; the Inspector shows the selected wire"> |
| **LCD1602 (HD44780)** on Port B, driven only by the firmware's GPIO writes (example L) | **Wiring:** press on a pin, drag, release on another pin; the wire is validated and undoable |

All gallery images are captured by the automated browser tests from real runs.

## Architecture

```mermaid
flowchart LR
  UI[Browser workspace<br/>editor · board · wiring · inspector] -- build / run / inputs --> ORCH[Node.js orchestrator<br/>127.0.0.1 only]
  ORCH -- fixed argv, time & size limits --> GCC[arm-none-eabi-gcc 15.2.1] --> ELF[(ELF)]
  ORCH -- Monitor: LoadELF · RunFor · Reset --> R[Renode 1.17.0<br/>Cortex-M4F + NVIC]
  R -- MMIO --> M[C# TM4C123 models<br/>SYSCTL · GPIO · GPTM · ADC<br/>reporting placeholders]
  M -- JSON-lines events<br/>virtual time + sequence --> ORCH
  ORCH -- Server-Sent Events --> UI
```

- **Virtual time is authoritative.** The orchestrator advances emulation in fixed `RunFor`
  steps, so repeated runs produce identical event timestamps. Wall-clock pacing is only for
  display; the UI shows the measured real-time factor.
- **No log scraping.** Pin state comes from model events; CPU faults come from the ARMv7-M
  SCB registers (CFSR/HFSR/BFAR).
- **The browser never decides hardware state.** External parts only turn wiring into pin
  drives that the GPIO and ADC models apply.
- **Board geometry from TI's CAD data.** The LaunchPad is placed from the SPMR240 design
  files, and all 40 header pins are checked in CI against TI's SPMU296 user guide.

Details: [`docs/TECHNICAL_OVERVIEW.md`](docs/TECHNICAL_OVERVIEW.md) ·
[`docs/PERIPHERAL_MODELS.md`](docs/PERIPHERAL_MODELS.md) ·
[`docs/RUNTIME_EVENTS.md`](docs/RUNTIME_EVENTS.md) ·
[`docs/DECISION_LOG.md`](docs/DECISION_LOG.md) ·
[`docs/PERFORMANCE.md`](docs/PERFORMANCE.md) ·
[`docs/UX_DESIGN.md`](docs/UX_DESIGN.md)

## What works today

**Simulation (Renode + C# models).** Each row has automated tests, unless marked.

| Area | Scope |
|---|---|
| Toolchain | Pinned xPack `arm-none-eabi-gcc` 15.2.1 and Renode 1.17.0, SHA-256 verified; original startup code, linker script and CMSIS-style `TM4C123.h` |
| Core | Cortex-M4F + NVIC, vector-table boot, reset, deterministic virtual time |
| SYSCTL | GPIO/timer/ADC clock gating; RCC/RCC2/PLL clock tree (16–80 MHz) |
| GPIO A–F | Masked DATA, DIR, DEN, pull-up/down, open drain, PF0 LOCK/CR, analog mode, edge interrupts (falling edge tested) |
| SysTick | Interrupt and `COUNTFLAG` polling at the core clock |
| GPTM | TIMER0–5, 16/32-bit periodic with prescaler, timeout interrupts (TIMER0A–2A tested) |
| ADC0/ADC1 | Sample sequencer 3, processor trigger, internal temperature sensor (SS0–SS2 implemented, untested) |
| Faults | Precise bus faults on unclocked and reserved accesses (a missing clock enable produces a HardFault with the documented `BFAR`); CPU fault details from the SCB registers |
| Not modeled | UART, SSI, I2C, PWM and others: **accesses are reported, never silently accepted** |

**Workspace (browser).**

| Area | Scope |
|---|---|
| Board | 40 wireable header pins with live tooltips; SW1/SW2 and RESET; firmware-driven RGB LED; selectable components with honest status |
| Parts | LED, resistor, pushbutton (logic level), potentiometer (ideal divider), LCD1602 (HD44780); logic analyzer is **editor only** |
| Editing | Searchable component library; drag, rotate, duplicate, delete, multi-selection, copy/paste, nudging, undo/redo; new parts placed on free canvas |
| Wiring | Click-to-click or drag-to-connect; pan while wiring; orthogonal routes on a 0.1 in grid that keep clear of unrelated pin pads; segment rerouting; validation of shorts and duplicates |
| Compile problems | Errors, warnings, and notes from GCC and the linker in a Problems list; each goes to its line and column (F8 / Shift+F8 step through them), lines marked in the gutter; linker errors without a line are listed as such, never given one |
| Console | Every message has a severity and a source (build, simulation, GPIO pins, peripherals, inputs, workspace); a compact view folds runs of GPIO pin changes into one line, a detailed view shows each; level, source, and text filters, which never hide an error; repeats counted (×N); compiler output folded under its error; the page keeps at most 400 rows |
| Inspector | Collapsed by default, opens on a selected part; live pin table (digital levels, drivers, and AIN channel + modeled voltage for ADC inputs), ELF summary, capability list |
| Check wiring | For a selected LED: marks the pins or wires to look at and names one next step (a leg that is not connected, or the live state of the pin that drives it) |
| Files and safety | `diagram.json` save/load (Wokwi-inspired, full compatibility **not** claimed); source and circuit kept in browser storage across reloads; confirmation before an example or a file replaces edited work; keyboard-accessible toolbar (wiring itself needs a pointer) |

Lab coverage for Experiments 5–10:
[`docs/EXPERIMENT_COMPATIBILITY.md`](docs/EXPERIMENT_COMPATIBILITY.md).

## Limitations

- **Not compared with physical hardware.** Behavior is implemented from public datasheet
  descriptions and verified by tests, not against a real LaunchPad. Simulation results are
  not a substitute for testing on hardware.
- **Approximate timing.** About 1.5 clocks per instruction at the configured system clock; not
  cycle-accurate. Interrupt + `WFI` firmware runs at about real time, but firmware that
  busy-polls a register runs at about 0.07–0.13× real time in CI, and interactive runs
  measured 0.1–0.8× on Windows ([`docs/PERFORMANCE.md`](docs/PERFORMANCE.md)). The UI
  shows the measured factor.
- **Peripheral coverage.** UART, SSI, I2C, PWM and others are placeholders that report
  accesses. The logic analyzer is not functional yet.
- **Simplified electrical model.** External parts are logic-level; the potentiometer is an
  ideal divider without loading.
- **Local, trusted, single-user tool.** The server binds to `127.0.0.1` and checks the
  `Host` header, but compilation and execution are **not sandboxed** (time- and size-limited
  child processes only). Do not expose it to untrusted users or the internet. See
  [`SECURITY.md`](SECURITY.md).
- **Known workspace rough edges** are tracked in
  [`PROJECT_STATUS.md`](PROJECT_STATUS.md#known-issues). For example, wires in older saved
  circuits keep their routes, which can pass over header pads (new wires are routed clear
  of them).

## Feedback requested from TI engineers

Review from people who know this silicon is the most valuable input this project can get.
These are the questions that matter most:

1. **Peripheral modeling.** Are the behaviors students depend on modeled the way the
   TM4C123GH6PM actually behaves? For example: GPIO commit lock, open drain and pulls, edge
   interrupts and ICR re-assertion, `RCGCGPIO`/`PRGPIO` readiness, GPTM periodic mode with
   prescaler, ADC sample sequencer 3. What would you model next (UART0 is planned)?
2. **Hardware-validation gaps.** Nothing has been compared with a physical LaunchPad yet.
   Which reference programs or measurements would you trust for that comparison: register
   reset values, fault behavior on unclocked or reserved accesses, timer periods, interrupt
   latency?
3. **Accuracy.** Timing is about 1.5 clocks per instruction, not cycle-accurate. Where does this
   approximation mislead a learner? Examples: flash wait states, interrupt latency, GPTM
   synchronization. Which silicon details are wrong or missing in
   [`docs/PERIPHERAL_MODELS.md`](docs/PERIPHERAL_MODELS.md)?
4. **Educational value.** Would this help in a TM4C123 bare-metal course (GPIO, interrupts,
   clocks, timers, LCD, ADC)? What would make it trustworthy enough to use alongside real
   boards?

Please [open an issue](https://github.com/Khaledbaniodeh/TM4C123-simulator/issues/new) with
the register, scenario or document reference. More detailed questions are in
[`docs/TECHNICAL_OVERVIEW.md` §8](docs/TECHNICAL_OVERVIEW.md#8-where-expert-feedback-would-be-most-valuable);
see also [`CONTRIBUTING.md`](CONTRIBUTING.md) and [`HELP_WANTED.md`](HELP_WANTED.md).

## Firmware examples

| Example | Shows |
|---|---|
| [`gpiof-red-led`](examples/gpiof-red-led/main.c) | **A**: clock enable + PRGPIO wait, PF1 output HIGH → red LED on |
| [`gpiof-led-off`](examples/gpiof-led-off/main.c) | **B**: identical configuration, DATA LOW → LED off |
| [`gpiof-blink`](examples/gpiof-blink/main.c) | **C**: masked DATA alias + software delay blink |
| [`sw1-red-led`](examples/sw1-red-led/main.c) | **D**: SW1 active-low input with internal pull-up, polled |
| [`switch-interrupts`](examples/switch-interrupts/main.c) | **E**: PF0 unlock, falling-edge GPIO interrupts, NVIC IRQ 30, ISR |
| [`external-led-button`](examples/external-led-button/main.c) | **F**: external LED (PA7 + 220 Ω) and pushbutton (PA6 → GND) wired in the workspace |
| [`systick-blink`](examples/systick-blink/main.c) | **G**: RCC2/PLL to 50 MHz, SysTick interrupt every 100 ms |
| [`timer1a-prescaled`](examples/timer1a-prescaled/main.c) | **H**: TIMER1A 16-bit periodic with prescaler 256 |
| [`three-timers`](examples/three-timers/main.c) | **I**: TIMER0A/1A/2A at 250/500/1000 ms |
| [`lab-gpio-interrupts`](examples/lab-gpio-interrupts/main.c) | **J**: Experiment 6 style with `TM4C123.h` (`GPIOF->…`, `NVIC_EnableIRQ`) |
| [`lab-systick-timer`](examples/lab-systick-timer/main.c) | **K**: Experiment 7 style with `SysTick_Config(SystemCoreClock / 10)` |
| [`lcd1602-hello`](examples/lcd1602-hello/main.c) | **L**: Experiment 8, LCD1602 4-bit on Port B with a CGRAM character |
| [`adc-potentiometer`](examples/adc-potentiometer/main.c) | **M**: Experiment 9, ADC0 SS3 reads a potentiometer on PE3/AIN0 |
| [`adc-temperature`](examples/adc-temperature/main.c) | **N**: Experiment 9, internal temperature sensor on ADC1 SS3 with an ISR |
| [`lab8-lcd`](examples/lab8-lcd/main.c) | **O**: the original ENCS4110 Experiment 8 files, `main.c`, `lcd.c` and `lcd.h`, unchanged (MIT, see its [license](examples/lab8-lcd/LICENSE)) |
| [`lab5-blink`](examples/lab5-blink/main.s) | **P**: ENCS4110 Experiment 5 example 1 in GNU assembly: the red LED blinks every 60 ms |
| [`lab5-rgb`](examples/lab5-rgb/main.s) | **Q**: ENCS4110 Experiment 5 example 2 in GNU assembly: red, blue, green, 0.6 s each |

A project can have several files: the **+** next to the `main.c` tab adds `.c`, `.h` and `.s` files
(at most 16, 64 KB together). Every `.c` and `.s` file is built and linked. Assembly is GNU syntax;
Keil source is not supported ([what to change](docs/EXPERIMENT_COMPATIBILITY.md#experiment-5--gpio-output)). `TM4C123.h`, the startup
code and `SystemInit` come from the simulator, so leave the vendor copies out.

Negative fixtures (missing clock / DIR / DEN, compile and link errors, unsupported accesses)
are in [`tests/fixtures/firmware/`](tests/fixtures/firmware/).

## Tests and evidence

```bash
npm test                          # Node: compiler, Renode integration, API, peripherals, workspace model, board pin map
npx playwright install chromium   # once, for the browser tests
npm run test:e2e                  # Playwright: the real UI against the real toolchain and Renode
```

- **CI baseline.** [`ci.yml`](.github/workflows/ci.yml) runs **182 Node tests and 141
  Playwright browser tests** with the pinned toolchains on every push to `main` and every
  pull request. The browser tests compile and execute real firmware wherever they need to.
- **Screenshots.** Browser screenshots from each run are published to the
  [`ci-artifacts`](https://github.com/Khaledbaniodeh/TM4C123-simulator/tree/ci-artifacts)
  branch.
- **First run.** [`tests/first-run.test.js`](tests/first-run.test.js) covers what new users
  hit first: firmware running from a folder whose path has spaces, a missing or damaged
  toolchain, a busy port, and failed or damaged downloads. The fresh-install audit behind
  [Quick start](#quick-start) is linked there.
- **Hardware reference.** [`hardware-reference.yml`](.github/workflows/hardware-reference.yml)
  re-checks the board model against TI's documents.
- **Performance.** [`perf-probe.yml`](.github/workflows/perf-probe.yml) measures simulation
  speed.
- **First end-to-end proof.** The first proof and its negative cases are documented in the
  [RISK-001 Acceptance Report](docs/RISK-001_Acceptance_Report.md).

## Roadmap

Next:

- UART0 with a virtual terminal (Experiment 10);
- a container-isolated compile/execute worker, required before any shared deployment;
- a logic analyzer.

See [`ROADMAP.md`](ROADMAP.md) and [`PROJECT_STATUS.md`](PROJECT_STATUS.md).

## Repository layout

```text
apps/orchestrator/   Node.js server: compiler runner, Renode session, HTTP/SSE API
apps/web/            Browser workspace (plain ES modules, no build step)
simulator/firmware/  Startup, linker script, device header (include/), SystemInit
simulator/renode/    Renode platform (.repl) and C# peripheral models
examples/            Firmware examples A–N (with diagram.json where wired)
tests/               Node test suites + negative firmware fixtures
e2e/                 Playwright browser tests, including the showcase walkthrough
docs/                Architecture, decisions, models, events, reports
```

## Disclaimer

An independent project. It is **not affiliated with, sponsored by, or endorsed by Texas
Instruments**, Antmicro/Renode, Wokwi, or any university. TM4C123, Tiva, and LaunchPad are
trademarks of their respective owners. Simulation results are not a substitute for testing
on hardware.
