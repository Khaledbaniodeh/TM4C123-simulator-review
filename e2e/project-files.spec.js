/*
 * Projects of several code files: the Lab 8 example opens as main.c, lcd.c
 * and lcd.h and runs unchanged; a student can add, edit, switch and remove
 * files; problems lead to the right file; and a reload restores all of them.
 * A project that is one main.c looks and works as before.
 */
import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { EXAMPLE_COUNT } from "./examples.js";

const LAB8 = ["main.c", "lcd.c", "lcd.h"];

async function open(page, size = { width: 1280, height: 720 }) {
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize(size);
  await page.goto("/");
  await ready(page);
  return errors;
}

async function ready(page) {
  await expect(page.locator("#exampleSelect option")).toHaveCount(EXAMPLE_COUNT);
  await expect(page.locator("#exampleSummary")).not.toBeEmpty();
}

const tabs = (page) => page.locator("#fileTabs .file-tab").allTextContents().then((names) => names.map((name) => name.trim()));
const tab = (page, name) => page.locator(`#fileTabs .file-tab[data-file="${name}"]`);
const openTab = (page) => page.locator("#fileTabs .file-tab[aria-selected=true]").getAttribute("data-file");
const code = (page) => page.inputValue("#codeEditor");
const published = async (name) => (await readFile(new URL(`../examples/lab8-lcd/${name}`, import.meta.url), "utf8")).replace(/\r\n/g, "\n");

/** Answers the next dialog; resolves with its text. */
const answer = (page, value) => new Promise((resolve) => {
  page.once("dialog", async (dialog) => {
    const message = dialog.message();
    await (value === null ? dialog.dismiss() : dialog.accept(value));
    resolve(message);
  });
});

async function addFile(page, name, text) {
  const asked = answer(page, name);
  await page.click("#addFileButton");
  await asked;
  await expect(tab(page, name)).toHaveAttribute("aria-selected", "true");
  await page.fill("#codeEditor", text);
}

test("Lab 8 runs from its original main.c, lcd.c and lcd.h; single-file examples still run after it", async ({ page }) => {
  const errors = await open(page);
  expect(await tabs(page)).toEqual(["main.c"]);
  await expect(page.locator("#removeFileButton")).toBeHidden();

  await page.selectOption("#exampleSelect", "lab8-lcd");
  expect(await tabs(page)).toEqual(LAB8);
  for (const name of LAB8) {
    await tab(page, name).click();
    expect(await code(page), name).toBe(await published(name));
    await expect(page.locator("#codeEditor")).toHaveAccessibleName(`Firmware source code (${name})`);
  }
  await page.screenshot({ path: "test-results/project-files-lab8.png" });

  await page.click("#runButton");
  const lcd = page.locator('.part[data-part="lcd1"] .part-lcd');
  await expect(lcd).toHaveAttribute("data-row0", "ENCS4110 Lab    ", { timeout: 120_000 });
  await expect(page.locator("#editorStatus")).toHaveText("Built");
  await expect(page.locator("#consoleOutput")).toContainText("Compiling main.c, lcd.c and lcd.h");
  await page.screenshot({ path: "test-results/project-files-lab8-running.png" });
  await page.click("#stopButton");

  // Nothing was edited, so the switch does not ask; one file again, and it runs.
  await page.selectOption("#exampleSelect", "gpiof-red-led");
  expect(await tabs(page)).toEqual(["main.c"]);
  await page.click("#runButton");
  await expect(page.locator("#simulationStatus")).toHaveText("Running", { timeout: 120_000 });
  await expect(page.locator('#pinTable tr[data-pin="PF1"]')).toContainText("HIGH", { timeout: 60_000 });
  await page.click("#stopButton");
  expect(errors).toEqual([]);
});

