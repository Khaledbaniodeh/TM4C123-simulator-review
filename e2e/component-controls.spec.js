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
      sent.push({ volts: body.volts, at: Date.now(), url: request.url() });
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

test("a drag that ends where it began: no preview left, the ADC back at its value, and no undo step", async ({ page }) => {
  // Lab 9's example 1 from 25 %, and the firmware itself reports on PF2 whether its ADC result is exactly that of 0.825 V.
  const code = (await readFile(LAB9, "utf8"))
    .replace("\t\tif (adc_value >= 2048)", "\t\tif (adc_value == 1024) GPIOF->DATA |= (1 << 2);\n\t\telse GPIOF->DATA &= ~(1 << 2);\n\t\tif (adc_value >= 2048)")
    .replace("GPIOF->DIR |= (1 << 3);", "GPIOF->DIR |= (1 << 3) | (1 << 2);")
    .replace("GPIOF->DEN |= (1 << 3);", "GPIOF->DEN |= (1 << 3) | (1 << 2);");
  const diagram = JSON.parse(await readFile(new URL("../examples/adc-potentiometer/diagram.json", import.meta.url), "utf8"));
  diagram.parts.find((part) => part.id === "pot1").attrs.position = 25;
  const errors = await open(page, { code, diagram });
  const sent = recordVoltages(page);
  const redo = page.getByRole("button", { name: "Redo", exact: true });
  const seen = [];
  const expectBack = async (when) => {
    await expect(page.locator("#potPercent"), when).toHaveText("25%");
    await expect(page.locator("#potReadout"), when).toContainText("0.825 V at 25%");
    await expect(pot(page), when).toHaveAttribute("data-position", "25");
    expect(await storedPosition(page), when).toBe(25);
    if (when !== "before") { // the first voltage goes in with the start of the run
      await expect.poll(() => sent.at(-1)?.volts, when).toBe(0.825);
    }
    await expect(row(page, "PF2"), when).toContainText("HIGH", { timeout: 10_000 }); // adc_value == 1024
    await expect(row(page, "PF3"), when).toContainText("LOW");
    seen.push({ when, percent: "25%", lastVoltageSent: sent.at(-1)?.volts ?? "with the start", "adc_value == 1024": true });
  };
  await run(page);
  await selectPart(page, "pot1");
  await expectBack("before");
  await expect(undo(page)).toBeDisabled();

  // One real drag, undone: its redo is there only as long as nothing else is recorded.
  const start = await thumb(page, 25);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await dragTo(page, 60);
  await page.mouse.up();
  const kept = await storedPosition(page);
  expect(Math.abs(kept - 60)).toBeLessThanOrEqual(2);
  await expect(row(page, "PF2")).toContainText("LOW", { timeout: 10_000 });
  await undo(page).click();
  await expectBack("after undo");

  // Slowly: to 80 %, back, and held there before the release.
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await dragTo(page, 80);
  await expect(row(page, "PF3")).toContainText("HIGH", { timeout: 10_000 });
  await expect(row(page, "PF2")).toContainText("LOW");
  await page.screenshot({ path: "test-results/controls-drag-back-away.png" });
  let back = 22;
  for (await dragTo(page, back); (await page.locator("#potPercent").textContent()) !== "25%" && back < 28; back += 0.5) {
    await dragTo(page, back + 0.5, 1);
  }
  await expectBack("held at the start");
  await page.mouse.up();
  await page.waitForTimeout(500);
  await expectBack("released at the start");
  await expect(undo(page)).toBeDisabled();
  await expect(redo).toBeEnabled();
  await page.screenshot({ path: "test-results/controls-drag-back-released.png" });

  // Quickly: released while voltages of the way out are still waiting to be sent.
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await dragTo(page, 80, 3);
  await dragTo(page, back, 1);
  await page.mouse.up();
  await expectBack("released at once");
  await expect(undo(page)).toBeDisabled();
  await expect(redo).toBeEnabled();

  // The next edit shows its own position, not a preview left from the drag.
  await redo.click();
  await expect(page.locator("#potPercent")).toHaveText(`${kept}%`);
  await expect(pot(page)).toHaveAttribute("data-position", String(kept));
  await expect(row(page, "PF2")).toContainText("LOW", { timeout: 10_000 });
  await undo(page).click();
  await expectBack("after redo and undo");
  await expect(undo(page)).toBeDisabled();
  notice("drag back to the start", seen);

  // Stop directly after a drag, with one voltage on its way and one waiting: none reaches the server after the stop.
  const refused = [];
  page.on("response", (response) => response.status() >= 400 && refused.push(`${response.status()} ${new URL(response.url()).pathname}`));
  await page.evaluate(() => {
    const slider = document.querySelector("#potPosition");
    for (const position of [40, 60, 80]) {
      slider.value = String(position);
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    }
    slider.dispatchEvent(new Event("change", { bubbles: true }));
    document.querySelector("#stopButton").click();
  });
  await expect(page.locator("#simulationStatus")).toHaveText("Stopped");
  await page.waitForTimeout(500);
  expect(refused).toEqual([]);
  expect(await storedPosition(page)).toBe(80);
  expect(errors).toEqual([]);
});

