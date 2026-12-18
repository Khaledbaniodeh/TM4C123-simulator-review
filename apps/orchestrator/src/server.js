/*
 * TM4C123 Simulator — local orchestrator server.
 *
 * Serves the web workspace and a small JSON API that compiles firmware with
 * arm-none-eabi-gcc and executes it in Renode. Runtime events reach the
 * browser over Server-Sent Events; the browser renders them and never
 * computes hardware state itself.
 *
 * SECURITY: this is a trusted, single-user, local development server. It
 * binds to the loopback interface only and refuses any other bind address.
 * Compilation and execution run as ordinary child processes with time and
 * size limits but WITHOUT container isolation. Do not expose it to a
 * network. See SECURITY.md.
 *
 *   node apps/orchestrator/src/server.js [--port 5123]
 */
import { randomUUID } from "node:crypto";
import { readFile, readdir, rm, stat } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { compileFirmware, removeBuild, run } from "./compiler.js";
import { RenodeSession } from "./renode-session.js";
import { armTool, lock, renodeBinary, repoRoot } from "../../../scripts/lib/tools.mjs";
import { ANALOG_INPUTS, ANALOG_LIMITS, BOARD_INPUTS } from "../../web/board-state.js";
import { checkProject } from "../../web/project-files.js";

const HOST = "127.0.0.1";
const WEB_DIR = path.join(repoRoot, "apps", "web");
const EXAMPLES_DIR = path.join(repoRoot, "examples");

/**
 * Virtual time advanced per scheduling step, adapted to the firmware. Inputs
 * (switches, potentiometers) and output events wait for the running step, so
 * a step should be short in real time: firmware that polls a register runs at
 * ~0.01x real time, where 50 ms of virtual time take ~5 s. Each step costs a
 * few Monitor round trips (~18 ms each measured on Windows), so firmware that
 * keeps up with real time gets the longest step.
 */
const STEP_NS = Object.freeze({ min: 500_000n, max: 50_000_000n, grain: 100_000n });
const STEP_WALL_MS = 150;

/** The next step: as much virtual time as should take STEP_WALL_MS, at most twice the last step. */
export function nextStepNs(stepNs, wallMs) {
  const fitting = BigInt(Math.floor(Number(stepNs) * Math.min(2, STEP_WALL_MS / Math.max(wallMs, 1))));
  const whole = (fitting / STEP_NS.grain) * STEP_NS.grain;
  return whole < STEP_NS.min ? STEP_NS.min : whole > STEP_NS.max ? STEP_NS.max : whole;
}
const MAX_BODY_BYTES = 128 * 1024;
const MAX_BUILDS = 4;
/** Unsent event-stream data above which the simulation waits for its viewer. */
const MAX_UNSENT_BYTES = 1_000_000;
/** Messages kept of the running session, for a page that connects again. */
const MAX_HISTORY = 10_000;

const STATIC_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  // Browsers only accept JSON modules (`import … with { type: "json" }`) with a JSON MIME type.
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

/** Successful builds kept on disk until evicted (oldest first). */
const builds = new Map();
/** The single active simulation (local, single-user). */
let active = null;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sendJson(response, status, body) {
  const text = JSON.stringify(body, (_key, value) => (typeof value === "bigint" ? value.toString() : value));
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(text);
}

async function readJson(request) {
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      throw Object.assign(new Error("Request body too large"), { status: 413 });
    }
    chunks.push(chunk);
  }
  try {
    return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
  } catch {
    throw Object.assign(new Error("Invalid JSON body"), { status: 400 });
  }
}

