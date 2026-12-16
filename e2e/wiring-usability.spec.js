/*
 * Wiring the way a first-time user tries it:
 *  - while a wire is drawn, a click on empty canvas adds a bend, and Esc cancels the wire;
 *  - adding or selecting a part opens the inspector without zooming or moving the circuit;
 *  - the circuit's shortcuts work right after a toolbar action, and never take keys (or focus) from the code editor;
 *  - black (GND) wires are visible on the dark canvas.
 * The last test builds an LED circuit from a bare board with all of that, and runs it with real GCC and Renode.
 */
import { expect, test } from "@playwright/test";
import { EXAMPLE_COUNT } from "./examples.js";

const SIZES = [
  { width: 1280, height: 720 },
  { width: 1366, height: 650 },
  { width: 1536, height: 695 },
  { width: 1920, height: 1080 },
];

async function open(page, size = { width: 1280, height: 720 }) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize(size);
  await page.goto("/");
  await expect(page.locator("#exampleSelect option")).toHaveCount(EXAMPLE_COUNT);
  await expect(page.locator('.part[data-type="tm4c123gxl-launchpad"]')).toBeVisible();
  return errors;
}

async function addPart(page, type) {
  await page.getByRole("button", { name: /Part/ }).click();
  await page.locator(`.library-item[data-type="${type}"]`).click();
}

const message = (page) => page.locator("#workspaceMessage");
const zoom = (page) => page.locator("#zoomValue").textContent();
const ledOf = (page, id = "led1") => page.evaluate((id) => structuredClone(window.__tm4c.diagram.parts.find((p) => p.id === id) ?? null), id);
const boxOf = (page, part) => page.locator(`.part[data-part="${part}"] > .part-hitbox`).evaluate((node) => {
  const { x, y, width, height } = node.getBoundingClientRect();
  return { x, y, width, height };
});
const pin = async (page, part, name) => {
  const box = await page.locator(`.pin-anchor[data-part="${part}"][data-pin="${name}"]`).boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};
const points = (d) => [...d.matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));

function expectSameBox(after, before) {
  for (const key of ["x", "y", "width", "height"]) {
    expect(Math.abs(after[key] - before[key]), `${key}: ${after[key]} vs ${before[key]}`).toBeLessThan(0.5);
  }
}

async function expectInCanvas(page, part) {
  const canvas = await page.locator("#circuitCanvas").boundingBox();
  const box = await boxOf(page, part);
  expect(box.x, `${part} left`).toBeGreaterThanOrEqual(canvas.x - 0.5);
  expect(box.y, `${part} top`).toBeGreaterThanOrEqual(canvas.y - 0.5);
  expect(box.x + box.width, `${part} right`).toBeLessThanOrEqual(canvas.x + canvas.width + 0.5);
  expect(box.y + box.height, `${part} bottom`).toBeLessThanOrEqual(canvas.y + canvas.height + 0.5);
}

/** Screen position of a world point, which must be empty canvas. */
async function blank(page, world) {
  const at = await page.evaluate(({ x, y }) => {
    const svg = document.querySelector("#circuitCanvas");
    const p = svg.createSVGPoint();
    p.x = x;
    p.y = y;
    const client = p.matrixTransform(svg.getScreenCTM());
    const node = document.elementFromPoint(client.x, client.y);
    return { x: client.x, y: client.y, empty: node === svg || Boolean(node?.classList?.contains("grid")) };
  }, world);
  expect(at.empty, `(${world.x}, ${world.y}) is empty canvas`).toBe(true);
  return { x: at.x, y: at.y };
}

/** Two empty canvas points right of the board, on different rows and columns, in world units on the grid. */
const blankPair = (page) => page.evaluate(() => {
  const GRID = 9.6;
  const svg = document.querySelector("#circuitCanvas");
  const { x: vx, y: vy, width, height } = window.__tm4c.workspace.viewBox;
  const found = [];
  for (let y = Math.ceil(vy / GRID) + 1; y * GRID < vy + height - 2 * GRID; y++) {
    for (let x = Math.ceil(vx / GRID) + 1; x * GRID < vx + width - GRID; x++) {
      const p = svg.createSVGPoint();
      p.x = x * GRID;
      p.y = y * GRID;
      const c = p.matrixTransform(svg.getScreenCTM());
      const node = document.elementFromPoint(c.x, c.y);
      if ((node === svg || node?.classList?.contains("grid")) && x * GRID > 196) {
        found.push({ x: x * GRID, y: y * GRID });
      }
    }
  }
  const first = found[0];
  const last = found.filter((p) => p.x !== first.x && p.y !== first.y).at(-1);
  return [first, last];
});

