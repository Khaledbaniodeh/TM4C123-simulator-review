/*
 * Syntax colouring for the firmware editor. The source is split into tokens
 * (comments, string and character literals, preprocessor directives,
 * numbers, keywords, types, names in capitals such as register and macro
 * names, and function names) and rendered as HTML for a layer drawn under
 * the editor's transparent text. Text is only ever escaped, never
 * interpreted; the layer has exactly the characters of the source, so it
 * lines up with the textarea character for character. Files ending in .s are
 * coloured as GNU assembly.
 */

const KEYWORDS = new Set([
  "auto", "break", "case", "const", "continue", "default", "do", "else", "enum", "extern", "for", "goto", "if",
  "inline", "register", "restrict", "return", "sizeof", "static", "struct", "switch", "typedef", "union",
  "volatile", "while", "_Static_assert", "_Alignas", "_Alignof", "_Noreturn", "asm", "__asm", "__asm__",
  "__attribute__", "__volatile__",
]);

const TYPES = new Set([
  "void", "char", "short", "int", "long", "float", "double", "signed", "unsigned", "_Bool", "bool",
  "size_t", "ptrdiff_t", "uintptr_t", "intptr_t",
  "uint8_t", "uint16_t", "uint32_t", "uint64_t", "int8_t", "int16_t", "int32_t", "int64_t",
]);

const IDENT_START = /[A-Za-z_]/;
const IDENT = /[A-Za-z0-9_]/;
const DIGIT = /[0-9]/;
const NUMBER = /^(?:0[xX][0-9a-fA-F]+|0[bB][01]+|[0-9]+\.?[0-9]*(?:[eE][+-]?[0-9]+)?|\.[0-9]+(?:[eE][+-]?[0-9]+)?)[uUlLfF]*/;

/**
 * Splits C source into [{ kind, text }]; joining the texts gives the source
 * back unchanged. Kinds: plain, comment, string, preprocessor, number,
 * keyword, type, constant (a name in capitals), function.
 */
export function tokenize(source) {
  const tokens = [];
  const push = (kind, text) => {
    const last = tokens.at(-1);
    if (last && last.kind === kind && kind === "plain") {
      last.text += text;
    } else {
      tokens.push({ kind, text });
    }
  };
  const length = source.length;
  let i = 0;
  let lineStart = true; // only whitespace so far on this line
  while (i < length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === "\n") {
      push("plain", c);
      i += 1;
      lineStart = true;
      continue;
    }
    if (c === " " || c === "\t" || c === "\r" || c === "\f" || c === "\v") {
      let end = i + 1;
      while (end < length && " \t\r\f\v".includes(source[end])) {
        end += 1;
      }
      push("plain", source.slice(i, end));
      i = end;
      continue;
    }
    let end;
    if (c === "/" && next === "/") {
      end = source.indexOf("\n", i);
      end = end === -1 ? length : end;
      push("comment", source.slice(i, end));
    } else if (c === "/" && next === "*") {
      end = source.indexOf("*/", i + 2);
      end = end === -1 ? length : end + 2;
      push("comment", source.slice(i, end));
    } else if (c === "#" && lineStart) {
      // The directive itself (#define, #include, ...); the rest of the line is coloured as code,
      // so macro names, values and register addresses keep their own colours.
      end = i + 1;
      while (end < length && (source[end] === " " || source[end] === "\t")) {
        end += 1;
      }
      while (end < length && IDENT.test(source[end])) {
        end += 1;
      }
      const directive = source.slice(i, end);
      push("preprocessor", directive);
      // #include <file.h>: the file name reads as a string.
      if (/include$/.test(directive)) {
        let open = end;
        while (open < length && (source[open] === " " || source[open] === "\t")) {
          open += 1;
        }
        const close = source[open] === "<" ? source.indexOf(">", open) : -1;
        if (close !== -1 && !source.slice(open, close).includes("\n")) {
          push("plain", source.slice(end, open));
          push("string", source.slice(open, close + 1));
          end = close + 1;
        }
      }
    } else if (c === '"' || c === "'") {
      end = i + 1;
      while (end < length && source[end] !== c && source[end] !== "\n") {
        end += source[end] === "\\" ? 2 : 1;
      }
      end = Math.min(length, source[end] === c ? end + 1 : end);
      push("string", source.slice(i, end));
    } else if (DIGIT.test(c) || (c === "." && DIGIT.test(next ?? ""))) {
      const match = NUMBER.exec(source.slice(i, i + 64));
      end = i + (match ? match[0].length : 1);
      push("number", source.slice(i, end));
    } else if (IDENT_START.test(c)) {
      end = i + 1;
      while (end < length && IDENT.test(source[end])) {
        end += 1;
      }
      const word = source.slice(i, end);
      let after = end;
      while (after < length && (source[after] === " " || source[after] === "\t")) {
        after += 1;
      }
      let kind = "plain";
      if (KEYWORDS.has(word)) {
        kind = "keyword";
      } else if (TYPES.has(word)) {
        kind = "type";
      } else if (word.length > 1 && /^[A-Z][A-Z0-9_]*$/.test(word)) {
        kind = "constant";
      } else if (source[after] === "(") {
        kind = "function";
      }
      push(kind, word);
    } else {
      end = i + 1;
      push("plain", c);
    }
    i = end;
    lineStart = false;
  }
  return tokens;
}

/** Comment, string, directive (.word), number, or name (is it a label?); then white space and anything else. */
const ASSEMBLY = /(\/\*[\s\S]*?(?:\*\/|$)|(?:@|\/\/)[^\n]*)|("(?:\\.|[^"\\\n])*"?)|(\.\w+)|(\d\w*)|([A-Za-z_$][\w.$]*)(?=([ \t]*:)?)|\s+|./gs;
const REGISTER = /^(?:r(?:1[0-5]|[0-9])|sp|lr|pc|[ax]psr)$/i;

/** The same for GNU assembly: instructions are keywords, registers types, and labels functions. */
export function tokenizeAssembly(source) {
  const tokens = [];
  let instructionNext = true; // at the start of a statement, or after its label
  for (const [text, comment, string, directive, number, name, label] of source.matchAll(ASSEMBLY)) {
    let kind = "plain";
    if (comment || string || directive || number) {
      kind = comment ? "comment" : string ? "string" : directive ? "preprocessor" : "number";
    } else if (name) {
      if (instructionNext) {
        kind = label ? "function" : "keyword";
      } else if (REGISTER.test(name)) {
        kind = "type";
      } else if (name.length > 1 && /^[A-Z][A-Z0-9_]*$/.test(name)) {
        kind = "constant";
      }
    }
    if (/[\n;]/.test(text) && kind === "plain") {
      instructionNext = true;
    } else if (kind !== "comment" && kind !== "function" && text !== ":" && /\S/.test(text)) {
      instructionNext = false;
    }
    tokens.push({ kind, text });
  }
  return tokens;
}

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escapeHtml = (text) => text.replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

/** HTML for the colouring layer; a final newline gets a space so the layer is as tall as the textarea. */
export function highlightHtml(source, fileName = "main.c") {
  const html = (fileName.endsWith(".s") ? tokenizeAssembly : tokenize)(source)
    .map(({ kind, text }) => (kind === "plain" ? escapeHtml(text) : `<span class="tok-${kind}">${escapeHtml(text)}</span>`))
    .join("");
  return source.endsWith("\n") || source === "" ? `${html} ` : html;
}
