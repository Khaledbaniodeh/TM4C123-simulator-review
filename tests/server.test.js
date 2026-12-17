/*
 * Orchestrator API tests: HTTP build endpoint, session lifecycle, and the
 * Server-Sent Events stream carrying real simulator events.
 */
import assert from "node:assert/strict";
import { subscribe } from "node:diagnostics_channel";
import { EventEmitter } from "node:events";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import { RenodeSession } from "../apps/orchestrator/src/renode-session.js";
import { ActiveSimulation, createServer, nextStepNs, shutdown } from "../apps/orchestrator/src/server.js";
import { exampleSource, fixtureSource } from "./helpers.js";

let server;
let base;

/** Every process the server has started, with the number of Renode processes that were still there at that moment. */
const started = [];
subscribe("child_process", ({ process }) => started.push({ process, besides: renodes().length }));
const isRenode = ({ process }) => process.spawnargs?.includes("--disable-gui");
const renodes = () => started.filter((s) => isRenode(s) && s.process.pid && s.process.exitCode === null && s.process.signalCode === null);

async function post(path, body, headers = {}) {
  const response = await fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

/** Collects SSE messages (those after number `after`) until `predicate` matches or the timeout expires. */
async function waitForMessage(sessionId, predicate, timeoutMs = 60_000, after = 0) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const messages = [];
  try {
    const response = await fetch(`${base}/api/sessions/${sessionId}/events${after ? `?after=${after}` : ""}`, { signal: controller.signal });
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      let index;
      while ((index = buffer.indexOf("\n\n")) >= 0) {
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (frame.startsWith("data: ")) {
          const message = JSON.parse(frame.slice(6));
          messages.push(message);
          if (predicate(message, messages)) {
            return { message, messages };
          }
        }
      }
    }
  } catch (error) {
    if (error.name !== "AbortError") {
      throw error;
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
  const last = messages.filter((m) => m.type !== "session-status").slice(-8).map((m) => JSON.stringify(m.event ?? m));
  throw new Error(`Timed out waiting for message; received ${messages.length} messages, the last ones:\n${last.join("\n")}`);
}

const pf1 = (level) => (m) =>
  m.type === "simulator-event" && m.event.type === "digital-pin-changed" && m.event.pin.pinId === "PF1" && m.event.level === level;

/** Matches `predicate` only for messages that arrive after the first `marker` message. */
const following = (marker, predicate) => (m, messages) => {
  const markerIndex = messages.findIndex(marker);
  return markerIndex >= 0 && messages.length - 1 > markerIndex && predicate(m);
};

describe("orchestrator API", { timeout: 300_000 }, () => {
  before(async () => {
    server = createServer({ port: 0 });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    server.close();
    // Recreate with the real port so same-origin checks match the Host header.
    server = createServer({ port });
    await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    await shutdown();
    await new Promise((resolve) => server.close(resolve));
  });

  it("serves the workspace and the example catalog", async () => {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<title>TM4C123 Simulator<\/title>/);
    const { examples } = await (await fetch(`${base}/api/examples`)).json();
    const ids = examples.map((example) => example.id);
    for (const id of ["gpiof-red-led", "gpiof-led-off", "gpiof-blink", "sw1-red-led", "switch-interrupts", "systick-blink", "timer1a-prescaled", "three-timers", "lab-gpio-interrupts", "lab-systick-timer", "lcd1602-hello", "adc-potentiometer", "adc-temperature", "lab8-lcd"]) {
      assert.ok(ids.includes(id), `missing example ${id}`);
    }
    assert.ok(examples.every((example) => /^main\.[cs]$/.test(example.files[0].name) && /\bmain\b/.test(example.files[0].text)));
    assert.deepEqual(examples.find((example) => example.id === "lab8-lcd").files.map((file) => file.name), ["main.c", "lcd.c", "lcd.h"]);
  });

  it("rejects cross-origin API requests", async () => {
    const response = await post("/api/build", { source: "int main(void){for(;;){}}" }, { origin: "http://evil.example" });
    assert.equal(response.status, 403);
  });

  it("returns real compiler diagnostics for invalid source", async () => {
    const { status, body } = await post("/api/build", { source: await fixtureSource("compile-error.c") });
    assert.equal(status, 200);
    assert.equal(body.ok, false);
    assert.equal(body.buildId, undefined);
    assert.ok(body.diagnostics.some((d) => d.severity === "error" && d.file === "main.c"));
  });

  it("builds a project of several files, and refuses one it cannot build safely", async () => {
    const { examples } = await (await fetch(`${base}/api/examples`)).json();
    const { files } = examples.find((example) => example.id === "lab8-lcd");
    const built = await post("/api/build", { files });
    assert.equal(built.status, 200);
    assert.equal(built.body.ok, true, built.body.log);
    assert.deepEqual(built.body.diagnostics, []);
    for (const [refused, reason] of [
      [[{ name: "../main.c", text: "" }], /File names need/],
      [[{ name: "-o.c", text: "" }], /File names need/],
      [[...files, { name: "TM4C123.h", text: "" }], /provided by the simulator/],
      [[{ name: "lcd.h", text: "" }], /no \.c or \.s file/],
      [[], /at least one file/],
      ["main.c", /at least one file/],
    ]) {
      const { status, body } = await post("/api/build", { files: refused });
      assert.equal(status, 400, JSON.stringify(refused));
      assert.match(body.error, reason);
    }
    assert.equal((await post("/api/build", {})).status, 400);
  });

  it("builds, runs, streams PF1 HIGH, resets, and stops", async () => {
    const build = await post("/api/build", { source: await exampleSource("gpiof-red-led") });
    assert.equal(build.body.ok, true);
    assert.equal(build.body.elf.machine, "ARM");

    const started = await post("/api/sessions", { buildId: build.body.buildId, autoRun: true });
    assert.equal(started.status, 201);
    const { sessionId } = started.body;

    const high = await waitForMessage(sessionId, pf1(1));
    assert.equal(high.message.event.drive, "output");
    assert.ok(high.messages.some((m) => m.type === "simulator-event" && m.event.type === "clock-gate-changed"));

    const reset = await post(`/api/sessions/${sessionId}/control`, { action: "reset" });
    assert.equal(reset.status, 200);
    // The stream replays history on connect, so match events after the reset.
    const isResetSnapshot = (m) =>
      m.type === "simulator-event" && m.event.type === "port-snapshot" && m.event.peripheral === "GPIOF" && m.event.cause === "reset";
    const rerun = await waitForMessage(sessionId, following(isResetSnapshot, pf1(1)));
    assert.ok(rerun.message, "firmware drives PF1 HIGH again after reset");
    const snapshot = rerun.messages.find(isResetSnapshot);
    assert.equal(snapshot.event.pins.find((p) => p.pinId === "PF1").state, "floating", "reset returns PF1 to floating");

    const stopped = await post(`/api/sessions/${sessionId}/control`, { action: "stop" });
    assert.equal(stopped.body.state, "stopped");
  });

  it("Stop while Renode starts ends it, however far it has loaded", async () => {
    const build = await post("/api/build", { source: await exampleSource("gpiof-red-led") });
    for (const wait of [0, 20, 300, 1_500, 4_000]) {
      const { body } = await post("/api/sessions", { buildId: build.body.buildId, autoRun: true });
      await new Promise((resolve) => setTimeout(resolve, wait));
      const asked = performance.now();
      const stopped = await post(`/api/sessions/${body.sessionId}/control`, { action: "stop" });
      assert.deepEqual([stopped.status, stopped.body.state], [200, "stopped"]);
      assert.ok(performance.now() - asked < 3_000, "Stop does not wait until Renode has started");
      assert.equal(renodes().length, 0, `Renode is gone when a Stop after ${wait} ms is answered`);
      assert.equal((await fetch(`${base}/api/sessions/${body.sessionId}`)).status, 404);
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    assert.equal(renodes().length, 0, "and none appears later");
  });

  it("Run, Stop, Run at once, and several Runs at once, leave one Renode: that of the last Run", async () => {
    const build = await post("/api/build", { source: await exampleSource("gpiof-red-led") });
    const run = () => post("/api/sessions", { buildId: build.body.buildId, autoRun: true });
    const before = started.length;

    const first = await run();
    const [, second] = await Promise.all([post(`/api/sessions/${first.body.sessionId}/control`, { action: "stop" }), run()]);
    await waitForMessage(second.body.sessionId, pf1(1));
    assert.equal(renodes().length, 1);

    // Four more, while that one runs: each replaces the one before it.
    const runs = await Promise.all([run(), run(), run(), run()]);
    assert.deepEqual(runs.map(({ status }) => status), [201, 201, 201, 201]);
    const states = await Promise.all(runs.map(async ({ body }) => (await fetch(`${base}/api/sessions/${body.sessionId}`)).status));
    assert.deepEqual(states.toSorted(), [200, 404, 404, 404], "one session is left");
    const last = runs[states.indexOf(200)].body.sessionId;
    await waitForMessage(last, pf1(1));
    assert.equal(renodes().length, 1);

    const stops = await Promise.all([1, 2].map(() => post(`/api/sessions/${last}/control`, { action: "stop" })));
    assert.ok(stops.every(({ status }) => status === 200 || status === 404));
    assert.equal(renodes().length, 0);
    const besides = started.slice(before).filter(isRenode).map((s) => s.besides);
    assert.ok(besides.length >= 3 && besides.every((n) => n === 0), `Renode processes at each start: ${besides}`);
  });

  it("a start that completes after Stop is closed and never runs", async (t) => {
    let complete;
    t.mock.method(RenodeSession, "start", () => new Promise((resolve) => { complete = resolve; }));
    let closed = 0;
    const late = Object.assign(new EventEmitter(), { events: [], virtualTimeNs: 0n, close: async () => { closed++; } });
    const simulation = new ActiveSimulation("build");
    const starting = simulation.start("main.elf");
    const stopping = simulation.stop();
    complete(late);
    await Promise.all([starting, stopping]);
    simulation.run();
    assert.equal(simulation.state, "stopped");
    assert.ok(closed > 0, "its Renode is closed");
    const states = simulation.history.map((payload) => JSON.parse(payload.slice("data: ".length)).state);
    assert.deepEqual(states, ["starting", "stopped"]);
  });

  it("a viewer that stops reading slows the simulation instead of filling the memory, and Stop still answers", async () => {
    // Three LEDs changing about 60 times per ms each: every change is reported.
    const build = await post("/api/build", { source: `#include "TM4C123.h"
int main(void)
{
    SYSCTL->RCGCGPIO |= (1u << 5);
    while ((SYSCTL->PRGPIO & (1u << 5)) == 0u) { }
    GPIOF->DIR |= 0x0Eu; GPIOF->DEN |= 0x0Eu;
    for (;;) { GPIOF->DATA ^= 0x0Eu; for (volatile uint32_t i = 0u; i < 100u; i++) { } }
}
` });
    assert.equal(build.body.ok, true, build.body.log);
    const { body } = await post("/api/sessions", { buildId: build.body.buildId, autoRun: true });
    const unread = await new Promise((resolve, reject) => {
      http.get(`${base}/api/sessions/${body.sessionId}/events`, resolve).on("error", reject);
    });
    await waitForMessage(body.sessionId, pf1(1));
    await new Promise((resolve) => setTimeout(resolve, 8_000));

    const asked = performance.now();
    const stopped = await post(`/api/sessions/${body.sessionId}/control`, { action: "stop" });
    assert.equal(stopped.body.state, "stopped");
    assert.ok(performance.now() - asked < 5_000, "Stop is answered while the simulation waits");
    let bytes = 0;
    for await (const chunk of unread) {
      bytes += chunk.length;
    }
    // About 100 MB without the limit; here at most the limit, one run step, and the socket buffers.
    assert.ok(bytes > 1_000_000 && bytes < 20_000_000, `${bytes} bytes were waiting`);
  });

  it("example B streams PF1 LOW and never HIGH", async () => {
    const build = await post("/api/build", { source: await exampleSource("gpiof-led-off") });
    const { body } = await post("/api/sessions", { buildId: build.body.buildId, autoRun: true });
    const low = await waitForMessage(body.sessionId, pf1(0));
    assert.equal(low.message.event.drive, "output");
    // Let it run a little longer, then confirm no HIGH appeared.
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    const all = await waitForMessage(body.sessionId, (m) => m.type === "session-status" && m.state === "running" && BigInt(m.virtualTimeNs) > 100_000_000n);
    assert.equal(all.messages.filter(pf1(1)).length, 0);
    await post(`/api/sessions/${body.sessionId}/control`, { action: "stop" });
  });

  it("a page whose connection broke follows the same run from where it stopped", async () => {
    const build = await post("/api/build", { source: await exampleSource("gpiof-blink") });
    assert.equal(build.body.ok, true, build.body.log);
    const { body } = await post("/api/sessions", { buildId: build.body.buildId, autoRun: true });
    const session = `/api/sessions/${body.sessionId}`;
    const first = await waitForMessage(body.sessionId, pf1(1)); // closes its connection on return
    const last = first.messages.at(-1).id;
    const about = await fetch(base + session);
    assert.deepEqual([about.status, await about.json()], [200, { state: "running" }]);

    await new Promise((resolve) => setTimeout(resolve, 2_000)); // the firmware goes on unseen
    const second = await waitForMessage(body.sessionId, (m) => m.id >= last + 40, 60_000, last);
    const received = [...first.messages, ...second.messages];
    assert.deepEqual(received.map((m) => m.id), received.map((_, i) => i + 1), "each message once, in order");
    const whole = await waitForMessage(body.sessionId, (m) => m.id === received.length);
    assert.deepEqual(received, whole.messages, "the same as without the break");

    await post(`${session}/control`, { action: "stop" });
    for (const path of [session, `${session}/events?after=${last}`]) {
      assert.equal((await fetch(base + path)).status, 404, "the run has ended");
    }
  });

  it("forwards SW1 presses to the GPIO model", async () => {
    const build = await post("/api/build", { source: await exampleSource("sw1-red-led") });
    const { body } = await post("/api/sessions", { buildId: build.body.buildId, autoRun: true });
    await waitForMessage(body.sessionId, pf1(0));
    const pressed = await post(`/api/sessions/${body.sessionId}/input`, { input: "SW1", pressed: true });
    assert.equal(pressed.status, 200);
    await waitForMessage(body.sessionId, pf1(1));
    await post(`/api/sessions/${body.sessionId}/input`, { input: "SW1", pressed: false });
    await waitForMessage(body.sessionId, following((m) => m.type === "board-input" && !m.pressed, pf1(0)));
    const unknown = await post(`/api/sessions/${body.sessionId}/input`, { input: "SW9", pressed: true });
    assert.equal(unknown.status, 400);
    await post(`/api/sessions/${body.sessionId}/control`, { action: "stop" });
  });

  it("drives external circuit inputs on any GPIO pin (example F: PA6 button -> PA7 LED)", async () => {
    const pa7 = (level) => (m) =>
      m.type === "simulator-event" && m.event.type === "digital-pin-changed" && m.event.pin.pinId === "PA7" && m.event.level === level;
    const build = await post("/api/build", { source: await exampleSource("external-led-button") });
    assert.equal(build.body.ok, true, build.body.log);
    const { body } = await post("/api/sessions", { buildId: build.body.buildId, autoRun: true });
    await waitForMessage(body.sessionId, pa7(0));

    const press = await post(`/api/sessions/${body.sessionId}/input`, { pin: "PA6", level: "low" });
    assert.equal(press.status, 200);
    await waitForMessage(body.sessionId, following((m) => m.type === "external-drive" && m.level === "low", pa7(1)));

    await post(`/api/sessions/${body.sessionId}/input`, { pin: "PA6", level: "release" });
    await waitForMessage(body.sessionId, following((m) => m.type === "external-drive" && m.level === "release", pa7(0)));

    const invalid = await post(`/api/sessions/${body.sessionId}/input`, { pin: "PG9", level: "low" });
    assert.equal(invalid.status, 400);
    await post(`/api/sessions/${body.sessionId}/control`, { action: "stop" });
  });

  it("a turned knob changes the LED of firmware that polls the ADC in about a second (Lab 9 example 1 as written)", async () => {
    // Polling runs at ~0.01x real time: with a fixed 50 ms step the LED followed the knob after about 10 s.
    const pf3 = (level) => (m) => m.type === "simulator-event" && m.event.type === "digital-pin-changed" && m.event.pin.pinId === "PF3" && m.event.level === level;
    const build = await post("/api/build", { source: await fixtureSource("encs4110/adc-example1.c") });
    assert.equal(build.body.ok, true, build.body.log);
    const { body } = await post("/api/sessions", { buildId: build.body.buildId, autoRun: true, inputs: { analog: { PE3: 2.64 } } });
    await waitForMessage(body.sessionId, pf3(1));
    await new Promise((resolve) => setTimeout(resolve, 2_000)); // past the first steps, as when a student turns the knob

    const delays = [];
    for (const [volts, level] of [[0.66, 0], [2.5, 1], [0.7, 0]]) {
      const turned = performance.now();
      const changed = waitForMessage(body.sessionId, following((m) => m.type === "analog-input" && m.volts === volts, pf3(level)));
      assert.equal((await post(`/api/sessions/${body.sessionId}/input`, { analog: "PE3", volts })).status, 200);
      await changed;
      delays.push(Math.round(performance.now() - turned));
    }
    await post(`/api/sessions/${body.sessionId}/control`, { action: "stop" });
    console.log(`::notice title=Lab 9 knob to LED (real ms)::${delays.join(", ")}`);
    assert.ok(Math.max(...delays) < 2_000, `knob to LED took ${delays.join(", ")} ms`);
  });
});

describe("simulation step", () => {
  const ms = (value) => BigInt(value * 1_000_000);

  it("is short in real time for slow firmware and long for fast firmware", () => {
    assert.equal(nextStepNs(ms(50), 5_000), ms(1.5), "0.01x real time: 150 ms of wall time");
    assert.equal(nextStepNs(ms(1.5), 150), ms(1.5), "stays where it fits");
    assert.equal(nextStepNs(ms(0.5), 5), ms(1), "grows at most twofold per step");
    assert.equal(nextStepNs(ms(50), 20), ms(50), "never above 50 ms");
    assert.equal(nextStepNs(ms(0.5), 60_000), ms(0.5), "never below 0.5 ms");
    assert.equal(nextStepNs(ms(1.5), 140) % 100_000n, 0n, "whole 0.1 ms steps");
    assert.equal(nextStepNs(ms(50), 0), ms(50));
  });
});
