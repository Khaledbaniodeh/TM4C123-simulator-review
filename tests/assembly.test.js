/*
 * ENCS4110 Experiment 5: assembly firmware. The two lab programs are written
 * for Keil's assembler; the examples lab5-blink and lab5-rgb are the same
 * programs in GNU assembler syntax. These tests hold the conversion to "only
 * comments, labels and directives differ", measure the LED in simulated time,
 * and check what a student sees who pastes the Keil code.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compileFirmware, removeBuild } from "../apps/orchestrator/src/compiler.js";
import { MS, exampleFiles, fixtureSource, withFirmware } from "./helpers.js";

const EXAMPLES = [["lab5-blink", "encs4110/gpio-example1.asm"], ["lab5-rgb", "encs4110/gpio-example2.asm"]];
const words = (text) => text.trim().replace(/\s+/g, " ");
const lines = (text) => text.replace(/\r\n/g, "\n").split("\n");

/** { constants, code }: the EQU values, and the labels and instructions in order. */
function keilProgram(source) {
  const constants = {};
  const code = [];
  for (const line of lines(source).map((text) => text.split(";")[0].trimEnd()).filter(Boolean)) {
    const equ = /^(\w+)\s+EQU\s+(.+)$/.exec(line);
    const label = /^(\w+)(?:\s+PROC)?$/.exec(line);
    if (equ) {
      constants[equ[1]] = words(equ[2]);
    } else if (label) {
      code.push(`${label[1] === "__main" ? "main" : label[1]}:`);
    } else if (!/^\s+(?:AREA|THUMB|EXPORT|ENDP|END)\b/.test(line)) {
      code.push(words(line));
    }
  }
  return { constants, code };
}

function gnuProgram(source) {
  const constants = {};
  const code = [];
  for (const line of lines(source).map((text) => words(text.split("@")[0])).filter(Boolean)) {
    const equ = /^\.equ (\w+), (.+)$/.exec(line);
    if (equ) {
      constants[equ[1]] = equ[2];
    } else if (!line.startsWith(".")) {
      code.push(line);
    }
  }
  return { constants, code };
}

/** The port F colour after each change: [{ ms, pins: "PF1" }], from the pin events. */
function colours(events) {
  const high = new Set();
  const steps = [];
  for (const event of events.filter((e) => e.type === "digital-pin-changed" && /^PF[123]$/.test(e.pin?.pinId))) {
    high[event.level ? "add" : "delete"](event.pin.pinId);
    const ms = Number(event.virtualTimeNs) / 1e6;
    if (steps.at(-1)?.ms === ms) {
      steps.pop();
    }
    steps.push({ ms, pins: [...high].sort().join("+") });
  }
  return steps.filter((step, index) => step.pins !== steps[index - 1]?.pins);
}

function assertClean(events) {
  for (const type of ["unsupported-register-access", "unsupported-feature", "bus-fault"]) {
    const found = events.filter((event) => event.type === type);
    assert.equal(found.length, 0, `unexpected ${type}: ${JSON.stringify(found[0])}`);
  }
}

async function compile(files, check) {
  const result = await compileFirmware(Object.entries(files).map(([name, text]) => ({ name, text })));
  try {
    await check(result);
  } finally {
    await removeBuild(result.workDir);
  }
}