test("each file keeps its edits, cursor and scroll position while another is open", async ({ page }) => {
  const errors = await open(page);
  await page.selectOption("#exampleSelect", "lab8-lcd");
  await tab(page, "lcd.c").click();
  await page.evaluate(() => {
    const editor = document.querySelector("#codeEditor");
    editor.setSelectionRange(700, 700);
    editor.scrollTop = 300;
  });
  await tab(page, "lcd.c").focus();
  await page.keyboard.press("ArrowRight");
  expect(await openTab(page)).toBe("lcd.h");
  await page.keyboard.press("ArrowRight");
  expect(await openTab(page), "the arrow keys wrap around").toBe("main.c");
  await page.locator("#codeEditor").press("Control+End");
  await page.keyboard.type("/* mine */");
  await expect(page.locator("#editorStatus")).toHaveText("Not built");
  await tab(page, "lcd.c").click();
  const view = await page.evaluate(() => {
    const editor = document.querySelector("#codeEditor");
    return [editor.selectionStart, editor.scrollTop, document.querySelector("#codeHighlight").scrollTop, document.querySelector("#lineNumbers").scrollTop];
  });
  expect(view).toEqual([700, 300, 300, 300]);
  await tab(page, "main.c").click();
  expect(await code(page)).toBe(`${await published("main.c")}/* mine */`);
  expect(errors).toEqual([]);
});

test("a student's own files: add, build, follow an error to its file, reload, remove", async ({ page }) => {
  const errors = await open(page);
  await page.fill("#codeEditor", '#include "led.h"\n\nint main(void)\n{\n    led_on();\n    while (1) { }\n}\n');

  // Names that cannot work are explained and asked for again; Cancel adds nothing.
  const prompts = [];
  const refuse = (dialog) => {
    prompts.push(dialog.message());
    return prompts.length === 1 ? dialog.accept("led.cpp") : dialog.dismiss();
  };
  page.on("dialog", refuse);
  await page.click("#addFileButton");
  await expect.poll(() => prompts.length).toBe(2);
  page.off("dialog", refuse);
  expect(prompts[0]).toContain(".c, .h or .s");
  expect(prompts[1]).toContain("File names need");
  expect(await tabs(page)).toEqual(["main.c"]);

  await addFile(page, "led.c", '#include "TM4C123.h"\n#include "led.h"\n\nvoid led_on(void)\n{\n    SYSCTL->RCGCGPIO |= 1 << 5;\n    while (!(SYSCTL->PRGPIO & (1 << 5))) { }\n    GPIOF->DIR |= 1 << 1;\n    GPIOF->DEN |= 1 << 1;\n    GPIOF->DATA |= 1 << red;\n}\n');
  await addFile(page, "led.h", "void led_on(void);\n");
  expect(await tabs(page)).toEqual(["main.c", "led.c", "led.h"]);

  // The error is in led.c: the build opens that file at the line, and so does the Problems list.
  await tab(page, "main.c").click();
  await page.click("#compileButton");
  await expect(page.locator("#editorStatus")).toHaveText(/^Build failed: 1 error/, { timeout: 90_000 });
  expect(await openTab(page)).toBe("led.c");
  await expect(page.locator("#lineNumbers .gutter-mark.error")).toHaveText("10");
  await tab(page, "main.c").click();
  await expect(page.locator("#lineNumbers .gutter-mark")).toHaveCount(0);
  const problem = page.locator("#problemsOutput button.problem-row").first();
  await expect(problem).toContainText("led.c:10");
  await problem.click();
  expect(await openTab(page)).toBe("led.c");
  expect(await page.evaluate(() => { const e = document.querySelector("#codeEditor"); return e.value.slice(e.selectionStart, e.selectionEnd); })).toBe("red");

  await page.fill("#codeEditor", (await code(page)).replace("1 << red", "1 << 1"));
  await page.click("#runButton");
  await expect(page.locator("#simulationStatus")).toHaveText("Running", { timeout: 120_000 });
  await page.click("#stopButton");

  // A reload restores every file.
  await page.reload();
  await ready(page);
  await expect(page.locator("#workspaceMessage")).toContainText("Restored your main.c, led.c and led.h");
  expect(await tabs(page)).toEqual(["main.c", "led.c", "led.h"]);
  await tab(page, "led.c").click();
  expect(await code(page)).toContain("1 << 1;\n}");

  // Remove asks first; the rest stays.
  let asked = answer(page, null);
  await page.click("#removeFileButton");
  expect(await asked).toContain("Remove led.c");
  expect(await tabs(page)).toHaveLength(3);
  asked = answer(page, "");
  await page.click("#removeFileButton");
  await asked;
  expect(await tabs(page)).toEqual(["main.c", "led.h"]);
  expect(await openTab(page)).toBe("main.c");
  await page.reload();
  await ready(page);
  expect(await tabs(page)).toEqual(["main.c", "led.h"]);

  // Switching examples names the files it would replace.
  asked = answer(page, null);
  await page.selectOption("#exampleSelect", "gpiof-blink");
  expect(await asked).toContain("your edited main.c and led.h");
  expect(await tabs(page)).toEqual(["main.c", "led.h"]);
  expect(errors).toEqual([]);
});