/** Distance from a point to a polyline. */
function distanceTo(polyline, p) {
  let best = Infinity;
  for (let i = 1; i < polyline.length; i++) {
    const [a, b] = [polyline[i - 1], polyline[i]];
    const dx = Math.max(Math.min(a.x, b.x) - p.x, 0, p.x - Math.max(a.x, b.x));
    const dy = Math.max(Math.min(a.y, b.y) - p.y, 0, p.y - Math.max(a.y, b.y));
    best = Math.min(best, Math.hypot(dx, dy));
  }
  return best;
}

test("clicks on empty canvas add bends to the wire; the wire follows its preview and keeps them", async ({ page }) => {
  const errors = await open(page);
  await addPart(page, "led");
  const draft = page.locator(".wire-draft");
  const [one, two] = await blankPair(page);

  const from = await pin(page, "led1", "A");
  await page.mouse.click(from.x, from.y);
  await expect(message(page)).toHaveText("Wiring from led1:A — click a target pin, or empty canvas for a bend (Esc cancels).");
  const bend1 = await blank(page, one);
  await page.mouse.move(bend1.x, bend1.y, { steps: 4 });
  const shown = await draft.getAttribute("d");
  await page.mouse.click(bend1.x, bend1.y);
  await expect(page.locator(".wire-bend")).toHaveCount(1);
  expect(await draft.getAttribute("d"), "the bend keeps the route shown before the click").toBe(shown);
  await expect(message(page)).toHaveText("Bend 1 added — click a target pin, or add another bend (Esc cancels).");
  await page.mouse.click(bend1.x, bend1.y); // a double-click adds nothing more
  await expect(page.locator(".wire-bend")).toHaveCount(1);
  const bend2 = await blank(page, two);
  await page.mouse.move(bend2.x, bend2.y, { steps: 4 });
  await page.mouse.click(bend2.x, bend2.y);
  await expect(page.locator(".wire-bend")).toHaveCount(2);
  await page.mouse.click(bend2.x, bend2.y, { button: "middle" }); // the middle button only pans
  await expect(page.locator(".wire-bend")).toHaveCount(2);
  await expect(page.locator(".wire")).toHaveCount(0);

  const to = await pin(page, "board1", "J2.3");
  await page.mouse.move(to.x, to.y, { steps: 6 });
  const preview = await draft.getAttribute("d");
  await page.screenshot({ path: "test-results/wiring-bends-preview-1280x720.png" });
  await page.mouse.click(to.x, to.y);
  const wire = page.locator('.wire[data-from="led1:A"][data-to="board1:J2.3"] .wire-core');
  await expect(wire).toHaveCount(1);
  await expect(page.locator(".wire-bend")).toHaveCount(0);
  const drawn = await wire.getAttribute("d");
  expect(drawn, "the wire is drawn as previewed").toBe(preview);
  for (const bend of [one, two]) {
    expect(distanceTo(points(drawn), bend), `through (${bend.x}, ${bend.y})`).toBeLessThan(0.01);
  }
  for (let i = 1, list = points(drawn); i < list.length; i++) {
    expect(list[i].x === list[i - 1].x || list[i].y === list[i - 1].y, "no diagonal segments").toBe(true);
  }
  await page.screenshot({ path: "test-results/wiring-bends-1280x720.png" });

  // One undo step; the bends survive a redo and a reload.
  await page.locator("#circuitCanvas").press("Control+z");
  await expect(page.locator(".wire")).toHaveCount(0);
  await page.locator("#circuitCanvas").press("Control+y");
  expect(await wire.getAttribute("d")).toBe(drawn);
  await page.reload();
  await expect(wire).toHaveCount(1);
  expect(await wire.getAttribute("d")).toBe(drawn);
  expect(errors).toEqual([]);
});

