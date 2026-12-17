/*
 * "Check wiring" for one LED, as a pure module: the reason it gives, the one
 * next step, and the pins and wires it points at, for the circuits a beginner
 * builds. In the browser with real firmware: e2e/check-wiring.spec.js.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkLed } from "../apps/web/workspace/check-led.js";
import { parseDiagram, splitEndpoint } from "../apps/web/workspace/diagram.js";
import { partToWorld } from "../apps/web/workspace/geometry.js";
import { evaluateCircuit } from "../apps/web/workspace/netlist.js";
import { CATALOG } from "../apps/web/workspace/parts.js";

const RUNNING = { ok: true };
const output = (level) => ({ level, state: level ? "high" : "low", drive: "output" });
const floating = { level: null, state: "floating", drive: "none" };

/** Checks led1 in a circuit given as wires; parts other than led1 are named by their ids (r1, btn1, led2). */
function check(wires, { pins = {}, live = RUNNING, pressed = [] } = {}) {
  const types = { led: "led", r: "resistor", btn: "pushbutton" };
  const ids = new Set(["led1", ...wires.flat().map((at) => at.split(":")[0]).filter((id) => id !== "board1")]);
  const { diagram, errors } = parseDiagram(JSON.stringify({
    version: 1,
    parts: [
      { type: "tm4c123gxl-launchpad", id: "board1", top: 0, left: 0 },
      ...[...ids].map((id, index) => ({ type: types[id.replace(/\d+$/, "")], id, top: 100, left: -200 - 80 * index })),
    ],
    connections: wires.map(([from, to]) => [from, to, "green", []]),
  }), CATALOG);
  assert.deepEqual(errors, []);
  const held = new Set(pressed);
  const pinPosition = (at) => {
    const { partId, pin } = splitEndpoint(at);
    const part = diagram.parts.find((p) => p.id === partId);
    const definition = CATALOG[part.type];
    return partToWorld(definition.pins.find((p) => p.name === pin), part, definition.size);
  };
  const circuit = evaluateCircuit(diagram, CATALOG, pins, { pressed: held });
  return checkLed(diagram, CATALOG, "led1", { circuit, pinStates: pins, live, pressed: held, pinPosition });
}
const pinsOf = (result, tone) => result.pins.filter((pin) => pin.tone === tone).map((pin) => pin.at);

/** PF1 (J3.10) -> r1 -> led1 -> GND (J3.2) */
const PF1_LED = [["board1:J3.10", "r1:1"], ["r1:2", "led1:A"], ["led1:C", "board1:J3.2"]];

describe("check wiring: what is not connected", () => {
  it("points from a free cathode to the nearest GND pin, before it speaks of the firmware", () => {
    for (const live of [RUNNING, { ok: false, reason: "the simulation is not running", next: "Press Run." }]) {
      const result = check(PF1_LED.slice(0, 2), { pins: { PF1: output(1) }, live });
      assert.equal(result.status, "wiring");
      assert.equal(result.title, "The cathode (−) is not connected");
      assert.equal(result.next, "Drag a wire from the cathode (−) of led1 to GND (J3 pin 2).");
      assert.deepEqual(result.guide, ["led1:C", "board1:J3.2"]);
      assert.deepEqual(pinsOf(result, "problem"), ["led1:C", "board1:J3.2"]);
    }
  });

  it("names one thing at a time on a new LED: the cathode, then the anode", () => {
    assert.equal(check([]).title, "The cathode (−) is not connected");
    const result = check([["led1:C", "board1:J3.2"]]);
    assert.equal(result.title, "The anode (+) is not connected");
    assert.match(result.next, /^Drag a wire from the anode \(\+\) of led1 to the GPIO pin your code drives, such as PF1 \(J3 pin 10\)\.$/);
    assert.deepEqual(result.guide, ["led1:A", "board1:J3.10"]);
  });

  it("suggests the pin that the running firmware drives", () => {
    const result = check([["led1:C", "board1:J3.2"]], { pins: { PF1: floating, PA7: output(1) } });
    assert.match(result.next, /to PA7, which your code drives \(J1 pin 10\)\.$/);
  });

  it("continues from the free end of a resistor that is already there", () => {
    const anode = check([["led1:C", "board1:J3.2"], ["r1:2", "led1:A"]]);
    assert.equal(anode.title, "The anode (+) does not reach a GPIO pin");
    assert.deepEqual(anode.guide, ["r1:1", "board1:J3.10"]);
    const cathode = check([["board1:J3.10", "led1:A"], ["led1:C", "r1:1"]]);
    assert.equal(cathode.title, "The cathode (−) does not reach GND");
    assert.match(cathode.next, /^Drag a wire from the free end of r1 to GND/);
    assert.deepEqual(cathode.wires, [1]);
  });

  it("recognizes swapped legs, a leg on the wrong supply, and an open button", () => {
    const swapped = check([["board1:J3.10", "r1:1"], ["r1:2", "led1:C"], ["led1:A", "board1:J3.2"]], { pins: { PF1: output(1) } });
    assert.equal(swapped.title, "led1 is the wrong way round");
    assert.deepEqual(new Set(swapped.wires), new Set([0, 1, 2]));
    assert.equal(check([["board1:J1.1", "led1:C"], ["led1:A", "board1:J3.2"]]).title, "led1 is the wrong way round");

    const supply = check([["board1:J3.10", "led1:A"], ["led1:C", "board1:J1.1"]], { pins: { PF1: output(1) } });
    assert.equal(supply.title, "The cathode (−) is on 3.3 V");
    assert.equal(supply.next, "Move the marked wire from J1 pin 1 to a GND pin.");
    assert.deepEqual(supply.wires, [1]);
    assert.equal(check([["led1:A", "board1:J3.2"], ["led1:C", "board1:J2.1"]]).title, "The anode (+) is on GND");

    const button = [["board1:J1.1", "btn1:1"], ["btn1:2", "led1:A"], ["led1:C", "board1:J3.2"]];
    assert.equal(check(button).title, "btn1 is open");
    assert.equal(check(button, { pressed: ["btn1"] }).status, "lit");
  });
});

