/*
 * The potentiometer and resistor controls with real firmware. The knob: its
 * three terminals are visible and can be wired from scratch; while the slider
 * is dragged and held, the pointer, the percentage, and the LED of Lab 9's
 * example 1 follow it; the voltage is sent at a limited rate and the last one
 * always arrives, also after a lost connection; a drag is one undo step, and
 * a saved circuit opens as it was. The resistor: its value is chosen beside
 * Add Part's resistor, shown with its unit and color bands, and changing one
 * placed resistor leaves the others alone.
 */
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const LAB9 = new URL("../tests/fixtures/firmware/encs4110/adc-example1.c", import.meta.url); // green LED on from 2048 (half)
const BARE = { version: 1, parts: [{ type: "tm4c123gxl-launchpad", id: "board1", top: 0, left: 0 }], connections: [] };

async function open(page, { example = "adc-potentiometer", code = null, diagram = null } = {}) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept().catch(() => {})); // this may be the second open()
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await expect(page.locator("#exampleSummary")).not.toBeEmpty();
  await page.selectOption("#exampleSelect", example);
  await expect(page.locator(".wire").first()).toBeAttached();
  if (code) {
    await page.fill("#codeEditor", code);
  }
  if (diagram) {
    await page.evaluate((text) => window.__tm4c.load(text), JSON.stringify(diagram));
  }
  return errors;
}

const row = (page, gpio) => page.locator(`#pinTable tr[data-pin="${gpio}"]`);
const pot = (page) => page.locator('.part[data-part="pot1"] .part-pot');
const undo = (page) => page.getByRole("button", { name: "Undo", exact: true });
const storedPosition = (page) => page.evaluate(() => window.__tm4c.diagram.parts.find((part) => part.id === "pot1").attrs.position);
const selectPart = (page, id) => page.evaluate((part) => window.__tm4c.workspace.select({ kind: "part", id: part }), id);
const notice = (title, value) => console.log(`::notice title=${title}::${JSON.stringify(value)}`);

async function run(page) {
  await page.click("#runButton");
  await expect(page.locator("#simulationStatus")).toHaveText("Running", { timeout: 120_000 });
}

/** Where the slider's thumb is for a position, on the screen. */
async function thumb(page, position) {
  const box = await page.locator("#potPosition").boundingBox();
  const size = 16; // Chromium's thumb: its centre travels the width less one thumb
  return { x: box.x + size / 2 + (box.width - size) * position / 100, y: box.y + box.height / 2 };
}
async function dragTo(page, position, steps = 15) {
  const at = await thumb(page, position);
  await page.mouse.move(at.x, at.y, { steps });
}