test("Esc cancels a wire with bends; undoing its starting part ends it", async ({ page }) => {
  const errors = await open(page);
  await addPart(page, "led");
  const [one] = await blankPair(page);
  const from = await pin(page, "led1", "A");
  const start = async () => {
    await page.mouse.click(from.x, from.y);
    const bend = await blank(page, one);
    await page.mouse.click(bend.x, bend.y);
    await expect(page.locator(".wire-bend")).toHaveCount(1);
  };
  await start();
  await page.keyboard.press("Escape");
  await expect(page.locator(".wire-draft, .wire-bend")).toHaveCount(0);
  await expect(page.locator(".wire")).toHaveCount(0);
  await expect(message(page)).toHaveText("Wire cancelled.");

  await start();
  await page.keyboard.press("Control+z"); // removes the LED the wire starts at
  await expect(page.locator('.part[data-part="led1"]')).toHaveCount(0);
  await expect(page.locator(".wire-draft, .wire-bend")).toHaveCount(0);
  await page.mouse.move(from.x - 30, from.y - 30, { steps: 4 });
  expect(errors).toEqual([]);
});

for (const size of SIZES) {
  test(`adding and selecting a part keeps the zoom at ${size.width}x${size.height}`, async ({ page }) => {
    const errors = await open(page, size);
    const panel = page.locator(".simulator-panel");
    await expect(panel).toHaveAttribute("data-inspector", "closed");
    const before = { zoom: await zoom(page), board: await boxOf(page, "board1") };
    await addPart(page, "led");
    await expect(panel).toHaveAttribute("data-inspector", "open");
    expect(await zoom(page), "adding a part").toBe(before.zoom);
    if (size.width > 1280) {
      expectSameBox(await boxOf(page, "board1"), before.board); // at 1280 the view pans a little to keep both visible
    }
    await expectInCanvas(page, "board1");
    await expectInCanvas(page, "led1");
    await page.screenshot({ path: `test-results/wiring-zoom-added-${size.width}x${size.height}.png` });

    // After a reload the inspector starts closed again; selecting a part opens it.
    await page.reload();
    await expect(page.locator('.part[data-part="led1"]')).toHaveCount(1);
    await expect(panel).toHaveAttribute("data-inspector", "closed");
    const fitted = await zoom(page);
    const led = await boxOf(page, "led1");
    await page.mouse.click(led.x + led.width / 2, led.y + led.height / 4);
    await expect(panel).toHaveAttribute("data-inspector", "open");
    expect(await zoom(page), "selecting a part").toBe(fitted);
    await expectInCanvas(page, "led1");
    await expectInCanvas(page, "board1");
    await page.screenshot({ path: `test-results/wiring-zoom-selected-${size.width}x${size.height}.png` });

    // Closing the inspector leaves the drawing where it is.
    const placed = await boxOf(page, "board1");
    await page.locator("#inspectorToggle").click();
    await expect(panel).toHaveAttribute("data-inspector", "closed");
    expect(await zoom(page), "closing the inspector").toBe(fitted);
    expectSameBox(await boxOf(page, "board1"), placed);
    expect(errors).toEqual([]);
  });
}

test("zoomed in, selecting a part at the right edge pans it clear of the inspector without zooming", async ({ page }) => {
  const errors = await open(page, { width: 1280, height: 720 });
  await addPart(page, "led");
  await page.reload();
  await expect(page.locator('.part[data-part="led1"]')).toHaveCount(1);
  for (let i = 0; i < 2; i++) {
    await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  }
  const level = await zoom(page);
  const canvas = await page.locator("#circuitCanvas").boundingBox();
  let led = await boxOf(page, "led1");
  // Pan the LED to the right edge of the canvas, where the inspector will open.
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
  await page.mouse.down({ button: "middle" });
  await page.mouse.move(canvas.x + canvas.width / 2 + (canvas.x + canvas.width - 20 - led.x - led.width), canvas.y + canvas.height / 2, { steps: 8 });
  await page.mouse.up({ button: "middle" });
  led = await boxOf(page, "led1");
  await page.mouse.click(led.x + led.width / 2, led.y + led.height / 4);
  await expect(page.locator(".simulator-panel")).toHaveAttribute("data-inspector", "open");
  expect(await zoom(page)).toBe(level);
  await expectInCanvas(page, "led1");
  expect(errors).toEqual([]);
});