test("a slider that moves 60 times a second sends at most 20 voltages a second, the last one last, and the simulation keeps its speed", async ({ page }) => {
  test.setTimeout(300_000);
  const virtualSeconds = async () => {
    const [, value, unit] = (await page.locator("#virtualTime").textContent()).match(/([\d.]+) (µs|ms|s)/);
    return Number(value) * { "µs": 1e-6, ms: 1e-3, s: 1 }[unit];
  };
  /**
   * 6 s of one kind: "still"; "turning", the slider moving as fast as a 60 Hz pointer (the test's own mouse is far
   * slower); or "voltages only", the same voltages sent without touching the page, which is the simulator's share of the
   * cost. The browser and the simulator share this machine's processors. Returns virtual seconds per real second, the
   * page's frames per second, and what one slider event costs the page.
   */
  const measure = async (kind, url = null) => {
    const virtual = await virtualSeconds();
    const measured = await page.evaluate(async ([kind, url]) => {
      const slider = document.querySelector("#potPosition");
      const position = () => Math.round(50 + 38 * Math.sin(performance.now() / 400)); // never the 90 % of the release below
      const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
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
      while (performance.now() - began < 6_000) {
        if (kind === "turning") {
          slider.value = String(position());
          const start = performance.now();
          slider.dispatchEvent(new Event("input", { bubbles: true }));
          costs.push(performance.now() - start);
          await pause(12);
        } else if (kind === "voltages only") {
          const body = JSON.stringify({ analog: "PE3", volts: +(position() * 0.033).toFixed(3) });
          await Promise.all([fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body }), pause(50)]);
        } else {
          await pause(50);
        }
      }
      counting = false;
      const seconds = (performance.now() - began) / 1000;
      costs.sort((a, b) => a - b);
      return { seconds: +seconds.toFixed(2), framesPerSecond: Math.round(frames / seconds), ...(costs.length && { events: costs.length, medianMs: +costs[costs.length >> 1].toFixed(1) }) };
    }, [kind, url]);
    return { ...measured, speed: +((await virtualSeconds() - virtual) / measured.seconds).toFixed(3) };
  };
  const sent = recordVoltages(page);
  const result = {};
  for (const [name, code] of [["interrupts (example M)", null], ["polling (Lab 9 example 1)", await readFile(LAB9, "utf8")]]) {
    const errors = await open(page, { code });
    await run(page);
    await selectPart(page, "pot1");
    await page.waitForTimeout(3_000); // past the first steps
    const still = await measure("still");
    sent.length = 0;
    const turning = await measure("turning");
    const requestsPerSecond = +(sent.length / turning.seconds).toFixed(1);
    const requests = sent.length;
    const voltagesOnly = await measure("voltages only", sent.at(-1).url);
    const stillAgain = await measure("still");
    const summary = `${name}: ${JSON.stringify(result[name] = { still, turning, requestsPerSecond, voltagesOnly, stillAgain })}`;
    // Let go at 90 %: the last voltage is the one the firmware ends with.
    await page.locator("#potPosition").fill("90");
    expect(await storedPosition(page)).toBe(90);
    await expect.poll(() => sent.at(-1).volts).toBe(2.97);
    await expect(row(page, code ? "PF3" : "PF1")).toContainText("HIGH", { timeout: 10_000 });
    expect(turning.events, summary).toBeGreaterThan(requests); // the limit had something to do
    expect(requestsPerSecond, summary).toBeGreaterThan(2);
    expect(requestsPerSecond, summary).toBeLessThanOrEqual(20.5);
    const usual = Math.min(still.speed, stillAgain.speed); // the same still knob varies by up to 1.7 times on a CI machine
    expect(turning.speed, summary).toBeGreaterThan(usual * 0.5);
    expect(voltagesOnly.speed, summary).toBeGreaterThan(usual * 0.5);
    await page.click("#stopButton");
    await expect(page.locator("#simulationStatus")).toHaveText("Stopped");
    expect(errors).toEqual([]);
  }
  notice("knob and simulation speed (x real time)", result);
});

test("20 quick turns: the voltage the knob stops at always reaches the firmware", async ({ page }) => {
  const errors = await open(page);
  const sent = recordVoltages(page);
  await run(page);
  await selectPart(page, "pot1");
  for (let turn = 0; turn < 20; turn++) {
    const final = turn % 2 ? 90 : 10; // example M: red LED above 2/3, green LED below 1/3
    await page.evaluate(async ([final, gap]) => {
      const slider = document.querySelector("#potPosition");
      const move = (position) => {
        slider.value = String(position);
        slider.dispatchEvent(new Event("input", { bubbles: true }));
      };
      for (const position of [35, 70, 45, 60, 25, 80, 50, 65]) {
        move(position);
        await new Promise((resolve) => setTimeout(resolve, gap));
      }
      move(final);
      slider.dispatchEvent(new Event("change", { bubbles: true }));
    }, [final, turn % 5 * 9]);
    const [on, off] = final === 90 ? ["PF1", "PF3"] : ["PF3", "PF1"];
    await expect.poll(() => sent.at(-1)?.volts, `turn ${turn}`).toBe(+(final * 0.033).toFixed(3));
    await expect(row(page, on), `turn ${turn}`).toContainText("HIGH", { timeout: 10_000 });
    await expect(row(page, off), `turn ${turn}`).toContainText("LOW", { timeout: 10_000 });
  }
  expect(sent.length).toBeLessThan(20 * 9); // voltages that were replaced while they waited are not sent
  notice("20 quick turns", { sliderEvents: 20 * 9, requests: sent.length, lastVoltageArrived: 20 });
  expect(errors).toEqual([]);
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
