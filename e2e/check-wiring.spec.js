/*
 * "Check wiring" of an LED, with real firmware (GCC, Renode): a working
 * circuit, a disconnected cathode repaired by drawing the wire it shows, and
 * a correct circuit whose pin the firmware holds LOW. Without a live reading
 * (not running, starting, disconnected, stopped) it says why there is none.
 */
import { expect, test } from "@playwright/test";

/** Firmware in the style of the lab handouts: PF1 as an output, then one line that writes it. */
const firmware = (line) => `#include "TM4C123.h"

int main(void)
{
    SYSCTL->RCGCGPIO |= (1U << 5);              /* clock for Port F */
    while ((SYSCTL->PRGPIO & (1U << 5)) == 0);  /* wait until it is ready */
    GPIOF->DIR |= (1U << 1);                    /* PF1 is an output */
    GPIOF->DEN |= (1U << 1);
    ${line}
    while (1);
}
`;
const HIGH = "GPIOF->DATA |= (1U << 1);";
const LOW = "GPIOF->DATA &= ~(1U << 1);";

/** PF1 -> r1 -> led1 -> GND, or without the last wire. */
const circuit = ({ cathode }) => JSON.stringify({
  version: 1,
  parts: [
    { type: "tm4c123gxl-launchpad", id: "board1", top: 0, left: 0 },
    { type: "led", id: "led1", top: 220.8, left: -124.8, attrs: { color: "red" } },
    { type: "resistor", id: "r1", top: 192, left: -96, attrs: { value: "220" } },
  ],
  connections: [["board1:J3.10", "r1:2", "green", []], ["r1:1", "led1:A", "green", []], ...(cathode ? [["led1:C", "board1:J3.2", "black", []]] : [])],
});

async function open(page, line, options) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept());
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
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await expect(page.locator("#exampleSummary")).not.toBeEmpty();
  await page.fill("#codeEditor", firmware(line));
  await page.evaluate((text) => window.__tm4c.load(text), circuit(options));
  return errors;
}