test("the circuit's shortcuts work right after toolbar actions, without taking focus or keys from the code editor", async ({ page }) => {
  const errors = await open(page);
  const focus = () => page.evaluate(() => document.activeElement?.id ?? "");
  await addPart(page, "led");
  await expect(page.locator('.part[data-part="led1"]')).toHaveCount(1);
  expect(await focus(), "focus is not moved to the canvas").not.toBe("circuitCanvas");

  // After Add Part: rotate, nudge, duplicate.
  const placed = await ledOf(page);
  await page.keyboard.press("r");
  expect((await ledOf(page)).rotate).toBe(90);
  await page.keyboard.press("ArrowRight");
  expect((await ledOf(page)).left).toBeCloseTo(placed.left + 9.6, 3);
  await page.keyboard.press("Control+d");
  await expect(page.locator('.part[data-part="led2"]')).toHaveCount(1);

  // After the toolbar's Delete (which then disables its button): undo and redo.
  await page.getByRole("button", { name: "Delete selection" }).click();
  await expect(page.locator('.part[data-part="led2"]')).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(page.locator('.part[data-part="led2"]')).toHaveCount(1);
  await page.keyboard.press("Control+y");
  await expect(page.locator('.part[data-part="led2"]')).toHaveCount(0);

  // After a zoom button, which keeps the focus.
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  expect(await focus()).toBe("zoomInButton");
  const level = await zoom(page);
  await page.keyboard.press("f");
  await expect(page.locator("#zoomValue")).not.toHaveText(level);
  expect(await focus()).toBe("zoomInButton");

  // In the code editor every key edits the code, also right after a toolbar action.
  await page.evaluate(() => window.__tm4c.workspace.select({ kind: "part", id: "led1" }));
  await page.getByRole("button", { name: "Rotate selected part" }).click();
  const circuit = await page.evaluate(() => window.__tm4c.serialize());
  const editor = page.locator("#codeEditor");
  await editor.click();
  await page.keyboard.press("Control+Home");
  const source = await editor.inputValue();
  await page.keyboard.type("rfg");
  await expect(editor).toHaveValue(`rfg${source}`);
  await page.keyboard.press("Backspace");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Delete");
  await expect(editor).toHaveValue(`r${source}`);
  await expect(editor).toBeFocused();
  expect(await page.evaluate(() => window.__tm4c.serialize()), "the circuit is unchanged").toBe(circuit);

  // A click in the output panel leaves the circuit alone too.
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await page.getByRole("tab", { name: /Console/ }).click();
  await page.locator("#consoleOutput").click();
  await page.keyboard.press("Delete");
  expect(await page.evaluate(() => window.__tm4c.serialize())).toBe(circuit);
  expect(errors).toEqual([]);
});

test("at 1366 px the Run hint gives the circuit's tools free as soon as the circuit is used", async ({ page }) => {
  const errors = await open(page, { width: 1366, height: 650 });
  const hint = page.locator("#runHint");
  await expect(hint).toBeVisible();
  await page.getByRole("button", { name: /Part/ }).click();
  await expect(hint).toBeHidden();
  await page.locator('.library-item[data-type="led"]').click();
  // Nothing lies over any tool of the circuit's toolbar, and all of them are on screen.
  const covered = await page.evaluate(() => [...document.querySelectorAll(".simulator-toolbar button:not(.library-item)")].filter((button) => {
    const r = button.getBoundingClientRect();
    const top = document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2)[0];
    return r.width === 0 || r.right > innerWidth || !button.contains(top);
  }).map((button) => button.getAttribute("aria-label") ?? button.textContent.trim()));
  expect(covered).toEqual([]);
  await page.screenshot({ path: "test-results/wiring-toolbar-1366x650.png" });
  // It points to Run again on the next visit, until the firmware has been compiled or run once.
  await page.reload();
  await expect(hint).toBeVisible();
  expect(errors).toEqual([]);
});

