/*
 * Circuit toolbar geometry and appearance at three viewport sizes: every
 * button's position and size is recorded (GitHub notice) and must match the
 * measured baseline (no button may shift or wrap, nor move when another is
 * enabled); the toolbar is captured in disabled, hover, and focus states.
 * Undo, Redo, Rotate, Duplicate, and Delete use monochrome SVG icons in the button's text color,
 * drawn with the same size and stroke so they read as one icon set.
 */
import { expect, test } from "@playwright/test";
import { EXAMPLE_COUNT } from "./examples.js";

const SIZES = [
  { width: 1024, height: 768 },
  { width: 1280, height: 720 },
  { width: 1920, height: 1080 },
];

// Measured in CI (Linux Chromium) after the shell redesign: the circuit tools are one row
// directly under the 52 px top bar (y 57-58; the 64 px simulator header above them is gone),
// Add Part is the labelled primary action (112x32), the tools are 30 px icon buttons (28 px
// below 1200 px wide, so the row fits a 1024 px screen) with zoom percentage, Grid, Snap,
// Save, Load and the new Inspector toggle as icons. Before the redesign (e57faf4 lineage) the
// row sat at y 168-185 with 27 px buttons and wrapped Save/Load onto a second row at 1024 px.
const BASELINE = {
  "1024x768": "addPartButton:384,57,112x32 undoButton:506,58,28x30 redoButton:536,58,28x30 rotateButton:575,58,28x30 duplicateButton:605,58,28x30 deleteButton:635,58,28x30 zoomOutButton:674,58,28x30 zoomInButton:704,58,28x30 fitButton:734,58,28x30 gridToggle:764,58,28x30 snapToggle:794,58,28x30 saveDiagramButton:919,58,28x30 loadDiagramButton:949,58,28x30 inspectorToggle:988,58,28x30",
  "1280x720": "addPartButton:450,57,112x32 undoButton:577,58,30x30 redoButton:609,58,30x30 rotateButton:654,58,30x30 duplicateButton:686,58,30x30 deleteButton:718,58,30x30 zoomOutButton:763,58,30x30 zoomInButton:841,58,30x30 fitButton:873,58,30x30 gridToggle:905,58,30x30 snapToggle:937,58,30x30 saveDiagramButton:1165,58,30x30 loadDiagramButton:1197,58,30x30 inspectorToggle:1242,58,30x30",
  "1920x1080": "addPartButton:668,57,112x32 undoButton:795,58,30x30 redoButton:827,58,30x30 rotateButton:872,58,30x30 duplicateButton:904,58,30x30 deleteButton:936,58,30x30 zoomOutButton:981,58,30x30 zoomInButton:1059,58,30x30 fitButton:1091,58,30x30 gridToggle:1123,58,30x30 snapToggle:1155,58,30x30 saveDiagramButton:1805,58,30x30 loadDiagramButton:1837,58,30x30 inspectorToggle:1882,58,30x30",
};