describe("execution: Experiment 5 in assembly", { timeout: 900_000 }, () => {
  for (const [id, original] of EXAMPLES) {
    it(`${id} has the lab's constants and instructions, in the lab's order`, async () => {
      const [{ name, text }] = await exampleFiles(id);
      assert.equal(name, "main.s");
      const keil = keilProgram(await fixtureSource(original));
      assert.ok(keil.code.length > 25 && Object.keys(keil.constants).length >= 7);
      assert.deepEqual(gnuProgram(text), keil);
    });
  }

  it("example 1 blinks the red LED about every 60 ms of simulated time", async () => {
    await withFirmware(await exampleFiles("lab5-blink"), async (session) => {
      await session.runFor(700n * MS);
      assertClean(session.events);
      const steps = colours(session.events).filter((step) => step.ms > 0);
      const on = steps.findIndex((step) => step.pins === "PF1");
      const blink = steps.slice(on);
      assert.ok(blink.length >= 10, JSON.stringify(steps));
      blink.forEach((step, index) => assert.equal(step.pins, index % 2 ? "" : "PF1"));
      const intervals = blink.slice(1).map((step, index) => step.ms - blink[index].ms);
      console.log(`::notice title=Lab 5 example 1, simulated ms between changes::${intervals.map((ms) => ms.toFixed(2)).join(", ")}`);
      for (const ms of intervals) {
        assert.ok(Math.abs(ms - 60) <= 2.4, `${ms} ms, expected about 60 ms`);
      }
    });
  });

  it("example 2 shows red, blue, green, each for about 0.6 s of simulated time", async () => {
    await withFirmware(await exampleFiles("lab5-rgb"), async (session) => {
      for (let second = 0; second < 4; second++) {
        await session.runFor(1_000n * MS);
      }
      assertClean(session.events);
      const steps = colours(session.events);
      const cycle = steps.slice(steps.findIndex((step) => step.pins === "PF1"));
      const names = cycle.map((step) => ({ PF1: "red", PF2: "blue", PF3: "green" })[step.pins] ?? step.pins);
      assert.deepEqual(names.slice(0, 6), ["red", "blue", "green", "red", "blue", "green"], "one colour at a time");
      const intervals = cycle.slice(1).map((step, index) => step.ms - cycle[index].ms);
      console.log(`::notice title=Lab 5 example 2, simulated ms per colour::${names.join(" ")} at ${intervals.map((ms) => ms.toFixed(1)).join(", ")}`);
      for (const ms of intervals) {
        assert.ok(Math.abs(ms - 600) <= 24, `${ms} ms, expected about 600 ms`);
      }
    });
  });

  it("C can call a function in an assembly file", async () => {
    const files = [
      { name: "main.c", text: "extern unsigned triple(unsigned value);\nvolatile unsigned result;\nint main(void)\n{\n    result = triple(14);\n    for (;;) { }\n}\n" },
      { name: "triple.s", text: "    .syntax unified\n    .text\n    .thumb\n    .global triple\n    .thumb_func\ntriple:\n    ADD R0, R0, R0, LSL #1\n    BX  LR\n" },
    ];
    await withFirmware(files, async (session, { elf }) => {
      await session.runFor(5n * MS);
      assert.equal(await session.readWord(elf.symbolTable.result), 42);
    });
  });
});

describe("build errors in assembly", () => {
  it("the lab's Keil source gives one error that explains it, in main.s or pasted into main.c", async () => {
    for (const [, original] of EXAMPLES) {
      const source = (await fixtureSource(original)).replace(/\r\n/g, "\n");
      for (const name of ["main.s", "main.c"]) {
        await compile({ [name]: source }, ({ ok, diagnostics }) => {
          assert.equal(ok, false);
          assert.equal(diagnostics.length, 1, JSON.stringify(diagnostics.slice(0, 3)));
          const [{ file, line, severity, message }] = diagnostics;
          assert.deepEqual([file, line, severity], [name, 2, "error"]);
          assert.match(message, /^This is Keil assembly .*Examples P and Q/);
          assert.equal(message.includes("a file of its own"), name === "main.c");
        });
      }
    }
  });

  it("an error in GNU assembly, or in another file next to Keil code, keeps its own file and line", async () => {
    await compile({ "main.s": "    .syntax unified\n    .text\n    .thumb_func\n    .global main\nmain:\n    MOVE R0, #1\n    B main\n" }, ({ ok, diagnostics }) => {
      assert.equal(ok, false);
      assert.deepEqual([diagnostics[0].file, diagnostics[0].line, diagnostics[0].severity], ["main.s", 6, "error"]);
      assert.match(diagnostics[0].message, /bad instruction/);
    });
    await compile({ "main.c": "int main(void)\n{\n    missing = 1;\n}\n", "delay.s": "DELAY   PROC\n        BX LR\n        ENDP\n" }, ({ ok, diagnostics }) => {
      assert.equal(ok, false);
      const errors = diagnostics.filter((d) => d.severity === "error").map((d) => [d.file, d.line]);
      assert.deepEqual(errors, [["delay.s", 1], ["main.c", 3]]);
    });
  });

  it("C that fails to build is never called Keil code", async () => {
    await compile({ "main.c": "/* EQU and PROC are Keil words */\nstruct PROC { int AREA; };\nint EQU = 1;\nint main(void)\n{\n    missing = 1;\n}\n" }, ({ diagnostics }) => {
      assert.ok(diagnostics.every((d) => !/Keil/.test(d.message)), JSON.stringify(diagnostics));
      assert.equal(diagnostics.find((d) => d.severity === "error").line, 6);
    });
  });
});