test("Lab 5 in assembly: the converted example runs, and the Keil original is explained once", async ({ page }) => {
  const errors = await open(page);
  await page.selectOption("#exampleSelect", "lab5-rgb");
  expect(await tabs(page)).toEqual(["main.s"]);
  await expect(page.locator("#exampleSummary")).toContainText("Keil's assembler");
  await expect(page.locator("#codeHighlight .tok-keyword").first()).toHaveText("BL");
  await page.click("#runButton");
  await expect(page.locator("#simulationStatus")).toHaveText("Running", { timeout: 120_000 });
  await expect(page.locator('#pinTable tr[data-pin="PF2"]')).toContainText("HIGH", { timeout: 60_000 });
  await page.screenshot({ path: "test-results/lab5-assembly-running.png" });
  await page.click("#stopButton");

  const keil = await readFile(new URL("../tests/fixtures/firmware/encs4110/gpio-example1.asm", import.meta.url), "utf8");
  await page.fill("#codeEditor", keil.replace(/\r\n/g, "\n"));
  await page.click("#compileButton");
  await expect(page.locator("#editorStatus")).toHaveText(/^Build failed: 1 error/, { timeout: 90_000 });
  await expect(page.locator("#problemsOutput button.problem-row")).toHaveCount(1);
  await expect(page.locator("#problemsOutput")).toContainText("This is Keil assembly");
  await page.screenshot({ path: "test-results/lab5-keil-explained.png" });

  await page.click("#helpButton");
  await expect(page.locator("#helpPanel")).toContainText("Assembly from Keil (Lab 5)");
  await page.locator(".help-table").scrollIntoViewIfNeeded();
  await page.screenshot({ path: "test-results/lab5-help.png" });
  expect(errors).toEqual([]);
});

for (const size of [{ width: 1024, height: 768 }, { width: 1280, height: 720 }, { width: 1366, height: 650 }]) {
  test(`three file tabs, the build state and the file buttons fit the header at ${size.width}x${size.height}`, async ({ page }) => {
    await open(page, size);
    await page.selectOption("#exampleSelect", "lab8-lcd");
    const fit = await page.evaluate(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      const header = box(".editor-panel .pane-header");
      const order = ["#fileTabs", "#addFileButton", "#removeFileButton", "#editorStatus"].map(box);
      return {
        inside: order.every((r) => r.left >= header.left && r.right <= header.right && r.top >= header.top && r.bottom <= header.bottom),
        apart: order.slice(1).every((r, i) => r.left >= order[i].right - 1),
        tabs: Math.round(order[0].width),
      };
    });
    console.log(`::notice title=file tabs ${size.width}x${size.height}::${JSON.stringify(fit)}`);
    expect(fit.inside).toBe(true);
    expect(fit.apart).toBe(true);
    for (const name of LAB8) {
      await tab(page, name).click();
      await expect(tab(page, name)).toBeInViewport({ ratio: 0.9 });
    }
    await page.locator(".editor-panel .pane-header").screenshot({ path: `test-results/project-files-header-${size.width}x${size.height}.png` });
  });
}