for (const size of SIZES) {
  test(`circuit toolbar at ${size.width}x${size.height}`, async ({ page }) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize(size);
    await page.goto("/");
    await expect(page.locator("#exampleSelect option")).toHaveCount(EXAMPLE_COUNT);
    await expect(page.locator('.part[data-type="tm4c123gxl-launchpad"]')).toBeVisible();

    const geometry = () => page.evaluate(() =>
      [...document.querySelectorAll(".simulator-toolbar > button, .simulator-toolbar > .library-anchor > button")].map((node) => {
        const r = node.getBoundingClientRect();
        return `${node.id || node.textContent.trim()}:${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)}x${Math.round(r.height)}`;
      }).join(" "));

    const disabled = await geometry();
    console.log(`::notice title=toolbar ${size.width}x${size.height} (nothing selected)::${disabled}`);
    expect(disabled, "no toolbar button shifted, resized, or wrapped").toBe(BASELINE[`${size.width}x${size.height}`]);

    // SVG icons: no text glyph, decorative, 16 px (11 px before the shell redesign's 30 px tool buttons), stroked in the button's text color.
    const iconOf = (id) => page.evaluate((buttonId) => {
      const button = document.querySelector(`#${buttonId}`);
      const svg = button.querySelector("svg.toolbar-icon");
      const box = svg?.getBoundingClientRect();
      const style = svg ? getComputedStyle(svg) : null;
      return {
        text: button.textContent.trim(),
        svg: Boolean(svg),
        hidden: svg?.getAttribute("aria-hidden"),
        focusable: svg?.getAttribute("focusable"),
        size: box ? `${Math.round(box.width)}x${Math.round(box.height)}` : null,
        stroke: style?.stroke ?? null,
        strokeStyle: style ? `${style.strokeWidth} ${style.strokeLinecap} ${style.strokeLinejoin}` : null,
        fill: style?.fill ?? null,
        color: getComputedStyle(button).color,
        label: button.getAttribute("aria-label"),
        title: button.title,
        disabled: button.disabled,
      };
    }, id);
    const expected = {
      undoButton: { label: "Undo", title: "Undo (Ctrl+Z)" },
      redoButton: { label: "Redo", title: "Redo (Ctrl+Y)" },
      rotateButton: { label: "Rotate selected part", title: "Rotate (R)" },
      deleteButton: { label: "Delete selection", title: "Delete (Del)" },
      duplicateButton: { label: "Duplicate selected part", title: "Duplicate (Ctrl+D)" },
    };
    const icons = {};
    for (const [id, names] of Object.entries(expected)) {
      icons[id] = await iconOf(id);
      expect(icons[id], id).toEqual({
        text: "",
        svg: true,
        hidden: "true",
        focusable: "false",
        size: "16x16",
        stroke: icons[id].color,
        strokeStyle: icons[id].strokeStyle,
        fill: "none",
        color: icons[id].color,
        ...names,
        disabled: true,
      });
    }
    // One visual language: same size, stroke weight, caps, joins, and color source.
    for (const id of ["undoButton", "redoButton", "rotateButton", "duplicateButton"]) {
      expect(icons[id].strokeStyle, id).toBe(icons.deleteButton.strokeStyle);
      expect(icons[id].size, id).toBe(icons.deleteButton.size);
      expect(icons[id].color, id).toBe(icons.deleteButton.color);
    }
    await page.locator(".simulator-toolbar").screenshot({ path: `test-results/toolbar-${size.width}x${size.height}-disabled.png` });

    // Select a part so Delete is enabled.
    await page.getByRole("button", { name: /Part/ }).click();
    await page.locator('.library-item[data-type="led"]').click();
    await expect(page.getByRole("button", { name: "Delete selection" })).toBeEnabled();
    const enabled = await geometry();
    expect(enabled, "enabling buttons does not move them").toBe(disabled);
    await expect(page.getByRole("button", { name: "Duplicate selected part" })).toBeEnabled();

    // The icon group (Undo ... Delete) at the browser's actual rendered pixel size.
    const group = await page.evaluate(() => {
      const first = document.querySelector("#undoButton").getBoundingClientRect();
      const last = document.querySelector("#deleteButton").getBoundingClientRect();
      return { x: first.left - 4, y: first.top - 4, width: last.right - first.left + 8, height: first.height + 8 };
    });
    await page.screenshot({ path: `test-results/toolbar-${size.width}x${size.height}-icons-actual-size.png`, clip: group });

    // Rotate turns the selected LED 90 degrees each: button click, R on the canvas, and keyboard
    // focus (Tab from Undo, skipping the disabled Redo) + Enter; undo and redo step through them.
    const led = page.locator('.part[data-part="led1"]');
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    const redo = page.getByRole("button", { name: "Redo", exact: true });
    const rotate = page.getByRole("button", { name: "Rotate selected part" });
    await expect(rotate).toBeEnabled();
    await expect(led).not.toHaveAttribute("transform", /rotate/);
    await rotate.hover();
    expect(await page.evaluate(() => getComputedStyle(document.querySelector("#rotateButton svg")).stroke))
      .toBe(await page.evaluate(() => getComputedStyle(document.querySelector("#rotateButton")).color));
    await page.locator(".simulator-toolbar").screenshot({ path: `test-results/toolbar-${size.width}x${size.height}-rotate-hover.png` });
    await rotate.click();
    await expect(led).toHaveAttribute("transform", /rotate\(90/);
    await page.mouse.move(0, 0);
    await page.locator("#circuitCanvas").press("r");
    await expect(led).toHaveAttribute("transform", /rotate\(180/);
    await expect(redo).toBeDisabled();
    await page.locator("#undoButton").focus();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement.id)).toBe("rotateButton");
    expect(await page.evaluate(() => document.activeElement.matches(":focus-visible"))).toBe(true);
    await page.locator(".simulator-toolbar").screenshot({ path: `test-results/toolbar-${size.width}x${size.height}-rotate-focus.png` });
    await page.keyboard.press("Enter");
    await expect(led).toHaveAttribute("transform", /rotate\(270/);
    expect(await geometry(), "rotating does not move toolbar buttons").toBe(disabled);
    await undo.click();
    await expect(led).toHaveAttribute("transform", /rotate\(180/);
    await page.locator("#circuitCanvas").press("Control+z");
    await expect(led).toHaveAttribute("transform", /rotate\(90/);
    await redo.click();
    await expect(led).toHaveAttribute("transform", /rotate\(180/);
    await page.locator("#circuitCanvas").press("Control+y");
    await expect(led).toHaveAttribute("transform", /rotate\(270/);
    for (let i = 0; i < 3; i++) {
      await page.locator("#circuitCanvas").press("Control+z");
    }
    await expect(led).not.toHaveAttribute("transform", /rotate/);
    await expect(rotate).toBeDisabled(); // undo clears the selection: nothing to rotate
    await page.evaluate(() => window.__tm4c.workspace.select({ kind: "part", id: "led1" }));
    await expect(rotate).toBeEnabled();

    // Duplicate: hover color, keyboard focus (Tab from Rotate), button click, Ctrl+D, and undo.
    await page.getByRole("button", { name: "Duplicate selected part" }).hover();
    expect(await page.evaluate(() => getComputedStyle(document.querySelector("#duplicateButton svg")).stroke))
      .toBe(await page.evaluate(() => getComputedStyle(document.querySelector("#duplicateButton")).color));
    await page.locator(".simulator-toolbar").screenshot({ path: `test-results/toolbar-${size.width}x${size.height}-duplicate-hover.png` });
    await page.mouse.move(0, 0);
    await page.locator("#rotateButton").focus();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement.id)).toBe("duplicateButton");
    expect(await page.evaluate(() => document.activeElement.matches(":focus-visible"))).toBe(true);
    await page.locator(".simulator-toolbar").screenshot({ path: `test-results/toolbar-${size.width}x${size.height}-duplicate-focus.png` });
    await page.keyboard.press("Enter"); // keyboard activation duplicates like a click
    await expect(page.locator('.part[data-part="led2"]')).toHaveCount(1);
    await page.getByRole("button", { name: "Duplicate selected part" }).click();
    await expect(page.locator('.part[data-part="led3"]')).toHaveCount(1);
    await page.locator("#circuitCanvas").press("Control+d");
    await expect(page.locator('.part[data-part="led4"]')).toHaveCount(1);
    expect(await geometry(), "duplicating does not move toolbar buttons").toBe(disabled);

    // Undo reverts one duplicate each: button click, keyboard focus (Tab from Part) + Enter, and Ctrl+Z.
    await expect(undo).toBeEnabled();
    await undo.hover();
    expect(await page.evaluate(() => getComputedStyle(document.querySelector("#undoButton svg")).stroke))
      .toBe(await page.evaluate(() => getComputedStyle(document.querySelector("#undoButton")).color));
    await page.locator(".simulator-toolbar").screenshot({ path: `test-results/toolbar-${size.width}x${size.height}-undo-hover.png` });
    await undo.click();
    await expect(page.locator('.part[data-part="led4"]')).toHaveCount(0);
    await page.mouse.move(0, 0);
    await page.locator("#addPartButton").focus();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement.id)).toBe("undoButton");
    expect(await page.evaluate(() => document.activeElement.matches(":focus-visible"))).toBe(true);
    await page.locator(".simulator-toolbar").screenshot({ path: `test-results/toolbar-${size.width}x${size.height}-undo-focus.png` });
    await page.keyboard.press("Enter");
    await expect(page.locator('.part[data-part="led3"]')).toHaveCount(0);
    await page.locator("#circuitCanvas").press("Control+z");
    await expect(page.locator('.part[data-part^="led"]')).toHaveCount(1);
    expect(await geometry(), "undoing does not move toolbar buttons").toBe(disabled);

    // Redo restores each undone duplicate: button click, keyboard focus (Tab from Undo) + Enter,
    // Ctrl+Y, and Ctrl+Shift+Z after one more undo.
    await expect(redo).toBeEnabled();
    await redo.hover();
    expect(await page.evaluate(() => getComputedStyle(document.querySelector("#redoButton svg")).stroke))
      .toBe(await page.evaluate(() => getComputedStyle(document.querySelector("#redoButton")).color));
    await page.locator(".simulator-toolbar").screenshot({ path: `test-results/toolbar-${size.width}x${size.height}-redo-hover.png` });
    await redo.click();
    await expect(page.locator('.part[data-part="led2"]')).toHaveCount(1);
    await page.mouse.move(0, 0);
    await page.locator("#undoButton").focus();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement.id)).toBe("redoButton");
    expect(await page.evaluate(() => document.activeElement.matches(":focus-visible"))).toBe(true);
    await page.locator(".simulator-toolbar").screenshot({ path: `test-results/toolbar-${size.width}x${size.height}-redo-focus.png` });
    await page.keyboard.press("Enter");
    await expect(page.locator('.part[data-part="led3"]')).toHaveCount(1);
    await page.locator("#circuitCanvas").press("Control+y");
    await expect(page.locator('.part[data-part="led4"]')).toHaveCount(1);
    await expect(redo).toBeDisabled();
    await page.locator("#circuitCanvas").press("Control+z");
    await expect(page.locator('.part[data-part="led4"]')).toHaveCount(0);
    await page.locator("#circuitCanvas").press("Control+Shift+z");
    await expect(page.locator('.part[data-part="led4"]')).toHaveCount(1);
    await expect(redo).toBeDisabled();
    expect(await geometry(), "redoing does not move toolbar buttons").toBe(disabled);
    for (let i = 0; i < 3; i++) {
      await page.locator("#circuitCanvas").press("Control+z");
    }
    await expect(page.locator('.part[data-part^="led"]')).toHaveCount(1);
    await page.evaluate(() => window.__tm4c.workspace.select({ kind: "part", id: "led1" }));
    await expect(page.getByRole("button", { name: "Delete selection" })).toBeEnabled();
    await page.getByRole("button", { name: "Delete selection" }).hover();
    // The icon follows the hover text color.
    expect(await page.evaluate(() => getComputedStyle(document.querySelector("#deleteButton svg")).stroke))
      .toBe(await page.evaluate(() => getComputedStyle(document.querySelector("#deleteButton")).color));
    await page.locator(".simulator-toolbar").screenshot({ path: `test-results/toolbar-${size.width}x${size.height}-hover.png` });
    await page.getByRole("button", { name: "Delete selection" }).focus();
    await page.locator(".simulator-toolbar").screenshot({ path: `test-results/toolbar-${size.width}x${size.height}-focus.png` });

    // Clicking Delete still removes the selected part.
    await page.getByRole("button", { name: "Delete selection" }).click();
    await expect(page.locator('.part[data-part="led1"]')).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Delete selection" })).toBeDisabled();

    // The keyboard shortcut is unchanged: undo, reselect, and press Delete on the canvas.
    await page.locator("#circuitCanvas").press("Control+z");
    await expect(page.locator('.part[data-part="led1"]')).toHaveCount(1);
    await page.evaluate(() => window.__tm4c.workspace.select({ kind: "part", id: "led1" }));
    await expect(page.getByRole("button", { name: "Delete selection" })).toBeEnabled();
    await page.locator("#circuitCanvas").press("Delete");
    await expect(page.locator('.part[data-part="led1"]')).toHaveCount(0);

    // Undo the delete, then the add: the history is empty again and Undo is disabled.
    await undo.click();
    await expect(page.locator('.part[data-part="led1"]')).toHaveCount(1);
    await undo.click();
    await expect(page.locator('.part[data-part^="led"]')).toHaveCount(0);
    await expect(undo).toBeDisabled();
    expect(await geometry(), "Undo disabled again: no toolbar button moved").toBe(disabled);

    // Redo replays the add and then the delete; with nothing left to redo it is disabled.
    await expect(redo).toBeEnabled();
    await redo.click();
    await expect(page.locator('.part[data-part="led1"]')).toHaveCount(1);
    await redo.click();
    await expect(page.locator('.part[data-part="led1"]')).toHaveCount(0);
    await expect(redo).toBeDisabled();
    await expect(undo).toBeEnabled();
    expect(await geometry(), "Redo disabled again: no toolbar button moved").toBe(disabled);

    // Load is a Tab stop right after Save, with a visible focus ring; Tab then moves on to the
    // Inspector toggle (the toolbar's last tool since the shell redesign), then to the canvas.
    await page.locator("#saveDiagramButton").focus();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement.id)).toBe("loadDiagramButton");
    expect(await page.evaluate(() => document.activeElement.matches(":focus-visible"))).toBe(true);
    expect(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle)).not.toBe("none");
    await page.locator(".simulator-toolbar").screenshot({ path: `test-results/toolbar-${size.width}x${size.height}-load-focus.png` });
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement.id)).toBe("inspectorToggle");
    expect(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle)).not.toBe("none");
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement.id)).toBe("circuitCanvas");
    expect(await geometry(), "focus does not move toolbar buttons").toBe(disabled);
    expect(errors).toEqual([]);
  });
}
