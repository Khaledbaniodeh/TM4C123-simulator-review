/*
 * ENCS4110 Labs 5-9 in the example picker. Every example on the lab pages is
 * offered, grouped by lab in the lab's order, and selecting it loads all of
 * its files and a circuit with its external parts placed and wired. The lab's
 * code is the lab's: unchanged, or (Lab 5) with GNU assembler directives.
 *
 * Needs no toolchain: it checks what the server sends for each example and
 * what the page builds from it (picker groups, starting example, circuit).
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { loadExamples } from "../apps/orchestrator/src/server.js";
import { BOARD_PART } from "../apps/web/board/launchpad.js";
import { groupByLab, startingExample } from "../apps/web/example-list.js";
import { createDiagram, parseDiagram, serializeDiagram } from "../apps/web/workspace/diagram.js";
import { CATALOG } from "../apps/web/workspace/parts.js";

/*
 * The examples on the course's experiment pages (github.com/ECE-Birzeit/encs4110,
 * experiments/exp5..exp9, code in snippets/ under MIT), in page order, with the
 * SHA-256 of each file as published there. null: an adapted copy (Lab 5's Keil
 * assembly cannot be built by GCC; only its directives were changed).
 */
const LAB_EXAMPLES = {
  5: {
    "lab5-blink": { "main.s": null },
    "lab5-rgb": { "main.s": null },
  },
  6: {
    "lab6-polling": { "main.c": "1822d056d13842f0702e60dddf1c4258965a76b5c9615787ec1129e09692c9ce" },
    "lab6-interrupt": { "main.c": "1ec08cb271426a1eff30d7a2729c7eccf9d99cc0e61aae3b6a7d000e1e0318cf" },
  },
  7: {
    "lab7-systick": { "main.c": "5f0d566cd70023c9540bac413e601b4ff50ff0ee9cb407e38699a5b46bfa82ac" },
    "lab7-timers": { "main.c": "5fec704b3c8e0cc6c393ae10fca1328b4ca071b2079f3abbe9b9ef4c22ff5662" },
  },
  8: {
    "lab8-lcd": {
      "main.c": "9f5744fbf00d906f0c5b925390ac523be7c1aa689d993d86dedbf8d07c1e8718",
      "lcd.c": "fdc563d9079d8ae16688d30fc74323e5b5f6005450339a16702e8a801ad61441",
      "lcd.h": "e23f888904879d6e076601f4671d320b53c3cd0778edc7de934118f17b59499f",
    },
  },
  9: {
    "lab9-potentiometer": { "main.c": "4602980fc37294e8bfd3028d8a7e052d3d0d6508f38ef3fd70d1f1dee926bd25" },
    "lab9-temperature": { "main.c": "547a40c8b34304d0d9e7ed4f2cab57feb80e1c24897a5b959ec5a863583a4481" },
  },
};
/** The course's code license (LICENSE-CODE there), shipped beside each copy. */
const LICENSE_SHA256 = "d5f3405e3ad1dcf9194eab684d362937d9501e57e5a5bbc5598034ada5c7118e";

/*
 * External parts each example needs, and where each pin must be wired: a GPIO
 * name, a power net, or "ground". Every other example runs on the bare board
 * (its LEDs and switches only).
 */
const WIRED = {
  "lab8-lcd": {
    lcd1: { VSS: "ground", VDD: "5V", V0: "ground", RS: "PB0", RW: "PB1", E: "PB2", D4: "PB4", D5: "PB5", D6: "PB6", D7: "PB7", A: "5V", K: "ground" },
  },
  "lab9-potentiometer": { pot1: { VCC: "3.3V", SIG: "PE3", GND: "ground" } },
};

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const where = (pin) => {
  const role = BOARD_PART.role(pin);
  return role?.kind === "gpio" ? role.gpio : role?.kind === "power" ? role.net : role?.kind;
};

/** The circuit the page loads for an example (app.js exampleCircuitText). */
function circuitOf(example) {
  const { diagram, errors } = example.diagram ? parseDiagram(example.diagram, CATALOG) : { diagram: createDiagram({ author: "" }), errors: [] };
  assert.deepEqual(errors, [], `${example.id}: its circuit loads without errors`);
  return diagram;
}