describe("check wiring: the wiring is correct", () => {
  it("reports the pin the firmware holds LOW, with the code that changes it", () => {
    const result = check(PF1_LED, { pins: { PF1: output(0) } });
    assert.equal(result.status, "pin");
    assert.equal(result.title, "The wiring is correct, but PF1 is LOW");
    assert.equal(result.detail, "Live reading: PF1 is LOW (GPIO output). led1 lights when PF1 is HIGH.");
    assert.equal(result.next, "In your code, set PF1 HIGH, for example: GPIOF->DATA |= (1U << 1);");
    assert.deepEqual(result.wires.toSorted(), [0, 1, 2]);
    assert.deepEqual(pinsOf(result, "problem"), ["board1:J3.10"]);
    assert.deepEqual(pinsOf(result, "path"), ["led1:A", "led1:C", "board1:J3.2"]);
  });

  it("says when it is lit, and reminds of a missing resistor", () => {
    const lit = check(PF1_LED, { pins: { PF1: output(1) } });
    assert.deepEqual([lit.status, lit.title, lit.detail, lit.next], ["lit", "led1 is lit", "PF1 is HIGH and the cathode is on GND.", "Nothing to fix."]);
    assert.equal(lit.guide, null);
    assert.equal(pinsOf(lit, "ok").length, 4);
    assert.match(check([["board1:J3.10", "led1:A"], ["led1:C", "board1:J3.2"]], { pins: { PF1: output(1) } }).next, /^Add a 220 Ω resistor/);
  });

  it("an LED on 3.3 V lights when its pin is LOW: the pin to change is the cathode's", () => {
    const wires = [["board1:J1.1", "r1:1"], ["r1:2", "led1:A"], ["led1:C", "board1:J3.10"]];
    const result = check(wires, { pins: { PF1: output(1) } });
    assert.equal(result.title, "The wiring is correct, but PF1 is HIGH");
    assert.equal(result.next, "In your code, set PF1 LOW, for example: GPIOF->DATA &= ~(1U << 1);");
    assert.equal(check(wires, { pins: { PF1: output(0) } }).status, "lit");
  });

  it("tells a pin that is not an output from one that is LOW", () => {
    const result = check(PF1_LED, { pins: { PF1: floating } });
    assert.equal(result.title, "The wiring is correct, but PF1 is not an output");
    assert.match(result.detail, /PF1 is FLOATING \(not driven\)/);
    assert.match(result.next, /clock of port F, then set bit 1 in GPIOF->DIR and GPIOF->DEN/);
    assert.match(check(PF1_LED, { pins: { PF1: { level: 1, state: "high", drive: "pull-up" } } }).detail, /PF1 is HIGH \(internal pull-up\)/);
    assert.equal(check(PF1_LED, { pins: { PF1: { level: null, state: "conflict", drive: "conflict" } } }).title, "PF1 is driven from two sides");
  });

  it("gives the session's state as the reason when there is no live reading, also when old readings are still there", () => {
    for (const pins of [{}, { PF1: output(1) }]) {
      const result = check(PF1_LED, { pins, live: { ok: false, reason: "the simulation is starting", next: "Wait." } });
      assert.deepEqual([result.status, result.title, result.detail, result.next],
        ["waiting", "The wiring is correct", "No live reading of PF1: the simulation is starting.", "Wait."]);
      assert.deepEqual(result.wires.toSorted(), [0, 1, 2]);
    }
    const silent = check(PF1_LED, { pins: {} });
    assert.equal(silent.status, "waiting");
    assert.equal(silent.detail, "No live reading of PF1: the simulator has not reported this pin yet.");
  });

  it("says that a halted CPU keeps the pin as it is", () => {
    assert.match(check(PF1_LED, { pins: { PF1: output(0) }, live: { ok: true, halted: true } }).detail, /The CPU is halted/);
  });
});