/** WCAG contrast ratio of two [r, g, b] colours. */
function contrast(a, b) {
  const luminance = (rgb) => {
    const [r, g, b] = rgb.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("from a bare board: two LEDs with their own colours, bent wires, visible GND, and the LED lights", async ({ page }) => {
  const errors = await open(page, { width: 1536, height: 695 });
  await expect(page.locator("#exampleSelect")).toHaveValue("gpiof-red-led"); // drives PF1 (J3.10) high
  const level = await zoom(page);
  await addPart(page, "led");
  await addPart(page, "led");
  await page.locator("#selectionPanel select").selectOption("blue");
  expect((await ledOf(page, "led2")).attrs.color).toBe("blue");
  expect((await ledOf(page, "led1")).attrs.color).toBe("red");
  const first = await boxOf(page, "led1");
  await page.mouse.click(first.x + first.width / 2, first.y + first.height / 4);
  await expect(page.locator("#selectionPanel select")).toHaveValue("red");
  await page.locator("#selectionPanel select").selectOption("green");
  expect((await ledOf(page, "led1")).attrs.color).toBe("green");
  expect((await ledOf(page, "led2")).attrs.color, "each LED keeps its own colour").toBe("blue");

  // The anode to PF1, under the board; the cathode to GND, over the LED. Both with bends.
  const connect = async (from, bends, to) => {
    const a = await pin(page, ...from);
    await page.mouse.click(a.x, a.y);
    for (const bend of bends) {
      const at = await blank(page, bend);
      await page.mouse.move(at.x, at.y, { steps: 4 });
      await page.mouse.click(at.x, at.y);
    }
    const b = await pin(page, ...to);
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await page.mouse.click(b.x, b.y);
    await expect(message(page)).toHaveText(`Connected ${from.join(":")} → ${to.join(":")}.`);
  };
  await connect(["led1", "A"], [{ x: 220.8, y: 259.2 }, { x: 28.8, y: 259.2 }], ["board1", "J3.10"]);
  await connect(["led1", "C"], [{ x: 259.2, y: 230.4 }, { x: 259.2, y: 134.4 }], ["board1", "J2.1"]);
  expect(await zoom(page), "the zoom never changed").toBe(level);

  // The GND wire is black, with an outline that stands out from the canvas.
  await page.mouse.click(...Object.values(await blank(page, { x: 278.4, y: 48 })));
  const gnd = page.locator('.wire[data-from="led1:C"]');
  await expect(gnd).toHaveAttribute("data-color", "black");
  const rgb = (text) => text.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number);
  for (const part of [".wire-casing", ".wire-end"]) {
    const stroke = await gnd.locator(part).first().evaluate((node) => getComputedStyle(node).stroke);
    expect(contrast(rgb(stroke), [27, 36, 48]), `${part} ${stroke} on the canvas`).toBeGreaterThan(4.5);
  }
  await page.screenshot({ path: "test-results/wiring-led-built-1536x695.png" });

  // Real GCC and Renode: the LED lights; without GND it is dark; Ctrl+Z right after the toolbar's Delete restores it.
  await page.click("#runButton");
  await expect(page.locator("#simulationStatus")).toHaveText("Running", { timeout: 120_000 });
  const lit = page.locator('.part[data-part="led1"] .part-led.lit');
  await expect(lit).toHaveCount(1, { timeout: 60_000 });
  await expect(page.locator('.part[data-part="led2"] .part-led.lit')).toHaveCount(0);
  await page.screenshot({ path: "test-results/wiring-led-lit-1536x695.png" });
  // Select the GND wire in the middle of its longest segment.
  const at = await gnd.locator(".wire-core").evaluate((node) => {
    const list = [...node.getAttribute("d").matchAll(/(-?[\d.]+)[ ,](-?[\d.]+)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
    const middles = list.slice(1).map((b, i) => ({
      x: (b.x + list[i].x) / 2, y: (b.y + list[i].y) / 2, length: Math.hypot(b.x - list[i].x, b.y - list[i].y),
    })).sort((a, b) => b.length - a.length);
    const { x, y } = new DOMPoint(middles[0].x, middles[0].y).matrixTransform(node.getScreenCTM());
    return { x, y };
  });
  await page.mouse.click(at.x, at.y);
  await expect(page.locator("#selectionPanel")).toContainText("led1:C");
  await page.getByRole("button", { name: "Delete selection" }).click();
  await expect(gnd).toHaveCount(0);
  await expect(lit).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(gnd).toHaveCount(1);
  await expect(lit).toHaveCount(1);
  await page.click("#stopButton");
  await expect(lit).toHaveCount(0);
  expect(errors).toEqual([]);
});