/** What each external part's pins are wired to on the board. */
function wiring(diagram) {
  const parts = {};
  for (const part of diagram.parts.filter((p) => p.type !== BOARD_PART.type)) {
    parts[part.id] = {};
    for (const [from, to] of diagram.connections) {
      for (const [mine, other] of [[from, to], [to, from]]) {
        const [partId, pin] = mine.split(":");
        const [otherId, otherPin] = other.split(":");
        if (partId === part.id && otherId === "board1") {
          parts[part.id][pin] = where(otherPin);
        }
      }
    }
  }
  return parts;
}

describe("ENCS4110 Labs 5-9 in the example picker", () => {
  it("offers every example of the lab pages, with the lab's files, and a license beside each copy", async () => {
    const examples = await loadExamples();
    for (const [lab, ids] of Object.entries(LAB_EXAMPLES)) {
      for (const [id, files] of Object.entries(ids)) {
        const example = examples.find((e) => e.id === id);
        assert.ok(example, `Lab ${lab}: ${id} is offered`);
        assert.equal(example.experiment, Number(lab), id);
        assert.deepEqual(example.files.map((f) => f.name), Object.keys(files), `${id}: all of its files, main first`);
        for (const file of example.files) {
          assert.ok(/\bmain\b/.test(example.files[0].text), `${id}: has main`);
          if (files[file.name] !== null) {
            assert.equal(sha256(file.text), files[file.name], `${id}/${file.name} is the lab's file, unchanged`);
          }
        }
        assert.equal(sha256((await readFile(new URL(`../examples/${id}/LICENSE`, import.meta.url), "utf8")).replace(/\r\n/g, "\n")), LICENSE_SHA256, `${id}: the lab's MIT license is kept`);
        assert.match(example.summary, /ENCS4110 Experiment|Keil/, `${id}: says it is the lab's code`);
      }
    }
  });

  it("groups the picker by lab, the lab's own examples first in the lab's order", async () => {
    const examples = await loadExamples();
    const groups = groupByLab(examples);
    assert.deepEqual(groups.map((g) => g.label), [
      "Lab 5 · GPIO output",
      "Lab 6 · GPIO inputs and interrupts",
      "Lab 7 · Timers",
      "Lab 8 · Character LCD",
      "Lab 9 · ADC",
    ]);
    assert.equal(groups.flatMap((g) => g.examples).length, examples.length, "every example is in a group");
    for (const [index, lab] of Object.keys(LAB_EXAMPLES).entries()) {
      const own = Object.keys(LAB_EXAMPLES[lab]);
      const group = groups[index].examples;
      assert.deepEqual(group.slice(0, own.length).map((e) => e.id), own, `Lab ${lab}: the lab's examples first`);
      assert.ok(group.slice(0, own.length).every((e) => /^Example( \d)?: /.test(e.title)), `Lab ${lab}: named "Example n: ..."`);
      assert.ok(group.slice(own.length).every((e) => /^Extra: /.test(e.title)), `Lab ${lab}: the simulator's own examples are named "Extra: ..."`);
    }
    assert.equal(new Set(examples.map((e) => e.title)).size, examples.length, "names are unique");
  });

  it("a fresh workspace starts from the default example; a restored one from its own", async () => {
    const examples = await loadExamples();
    assert.equal(startingExample(examples, undefined).id, "gpiof-red-led");
    assert.equal(startingExample(examples, "lab7-timers").id, "lab7-timers");
    assert.equal(startingExample(examples, "no-longer-there").id, "gpiof-red-led");
  });

  it("selecting an example loads a circuit with its external parts placed and wired", async () => {
    const examples = await loadExamples();
    for (const example of examples.filter((e) => Object.values(LAB_EXAMPLES).some((ids) => e.id in ids))) {
      const diagram = circuitOf(example);
      assert.equal(diagram.parts.filter((p) => p.type === BOARD_PART.type).length, 1, `${example.id}: one LaunchPad`);
      assert.deepEqual(wiring(diagram), WIRED[example.id] ?? {}, `${example.id}: external parts and their wiring`);
      assert.equal(serializeDiagram(diagram), serializeDiagram(parseDiagram(serializeDiagram(diagram), CATALOG).diagram), `${example.id}: loads the same twice`);
    }
  });

  it("an example can use another example's circuit, which it gets unchanged", async () => {
    const examples = await loadExamples();
    const lab = examples.find((e) => e.id === "lab9-potentiometer");
    assert.equal(lab.diagram, examples.find((e) => e.id === "adc-potentiometer").diagram);
    assert.equal(lab.circuit, undefined, "the API sends the circuit itself, not the name");
  });
});