const card = (page) => page.locator("#wiringCheck");
const title = (page) => card(page).locator(".check-title");
const detail = (page) => card(page).locator(".check-detail");
const next = (page) => card(page).locator(".check-next");
const led = (page) => page.locator('.part[data-part="led1"] .part-led');
const marked = (page, tone) => page.locator(`.mark-pin[data-tone="${tone}"]`).evaluateAll((list) => list.map((pin) => pin.dataset.at).sort());
const markedWires = (page) => page.locator(".mark-wire").evaluateAll((list) => list.map((wire) => Number(wire.dataset.wire)).sort());
const centre = async (locator) => {
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const report = async (page, name) => console.log(`::notice title=student sees (${name})::${JSON.stringify([await title(page).textContent(), await detail(page).textContent(), await next(page).textContent()])}`);

/** As a student does: click the LED, then "Check wiring". */
async function checkLed(page) {
  const at = await centre(page.locator('.part[data-part="led1"] > .part-hitbox'));
  await page.mouse.click(at.x, at.y - 8);
  await page.getByRole("button", { name: "Check wiring", exact: true }).click();
  await expect(card(page)).toBeVisible();
}
async function run(page) {
  await page.click("#runButton");
  await expect(page.locator("#simulationStatus")).toHaveText("Running", { timeout: 120_000 });
}

test("a working LED: the reason there is no reading yet, then that it is lit", async ({ page }) => {
  const errors = await open(page, HIGH, { cathode: true });
  await checkLed(page);
  await expect(title(page)).toHaveText("The wiring is correct");
  await expect(detail(page)).toHaveText("No live reading of PF1: the simulation is not running.");
  await expect(next(page)).toContainText("Press Run.");
  expect(await markedWires(page)).toEqual([0, 1, 2]);

  // Everything the card says from Run to the first reading.
  await page.evaluate(() => {
    window.__said = [];
    new MutationObserver(() => {
      const text = document.querySelector("#wiringCheck .check-detail").textContent;
      if (window.__said.at(-1) !== text) {
        window.__said.push(text);
      }
    }).observe(document.querySelector("#wiringCheck"), { childList: true, subtree: true, characterData: true });
  });
  await run(page);
  await expect(title(page)).toHaveText("led1 is lit", { timeout: 30_000 });
  await expect(detail(page)).toHaveText("PF1 is HIGH and the cathode is on GND.");
  await expect(led(page)).toHaveClass(/lit/);
  expect(await page.evaluate(() => window.__said)).toContain("No live reading of PF1: the simulation is starting.");
  await expect(card(page)).toHaveAttribute("data-status", "lit");
  expect(await marked(page, "ok")).toEqual(["board1:J3.10", "board1:J3.2", "led1:A", "led1:C"]);
  await report(page, "working circuit");
  await page.mouse.move(5, 5);
  await page.screenshot({ path: "test-results/check-working.png" });

  // Halted, reset, and stopped: the card follows the session.
  await page.click("#pauseButton");
  await expect(detail(page)).toContainText("The CPU is halted");
  await page.click("#stopButton");
  await expect(detail(page)).toHaveText("No live reading of PF1: the simulation is stopped.");
  await expect(led(page)).not.toHaveClass(/lit/);
  expect(errors).toEqual([]);
});

test("a disconnected cathode: it shows the wire to draw, and drawing it lights the LED", async ({ page }) => {
  const errors = await open(page, HIGH, { cathode: false });
  await run(page);
  await expect(page.locator('#pinTable tr[data-pin="PF1"]')).toContainText("HIGH", { timeout: 30_000 });
  await expect(led(page)).not.toHaveClass(/lit/);
  await checkLed(page);
  await expect(title(page)).toHaveText("The cathode (−) is not connected");
  await expect(next(page)).toHaveText("Next: Drag a wire from the cathode (−) of led1 to GND (J3 pin 2).");
  expect(await marked(page, "problem")).toEqual(["board1:J3.2", "led1:C"]);
  await expect(page.locator(".mark-guide")).toHaveCount(1);
  await expect(page.locator(".mark-label")).toHaveText(["Cathode (−)", "GND"]);
  for (const at of ["led1:C", "board1:J3.2"]) {
    const [part, pin] = at.split(":");
    const ring = await centre(page.locator(`.mark-pin[data-at="${at}"]`));
    const anchor = await centre(page.locator(`.pin-anchor[data-part="${part}"][data-pin="${pin}"]`));
    expect(Math.hypot(ring.x - anchor.x, ring.y - anchor.y), `${at} is marked where it is`).toBeLessThan(0.5);
  }
  await report(page, "disconnected cathode");
  await page.mouse.move(5, 5);
  await page.screenshot({ path: "test-results/check-cathode-before.png" });

  // The step it names: from the marked cathode to the marked GND pin. The card stays and checks again by itself.
  const from = await centre(page.locator('.mark-pin[data-at="led1:C"]'));
  const to = await centre(page.locator('.mark-pin[data-at="board1:J3.2"]'));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
  await expect(page.locator('.wire[data-from="led1:C"][data-to="board1:J3.2"]')).toHaveCount(1);
  await expect(led(page)).toHaveClass(/lit/);
  await expect(title(page)).toHaveText("led1 is lit");
  await expect(page.locator(".mark-guide")).toHaveCount(0);
  await report(page, "cathode connected");
  await page.mouse.move(5, 5);
  await page.screenshot({ path: "test-results/check-cathode-after.png" });

  // It follows every edit, also undo and redo.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(title(page)).toHaveText("The cathode (−) is not connected");
  await page.getByRole("button", { name: "Redo", exact: true }).click();
  await expect(title(page)).toHaveText("led1 is lit");
  await page.click("#stopButton");
  expect(errors).toEqual([]);
});

test("a correct circuit with the pin LOW: it reports the pin, and the code it suggests lights the LED", async ({ page }) => {
  const errors = await open(page, LOW, { cathode: true });
  await run(page);
  await expect(page.locator('#pinTable tr[data-pin="PF1"]')).toContainText("LOW", { timeout: 30_000 });
  await checkLed(page);
  await expect(title(page)).toHaveText("The wiring is correct, but PF1 is LOW");
  await expect(detail(page)).toHaveText("Live reading: PF1 is LOW (GPIO output). led1 lights when PF1 is HIGH.");
  expect(await marked(page, "problem")).toEqual(["board1:J3.10"]);
  expect(await markedWires(page)).toEqual([0, 1, 2]);
  await report(page, "PF1 LOW");
  await page.mouse.move(5, 5);
  await page.screenshot({ path: "test-results/check-pin-low.png" });

  // The suggested line, put where the firmware wrote the pin LOW.
  const line = (await next(page).textContent()).match(/GPIOF->DATA .*;/)[0];
  expect(line).toBe(HIGH);
  await page.click("#stopButton");
  await expect(page.locator("#simulationStatus")).toHaveText("Stopped");
  await page.fill("#codeEditor", (await page.inputValue("#codeEditor")).replace(LOW, line));
  await run(page);
  await expect(title(page)).toHaveText("led1 is lit", { timeout: 30_000 });
  await expect(led(page)).toHaveClass(/lit/);
  await page.click("#stopButton");
  expect(errors).toEqual([]);
});

test("a lost connection is the reason there is no reading; afterwards the check is live again, and Hide removes it", async ({ page }) => {
  const errors = await open(page, HIGH, { cathode: true });
  await run(page);
  await checkLed(page);
  await expect(title(page)).toHaveText("led1 is lit", { timeout: 30_000 });
  await page.route("**/api/sessions/**", (route) => route.abort("internetdisconnected"));
  await page.evaluate(() => {
    const stream = window.__streams.at(-1);
    stream.close();
    stream.dispatchEvent(new Event("error"));
  });
  await expect(detail(page)).toHaveText("No live reading of PF1: the connection to the simulation is lost, and the page is reconnecting.");
  await report(page, "disconnected");
  await page.unroute("**/api/sessions/**");
  await expect(title(page)).toHaveText("led1 is lit", { timeout: 60_000 });

  await page.getByRole("button", { name: "Hide the wiring check" }).click();
  await expect(card(page)).toBeHidden();
  await expect(page.locator(".mark-pin, .mark-wire, .mark-guide")).toHaveCount(0);
  await page.click("#stopButton");

  // Deleting the LED ends its check as well.
  await checkLed(page);
  await page.evaluate(() => window.__tm4c.workspace.select({ kind: "part", id: "led1" }));
  await page.locator("#circuitCanvas").press("Delete");
  await expect(card(page)).toBeHidden();
  await expect(page.locator(".mark-pin")).toHaveCount(0);
  expect(errors).toEqual([]);
});
