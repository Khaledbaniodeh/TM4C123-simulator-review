/*
 * The controls of the potentiometer and the resistor, as pure modules: the
 * resistor's unit and color bands, the knob's position while it is dragged,
 * the rate at which a turning knob sends its voltage, and how the console
 * shows it. In the browser with real firmware: e2e/component-controls.spec.js.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LatestSender } from "../apps/web/latest-sender.js";
import { ConsoleLog, DEFAULT_FILTER, consoleRows } from "../apps/web/console-log.js";
import { evaluateAnalog } from "../apps/web/workspace/analog.js";
import { parseDiagram } from "../apps/web/workspace/diagram.js";
import { CATALOG, RESISTOR_VALUES, formatOhms, resistorBands } from "../apps/web/workspace/parts.js";

describe("resistor value", () => {
  it("is shown with its unit", () => {
    assert.deepEqual(RESISTOR_VALUES.map(formatOhms), ["220 Ω", "330 Ω", "470 Ω", "1 kΩ", "4.7 kΩ", "10 kΩ"]);
    assert.equal(formatOhms("1000"), "1 kΩ"); // as Wokwi stores it
    assert.equal(formatOhms("1M"), "1 MΩ");
    assert.equal(formatOhms("?"), "?"); // not a resistance: shown as it was saved
  });

  it("has the bands of the color code", () => {
    const expected = {
      220: "red red brown gold",
      330: "orange orange brown gold",
      470: "yellow violet brown gold",
      "1k": "brown black red gold",
      "4.7k": "yellow violet red gold",
      "10k": "brown black orange gold",
      4.7: "yellow violet gold gold",
      "1M": "brown black green gold",
    };
    for (const [value, bands] of Object.entries(expected)) {
      assert.equal(resistorBands(value)?.join(" "), bands, value);
    }
    assert.equal(resistorBands("4750"), null, "two digits cannot show this value");
    assert.equal(resistorBands("abc"), null);
  });

  it("is drawn with those bands", () => {
    const drawn = (value) => [...CATALOG.resistor.render({ attrs: { value } }).matchAll(/data-color="(\w+)"/g)].map((m) => m[1]).join(" ");
    assert.equal(drawn("220"), "red red brown gold");
    assert.equal(drawn("4.7k"), "yellow violet red gold");
    assert.match(CATALOG.resistor.render({ attrs: { value: "4.7k" } }), />4\.7 kΩ</);
    assert.equal(drawn('"><b>'), ""); // a value from a file is text, never markup
    assert.doesNotMatch(CATALOG.resistor.render({ attrs: { value: '"><b>' } }), /<b>/);
  });
});

describe("potentiometer", () => {
  it("keeps its pins where saved circuits are wired to them, and draws each with its name", () => {
    assert.deepEqual(CATALOG.potentiometer.pins.map(({ name, x, y }) => [name, Math.round(x / 9.6), Math.round(y / 9.6)]), [["GND", 1, 5], ["SIG", 3, 5], ["VCC", 5, 5]]);
    const markup = CATALOG.potentiometer.render({ attrs: { position: 50 } });
    assert.deepEqual([...markup.matchAll(/class="pot-pad" data-terminal="(\w+)"/g)].map((m) => m[1]), ["GND", "SIG", "VCC"]);
    assert.deepEqual([...markup.matchAll(/class="pin-silk">([^<]+)</g)].map((m) => m[1]), ["GND", "SIG / Wiper", "VCC"]);
  });

  it("follows the slider while it is dragged, without changing the stored circuit", () => {
    const { diagram } = parseDiagram(JSON.stringify({
      version: 1,
      parts: [
        { type: "tm4c123gxl-launchpad", id: "board1", top: 0, left: 0 },
        { type: "potentiometer", id: "pot1", top: 100, left: -130, attrs: { position: 50 } },
      ],
      connections: [["board1:J1.1", "pot1:VCC", "red", []], ["board1:J3.9", "pot1:SIG", "green", []], ["board1:J3.2", "pot1:GND", "black", []]],
    }), CATALOG);
    assert.equal(evaluateAnalog(diagram, CATALOG).inputs.PE3, 1.65);
    const turning = evaluateAnalog(diagram, CATALOG, { positions: { pot1: 80 } });
    assert.equal(turning.inputs.PE3, 2.64);
    assert.equal(turning.pots.pot1.reason, "2.640 V at 80%");
    assert.equal(diagram.parts[1].attrs.position, 50);
    assert.match(CATALOG.potentiometer.render(diagram.parts[1], { position: 80 }), /data-position="80"[^]*rotate\(81\.0 [^]*>80%</);
    assert.match(CATALOG.potentiometer.render(diagram.parts[1]), /data-position="50"[^]*rotate\(0\.0 [^]*>50%</);
  });
});

describe("sending a turning knob's voltage", () => {
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  /** A sender with a manual clock and server: `answer()` ends the oldest request, `tick()` the oldest wait. */
  function setup() {
    const sent = [];
    const requests = [];
    const waits = [];
    const step = (list) => async () => {
      list.shift()?.();
      await settle();
    };
    const sender = new LatestSender((value) => {
      sent.push(value);
      return new Promise((resolve) => requests.push(resolve));
    }, { wait: () => new Promise((resolve) => waits.push(resolve)) });
    return { sender, sent, requests, answer: step(requests), tick: step(waits) };
  }

  it("sends the first value at once, then one request at a time, and the last value last", async () => {
    const { sender, sent, requests, answer, tick } = setup();
    for (const value of [1, 2, 3]) {
      sender.push("PE3", value);
    }
    assert.deepEqual(sent, [1]);
    await tick();
    assert.deepEqual(sent, [1], "the first request is not answered yet");
    sender.push("PE3", 4);
    await answer();
    assert.deepEqual(sent, [1, 4], "2 and 3 were replaced while they waited");
    sender.push("PE3", 5);
    await answer();
    assert.deepEqual(sent, [1, 4], "answered, but too soon after the last one");
    await tick();
    assert.deepEqual(sent, [1, 4, 5]);
    await answer();
    await tick();
    assert.equal(requests.length, 0);
    sender.push("PE3", 6); // idle again: at once
    assert.deepEqual(sent, [1, 4, 5, 6]);
  });

  it("does not hold one pin's voltage back for another's", () => {
    const { sender, sent } = setup();
    sender.push("PE3", "a");
    sender.push("PE2", "b");
    assert.deepEqual(sent, ["a", "b"]);
  });

  it("forgets what waits when its run is over, also while a request is unanswered", async () => {
    const { sender, sent, answer, tick } = setup();
    sender.push("PE3", "old run");
    sender.push("PE3", "never sent");
    sender.clear();
    sender.push("PE3", "new run");
    assert.deepEqual(sent, ["old run", "new run"]);
    await answer();
    await tick();
    await answer();
    await tick();
    assert.deepEqual(sent, ["old run", "new run"]);
  });

  it("lets a stop wait for the request on its way, and sends nothing after it", async () => {
    const { sender, sent, answer, tick } = setup();
    sender.push("PE3", 1);
    sender.push("PE3", 2);
    let answered = false;
    sender.clear().then(() => { answered = true; });
    await settle();
    assert.equal(answered, false);
    await answer();
    assert.equal(answered, true);
    await tick();
    assert.deepEqual(sent, [1]);
    await sender.clear(); // nothing on its way: at once
  });
});

describe("a turning knob in the console", () => {
  it("is one row in the compact view and every voltage in the detailed view", () => {
    const log = new ConsoleLog();
    const add = (message, key = null) => log.add({ category: "input", message, key });
    add("SW1 pressed");
    add("applies 1 V to PE3", "PE3");
    add("applies 2 V to PE3", "PE3");
    add("applies 3 V to PE3", "PE3");
    add("applies 1 V to PE2", "PE2");
    assert.deepEqual(consoleRows(log.entries).rows.map((row) => row.message), ["SW1 pressed", "PE3: 3 changes; latest applies 3 V to PE3", "applies 1 V to PE2"]);
    assert.equal(consoleRows(log.entries, { ...DEFAULT_FILTER, view: "detailed" }).rows.length, 5);
  });
});