/** The pointer's angle, the percentage, and the readout all show the same position (within the slider's pixel). */
async function expectKnobAt(page, position) {
  const shown = Number(await pot(page).getAttribute("data-position"));
  expect(Math.abs(shown - position)).toBeLessThanOrEqual(2);
  await expect(page.locator("#potPercent")).toHaveText(`${shown}%`);
  await expect(page.locator("#potReadout")).toContainText(`${(shown * 0.033).toFixed(3)} V at ${shown}%`);
  const angle = Number((await pot(page).locator(".pot-pointer").getAttribute("transform")).match(/rotate\((-?[\d.]+)/)[1]);
  expect(angle).toBeCloseTo(-135 + 2.7 * shown, 1);
  return shown;
}

/** Every voltage the page sends, with its time. */
function recordVoltages(page) {
  const sent = [];
  page.on("request", (request) => {
    const body = request.url().endsWith("/input") ? request.postDataJSON() : null;
    if (body?.analog) {
      sent.push({ volts: body.volts, at: Date.now() });
    }
  });
  return sent;
}

test("Lab 9: the pointer, the percentage and the LED follow the slider while it is held; one undo step per drag", async ({ page }) => {
  const errors = await open(page, { code: await readFile(LAB9, "utf8") });
  const sent = recordVoltages(page);
  await run(page);
  await selectPart(page, "pot1");
  await expect(page.locator("#potPercent")).toHaveText("50%");
  await expect(undo(page)).toBeDisabled();

  const start = await thumb(page, 50);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (const [position, level, name] of [[20, "LOW", "low"], [80, "HIGH", "high"], [30, "LOW", "low-again"], [75, "HIGH", "high-again"]]) {
    await dragTo(page, position);
    const turned = Date.now();
    const shown = await expectKnobAt(page, position); // at once, before the firmware answers
    await expect(row(page, "PF3")).toContainText(level, { timeout: 10_000 });
    notice(`Lab 9 held at ${shown}%`, { greenLed: level, ms: Date.now() - turned });
    await expect(page.locator("#greenLed.active")).toHaveCount(level === "HIGH" ? 1 : 0);
    await expect(row(page, "PE3")).toContainText(`${(shown * 0.033).toFixed(3)} V`);
    // Still held: nothing stored, nothing to undo.
    expect(await storedPosition(page)).toBe(50);
    await expect(undo(page)).toBeDisabled();
    await page.screenshot({ path: `test-results/controls-knob-held-${name}.png` });
  }
  // Holding without moving changes nothing and sends nothing more.
  const held = await pot(page).getAttribute("data-position");
  const count = sent.length;
  await page.waitForTimeout(1_000);
  expect(await pot(page).getAttribute("data-position")).toBe(held);
  expect(sent.length).toBe(count);
  expect(sent.at(-1).volts).toBeCloseTo(Number(held) * 0.033, 3);

  await page.mouse.up();
  expect(await storedPosition(page)).toBe(Number(held));
  await expect(undo(page)).toBeEnabled();
  await expect(row(page, "PF3")).toContainText("HIGH");

  // One step back to where the drag began: pointer, slider, and firmware.
  await undo(page).click();
  expect(await storedPosition(page)).toBe(50);
  await expect(undo(page)).toBeDisabled();
  await expect(pot(page)).toHaveAttribute("data-position", "50");
  await expect(page.locator("#potPosition")).toHaveValue("50");
  await expect(page.locator("#potPercent")).toHaveText("50%");
  await expect.poll(() => sent.at(-1).volts).toBe(1.65);
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(page.locator("#potPercent")).toHaveText(`${held}%`);

  // Released where it started: no undo step of its own.
  await undo(page).click();
  const again = await thumb(page, 50);
  await page.mouse.move(again.x, again.y);
  await page.mouse.down();
  await dragTo(page, 10);
  await expect(page.locator("#potPercent")).not.toHaveText("50%");
  for (let x = 45; (await page.locator("#potPercent").textContent()) !== "50%" && x <= 55; x += 0.5) {
    await dragTo(page, x, 1);
  }
  await page.mouse.up();
  await expect(page.locator("#potPercent")).toHaveText("50%");
  await expect(undo(page)).toBeDisabled();
  // That drag is over: the next edit shows its own position.
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(page.locator("#potPercent")).toHaveText(`${held}%`);
  await expect(pot(page)).toHaveAttribute("data-position", held);

  await page.click("#stopButton");
  await expect(page.locator("#simulationStatus")).toHaveText("Stopped");
  // The console shows the turning knob, not a line for each voltage.
  expect(await page.locator("#consoleOutput .console-line", { hasText: "External circuit applies" }).count()).toBeLessThan(sent.length / 2);
  expect(errors).toEqual([]);
});

test("a slider that moves 60 times a second sends at most 20 voltages a second, the last one last, and the simulation keeps its speed", async ({ page }) => {
  test.setTimeout(300_000);
  const virtualSeconds = async () => {
    const [, value, unit] = (await page.locator("#virtualTime").textContent()).match(/([\d.]+) (µs|ms|s)/);
    return Number(value) * { "µs": 1e-6, ms: 1e-3, s: 1 }[unit];
  };
  /**
   * 8 s with the slider still (`turn` false) or moving as fast as a 60 Hz pointer: virtual seconds per real second,
   * the page's frames per second, and what one slider event costs the page. Mouse moves from the test are far slower.
   */
  const measure = async (turn) => {
    const virtual = await virtualSeconds();
    const measured = await page.evaluate(async (moving) => {
      const slider = document.querySelector("#potPosition");
      const costs = [];
      const began = performance.now();
      let frames = 0;
      let counting = true;
      const frame = () => {
        frames++;
        if (counting) {
          requestAnimationFrame(frame);
        }
      };
      requestAnimationFrame(frame);
      while (performance.now() - began < 8_000) {
        if (moving) {
          slider.value = String(Math.round(50 + 40 * Math.sin(performance.now() / 400)));
          const start = performance.now();
          slider.dispatchEvent(new Event("input", { bubbles: true }));
          costs.push(performance.now() - start);
        }
        await new Promise((resolve) => setTimeout(resolve, 12));
      }
      counting = false;
      const seconds = (performance.now() - began) / 1000;
      costs.sort((a, b) => a - b);
      return { seconds, framesPerSecond: Math.round(frames / seconds), events: costs.length, medianMs: +(costs[costs.length >> 1] ?? 0).toFixed(1) };
    }, turn);
    return { ...measured, speed: +((await virtualSeconds() - virtual) / measured.seconds).toFixed(3) };
  };
  const sent = recordVoltages(page);
  const result = {};
  for (const [name, code] of [["interrupts (example M)", null], ["polling (Lab 9 example 1)", await readFile(LAB9, "utf8")]]) {
    const errors = await open(page, { code });
    await run(page);
    await selectPart(page, "pot1");
    await page.waitForTimeout(3_000); // past the first steps
    const still = await measure(false);
    sent.length = 0;
    const turning = await measure(true);
    const requestsPerSecond = +(sent.length / turning.seconds).toFixed(1);
    result[name] = { still, turning, requestsPerSecond };
    // Let go at 90 %: the last voltage is the one the firmware ends with.
    await page.locator("#potPosition").fill("90");
    expect(await storedPosition(page)).toBe(90);
    await expect.poll(() => sent.at(-1).volts).toBe(2.97);
    await expect(row(page, code ? "PF3" : "PF1")).toContainText("HIGH", { timeout: 10_000 });
    const summary = `${name}: ${JSON.stringify(result[name])}`;
    expect(turning.events, summary).toBeGreaterThan(sent.length); // the limit had something to do
    expect(requestsPerSecond, summary).toBeGreaterThan(2);
    expect(requestsPerSecond, summary).toBeLessThanOrEqual(20.5);
    expect(turning.speed, summary).toBeGreaterThan(still.speed * 0.5);
    await page.click("#stopButton");
    await expect(page.locator("#simulationStatus")).toHaveText("Stopped");
    expect(errors).toEqual([]);
  }
  notice("knob and simulation speed (x real time)", result);
});

test("a knob turned while the connection is lost: the firmware gets the last voltage after the reconnect", async ({ page }) => {
  await page.addInitScript(() => {
    const Real = window.EventSource;
    window.__streams = [];
    window.EventSource = class extends Real {
      constructor(...args) {
        super(...args);
        window.__streams.push(this);
      }
    };
  });
  const errors = await open(page);
  const sent = recordVoltages(page);
  await run(page);
  await expect(row(page, "PF2")).toContainText("HIGH", { timeout: 30_000 }); // blue in the middle
  await selectPart(page, "pot1");
  const start = await thumb(page, 50);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.route("**/api/sessions/**", (route) => route.abort("internetdisconnected"));
  await dragTo(page, 85); // the first voltage to fail starts the reconnect
  await expect(page.locator("#simulationStatus")).toHaveText("Reconnecting…");
  await dragTo(page, 10);
  const shown = await expectKnobAt(page, 10);
  await page.unroute("**/api/sessions/**");
  await expect(page.locator("#simulationStatus")).toHaveText("Running", { timeout: 60_000 });
  await expect(row(page, "PF3")).toContainText("HIGH", { timeout: 30_000 }); // green, with the slider still held
  await expect(row(page, "PF1")).toContainText("LOW");
  expect(sent.at(-1).volts).toBeCloseTo(shown * 0.033, 3);
  await page.mouse.up();
  await page.click("#stopButton");
  await expect(page.locator("#simulationStatus")).toHaveText("Stopped");
  expect(errors).toEqual([]);
});

test("a potentiometer from the library: three visible terminals, wired from scratch, then its saved circuit opens as it was", async ({ page }) => {
  const errors = await open(page, { diagram: BARE });
  await page.getByRole("button", { name: /Part/ }).click();
  await page.locator('.library-item[data-type="potentiometer"]').click();
  await expect(pot(page)).toHaveCount(1);
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await page.mouse.move(5, 5);
  await expect(pot(page).locator(".pin-silk")).toHaveText(["GND", "SIG / Wiper", "VCC"]);
  const centre = async (selector) => {
    const box = await page.locator(selector).boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const anchor = (part, pin) => centre(`.pin-anchor[data-part="${part}"][data-pin="${pin}"]`);
  for (const name of ["GND", "SIG", "VCC"]) {
    const pad = await centre(`.part[data-part="pot1"] .pot-pad[data-terminal="${name}"]`);
    const at = await anchor("pot1", name);
    expect(Math.hypot(pad.x - at.x, pad.y - at.y), `${name} is drawn where its wire connects`).toBeLessThan(0.5);
  }
  await page.screenshot({ path: "test-results/controls-pot-terminals.png" });
  for (const [index, [name, target]] of [["VCC", "J1.1"], ["GND", "J3.2"], ["SIG", "J3.9"]].entries()) {
    const from = await anchor("pot1", name);
    const to = await anchor("board1", target);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 12 });
    await page.mouse.up();
    await expect(page.locator(".wire")).toHaveCount(index + 1);
  }
  await selectPart(page, "pot1");
  await expect(page.locator("#potReadout")).toHaveText("Wiper: 1.650 V at 50% → PE3");
  const at = await thumb(page, 50);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await dragTo(page, 35);
  const shown = await expectKnobAt(page, 35); // before any run as well
  await page.mouse.up();

  // Saved, replaced, and opened again: the same file, wires on the same pins, the knob where it was.
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const saved = await readFile(await (await downloading).path(), "utf8");
  await page.evaluate((text) => window.__tm4c.load(text), JSON.stringify(BARE));
  await expect(pot(page)).toHaveCount(0);
  const choosing = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Load diagram.json", exact: true }).click();
  await (await choosing).setFiles({ name: "diagram.json", mimeType: "application/json", buffer: Buffer.from(saved) });
  await expect(pot(page)).toHaveAttribute("data-position", String(shown));
  expect(await page.evaluate(() => window.__tm4c.serialize())).toBe(saved);
  await expect(page.locator('.wire[data-from="pot1:SIG"], .wire[data-to="pot1:SIG"]')).toHaveCount(1);

  // A reload restores it too, and the firmware reads it.
  await page.reload();
  await expect(pot(page)).toHaveAttribute("data-position", String(shown));
  await run(page);
  await expect(row(page, "PF2")).toContainText("HIGH", { timeout: 30_000 }); // 35 %: blue
  await page.click("#stopButton");
  expect(errors).toEqual([]);
});

