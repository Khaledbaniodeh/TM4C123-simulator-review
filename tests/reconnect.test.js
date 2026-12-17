/*
 * A page whose connection broke gets the messages it missed, each one once
 * and in order. Session bookkeeping with a stand-in for Renode; the same
 * over HTTP with real firmware is in server.test.js, and in the browser in
 * e2e/reconnect.spec.js.
 */
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { it } from "node:test";
import { ActiveSimulation } from "../apps/orchestrator/src/server.js";

/** An event-stream response that keeps the messages written to it. */
class Viewer extends EventEmitter {
  messages = [];
  writableLength = 0;
  write(payload) {
    assert.match(payload, /^data: .*\n\n$/);
    this.messages.push(JSON.parse(payload.slice(6)));
  }
  end() {
    this.emit("close");
  }
  destroy() {
    this.emit("close");
  }
  get ids() {
    return this.messages.map((message) => message.id);
  }
}

const numbers = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

it("numbers the messages and sends a returning page only those after its last one", () => {
  const simulation = new ActiveSimulation("build");
  const page = new Viewer();
  simulation.connect(page, 0);
  simulation.broadcast({ type: "one" });
  simulation.broadcast({ type: "two" });
  assert.deepEqual(page.messages, [{ id: 1, type: "one" }, { id: 2, type: "two" }]);

  page.destroy();
  simulation.broadcast({ type: "three" });
  const again = new Viewer();
  simulation.connect(again, 2);
  simulation.broadcast({ type: "four" });
  assert.deepEqual(again.messages, [{ id: 3, type: "three" }, { id: 4, type: "four" }]);
  assert.deepEqual(page.ids, [1, 2], "nothing more is sent to the broken connection");

  const nothingMissed = new Viewer();
  simulation.connect(nothingMissed, 4);
  assert.deepEqual(nothingMissed.ids, []);
});

it("a returning page replaces its broken connection, which the server may not have noticed", () => {
  const simulation = new ActiveSimulation("build");
  const broken = new Viewer();
  simulation.connect(broken, 0);
  simulation.broadcast({ type: "one" });
  const page = new Viewer();
  simulation.connect(page, 1);
  simulation.broadcast({ type: "two" });
  assert.deepEqual([broken.ids, page.ids, simulation.clients.size], [[1], [2], 1]);
});

it("says how many messages are missing when they are no longer kept", () => {
  const simulation = new ActiveSimulation("build");
  for (let i = 0; i < 10_050; i++) {
    simulation.broadcast({ type: "event" });
  }
  const page = new Viewer();
  simulation.connect(page, 20);
  assert.deepEqual(page.messages[0], { id: 50, type: "messages-missed", count: 30 });
  assert.deepEqual(page.ids, numbers(50, 10_050));
  const recent = new Viewer();
  simulation.connect(recent, 10_040);
  assert.deepEqual(recent.ids, numbers(10_041, 10_050));
});

it("the simulation waits for a disconnected page before it would miss anything, and goes on when it is back", async () => {
  const simulation = new ActiveSimulation("build");
  simulation.session = {
    events: [],
    virtualTimeNs: 0n,
    async runFor(ns) { // 400 events per step
      this.virtualTimeNs += BigInt(ns);
      for (let i = 0; i < 400; i++) {
        simulation.broadcast({ type: "event" });
      }
    },
    async close() {},
  };
  simulation.state = "paused";
  const page = new Viewer();
  simulation.connect(page, 0);
  simulation.run();
  while (simulation.lastId < 1_000) {
    await pause(5);
  }
  page.destroy();
  const left = simulation.lastId;

  let seen;
  do {
    seen = simulation.lastId;
    await pause(400);
  } while (simulation.lastId !== seen);
  assert.equal(simulation.state, "running");
  assert.ok(seen - left > 5_000 && seen - left < 6_000, `waits after ${seen - left} unseen messages`);

  const again = new Viewer();
  simulation.connect(again, page.ids.at(-1));
  while (simulation.lastId < seen + 1_000) {
    await pause(5);
  }
  await simulation.stop();
  assert.deepEqual([...page.ids, ...again.ids], numbers(1, simulation.lastId), "every message once, in order");
});
