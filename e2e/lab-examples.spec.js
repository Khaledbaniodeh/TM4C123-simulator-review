/*
 * ENCS4110 Labs 5-9 as a first-time student meets them. In a fresh browser
 * (nothing saved), picking any example loads all of its files and its
 * circuit, external parts placed and wired, and Run is the next step. Then
 * each of the lab's own examples runs and does what its lab page says.
 */
import { expect, test } from "@playwright/test";
import { EXAMPLE_COUNT } from "./examples.js";

const LABS = ["Lab 5 · GPIO output", "Lab 6 · GPIO inputs and interrupts", "Lab 7 · Timers", "Lab 8 · Character LCD", "Lab 9 · ADC"];

async function open(page) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(page.locator("#exampleSelect option")).toHaveCount(EXAMPLE_COUNT);
  await expect(page.locator("#exampleSummary")).not.toBeEmpty();
  return errors;
}

const tabs = (page) => page.locator("#fileTabs .file-tab").evaluateAll((all) => all.map((tab) => tab.dataset.file));
const led = (page, name) => page.locator(`#${name}Led`);

async function pick(page, id) {
  if ((await page.inputValue("#exampleSelect")) !== id) {
    await page.selectOption("#exampleSelect", id); // nothing edited yet, so no question is asked
  }
  await expect(page.locator("#exampleSelect")).toHaveValue(id);
}

async function run(page) {
  await page.click("#runButton");
  await expect(page.locator("#simulationStatus")).toHaveText("Running", { timeout: 120_000 });
}

async function hold(page, button, action) {
  await page.locator(button).hover();
  await page.mouse.down();
  await action();
  await page.mouse.up();
}

test("the picker groups the examples by lab, the lab's own first", async ({ page }) => {
  await open(page);
  expect(await page.locator("#exampleSelect optgroup").evaluateAll((groups) => groups.map((g) => g.label))).toEqual(LABS);
  const firsts = await page.locator("#exampleSelect optgroup").evaluateAll((groups) => groups.map((g) => g.querySelector("option").textContent));
  expect(firsts.every((title) => /^Example( 1)?: /.test(title)), firsts.join(" | ")).toBe(true);
  await expect(page.locator("#exampleSelect")).toHaveValue("gpiof-red-led");
});

test("in a fresh browser every example loads all of its files and its circuit, and Run is next", async ({ browser }) => {
  test.setTimeout(300_000);
  const page0 = await browser.newPage();
  await open(page0);
  const examples = await page0.evaluate(async () => (await (await fetch("/api/examples")).json()).examples);
  await page0.close();
  expect(examples).toHaveLength(EXAMPLE_COUNT);
  for (const example of examples) {
    const context = await browser.newContext(); // nothing saved from an earlier example
    const page = await context.newPage();
    const errors = await open(page);
    await pick(page, example.id);
    expect(await tabs(page), example.id).toEqual(example.files.map((file) => file.name));
    for (const file of example.files) {
      await page.locator(`#fileTabs .file-tab[data-file="${file.name}"]`).click();
      expect(await page.inputValue("#codeEditor"), `${example.id}/${file.name}`).toBe(file.text);
    }
    const shipped = example.diagram ? JSON.parse(example.diagram) : { parts: [{ id: "board1" }], connections: [] };
    const loaded = await page.evaluate(() => window.__tm4c.diagram);
    expect(loaded.parts.map((part) => part.id).sort(), `${example.id}: parts`).toEqual(shipped.parts.map((part) => part.id).sort());
    expect(loaded.connections.map(([from, to]) => `${from}-${to}`), `${example.id}: wires`).toEqual(shipped.connections.map(([from, to]) => `${from}-${to}`));
    await expect(page.locator("#runButton"), example.id).toBeEnabled();
    await expect(page.locator("#runHint"), `${example.id}: the hint points at Run`).toBeVisible();
    expect(errors, example.id).toEqual([]);
    await context.close();
  }
});

/* Each lab example, run as it loads: what its lab page says it does. */
const RUNS = {
  "lab5-blink": async (page) => {
    await expect(led(page, "red")).toHaveClass(/active/, { timeout: 60_000 });
    await expect(led(page, "red")).not.toHaveClass(/active/, { timeout: 60_000 });
  },
  "lab5-rgb": async (page) => {
    for (const colour of ["red", "blue", "green"]) {
      await expect(led(page, colour)).toHaveClass(/active/, { timeout: 60_000 });
    }
  },
  "lab6-polling": async (page) => {
    await expect(led(page, "red")).not.toHaveClass(/active/);
    await hold(page, "#sw1Button", () => expect(led(page, "red")).toHaveClass(/active/, { timeout: 30_000 }));
    await expect(led(page, "red")).not.toHaveClass(/active/, { timeout: 30_000 });
  },
  "lab6-interrupt": async (page) => {
    await hold(page, "#sw1Button", () => expect(led(page, "green")).toHaveClass(/active/, { timeout: 30_000 }));
    await expect(led(page, "green")).toHaveClass(/active/);
    await hold(page, "#sw2Button", () => expect(led(page, "green")).not.toHaveClass(/active/, { timeout: 30_000 }));
  },
  "lab7-systick": async (page) => {
    await expect(led(page, "green")).toHaveClass(/active/, { timeout: 60_000 });
    await expect(led(page, "green")).not.toHaveClass(/active/, { timeout: 60_000 });
  },
  "lab7-timers": async (page) => {
    await expect(led(page, "blue")).toHaveClass(/active/, { timeout: 60_000 });
    await expect(led(page, "blue")).not.toHaveClass(/active/, { timeout: 60_000 });
  },
  "lab8-lcd": async (page) => {
    await expect(page.locator('.part[data-part="lcd1"] .part-lcd')).toHaveAttribute("data-row0", "ENCS4110 Lab    ", { timeout: 120_000 });
  },
  "lab9-potentiometer": async (page) => {
    await page.evaluate(() => window.__tm4c.workspace.select({ kind: "part", id: "pot1" }));
    const slider = page.locator("#potPosition");
    await slider.fill("95");
    await expect(led(page, "green")).toHaveClass(/active/, { timeout: 30_000 });
    await slider.fill("5");
    await expect(led(page, "green")).not.toHaveClass(/active/, { timeout: 30_000 });
  },
  "lab9-temperature": async (page) => {
    // The result stays in the variable temp; the board shows nothing, and the run must not fail.
    await page.waitForTimeout(5_000);
    await expect(page.locator("#simulationStatus")).toHaveText("Running");
    for (const colour of ["red", "green", "blue"]) {
      await expect(led(page, colour)).not.toHaveClass(/active/);
    }
  },
};

for (const [id, check] of Object.entries(RUNS)) {
  test(`${id} runs as its lab page says, straight after picking it`, async ({ page }) => {
    test.setTimeout(240_000);
    const errors = await open(page);
    await pick(page, id);
    await run(page);
    await check(page);
    await page.screenshot({ path: `test-results/lab-example-${id}.png` });
    await page.click("#stopButton");
    await expect(page.locator("#simulationStatus")).toHaveText("Stopped", { timeout: 30_000 });
    expect(errors).toEqual([]);
  });
}