test("resistors: the value is chosen before adding, shown with unit and color bands, and edited one at a time", async ({ page }) => {
  const errors = await open(page, { diagram: BARE });
  const bands = (id) => page.locator(`.part[data-part="${id}"] .resistor-band`).evaluateAll((list) => list.map((band) => band.dataset.color).join(" "));
  const value = (id) => page.locator(`.part[data-part="${id}"] .part-value`);
  const choice = page.locator("#newResistorValue");
  const addPart = page.getByRole("button", { name: /Part/ });
  await addPart.click();
  await expect(choice).toBeVisible();
  await expect(choice.locator("option")).toHaveText(["220 Ω", "330 Ω", "470 Ω", "1 kΩ", "4.7 kΩ", "10 kΩ"]);
  const [item, select] = [await page.locator('.library-item[data-type="resistor"]').boundingBox(), await choice.boundingBox()];
  expect(select.x).toBeGreaterThanOrEqual(item.x + item.width - 1); // beside it, on the same line
  expect(Math.abs(select.y + select.height / 2 - item.y - item.height / 2)).toBeLessThan(2);
  await page.locator('.library-item[data-type="resistor"]').click();
  await expect(value("r1")).toHaveText("220 Ω");
  expect(await bands("r1")).toBe("red red brown gold");

  await addPart.click();
  await choice.selectOption("4.7k");
  await page.locator('.library-item[data-type="resistor"]').scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/controls-library-resistor.png" });
  await page.locator('.library-item[data-type="resistor"]').click();
  await expect(value("r2")).toHaveText("4.7 kΩ");
  expect(await bands("r2")).toBe("yellow violet red gold");
  await expect(value("r1")).toHaveText("220 Ω");

  // Edit r2 only.
  const edit = page.locator('#selectionPanel select[data-attr="value"]');
  await expect(edit).toHaveValue("4.7k");
  await page.screenshot({ path: "test-results/controls-resistors-before-edit.png" });
  await edit.selectOption("10k");
  await expect(value("r2")).toHaveText("10 kΩ");
  expect(await bands("r2")).toBe("brown black orange gold");
  await expect(page.locator("#resistorBands")).toHaveText("Color bands: brown, black, orange, gold");
  await expect(value("r1")).toHaveText("220 Ω");
  expect(await bands("r1")).toBe("red red brown gold");
  await page.screenshot({ path: "test-results/controls-resistors-after-edit.png" });

  // Undo returns r2 alone, also in the panel; a reload keeps both.
  await undo(page).click();
  await expect(value("r2")).toHaveText("4.7 kΩ");
  await expect(edit).toHaveValue("4.7k");
  await expect(value("r1")).toHaveText("220 Ω");
  await page.reload();
  await expect(value("r1")).toHaveText("220 Ω");
  await expect(value("r2")).toHaveText("4.7 kΩ");

  // A saved value that is not in the list stays what it is.
  await page.evaluate((text) => window.__tm4c.load(text), JSON.stringify({ ...BARE, parts: [...BARE.parts, { type: "resistor", id: "r1", top: 100, left: -150, attrs: { value: "2.2k" } }] }));
  await selectPart(page, "r1");
  await expect(value("r1")).toHaveText("2.2 kΩ");
  await expect(edit).toHaveValue("2.2k");
  expect(await bands("r1")).toBe("red red red gold");
  expect(errors).toEqual([]);
});
