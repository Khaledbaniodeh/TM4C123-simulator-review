/*
 * Syntax colouring of firmware source (apps/web/c-highlight.js): token
 * kinds on real example code, round-tripping, and escaping.
 */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import { highlightHtml, tokenize, tokenizeAssembly } from "../apps/web/c-highlight.js";

const kinds = (source) => tokenize(source).filter((t) => t.kind !== "plain").map((t) => `${t.kind}:${t.text}`);

describe("firmware editor syntax colouring", () => {
  it("gives every example back exactly when its tokens are joined", async () => {
    for (const id of ["gpiof-red-led", "three-timers", "lcd1602-hello", "adc-potentiometer", "lab-gpio-interrupts"]) {
      const source = await readFile(new URL(`../examples/${id}/main.c`, import.meta.url), "utf8");
      assert.equal(tokenize(source).map((t) => t.text).join(""), source, id);
    }
  });

  it("colours .s files as assembly, and gives them back exactly", async () => {
    for (const id of ["lab5-blink", "lab5-rgb"]) {
      const source = await readFile(new URL(`../examples/${id}/main.s`, import.meta.url), "utf8");
      assert.equal(tokenizeAssembly(source).map((t) => t.text).join(""), source, id);
    }
    const source = "        .equ RED, 0x2   @ Keil's \"red\"\nloop:   ADD.W r0, SP, #RED ; b loop\n        /* two\n lines */ LDR R1, =value\n";
    assert.deepEqual(tokenizeAssembly(source).filter((t) => t.kind !== "plain").map((t) => `${t.kind}:${t.text}`), [
      "preprocessor:.equ", "constant:RED", "number:0x2", "comment:@ Keil's \"red\"",
      "function:loop", "keyword:ADD.W", "type:r0", "type:SP", "constant:RED", "keyword:b",
      "comment:/* two\n lines */", "keyword:LDR", "type:R1",
    ]);
    assert.match(highlightHtml("@ <b>\n", "main.s"), /^<span class="tok-comment">@ &lt;b&gt;<\/span>\n $/);
  });

  it("recognises comments, directives, strings, numbers, keywords, types, constants, and calls", () => {
    const source = [
      '#include "TM4C123.h"',
      "#define PF1_RED_LED (1u << 1) /* PF1 */",
      "static volatile uint32_t g_ticks = 0x1Fu; // counter",
      "int main(void)",
      "{",
      "    SYSCTL->RCGCGPIO |= (1u << 5);",
      "    lcd_print(\"Hi \\\"there\\\"\", 'x', 3.5f);",
      "    return 0;",
      "}",
    ].join("\n");
    assert.deepEqual(kinds(source), [
      "preprocessor:#include", 'string:"TM4C123.h"',
      "preprocessor:#define", "constant:PF1_RED_LED", "number:1u", "number:1",
      "comment:/* PF1 */",
      "keyword:static", "keyword:volatile", "type:uint32_t", "number:0x1Fu", "comment:// counter",
      "type:int", "function:main", "type:void",
      "constant:SYSCTL", "constant:RCGCGPIO", "number:1u", "number:5",
      "function:lcd_print", 'string:"Hi \\"there\\""', "string:'x'", "number:3.5f",
      "keyword:return", "number:0",
    ]);
  });

  it("keeps a block comment across lines and an unterminated one to the end", () => {
    assert.deepEqual(kinds("a /* one\ntwo */ b"), ["comment:/* one\ntwo */"]);
    assert.deepEqual(kinds("x /* open"), ["comment:/* open"]);
    assert.deepEqual(kinds('s = "no end\nnext'), ['string:"no end']);
  });

  it("colours the directive, and the rest of its line as code; # only starts a directive at the start of a line", () => {
    assert.deepEqual(kinds("  #if DEBUG\nx # y"), ["preprocessor:#if", "constant:DEBUG"]);
    assert.deepEqual(kinds("#define A \\\n  1\nOK"), ["preprocessor:#define", "number:1", "constant:OK"]);
    assert.deepEqual(kinds("#include <stdint.h>\n# define LIMIT 0x10u"), ["preprocessor:#include", "string:<stdint.h>", "preprocessor:# define", "constant:LIMIT", "number:0x10u"]);
  });

  it("colours a long file in a few milliseconds (it runs on every keystroke)", async () => {
    const example = await readFile(new URL("../examples/lcd1602-hello/main.c", import.meta.url), "utf8");
    const long = Array(10).fill(example).join("\n"); // ten times the longest example, about 1300 lines
    for (let i = 0; i < 5; i++) {
      highlightHtml(long);
    }
    const runs = 20;
    const started = performance.now();
    for (let i = 0; i < runs; i++) {
      highlightHtml(long);
    }
    const perRender = (performance.now() - started) / runs;
    assert.ok(perRender < 50, `${perRender.toFixed(1)} ms per render`);
  });

  it("escapes markup and keeps the layer as tall as the text", () => {
    const html = highlightHtml('char *s = "<b>&</b>";\n');
    assert.ok(html.includes("&lt;b&gt;&amp;&lt;/b&gt;"));
    assert.ok(!html.includes("<b>"));
    assert.ok(html.endsWith(" "));
    assert.equal(highlightHtml(""), " ");
  });
});