/** Rejects cross-origin and DNS-rebinding requests to the local API. */
function isSameOrigin(request, port) {
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  if (!allowedHosts.has(request.headers.host ?? "")) {
    return false;
  }
  const origin = request.headers.origin;
  return origin === undefined || allowedHosts.has(origin.replace(/^https?:\/\//, ""));
}

/** The examples in examples/, as GET /api/examples sends them. */
export async function loadExamples() {
  const entries = await readdir(EXAMPLES_DIR, { withFileTypes: true });
  const examples = [];
  for (const entry of entries.filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
    try {
      const meta = JSON.parse(await readFile(path.join(EXAMPLES_DIR, entry.name, "example.json"), "utf8"));
      // Most examples are one main.c; example.json lists the files of the others ("files"), in tab order.
      // "circuit" names another example whose circuit this one uses as it is.
      const { files: names = ["main.c"], circuit = entry.name, ...about } = meta;
      if (!/^[a-z0-9-]+$/.test(circuit)) {
        throw new Error(`${entry.name}: "circuit" must name an example folder`);
      }
      const files = await Promise.all(names.map(async (name) => ({ name, text: (await readFile(path.join(EXAMPLES_DIR, entry.name, name), "utf8")).replace(/\r\n/g, "\n") })));
      // Optional circuit for the workspace; parsed and validated in the browser.
      const diagram = await readFile(path.join(EXAMPLES_DIR, circuit, "diagram.json"), "utf8").catch(() => null);
      examples.push({ ...about, files, diagram });
    } catch {
      // Directories without a manifest are not offered in the UI.
    }
  }
  return examples.sort((a, b) => a.title.localeCompare(b.title));
}

async function toolchainInfo() {
  const gcc = await run(armTool("gcc"), ["--version"], { timeoutMs: 15_000 }).catch((error) => ({ code: -1, stdout: "", stderr: String(error) }));
  return {
    gcc: gcc.code === 0 ? gcc.stdout.split(/\r?\n/)[0] : null,
    gccPinned: lock["arm-none-eabi-gcc"].version,
    renodePinned: lock.renode.version,
    renodePath: renodeBinary(),
  };
}

/** Deletes the oldest builds beyond MAX_BUILDS, never the one being executed. */
async function evictBuilds() {
  for (const [id, build] of builds) {
    if (builds.size <= MAX_BUILDS) {
      break;
    }
    if (active?.buildId !== id) {
      builds.delete(id);
      await removeBuild(build.workDir);
    }
  }
}

// ---------------------------------------------------------------------------
// Simulation sessions
// ---------------------------------------------------------------------------

export class ActiveSimulation {
  constructor(buildId) {
    this.id = randomUUID();
    this.buildId = buildId;
    this.session = null;
    this.starting = null; // promise of `session`: rejected when the start fails or is stopped
    this.cancel = new AbortController(); // stops that start
    this.state = "starting";
    this.clients = new Set();
    this.history = []; // the newest messages as sent; the last one has the number lastId
    this.lastId = 0;
    this.leftId = 0; // lastId when the last viewer left
    this.loop = null;
    this.error = null;
  }

  /** Sends a message to every viewer. Messages are numbered 1, 2, 3, … (`id`), so that a page can ask for what it missed. */
  broadcast(message) {
    const payload = `data: ${JSON.stringify({ id: ++this.lastId, ...message })}\n\n`;
    this.history.push(payload);
    if (this.history.length > MAX_HISTORY) {
      this.history.splice(0, this.history.length - MAX_HISTORY);
    }
    for (const client of this.clients) {
      client.write(payload);
    }
  }

  /** Adds a viewer: first the messages after number `after` (0: all of them), then the new ones as they come. */
  connect(client, after) {
    if (after > 0) {
      // This page was connected before: that connection is broken, even if the network has not reported it yet.
      for (const old of this.clients) {
        old.destroy();
      }
    }
    const dropped = this.lastId - this.history.length;
    if (after < dropped) {
      client.write(`data: ${JSON.stringify({ id: dropped, type: "messages-missed", count: dropped - after })}\n\n`);
    }
    for (const payload of this.history.slice(Math.max(0, after - dropped))) {
      client.write(payload);
    }
    this.clients.add(client);
    client.on("close", () => {
      this.clients.delete(client);
      this.leftId = this.lastId;
    });
  }

  /**
   * Waits while nobody is connected and half of the history is new since then,
   * so that a page whose connection broke still gets everything it missed.
   */
  async viewerIsBack() {
    while (this.state === "running" && this.clients.size === 0 && this.lastId - this.leftId > MAX_HISTORY / 2) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  status(extra = {}) {
    this.broadcast({
      type: "session-status",
      state: this.state,
      virtualTimeNs: (this.session?.virtualTimeNs ?? 0n).toString(),
      ...extra,
    });
  }

  async start(elfPath) {
    this.status();
    try {
      this.starting = RenodeSession.start(elfPath, { signal: this.cancel.signal });
      this.session = await this.starting;
    } catch (error) {
      if (this.state === "stopped") {
        return; // stop() ended the start
      }
      this.state = "error";
      this.error = error.message;
      this.status({ message: `Execution engine failed to start: ${error.message}` });
      return;
    }
    if (this.state === "stopped") {
      return; // the start completed just as it was stopped: stop() closes the session
    }
    this.session.on("event", (event) => this.broadcast({ type: "simulator-event", event }));
    this.session.on("engine-log", (entry) => this.broadcast({ type: "engine-log", ...entry }));
    this.session.on("limit", (limit) => this.broadcast({ type: "session-limit", ...limit }));
    this.session.on("exit", () => {
      if (this.state !== "stopped") {
        this.state = "error";
        this.status({ message: "Renode exited unexpectedly." });
      }
    });
    // Replay power-on events collected while the platform loaded.
    for (const event of this.session.events) {
      this.broadcast({ type: "simulator-event", event });
    }
    this.state = "paused";
    this.status({ message: "Firmware loaded. CPU halted at reset." });
  }

  /** Advances virtual time in steps, paced to wall-clock time for display. */
  run() {
    if (this.state !== "paused" || !this.session) {
      return;
    }
    this.state = "running";
    this.status();
    const loop = async () => {
      const wallStart = performance.now();
      const virtualStart = this.session.virtualTimeNs;
      let step = STEP_NS.min;
      while (this.state === "running") {
        const stepStart = performance.now();
        try {
          await this.session.runFor(step);
        } catch (error) {
          if (this.state === "running") {
            this.state = "error";
            this.status({ message: error.message });
          }
          return;
        }
        step = nextStepNs(step, performance.now() - stepStart);
        // Real-time pacing: never let virtual time get ahead of wall time.
        const virtualElapsedMs = Number(this.session.virtualTimeNs - virtualStart) / 1e6;
        const wallElapsedMs = performance.now() - wallStart;
        this.status({ realTimeFactor: Math.min(1, virtualElapsedMs / wallElapsedMs) });
        this.session.events.length = 0; // sent above; a long run must not keep them all
        await this.viewersCaughtUp();
        await this.viewerIsBack();
        if (virtualElapsedMs > wallElapsedMs) {
          await new Promise((resolve) => setTimeout(resolve, virtualElapsedMs - wallElapsedMs));
        }
      }
    };
    this.loop = loop();
  }

  /**
   * Waits while a viewer has much left to receive. A program that changes a lot
   * then runs more slowly instead of filling the memory with unsent messages.
   */
  async viewersCaughtUp() {
    while (this.state === "running" && [...this.clients].some((client) => client.writableLength > MAX_UNSENT_BYTES)) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  async pause() {
    if (this.state === "running") {
      this.state = "paused";
      await this.loop;
      this.status();
    }
  }

  async reset() {
    const wasRunning = this.state === "running";
    await this.pause();
    if (this.state !== "paused") {
      return;
    }
    await this.session.reset();
    this.broadcast({ type: "mcu-reset", virtualTimeNs: this.session.virtualTimeNs.toString() });
    if (wasRunning) {
      this.run();
    } else {
      this.status({ message: "MCU reset. CPU halted at reset." });
    }
  }

  async input(name, pressed) {
    const mapping = BOARD_INPUTS[name];
    if (!mapping) {
      throw Object.assign(new Error(`Unknown board input: ${name}`), { status: 400 });
    }
    if (!this.session || this.state === "stopped" || this.state === "error") {
      throw Object.assign(new Error("No running simulation"), { status: 409 });
    }
    // LaunchPad switches short the pin to ground when pressed and leave it
    // open when released (the firmware must enable the internal pull-up).
    await this.session.setExternalInput(mapping.port, mapping.pin, pressed ? false : null);
    this.broadcast({ type: "board-input", input: name, pressed, virtualTimeNs: this.session.virtualTimeNs.toString() });
  }

  /**
   * Drives a GPIO pin from the external circuit (wired parts in the
   * workspace): "low" / "high" drive the pin, "release" leaves it undriven.
   */
  async drivePin(pinId, level) {
    const match = /^P([A-F])([0-7])$/.exec(String(pinId));
    if (!match || !["low", "high", "release"].includes(level)) {
      throw Object.assign(new Error(`Invalid external drive: ${pinId}=${level}`), { status: 400 });
    }
    if (!this.session || this.state === "stopped" || this.state === "error") {
      throw Object.assign(new Error("No running simulation"), { status: 409 });
    }
    await this.session.setExternalInput(match[1], Number(match[2]), level === "release" ? null : level === "high");
    this.broadcast({ type: "external-drive", pin: pinId, level, virtualTimeNs: this.session.virtualTimeNs.toString() });
  }

  /**
   * Applies the workspace circuit's inputs before the CPU first runs, so the
   * firmware never observes an unconnected input that the circuit drives.
   * `drives`: { PB1: "low" }, `analog`: { PE3: 1.65 }, `temperature`: 25.
   */
  async applyInitialInputs({ drives, analog, temperature } = {}) {
    for (const [pin, level] of Object.entries(drives ?? {})) {
      await this.drivePin(pin, String(level));
    }
    for (const [pin, volts] of Object.entries(analog ?? {})) {
      await this.analog(pin, volts === null ? null : Number(volts));
    }
    if (temperature !== undefined && temperature !== null) {
      await this.temperature(Number(temperature));
    }
  }

  /** Applies an external analog voltage (potentiometer wiper) to an AIN pin; null disconnects it. */
  async analog(pinId, volts) {
    const valid = ANALOG_INPUTS[pinId] !== undefined
      && (volts === null || (Number.isFinite(volts) && volts >= ANALOG_LIMITS.minVolts && volts <= ANALOG_LIMITS.maxVolts));
    if (!valid) {
      throw Object.assign(new Error(`Invalid analog input: ${pinId}=${volts}`), { status: 400 });
    }
    if (!this.session || this.state === "stopped" || this.state === "error") {
      throw Object.assign(new Error("No running simulation"), { status: 409 });
    }
    await this.session.setAnalogInput(pinId, volts);
    this.broadcast({ type: "analog-input", pin: pinId, volts, virtualTimeNs: this.session.virtualTimeNs.toString() });
  }

  /** Sets the die temperature seen by the ADC temperature sensor. */
  async temperature(celsius) {
    if (!(Number.isFinite(celsius) && celsius >= ANALOG_LIMITS.minCelsius && celsius <= ANALOG_LIMITS.maxCelsius)) {
      throw Object.assign(new Error(`Invalid temperature: ${celsius}`), { status: 400 });
    }
    if (!this.session || this.state === "stopped" || this.state === "error") {
      throw Object.assign(new Error("No running simulation"), { status: 409 });
    }
    await this.session.setDieTemperature(celsius);
    this.broadcast({ type: "die-temperature", celsius, virtualTimeNs: this.session.virtualTimeNs.toString() });
  }

  /** Ends the simulation, also while Renode still starts, and waits until Renode is gone. */
  async stop() {
    const previous = this.state;
    this.state = "stopped";
    if (previous === "starting") {
      this.cancel.abort();
    }
    await this.loop;
    const session = await this.starting?.catch(() => null);
    await session?.close();
    if (previous !== "stopped") {
      this.status({ message: "Simulation stopped." });
    }
    for (const client of this.clients) {
      client.end();
    }
    this.clients.clear();
  }
}

// ---------------------------------------------------------------------------
// HTTP routing
// ---------------------------------------------------------------------------

async function handleApi(request, response, url) {
  const parts = url.pathname.split("/").filter(Boolean); // ["api", ...]

  if (request.method === "GET" && url.pathname === "/api/health") {
    return sendJson(response, 200, {
      ok: true,
      mode: "local-trusted",
      isolation: "Child processes with time/size limits. No container sandbox: local development only.",
      toolchain: await toolchainInfo(),
    });
  }

  if (request.method === "GET" && url.pathname === "/api/examples") {
    return sendJson(response, 200, { examples: await loadExamples() });
  }

  if (request.method === "POST" && url.pathname === "/api/build") {
    const body = await readJson(request);
    // { files: [{ name, text }] }, or { source } for a project that is one main.c.
    const files = body.files ?? (typeof body.source === "string" ? [{ name: "main.c", text: body.source }] : null);
    const problem = files ? checkProject(files) : "Expected { files: [{ name, text }] } or { source: string }";
    if (problem) {
      return sendJson(response, 400, { error: problem });
    }
    const started = performance.now();
    const result = await compileFirmware(files);
    const durationMs = Math.round(performance.now() - started);
    if (!result.ok) {
      await removeBuild(result.workDir);
      return sendJson(response, 200, {
        ok: false, error: result.error, diagnostics: result.diagnostics, log: result.log, durationMs,
      });
    }
    const buildId = randomUUID();
    builds.set(buildId, result);
    await evictBuilds();
    return sendJson(response, 200, {
      ok: true, buildId, diagnostics: result.diagnostics, log: result.log, elf: result.elf, durationMs,
    });
  }

  if (request.method === "POST" && url.pathname === "/api/sessions") {
    const body = await readJson(request);
    const build = builds.get(body.buildId);
    if (!build) {
      return sendJson(response, 404, { error: "Unknown or expired build. Compile again." });
    }
    // One simulation at a time. While this request waits for the old one to end, another
    // request may start its own: that is then the old one.
    while (active) {
      const previous = active;
      await previous.stop();
      if (active === previous) {
        active = null;
      }
    }
    active = new ActiveSimulation(body.buildId);
    const simulation = active;
    const inputs = body.inputs && typeof body.inputs === "object" ? body.inputs : {};
    simulation.start(build.elfPath).then(async () => {
      if (simulation.state !== "paused") {
        return;
      }
      try {
        await simulation.applyInitialInputs(inputs);
      } catch (error) {
        simulation.status({ message: `Circuit inputs not applied: ${error.message}` });
      }
      if (body.autoRun && simulation.state === "paused") {
        simulation.run();
      }
    });
    return sendJson(response, 201, { sessionId: simulation.id });
  }

  if (parts[1] === "sessions" && parts[2]) {
    const simulation = active?.id === parts[2] ? active : null;
    if (!simulation) {
      return sendJson(response, 404, { error: "Unknown session" });
    }

    if (request.method === "GET" && !parts[3]) {
      return sendJson(response, 200, { state: simulation.state });
    }

    if (request.method === "GET" && parts[3] === "events") {
      response.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
      });
      // ?after=N: the page was connected before and has the messages up to number N.
      const after = Number(url.searchParams.get("after"));
      simulation.connect(response, Number.isSafeInteger(after) && after > 0 ? after : 0);
      return;
    }

    if (request.method === "POST" && parts[3] === "control") {
      const { action } = await readJson(request);
      switch (action) {
      case "run": simulation.run(); break;
      case "pause": await simulation.pause(); break;
      case "reset": await simulation.reset(); break;
      case "stop":
        await simulation.stop();
        if (active === simulation) {
          active = null;
        }
        break;
      default:
        return sendJson(response, 400, { error: `Unknown action: ${action}` });
      }
      return sendJson(response, 200, { state: simulation.state });
    }

    if (request.method === "POST" && parts[3] === "input") {
      const body = await readJson(request);
      if (body.analog !== undefined) {
        await simulation.analog(String(body.analog), body.volts === null ? null : Number(body.volts));
      } else if (body.temperature !== undefined) {
        await simulation.temperature(Number(body.temperature));
      } else if (body.pin !== undefined) {
        await simulation.drivePin(String(body.pin), String(body.level));
      } else {
        await simulation.input(String(body.input), Boolean(body.pressed));
      }
      return sendJson(response, 200, { ok: true });
    }
  }

  return sendJson(response, 404, { error: "Not found" });
}

async function handleStatic(request, response, url) {
  const relative = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, "");
  const file = path.resolve(WEB_DIR, relative);
  if (!file.startsWith(WEB_DIR + path.sep)) {
    response.writeHead(403).end();
    return;
  }
  try {
    const body = await readFile(file);
    response.writeHead(200, {
      "content-type": STATIC_TYPES[path.extname(file)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    response.end(body);
  } catch {
    response.writeHead(404, { "content-type": "text/plain" }).end("Not found");
  }
}

export function createServer({ port }) {
  return http.createServer(async (request, response) => {
    const url = new URL(request.url, `http://${HOST}:${port}`);
    try {
      if (url.pathname.startsWith("/api/")) {
        if (!isSameOrigin(request, port)) {
          return sendJson(response, 403, { error: "Cross-origin requests are not allowed" });
        }
        return await handleApi(request, response, url);
      }
      return await handleStatic(request, response, url);
    } catch (error) {
      if (!response.headersSent) {
        sendJson(response, error.status ?? 500, { error: error.message });
      } else {
        response.end();
      }
    }
  });
}

/**
 * Removes build/session directories left behind by servers that did not
 * shut down cleanly (e.g. killed processes). Only directories older than
 * `maxAgeMs` are touched, so concurrently running instances are unaffected.
 */
export async function sweepStaleTempDirs(maxAgeMs = 6 * 60 * 60 * 1000) {
  const root = os.tmpdir();
  let removed = 0;
  for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || !/^tm4c-(build|session)-/.test(entry.name)) {
      continue;
    }
    const dir = path.join(root, entry.name);
    const info = await stat(dir).catch(() => null);
    if (info && Date.now() - info.mtimeMs > maxAgeMs) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      removed++;
    }
  }
  return removed;
}

export async function shutdown() {
  await active?.stop();
  active = null;
  for (const build of builds.values()) {
    await removeBuild(build.workDir);
  }
  builds.clear();
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const portIndex = process.argv.indexOf("--port");
  const port = Number(portIndex > 0 ? process.argv[portIndex + 1] : process.env.PORT ?? 5123);
  if (process.env.HOST && process.env.HOST !== HOST) {
    console.error(`Refusing to bind to ${process.env.HOST}: this server is for local, trusted use only (${HOST}).`);
    process.exit(1);
  }
  const swept = await sweepStaleTempDirs();
  if (swept) {
    console.log(`Removed ${swept} stale build/session director${swept === 1 ? "y" : "ies"} from earlier runs.`);
  }
  const server = createServer({ port });
  // Only start-up errors are explained here; later server errors behave as before.
  const listenFailed = (error) => {
    if (error.code === "EADDRINUSE") {
      console.error(`Port ${port} on ${HOST} is already in use, perhaps by a simulator that is still running `
        + `(open http://${HOST}:${port}/ to check, or press Ctrl+C in its terminal).`);
      console.error("To use another port: `$env:PORT = 5200; npm start` in PowerShell, or `PORT=5200 npm start` in bash.");
    } else {
      console.error(`Could not listen on ${HOST}:${port}: ${error.message}`);
    }
    process.exit(1);
  };
  server.once("error", listenFailed);
  server.listen(port, HOST, () => {
    server.off("error", listenFailed);
    console.log(`TM4C123 Simulator running at http://${HOST}:${port}/ (local trusted mode)`);
  });
  const exit = async () => {
    server.close();
    await shutdown();
    process.exit(0);
  };
  process.on("SIGINT", exit);
  process.on("SIGTERM", exit);
}
