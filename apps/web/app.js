/*
 * TM4C123 Simulator — browser application controller.
 *
 * Responsibilities (each in its own module):
 *   - simulation session: compile/run/reset via the local orchestrator,
 *     event stream from Renode                               (this file)
 *   - board/pin projection of simulator events               (board-state.js)
 *   - circuit editing, undo/redo, diagram.json               (workspace/*.js)
 *   - logic-level evaluation of wired external parts          (workspace/netlist.js)
 *
 * The browser never decides hardware state: LEDs, pin values, and timing
 * come from Renode events. External parts only translate wiring into pin
 * drives that are applied through the real GPIO model.
 */
import { applyEvent, createBoardState, describePin, formatVirtualTime } from "./board-state.js";
import { BOARD_PART } from "./board/launchpad.js";
import { CATALOG, LIBRARY, LIBRARY_CATEGORIES, RESISTOR_VALUES, formatOhms, parseOhms, resistorBands } from "./workspace/parts.js";
import { Workspace } from "./workspace/canvas.js";
import { History, WIRE_COLORS, commands, createDiagram, findPart, parseDiagram, serializeDiagram, splitEndpoint } from "./workspace/diagram.js";
import { evaluateCircuit } from "./workspace/netlist.js";
import { checkLed } from "./workspace/check-led.js";
import { LcdSimulation, bindLcd } from "./workspace/lcd.js";
import { describeAnalogInput, evaluateAnalog, potPosition } from "./workspace/analog.js";
import { LatestSender } from "./latest-sender.js";
import { DraftStore, browserStorage, compareWork } from "./draft-store.js";
import { checkFiles, fileNames, projectKey } from "./project-files.js";
import { describeLocation, groupDiagnostics, isNavigable, lineMarks, nextProblem, problemRange, summarize } from "./diagnostics.js";
import { CATEGORIES, ConsoleLog, DEFAULT_FILTER, consoleRows } from "./console-log.js";
import { createShell, isTyping } from "./layout.js";
import { groupByLab, startingExample } from "./example-list.js";
import { highlightHtml } from "./c-highlight.js";

const CAPABILITIES = [
  { name: "ARM GCC build → Cortex-M4 ELF", status: "verified" },
  { name: "Cortex-M4 execution (Renode)", status: "verified" },
  { name: "SYSCTL clock gating (GPIO, timers, ADC)", status: "verified" },
  { name: "GPIO A–F: DIR / DEN / masked DATA", status: "verified" },
  { name: "Pull-up / pull-down, open drain", status: "verified" },
  { name: "PF0 GPIOLOCK / GPIOCR commit", status: "verified" },
  { name: "GPIO edge interrupts → NVIC → ISR", status: "verified" },
  { name: "Bus fault: unclocked / reserved access", status: "verified" },
  { name: "On-board RGB LED, SW1/SW2", status: "verified" },
  { name: "Wired external LED / resistor / pushbutton (logic level)", status: "verified" },
  { name: "PLL / RCC / RCC2 system clock (16–80 MHz)", status: "verified" },
  { name: "SysTick interrupt and COUNTFLAG at the core clock", status: "verified" },
  { name: "GPTM 16/32-bit periodic timers + IRQs", status: "verified" },
  { name: "CMSIS-style TM4C123.h + SystemInit (50 MHz)", status: "verified" },
  { name: "ADC0/ADC1 SS3, temperature sensor, potentiometer", status: "verified" },
  { name: "LCD1602 (HD44780) in the workspace", status: "verified" },
  { name: "UART0 / serial terminal", status: "missing" },
  { name: "Logic analyzer capture", status: "missing" },
];

const STATUS_LABELS = {
  verified: "Implemented & tested",
  unverified: "Engine-provided, not yet verified",
  missing: "Not implemented yet",
};

/** GPIOs whose live state is shown when a board component is selected. */
const COMPONENT_PINS = {
  D1: ["PF1", "PF2", "PF3"],
  SW1: ["PF4"],
  SW2: ["PF0"],
  R9: ["PD0", "PB6"],
  R10: ["PD1", "PB7"],
};

const $ = (selector) => document.querySelector(selector);

const elements = {
  exampleSelect: $("#exampleSelect"),
  exampleSummary: $("#exampleSummary"),
  compileButton: $("#compileButton"),
  runButton: $("#runButton"),
  pauseButton: $("#pauseButton"),
  resetButton: $("#resetButton"),
  stopButton: $("#stopButton"),
  editor: $("#codeEditor"),
  fileTabs: $("#fileTabs"),
  fileTabTemplate: $("#fileTabTemplate"),
  addFileButton: $("#addFileButton"),
  removeFileButton: $("#removeFileButton"),
  lineNumbers: $("#lineNumbers"),
  editorHighlight: $("#editorHighlight"),
  codeHighlight: $("#codeHighlight"),
  cursorPosition: $("#cursorPosition"),
  editorStatus: $("#editorStatus"),
  draftStatus: $("#draftStatus"),
  simulationStatus: $("#simulationStatus"),
  stateIndicator: $("#stateIndicator"),
  virtualTime: $("#virtualTime"),
  footerStatus: $("#footerStatus"),
  toolchainInfo: $("#toolchainInfo"),
  canvas: $("#circuitCanvas"),
  tooltip: $("#pinTooltip"),
  faultBadge: $("#faultBadge"),
  pinTable: $("#pinTable"),
  elfInfo: $("#elfInfo"),
  capabilityList: $("#capabilityList"),
  selectionPanel: $("#selectionPanel"),
  wiringCheck: $("#wiringCheck"),
  zoomInButton: $("#zoomInButton"),
  zoomOutButton: $("#zoomOutButton"),
  fitButton: $("#fitButton"),
  zoomValue: $("#zoomValue"),
  gridToggle: $("#gridToggle"),
  snapToggle: $("#snapToggle"),
  undoButton: $("#undoButton"),
  redoButton: $("#redoButton"),
  rotateButton: $("#rotateButton"),
  duplicateButton: $("#duplicateButton"),
  deleteButton: $("#deleteButton"),
  addPartButton: $("#addPartButton"),
  partLibrary: $("#partLibrary"),
  saveDiagramButton: $("#saveDiagramButton"),
  loadDiagramButton: $("#loadDiagramButton"),
  loadDiagramInput: $("#loadDiagramInput"),
  workspaceMessage: $("#workspaceMessage"),
  consoleTabs: document.querySelectorAll(".console-tab"),
  consoleOutput: $("#consoleOutput"),
  problemsOutput: $("#problemsOutput"),
  eventsOutput: $("#eventsOutput"),
  problemCount: $("#problemCount"),
  consoleErrorCount: $("#consoleErrorCount"),
  consoleTools: $("#consoleTools"),
  consoleCategory: $("#consoleCategory"),
  consoleFilter: $("#consoleFilter"),
  consoleSummary: $("#consoleSummary"),
  eventCount: $("#eventCount"),
  clearConsoleButton: $("#clearConsoleButton"),
  consolePanel: $("#consolePanel"),
  consoleToggle: $("#consoleToggle"),
  consolePreview: $("#consolePreview"),
  workspacePane: $(".workspace"),
  splitter: $("#splitter"),
  simulatorPanel: $(".simulator-panel"),
  inspectorToggle: $("#inspectorToggle"),
  helpPanel: $("#helpPanel"),
  helpButton: $("#helpButton"),
  helpClose: $("#helpClose"),
  runHint: $("#runHint"),
  canvasHint: $("#canvasHint"),
  exampleAbout: $("#exampleAbout"),
  aboutToggle: $("#aboutToggle"),
};

// Layout: split, output panel, inspector, help, first-run hint (see layout.js).
const shell = createShell({
  workspace: elements.workspacePane,
  splitter: elements.splitter,
  simulatorPanel: elements.simulatorPanel,
  inspectorToggle: elements.inspectorToggle,
  consolePanel: elements.consolePanel,
  consoleToggle: elements.consoleToggle,
  helpPanel: elements.helpPanel,
  helpButton: elements.helpButton,
  helpClose: elements.helpClose,
  runHint: elements.runHint,
  runButton: elements.runButton,
}, browserStorage(), { resizeCanvas: (change) => workspace.keepView(change) });

/** UI state. `session.state` mirrors the orchestrator: none | starting | paused | running | stopped | error. */
const state = {
  examples: [],
  build: null,
  busy: null,
  session: newSession("none"),
  board: createBoardState(),
  realTimeFactor: null,
  eventCount: 0,
  /** External pushbuttons and on-board switches currently held. */
  pressed: new Set(),
  /** Last evaluation of the wired circuit. */
  circuit: { leds: {}, boardInputs: {}, errors: [] },
  /** "Check wiring" of an LED: { id, shown } (the last result, serialized), or null. */
  wiringCheck: null,
  /** External drives currently applied to the simulator, by GPIO name. */
  appliedDrives: new Map(),
  /** HD44780 simulations for the LCD1602 parts, by part id (live sessions only). */
  lcds: new Map(),
  /** Last analog evaluation (potentiometers) and the voltages applied to the simulator. */
  analog: { pots: {}, inputs: {}, errors: [], notes: [] },
  appliedAnalog: new Map(),
  /** The potentiometer whose slider is being dragged, and where it is ({ id, position }), or null. Stored on release. */
  turningPot: null,
  /** Die temperature for the ADC's internal sensor (°C). */
  dieCelsius: 25,
  /** The project's code files in tab order ({ name, text }). The open file's current text is in the editor: use currentFiles(). */
  files: [{ name: "main.c", text: "" }],
  /** The name of the file open in the editor. */
  openFile: "main.c",
  /**
   * The example the work started from: its id, unedited code (projectKey), and
   * circuit (serialized). Student edits are whatever differs from it.
   */
  baseline: { exampleId: null, source: projectKey([{ name: "main.c", text: "" }]), diagramText: serializeDiagram(createDiagram({ author: "" })) },
  /**
   * The current circuit as loaded from a diagram file (serialized), so loading another file over it does not
   * ask; null once any other load (example switch, restore) replaces the circuit.
   */
  importedCircuit: null,
  /** Problems of the last build (diagnostics with their notes) and the code they were reported for (projectKey). */
  problems: { list: [], source: null },
  /** The editor line marked for the problem last navigated to: { line, severity }, or null. */
  problemLine: null,
};

// Drafts of the student's work in this browser (see draft-store.js).
const drafts = new DraftStore(browserStorage());
const restored = drafts.read((text) => parseDiagram(text, CATALOG));
const history = new History(restored.diagram ?? createDiagram({ author: "" }));
// Analog sources of the restored circuit, for the pin table before anything runs (nothing is sent).
state.analog = evaluateAnalog(history.diagram, CATALOG);

// ---------------------------------------------------------------------------
// Console
// ---------------------------------------------------------------------------

/** The compiler's output as lines for a console message's details (at most 200), or null. */
function compilerOutput(text) {
  const lines = (text ?? "").split(/\r?\n/).filter(Boolean);
  return lines.length ? lines.slice(0, 200) : null;
}

/** Rows the console shows at most (the newest); the log itself keeps more (console-log.js). */
const CONSOLE_ROWS = 400;
const consoleLog = new ConsoleLog();
const consoleView = { filter: { ...DEFAULT_FILTER, levels: new Set(DEFAULT_FILTER.levels) }, scheduled: false };

/**
 * Adds a console message. `options`: { category (a CATEGORIES key; default
 * "system"), key (what it is about, e.g. a pin), details (extra lines, shown
 * folded under the message) }. Rendering waits for the next frame, so bursts
 * of simulator events cost one update.
 */
function log(message, level = "info", virtualTimeNs, options = {}) {
  consoleLog.add({ level, message, time: virtualTimeNs, category: options.category ?? "system", key: options.key ?? null, details: options.details ?? null });
  if (level === "error" && !shell.consoleOpen) {
    selectConsoleTab("console"); // errors are never left folded away: open at the newest message
  }
  if (!consoleView.scheduled) {
    consoleView.scheduled = true;
    requestAnimationFrame(() => {
      consoleView.scheduled = false;
      renderConsole();
    });
  }
}

/**
 * Brings the console up to date: rows are updated in place by key (a growing
 * row keeps its element), and the view stays at the bottom only if it was
 * there, so reading older messages is not interrupted.
 */
function renderConsole() {
  const errorsSoFar = consoleLog.errorCount;
  elements.consoleErrorCount.hidden = errorsSoFar === 0;
  elements.consoleErrorCount.textContent = String(errorsSoFar);
  // The folded panel shows the newest message.
  const newest = consoleLog.entries.at(-1);
  elements.consolePreview.textContent = newest ? newest.message : "";
  elements.consolePreview.dataset.level = newest?.level ?? "";
  const output = elements.consoleOutput;
  if (output.hidden) {
    return; // rendered when the Console tab is shown
  }
  const atBottom = output.scrollHeight - output.scrollTop - output.clientHeight < 24;
  const { rows, hidden, truncated } = consoleRows(consoleLog.entries, consoleView.filter, CONSOLE_ROWS);
  const existing = new Map([...output.children].map((node) => [node.dataset.key, node]));
  const keys = new Set(rows.map((row) => row.key));
  for (const [key, node] of existing) {
    if (!keys.has(key)) {
      node.remove();
    }
  }
  let previous = null;
  for (const row of rows) {
    const signature = `${row.count}|${row.time}|${row.message}`;
    let node = existing.get(row.key);
    if (!node) {
      node = document.createElement("div");
      node.className = "console-line";
      node.dataset.key = row.key;
    }
    if (node.dataset.signature !== signature) {
      fillConsoleRow(node, row);
      node.dataset.signature = signature;
    }
    const position = previous ? previous.nextSibling : output.firstChild;
    if (node !== position) {
      output.insertBefore(node, position);
    }
    previous = node;
  }
  const notes = [];
  if (hidden) {
    notes.push(`${hidden} hidden by filters`);
  }
  if (truncated || consoleLog.dropped) {
    notes.push(`${truncated + consoleLog.dropped} older not shown`);
  }
  elements.consoleSummary.textContent = notes.join(" · ");
  elements.consoleSummary.title = notes.length ? `${notes.join("; ")}. Errors are always shown.` : "Errors are always shown.";
  if (atBottom) {
    output.scrollTop = output.scrollHeight;
  }
}

function fillConsoleRow(node, row) {
  node.dataset.level = row.level;
  node.dataset.category = row.category;
  const time = document.createElement("span");
  time.className = "console-time";
  time.textContent = row.time === undefined ? "" : formatVirtualTime(row.time);
  const badge = document.createElement("span");
  badge.className = `console-level ${row.level}`;
  badge.textContent = row.level.toUpperCase();
  const text = document.createElement("div");
  text.className = "console-text";
  const message = document.createElement("span");
  message.className = "console-message";
  message.textContent = row.message;
  text.append(message);
  if (row.count > 1 && !row.grouped) {
    const count = document.createElement("span");
    count.className = "console-count";
    count.title = `Repeated ${row.count} times`;
    count.textContent = `×${row.count}`;
    text.append(count);
  }
  if (row.details?.length) {
    const details = document.createElement("details");
    details.className = "console-details";
    const summary = document.createElement("summary");
    summary.textContent = `Compiler output (${row.details.length} line${row.details.length === 1 ? "" : "s"})`;
    const pre = document.createElement("pre");
    pre.textContent = row.details.join("\n");
    details.append(summary, pre);
    text.append(details);
  }
  node.replaceChildren(time, badge, text);
}

function setConsoleFilter(changes) {
  Object.assign(consoleView.filter, changes);
  for (const chip of elements.consoleTools.querySelectorAll("[data-view]")) {
    chip.setAttribute("aria-pressed", String(chip.dataset.view === consoleView.filter.view));
  }
  for (const chip of elements.consoleTools.querySelectorAll("[data-level]")) {
    chip.setAttribute("aria-pressed", String(consoleView.filter.levels.has(chip.dataset.level)));
  }
  renderConsole();
}

function recordEvent(message) {
  state.eventCount += 1;
  elements.eventCount.textContent = String(state.eventCount);
  const line = document.createElement("div");
  line.className = "event-line";
  line.textContent = JSON.stringify(message);
  elements.eventsOutput.append(line);
  while (elements.eventsOutput.childElementCount > 2_000) {
    elements.eventsOutput.firstElementChild.remove();
  }
}

/**
 * Lists a build's problems (errors and warnings, each followed by its notes)
 * and marks their lines in the editor gutter. `source` is the code they were
 * reported for (projectKey). Text from the compiler is only ever set as text.
 */
function showProblems(diagnostics, errorText, source = null) {
  const problems = groupDiagnostics(diagnostics);
  state.problems = { list: problems, source };
  elements.problemsOutput.replaceChildren();
  elements.problemCount.textContent = String(problems.length + (errorText && !problems.length ? 1 : 0));
  for (const problem of problems) {
    elements.problemsOutput.append(problemRow(problem), ...problem.notes.map((note) => problemRow(note, true)));
  }
  if (errorText && !problems.length) {
    const row = document.createElement("div");
    row.className = "problem-row error";
    row.textContent = errorText;
    elements.problemsOutput.append(row);
  }
  markProblemLine(null);
  updateLineNumbers();
}

/** One row of the Problems list: a button that goes to the code when the problem has a line in one of the project's files. */
function problemRow(diagnostic, note = false) {
  const navigable = isNavigable(diagnostic, state.files.map((file) => file.name));
  const row = document.createElement(navigable ? "button" : "div");
  row.className = `problem-row ${diagnostic.severity}${note ? " note" : ""}${navigable ? "" : " no-location"}`;
  if (navigable) {
    row.type = "button";
    row.title = `Go to ${describeLocation(diagnostic)} (F8: next problem)`;
    row.addEventListener("click", () => goToProblem(diagnostic));
  } else {
    row.title = "No source line: the tool did not report one";
  }
  const parts = [
    ["problem-location", describeLocation(diagnostic)],
    ["problem-severity", `${diagnostic.severity}:`],
    ["problem-message", diagnostic.message],
  ];
  parts.forEach(([className, text], index) => {
    const span = document.createElement("span");
    span.className = className;
    span.textContent = text;
    row.append(...(index ? [" ", span] : [span]));
  });
  return row;
}

/** Opens the problem's file, selects its code (the identifier or symbol at its column), marks its line, and scrolls it into view. */
function goToProblem(diagnostic) {
  if (!state.files.some((file) => file.name === diagnostic.file)) {
    return; // removed since that build
  }
  openFile(diagnostic.file);
  const { start, end, line } = problemRange(elements.editor.value, diagnostic.line, diagnostic.column);
  elements.editor.focus();
  elements.editor.setSelectionRange(start, end);
  scrollEditorToLine(line);
  markProblemLine({ line, severity: diagnostic.severity });
  updateCursorPosition();
}

function editorLineHeight() {
  return parseFloat(getComputedStyle(elements.editor).lineHeight) || 20;
}

/** Scrolls the editor so `line` is in view, a third of the way down, unless it already is. */
function scrollEditorToLine(line) {
  const height = editorLineHeight();
  const padding = parseFloat(getComputedStyle(elements.editor).paddingTop) || 0;
  const top = padding + (line - 1) * height;
  const editor = elements.editor;
  if (top < editor.scrollTop || top + height > editor.scrollTop + editor.clientHeight) {
    editor.scrollTop = Math.max(0, top - editor.clientHeight / 3);
  }
}

/** Highlights one editor line for a problem ({ line, severity }), or clears the highlight (null). */
function markProblemLine(mark) {
  state.problemLine = mark;
  positionProblemLine();
}

function positionProblemLine() {
  const band = elements.editorHighlight;
  const mark = state.problemLine;
  band.hidden = !mark;
  if (!mark) {
    return;
  }
  const editor = elements.editor;
  const height = editorLineHeight();
  const padding = parseFloat(getComputedStyle(editor).paddingTop) || 0;
  band.dataset.severity = mark.severity;
  band.style.left = `${editor.offsetLeft}px`;
  band.style.width = `${editor.clientWidth}px`;
  band.style.height = `${height}px`;
  band.style.top = `${editor.offsetTop + padding + (mark.line - 1) * height - editor.scrollTop}px`;
}

/** The editor line the cursor is on (1-based). */
function cursorLine() {
  return elements.editor.value.slice(0, elements.editor.selectionStart).split("\n").length;
}

function selectConsoleTab(name) {
  shell.setConsole(true);
  elements.consoleTabs.forEach((tab) => {
    const active = tab.dataset.console === name;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  });
  elements.consoleOutput.hidden = name !== "console";
  elements.consoleTools.hidden = name !== "console";
  elements.problemsOutput.hidden = name !== "problems";
  elements.eventsOutput.hidden = name !== "events";
  if (name === "console") {
    renderConsole();
    elements.consoleOutput.scrollTop = elements.consoleOutput.scrollHeight;
  }
}

function workspaceMessage(text, level = "info") {
  elements.workspaceMessage.textContent = text;
  elements.workspaceMessage.dataset.level = level;
}

// ---------------------------------------------------------------------------
// Code files
// ---------------------------------------------------------------------------

/** Where the student was in each file not open now: name -> { start, end, scrollTop, scrollLeft }. */
const fileViews = new Map();

/** The project's files as they are now. */
function currentFiles() {
  return state.files.map((file) => (file.name === state.openFile ? { name: file.name, text: elements.editor.value } : file));
}

/** Replaces the project (an example, or restored work) and opens its first file. */
function setFiles(files) {
  state.files = files.map(({ name, text }) => ({ name, text }));
  fileViews.clear();
  // Loaded code starts with the cursor at its end and the top of the file in view.
  const [{ name: first, text }] = state.files;
  fileViews.set(first, { start: text.length, end: text.length, scrollTop: 0, scrollLeft: 0 });
  showFile(first);
}

/** Opens another file of the project; the open one keeps its edits, selection, and scroll position. */
function openFile(name) {
  if (name === state.openFile) {
    return;
  }
  const { selectionStart: start, selectionEnd: end, scrollTop, scrollLeft } = elements.editor;
  fileViews.set(state.openFile, { start, end, scrollTop, scrollLeft });
  state.files = currentFiles();
  showFile(name);
}

/** Puts a file of `state.files` in the editor. */
function showFile(name) {
  state.openFile = name;
  const { editor } = elements;
  const view = fileViews.get(name) ?? { start: 0, end: 0, scrollTop: 0, scrollLeft: 0 };
  editor.value = state.files.find((file) => file.name === name).text;
  editor.setAttribute("aria-label", `Firmware source code (${name})`);
  markProblemLine(null);
  updateLineNumbers();
  editor.setSelectionRange(view.start, view.end);
  editor.scrollTop = view.scrollTop;
  editor.scrollLeft = view.scrollLeft;
  updateCursorPosition();
  renderFileTabs();
}

function renderFileTabs() {
  elements.fileTabs.replaceChildren(...state.files.map(({ name }) => {
    const tab = elements.fileTabTemplate.content.firstElementChild.cloneNode(true);
    const open = name === state.openFile;
    tab.dataset.file = name;
    tab.setAttribute("aria-selected", String(open));
    tab.tabIndex = open ? 0 : -1;
    tab.querySelector("span").textContent = name;
    return tab;
  }));
  elements.fileTabs.querySelector("[aria-selected=true]").scrollIntoView({ block: "nearest", inline: "nearest" });
  elements.removeFileButton.hidden = state.files.length < 2;
  elements.removeFileButton.title = `Remove ${state.openFile} from the project`;
}

/** After files were added or removed: the code counts as edited, like typing. */
function filesChanged() {
  updateEditorStatus();
  saveSourceDraft();
  elements.editor.focus();
}

function addFile() {
  const ask = "Name of the new file (.c, .h or .s), for example lcd.c:";
  let name = window.prompt(ask, "")?.trim();
  while (name) {
    const files = [...currentFiles(), { name, text: "" }];
    const problem = checkFiles(files);
    if (!problem) {
      state.files = files;
      openFile(name);
      filesChanged();
      return;
    }
    name = window.prompt(`${problem}\n\n${ask}`, name)?.trim();
  }
}

function removeOpenFile() {
  const name = state.openFile;
  if (elements.editor.value.trim() && !window.confirm(`Remove ${name} from the project?\n\nIts code is deleted and this cannot be undone.`)) {
    return;
  }
  const index = state.files.findIndex((file) => file.name === name);
  state.files = state.files.filter((file) => file.name !== name);
  fileViews.delete(name);
  showFile(state.files[Math.max(0, index - 1)].name);
  filesChanged();
}

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------

/**
 * Line numbers, with the lines of the last build's problems marked (hover for
 * the messages). Once the code changes the marks are dimmed: lines may have
 * moved since that build.
 */
function updateLineNumbers() {
  renderCodeColours();
  const count = elements.editor.value.split("\n").length;
  const marks = lineMarks(state.problems.list, state.openFile);
  const stale = state.problems.source !== null && state.problems.source !== projectKey(currentFiles());
  const fragment = document.createDocumentFragment();
  for (let line = 1; line <= count; line++) {
    const mark = marks.get(line);
    const separator = line < count ? "\n" : "";
    if (!mark) {
      fragment.append(`${line}${separator}`);
      continue;
    }
    const span = document.createElement("span");
    span.className = `gutter-mark ${mark.severity}${stale ? " stale" : ""}`;
    span.title = mark.messages.join("\n") + (stale ? "\n(from the last build; the code has changed since)" : "");
    span.textContent = String(line);
    fragment.append(span, separator);
  }
  elements.lineNumbers.replaceChildren(fragment);
}

/**
 * The coloured copy of the code drawn under the editor's transparent text
 * (c-highlight.js), kept at the same scroll position.
 */
function renderCodeColours() {
  elements.codeHighlight.innerHTML = highlightHtml(elements.editor.value, state.openFile);
  syncCodeColours();
}

function syncCodeColours() {
  elements.codeHighlight.scrollTop = elements.editor.scrollTop;
  elements.codeHighlight.scrollLeft = elements.editor.scrollLeft;
}

function updateCursorPosition() {
  const before = elements.editor.value.slice(0, elements.editor.selectionStart).split("\n");
  elements.cursorPosition.textContent = `Ln ${before.length}, Col ${before.at(-1).length + 1}`;
}

function buildIsCurrent() {
  return state.build !== null && state.build.source === projectKey(currentFiles());
}

function updateEditorStatus() {
  const failed = state.problems.source === projectKey(currentFiles()) && state.problems.list.some((p) => p.severity === "error");
  let status = "pending";
  if (state.busy === "compiling") {
    elements.editorStatus.textContent = "Compiling…";
  } else if (buildIsCurrent()) {
    elements.editorStatus.textContent = "Built";
    status = "built";
  } else if (failed) {
    elements.editorStatus.textContent = `Build failed: ${summarize(state.problems.list)}`;
    status = "failed";
  } else if (state.build) {
    elements.editorStatus.textContent = "Changed since build";
  } else {
    elements.editorStatus.textContent = "Not built";
  }
  elements.editorStatus.dataset.state = status;
}

// ---------------------------------------------------------------------------
// Workspace integration
// ---------------------------------------------------------------------------

function simulationLive() {
  return state.session.state === "running" || state.session.state === "paused";
}

/** Pin states keyed by GPIO name, only while a simulation is live. */
function livePinStates() {
  return simulationLive() ? state.board.pins : {};
}

const workspace = new Workspace(elements.canvas, elements.tooltip, {
  catalog: CATALOG,
  history,
  getPartState(part) {
    const definition = CATALOG[part.type];
    if (definition.kind === "board") {
      return {
        live: simulationLive(),
        pins: livePinStates(),
        pressed: state.pressed,
        fault: simulationLive() ? state.board.fault : null,
      };
    }
    if (definition.kind === "led") {
      return { on: simulationLive() && state.circuit.leds[part.id]?.on === true };
    }
    if (definition.kind === "pushbutton") {
      return { pressed: state.pressed.has(part.id) };
    }
    if (definition.kind === "lcd1602") {
      const lcd = simulationLive() ? state.lcds.get(part.id) : null;
      return { lcd: lcd ? lcd.snapshot() : null };
    }
    if (definition.kind === "potentiometer" && state.turningPot?.id === part.id) {
      return { position: state.turningPot.position };
    }
    return {};
  },
  getPinInfo(part, pinName) {
    if (!part) {
      return null;
    }
    const definition = CATALOG[part.type];
    if (definition.kind === "board") {
      const info = BOARD_PART.pinInfo(pinName);
      if (info.gpio) {
        const live = simulationLive() ? describePin(state.board, info.gpio) : null;
        const analog = analogInputOf(info.gpio);
        if (analog) {
          info.lines.push(analog.tooltip);
        }
        const digital = analog ? "Digital (GPIO model)" : "Simulation";
        info.lines.push(live ? `${digital}: ${live.label} (${live.detail})` : "Simulation: not running");
      }
      return info;
    }
    const pin = definition.pins.find((p) => p.name === pinName);
    const lines = [definition.status === "simulated" ? "Logic-level model" : "Editor only — no electrical model yet"];
    if (definition.kind === "potentiometer") {
      const pot = state.analog.pots[part.id];
      lines[0] = "Ideal voltage divider (analog)";
      lines.push(pot ? `Wiper: ${pot.reason}` : "Wiper: not evaluated");
      lines.push(pot?.pins.length ? `Drives ADC input ${pot.pins.join(", ")}` : "SIG is not wired to an ADC pin");
    }
    if (definition.kind === "led" && simulationLive()) {
      const led = state.circuit.leds[part.id];
      lines.push(led ? `LED ${led.on ? "ON" : "off"}: ${led.reason}` : "LED off");
    }
    if (definition.kind === "lcd1602") {
      lines[0] = "HD44780 model driven by firmware GPIO writes";
      const binding = bindLcd(history.diagram, CATALOG, part.id);
      lines.push(`Interface: ${binding.interface}${binding.powered ? "" : " (not powered)"}`);
      const lcd = simulationLive() ? state.lcds.get(part.id)?.snapshot() : null;
      if (lcd) {
        lines.push(`${lcd.mode.bits}-bit, ${lcd.mode.lines}-line, display ${lcd.displayOn ? "on" : "off"}, ${lcd.instructions} transfers`);
      }
      lines.push(...binding.errors, ...binding.notes);
    }
    return { kind: "part", title: `${part.id} · ${pin?.label ?? pinName}`, lines };
  },
  isInteractive(part, node) {
    if (!simulationLive()) {
      return false;
    }
    const kind = CATALOG[part.type].kind;
    return kind === "pushbutton" || (kind === "board" && Boolean(node?.dataset.input));
  },
  onPress(part, pressed, target) {
    const kind = CATALOG[part.type].kind;
    const key = kind === "board" ? target : part.id;
    if (pressed) {
      state.pressed.add(key);
    } else {
      state.pressed.delete(key);
    }
    if (kind === "board" && target === "RESET") {
      // Releasing the board's RESET switch resets the MCU.
      if (!pressed) {
        control("reset");
      }
    } else if (kind === "board") {
      sendInput(target, pressed);
    } else {
      log(`${part.id} ${pressed ? "pressed" : "released"}`, "info", state.board.virtualTimeNs, { category: "input" });
      reevaluateCircuit();
    }
    workspace.refreshStates();
  },
});

workspace.addEventListener("change", (event) => {
  saveCircuitDraft();
  syncLcds();
  reevaluateCircuit();
  updateWiringCheck();
  renderToolbar();
  renderPinTable();
  refreshPartControls?.();
  updateCanvasHint();
  workspaceMessage(event.detail.label);
});

/** First steps over the canvas while the circuit is the bare board. */
function updateCanvasHint() {
  elements.canvasHint.hidden = history.diagram.parts.some((part) => CATALOG[part.type]?.kind !== "board");
}
workspace.addEventListener("clipboard", (event) => {
  const { action, parts, wires, relocated, crowded, panned } = event.detail;
  const what = `${parts} part${parts === 1 ? "" : "s"}${wires ? ` and ${wires} wire${wires === 1 ? "" : "s"} between them` : ""}`;
  if (relocated) {
    // Short enough for one line at 1024 px.
    const verb = { add: "Added", duplicate: "Duplicated" }[action] ?? "Pasted";
    if (panned) {
      workspaceMessage(`${verb} beside the circuit; the view moved to show it.`);
      return;
    }
    workspaceMessage(crowded ? `${verb} into view; no free space, so it overlaps.` : `${verb} into free space in view.`);
    return;
  }
  workspaceMessage(`${action === "cut" ? "Cut" : "Copied"} ${what}. Ctrl+V pastes.`);
});
workspace.addEventListener("select", () => {
  renderToolbar();
  renderSelectionPanel();
  // A selected part or wire has properties to show; the board alone does not.
  const selection = workspace.selection;
  const part = selection?.kind === "part" ? findPart(history.diagram, selection.id) : null;
  if (selection && !(part && CATALOG[part.type].kind === "board")) {
    shell.revealInspector();
  }
});
workspace.addEventListener("view", () => {
  elements.zoomValue.textContent = `${Math.round(workspace.zoomLevel * 100)}%`;
  elements.gridToggle.setAttribute("aria-pressed", String(workspace.showGrid));
  elements.snapToggle.setAttribute("aria-pressed", String(workspace.snapToGrid));
});
workspace.addEventListener("wire", (event) => {
  const { detail } = event;
  if (detail.state === "started" || detail.state === "waiting") {
    workspaceMessage(`Wiring from ${detail.from} — click a target pin, or empty canvas for a bend (Esc cancels).`);
  } else if (detail.state === "bend") {
    workspaceMessage(`Bend ${detail.bends} added — click a target pin, or add another bend (Esc cancels).`);
  } else if (detail.state === "dragging") {
    workspaceMessage(`Wiring from ${detail.from} — release on a target pin (Esc cancels).`);
  } else if (detail.state === "invalid") {
    workspaceMessage(detail.error, "error");
  } else if (detail.state === "created") {
    workspaceMessage(`Connected ${detail.connection[0]} → ${detail.connection[1]}.`);
  } else if (detail.state === "cancelled") {
    workspaceMessage(detail.message);
  }
});

/**
 * Re-evaluates the wired circuit with the latest simulator pin states and
 * pushes any changed external drives to the GPIO model.
 */
function reevaluateCircuit() {
  state.circuit = evaluateCircuit(history.diagram, CATALOG, livePinStates(), { pressed: state.pressed });
  const { turningPot } = state;
  state.analog = evaluateAnalog(history.diagram, CATALOG, { positions: turningPot ? { [turningPot.id]: turningPot.position } : {} });
  const errors = [...state.circuit.errors, ...state.analog.errors];
  if (errors.length) {
    workspaceMessage(errors[0], "error");
  }
  syncExternalDrives();
  syncAnalogInputs();
}

/** Pushes potentiometer wiper voltages to the ADC model (only changes). */
function syncAnalogInputs() {
  if (!simulationLive() || !state.session.id) {
    return;
  }
  for (const [gpio, volts] of Object.entries(state.analog.inputs)) {
    if (state.appliedAnalog.get(gpio) !== volts) {
      state.appliedAnalog.set(gpio, volts);
      sendAnalog({ analog: gpio, volts });
    }
  }
  for (const gpio of [...state.appliedAnalog.keys()]) {
    if (state.analog.inputs[gpio] === undefined) {
      state.appliedAnalog.delete(gpio);
      sendAnalog({ analog: gpio, volts: null });
    }
  }
}

/**
 * Voltages on their way to the simulator. A knob being turned changes its
 * voltage with every pointer move: each pin has one request at a time, at most
 * 20 a second, and the voltage the knob stops at is always the last one sent.
 */
const analogSender = new LatestSender(async ([body, what]) => {
  if (simulationLive()) {
    await sendChange(body, what);
  }
});

function sendAnalog(body) {
  const change = [body, `Analog input ${JSON.stringify(body)}`];
  state.session.inputs.set(inputKey(body), change); // the newest, also for a reconnect while it waits
  analogSender.push(inputKey(body), change);
}

/**
 * Keeps one HD44780 simulation per LCD1602 part. Rewiring during a run
 * re-binds the pins but keeps the controller state; a newly added LCD powers
 * up at the current virtual time.
 */
function syncLcds({ restart = false } = {}) {
  if (restart) {
    state.lcds.clear();
  }
  const ids = new Set();
  for (const part of history.diagram.parts) {
    if (CATALOG[part.type]?.kind !== "lcd1602") {
      continue;
    }
    ids.add(part.id);
    const binding = bindLcd(history.diagram, CATALOG, part.id);
    const existing = state.lcds.get(part.id);
    if (existing) {
      existing.binding = binding;
    } else {
      const powerOnNs = restart ? 0n : BigInt(state.board.virtualTimeNs ?? 0);
      state.lcds.set(part.id, Object.assign(new LcdSimulation(binding, { powerOnNs }), { reportedWarnings: 0 }));
    }
  }
  for (const id of [...state.lcds.keys()]) {
    if (!ids.has(id)) {
      state.lcds.delete(id);
    }
  }
}

function feedLcds(event) {
  for (const [id, lcd] of state.lcds) {
    lcd.handleEvent(event);
    const { warnings } = lcd.controller;
    while (lcd.reportedWarnings < warnings.length) {
      const warning = warnings[lcd.reportedWarnings++];
      log(`${id}: ${warning.detail}`, "warning", warning.virtualTimeNs, { category: "peripheral" });
    }
  }
}

function syncExternalDrives() {
  if (!simulationLive() || !state.session.id) {
    return;
  }
  const wanted = new Map();
  for (const [gpio, input] of Object.entries(state.circuit.boardInputs)) {
    if (input.level !== null) {
      wanted.set(gpio, input.level ? "high" : "low");
    }
  }
  for (const [gpio, level] of wanted) {
    if (state.appliedDrives.get(gpio) !== level) {
      state.appliedDrives.set(gpio, level);
      drivePin(gpio, level);
    }
  }
  for (const gpio of [...state.appliedDrives.keys()]) {
    if (!wanted.has(gpio)) {
      state.appliedDrives.delete(gpio);
      drivePin(gpio, "release");
    }
  }
}

// ---------------------------------------------------------------------------
// Drafts of the student's work
// ---------------------------------------------------------------------------

const DRAFT_STATUS = {
  saved: {
    text: "Saved in this browser",
    title: "Your code and circuit are kept in this browser's local storage and restored when the page reloads. " +
      "This is not a backup: clearing site data or using another browser loses them. Save downloads the circuit as diagram.json.",
  },
  failed: {
    text: "Not saved: browser storage full or blocked",
    title: "Your latest changes are not stored and will be lost on reload. Keep a copy: Save downloads the circuit " +
      "(diagram.json); copy your code into a file.",
  },
  unavailable: {
    text: "Not saved: browser storage unavailable",
    title: "This browser does not allow local storage here, so your work will be lost on reload. Keep a copy: Save " +
      "downloads the circuit (diagram.json); copy your code into a file.",
  },
  idle: { text: "", title: "" },
};

function currentWork() {
  return { source: projectKey(currentFiles()), diagramText: serializeDiagram(history.diagram) };
}

function saveCircuitDraft() {
  drafts.saveDiagram(serializeDiagram(history.diagram));
  renderDraftStatus();
}

function saveSourceDraft() {
  const files = currentFiles();
  const edited = projectKey(files) !== state.baseline.source;
  // Before the examples arrive, keep the restored draft's example.
  const exampleId = state.baseline.exampleId ?? restored.source?.exampleId ?? null;
  drafts.saveFiles({ exampleId, files: edited ? files : null });
  renderDraftStatus();
}

let draftWarningShown = false;
function renderDraftStatus() {
  const status = drafts.status;
  const { text, title } = DRAFT_STATUS[status];
  elements.draftStatus.textContent = text;
  elements.draftStatus.title = title;
  elements.draftStatus.dataset.status = status;
  if ((status === "failed" || status === "unavailable") && !draftWarningShown) {
    draftWarningShown = true;
    const reason = status === "failed" ? `Browser storage refused the draft (${drafts.lastError?.name ?? "error"})` : "Browser storage is unavailable";
    log(`${reason}: your code and circuit are not saved and will be lost on reload. Save downloads the circuit; copy your code into a file.`, "warning", undefined, { category: "workspace" });
  } else if (status === "saved") {
    draftWarningShown = false;
  }
}

function loadDiagramText(text, origin) {
  const { diagram, errors } = parseDiagram(text, CATALOG);
  if (!diagram) {
    workspaceMessage(`Could not load ${origin}: ${errors[0]}`, "error");
    log(`Diagram ${origin} rejected: ${errors.join(" ")}`, "error", undefined, { category: "workspace" });
    return false;
  }
  history.reset(diagram);
  stopWiringCheck();
  // A replaced circuit starts a new context: only importDiagramFile marks it as a loaded file again.
  state.importedCircuit = null;
  workspace.select(null);
  workspace.render();
  workspace.fit();
  saveCircuitDraft();
  reevaluateCircuit();
  renderToolbar();
  renderPinTable();
  updateCanvasHint();
  workspaceMessage(`Loaded ${origin}.`);
  return true;
}

/**
 * Whether replacing the circuit would lose the student's work: it differs
 * from the example it started from and from the last diagram file loaded.
 * A bare LaunchPad with nothing to undo has nothing to lose.
 */
function circuitAtRisk() {
  const current = serializeDiagram(history.diagram);
  if (current === state.baseline.diagramText || current === state.importedCircuit) {
    return false;
  }
  const bare = history.diagram.connections.length === 0
    && history.diagram.parts.every((part) => CATALOG[part.type].kind === "board");
  return !bare || history.canUndo;
}

/**
 * A diagram file chosen with Load. Invalid files are rejected without
 * touching anything; a valid file that would replace circuit work is
 * confirmed first, before the circuit, its undo history, or its draft
 * change. The firmware source is never affected.
 */
function importDiagramFile(text, name) {
  const { diagram } = parseDiagram(text, CATALOG);
  if (!diagram) {
    loadDiagramText(text, name); // reports the error; the circuit stays
    return;
  }
  if (serializeDiagram(diagram) === serializeDiagram(history.diagram)) {
    workspaceMessage(`${name} matches the current circuit; nothing changed.`);
    return;
  }
  if (circuitAtRisk() && !window.confirm(
    `Load "${name}"?\n\nThis replaces your current circuit and clears its undo history. Your ${fileNames(state.files)} ${state.files.length > 1 ? "are" : "is"} not changed.` +
      "\n\nChoose Cancel to keep your circuit (Save downloads it as diagram.json first).",
  )) {
    workspaceMessage(`Kept your circuit; ${name} was not loaded.`);
    return;
  }
  if (loadDiagramText(text, name)) {
    state.importedCircuit = serializeDiagram(history.diagram);
  }
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

const SESSION_LABELS = {
  none: "No firmware running",
  starting: "Starting Renode…",
  paused: "Halted",
  running: "Running",
  stopped: "Stopped",
  error: "Error",
};

function render() {
  const sessionState = state.session.state;
  const busy = state.busy !== null;
  const live = simulationLive();

  elements.compileButton.disabled = busy;
  elements.runButton.disabled = busy || sessionState === "running" || sessionState === "starting" || state.session.reconnecting;
  elements.runButton.textContent = sessionState === "paused" ? "▶ Resume" : "▶ Run";
  elements.pauseButton.disabled = sessionState !== "running" || state.session.reconnecting;
  elements.resetButton.disabled = !live || state.session.reconnecting;
  elements.stopButton.disabled = !(live || sessionState === "starting");
  elements.exampleSelect.disabled = busy;
  elements.canvas.classList.toggle("is-live", live);

  const label = state.busy === "compiling" ? "Compiling…" : state.session.reconnecting ? "Reconnecting…" : SESSION_LABELS[sessionState];
  elements.simulationStatus.textContent = label;
  elements.footerStatus.textContent = label;
  elements.stateIndicator.className = `state-indicator ${
    sessionState === "running" && !state.session.reconnecting ? "running" : state.busy || sessionState === "starting" || state.session.reconnecting ? "compiling" : sessionState === "error" ? "error" : "stopped"
  }`;

  elements.virtualTime.textContent = live || sessionState === "stopped"
    ? formatVirtualTime(state.board.virtualTimeNs) + (state.realTimeFactor ? ` (${state.realTimeFactor.toFixed(2)}× real time)` : "")
    : "—";
  // The pill can be narrow; the whole reading is in its tooltip.
  elements.virtualTime.parentElement.title = `Virtual time ${elements.virtualTime.textContent}: emulation time reported by Renode (not wall-clock time)`;

  const fault = live ? state.board.fault : null;
  elements.faultBadge.hidden = !fault;
  if (fault) {
    elements.faultBadge.textContent = `${fault.exception}${fault.bfar ? ` · BFAR ${fault.bfar}` : ""}`;
  }

  workspace.refreshStates();
  renderPinTable();
  updateWiringCheck();
  updateEditorStatus();
}

function renderToolbar() {
  const selection = workspace.selection;
  const part = selection?.kind === "part" ? findPart(history.diagram, selection.id) : null;
  const editable = part && CATALOG[part.type].kind !== "board";
  const group = selection?.kind === "group";
  elements.undoButton.disabled = !history.canUndo;
  elements.redoButton.disabled = !history.canRedo;
  elements.rotateButton.disabled = !editable;
  elements.duplicateButton.disabled = !(editable || (group && selection.parts.length > 0));
  elements.deleteButton.disabled = !(editable || selection?.kind === "wire" || group);
}

// ---------------------------------------------------------------------------
// Check wiring (an LED)
// ---------------------------------------------------------------------------

/** Whether the pin states are the running simulation's; if not, why, and what to do about it. */
function liveReading() {
  const { session, busy } = state;
  const wait = "Wait until the status shows Running; this check updates by itself.";
  if (session.reconnecting) {
    return { ok: false, reason: "the connection to the simulation is lost, and the page is reconnecting", next: "Wait for the reconnect; this check updates by itself." };
  }
  if (busy === "compiling") {
    return { ok: false, reason: "your code is being compiled", next: wait };
  }
  if (busy === "starting" || session.state === "starting") {
    return { ok: false, reason: "the simulation is starting", next: wait };
  }
  if (simulationLive()) {
    return { ok: true, halted: session.state === "paused" };
  }
  return {
    ok: false,
    reason: { stopped: "the simulation is stopped", error: "the simulation ended with an error" }[session.state] ?? "the simulation is not running",
    next: "Press Run. This check then shows what your code does with the pin.",
  };
}

function startWiringCheck(id) {
  state.wiringCheck = { id, shown: null };
  updateWiringCheck();
  elements.wiringCheck.scrollIntoView({ block: "nearest" });
}

function stopWiringCheck() {
  state.wiringCheck = null;
  elements.wiringCheck.hidden = true;
  workspace.showMarks(null);
}

/** Checks again after every change of the circuit, the pins, or the session; the page changes only when the answer does. */
function updateWiringCheck() {
  const check = state.wiringCheck;
  if (!check) {
    return;
  }
  if (!findPart(history.diagram, check.id)) {
    stopWiringCheck();
    return;
  }
  const result = checkLed(history.diagram, CATALOG, check.id, {
    circuit: state.circuit,
    pinStates: livePinStates(),
    live: liveReading(),
    pressed: state.pressed,
    pinPosition: (at) => workspace.pinPosition(at),
  });
  const shown = JSON.stringify(result);
  if (shown === check.shown) {
    return;
  }
  check.shown = shown;
  const panel = elements.wiringCheck;
  if (!panel.firstChild) {
    panel.innerHTML = `<header><strong class="check-title"></strong><button type="button" aria-label="Hide the wiring check">Hide</button></header>
      <div role="status"><p class="check-detail"></p><p class="check-next"></p></div>`;
    panel.querySelector("button").addEventListener("click", stopWiringCheck);
  }
  panel.hidden = false;
  panel.dataset.status = result.status;
  panel.querySelector(".check-title").textContent = result.title;
  panel.querySelector(".check-detail").textContent = result.detail;
  panel.querySelector(".check-next").textContent = `Next: ${result.next}`;
  workspace.showMarks(result);
}

// ---------------------------------------------------------------------------
// Selection panel
// ---------------------------------------------------------------------------

function componentLiveText(id) {
  const livePins = COMPONENT_PINS[id] ?? [];
  return simulationLive()
    ? livePins.map((gpio) => `${gpio}: ${describePin(state.board, gpio).label}`).join(" · ")
    : `Pins ${livePins.join(", ")} — run the simulation to see live values`;
}

/**
 * Updates only the live pin values of a selected board component. The panel
 * is not rebuilt, so its inputs (e.g. the die temperature) keep their value
 * and focus while simulator events stream in.
 */
function refreshSelectionLive() {
  const selection = workspace.selection;
  const live = elements.selectionPanel.querySelector(".component-live");
  if (selection?.kind === "component" && live) {
    live.textContent = componentLiveText(selection.id);
  }
}

/** Brings the controls of the part in the selection panel up to date after an edit, undo, or redo; null when it has none. */
let refreshPartControls = null;

function renderSelectionPanel() {
  const panel = elements.selectionPanel;
  refreshPartControls = null;
  if (state.turningPot) { // its slider goes away before it was released: the knob is back where it was
    state.turningPot = null;
    reevaluateCircuit();
    workspace.refreshStates();
  }
  panel.replaceChildren();
  const selection = workspace.selection;
  if (!selection) {
    panel.textContent = "Select a part or wire. Click a pin to start a wire. Shift+click or Shift+drag selects several parts.";
    return;
  }
  if (selection.kind === "group") {
    const title = document.createElement("p");
    const strong = document.createElement("strong");
    const parts = selection.parts.length;
    const wires = selection.wires.length;
    strong.textContent = [parts && `${parts} part${parts === 1 ? "" : "s"}`, wires && `${wires} wire${wires === 1 ? "" : "s"}`].filter(Boolean).join(" and ") + " selected";
    title.append(strong);
    const list = document.createElement("p");
    list.className = "muted";
    list.textContent = selection.parts.join(", ");
    const hint = document.createElement("p");
    hint.className = "muted";
    hint.id = "groupHint";
    hint.textContent = "Drag a selected part to move them together · Arrows nudge 0.1 in (Shift: 1 in) · Ctrl+C / Ctrl+X / Ctrl+V · Ctrl+D duplicates · Delete removes · Shift+click adds or removes";
    panel.append(title, ...(parts ? [list] : []), hint);
    return;
  }
  if (selection.kind === "component") {
    const info = BOARD_PART.components[selection.id];
    if (!info) {
      return;
    }
    const title = document.createElement("p");
    title.innerHTML = `<strong></strong> <span class="status-chip"></span>`;
    title.querySelector("strong").textContent = info.title;
    const chip = title.querySelector(".status-chip");
    chip.dataset.status = info.status === "visual" ? "editor" : info.status === "provisional" ? "provisional" : "simulated";
    chip.textContent = { simulated: "simulated", visual: "visual only", provisional: "simulated · position provisional" }[info.status];
    panel.append(title);
    for (const line of info.lines) {
      const row = document.createElement("p");
      row.className = "muted";
      row.textContent = line;
      panel.append(row);
    }
    if (selection.id === "U1") {
      panel.append(temperatureControl());
    }
    if ((COMPONENT_PINS[selection.id] ?? []).length) {
      const live = document.createElement("p");
      live.className = "component-live";
      live.textContent = componentLiveText(selection.id);
      panel.append(live);
    }
    return;
  }
  if (selection.kind === "wire") {
    const connection = history.diagram.connections[selection.index];
    if (!connection) {
      return;
    }
    const title = document.createElement("p");
    title.textContent = `Wire ${connection[0]} → ${connection[1]}`;
    const label = document.createElement("label");
    label.textContent = "Color ";
    const select = document.createElement("select");
    select.id = "wireColorSelect";
    for (const color of WIRE_COLORS) {
      const option = document.createElement("option");
      option.value = color;
      option.textContent = color;
      option.selected = color === connection[2];
      select.append(option);
    }
    select.addEventListener("change", () => workspace.setWireColor(select.value));
    label.append(select);
    const hint = document.createElement("p");
    hint.className = "muted";
    hint.textContent = "Drag any segment to reroute (the ends stay on their pins). Delete removes the wire.";
    panel.append(title, label, hint);
    return;
  }
  const part = findPart(history.diagram, selection.id);
  if (!part) {
    return;
  }
  const definition = CATALOG[part.type];
  const title = document.createElement("p");
  title.innerHTML = `<strong></strong> <span class="status-chip"></span>`;
  title.querySelector("strong").textContent = `${part.id} · ${definition.title}`;
  const chip = title.querySelector(".status-chip");
  const MODEL_LABELS = { board: "simulated (Renode)", potentiometer: "simulated (analog)", lcd1602: "simulated (HD44780)" };
  chip.textContent = MODEL_LABELS[definition.kind] ?? (definition.status === "simulated" ? "simulated (logic level)" : "editor only");
  chip.dataset.status = definition.kind === "board" ? "simulated" : definition.status;
  const description = document.createElement("p");
  description.className = "muted";
  description.textContent = definition.description ?? "";
  panel.append(title, description);

  if (definition.kind === "led") {
    panel.append(attrSelect(part, "color", ["red", "green", "blue", "yellow", "white", "orange"]));
    const check = document.createElement("button");
    check.type = "button";
    check.id = "checkWiringButton";
    check.className = "check-button";
    check.textContent = "Check wiring";
    check.title = `Find out why ${part.id} is off, and what to do next`;
    check.addEventListener("click", () => startWiringCheck(part.id));
    panel.append(check);
    const led = state.circuit.leds[part.id];
    if (led?.warning) {
      const warning = document.createElement("p");
      warning.className = "warning";
      warning.textContent = led.warning;
      panel.append(warning);
    }
  } else if (definition.kind === "resistor") {
    const bands = document.createElement("p");
    bands.className = "muted";
    bands.id = "resistorBands";
    const control = attrSelect(part, "value", RESISTOR_VALUES, {
      title: "Resistance",
      format: formatOhms,
      same: (a, b) => parseOhms(a) !== null && parseOhms(a) === parseOhms(b),
      onShow: (value) => {
        const colors = resistorBands(value);
        bands.textContent = colors ? `Color bands: ${colors.join(", ")}` : "";
      },
    });
    const note = document.createElement("p");
    note.className = "muted";
    note.textContent = "The simulator works with logic levels: the value does not change an LED's brightness.";
    panel.append(control, bands, note);
  } else if (definition.kind === "potentiometer") {
    panel.append(potentiometerControl(part));
  }
}

/** The slider's position for a stored one (a file may hold 33.5; the slider has whole percents). */
const sliderPosition = (part) => Math.round(potPosition(part));

/**
 * Shows a knob (pointer, percentage, voltage) where its slider is now, and sends that voltage during a run. Nothing is
 * stored. Back at the stored position the drag leaves nothing behind: a release there has no "change" event.
 */
function turnPotentiometer(id, position) {
  const part = findPart(history.diagram, id);
  state.turningPot = part && sliderPosition(part) !== position ? { id, position } : null;
  reevaluateCircuit();
  workspace.refreshStates();
  renderPinTable();
  refreshPartControls?.();
}

/** Stores the position a knob was released at: one undo step per drag, none when it is back where it started. */
function releasePotentiometer(id, position) {
  state.turningPot = null;
  const part = findPart(history.diagram, id);
  if (part && sliderPosition(part) !== position) {
    workspace.execute(commands.setAttr(id, "position", part.attrs.position, position));
  } else {
    reevaluateCircuit();
    workspace.refreshStates();
  }
}

/** Knob position slider: the circuit follows it while it is dragged; releasing it is one undoable edit. */
function potentiometerControl(part) {
  const wrapper = document.createElement("div");
  const label = document.createElement("label");
  label.className = "pot-control";
  label.append("Position");
  const slider = document.createElement("input");
  slider.type = "range";
  slider.id = "potPosition";
  slider.min = "0";
  slider.max = "100";
  slider.step = "1";
  slider.setAttribute("aria-label", `${part.id} knob position (percent)`);
  const percent = document.createElement("output");
  percent.id = "potPercent";
  const readout = document.createElement("p");
  readout.className = "component-live";
  readout.id = "potReadout";
  refreshPartControls = () => {
    const current = findPart(history.diagram, part.id);
    if (!current) { // the part is gone (its Add was undone)
      renderSelectionPanel();
      return;
    }
    const pot = state.analog.pots[part.id];
    const position = pot?.position ?? potPosition(current);
    slider.value = String(position);
    percent.textContent = `${position}%`;
    readout.textContent = pot ? `Wiper: ${pot.reason}${pot.pins.length ? ` → ${pot.pins.join(", ")}` : ""}` : "";
  };
  slider.addEventListener("input", () => turnPotentiometer(part.id, Number(slider.value)));
  slider.addEventListener("change", () => releasePotentiometer(part.id, Number(slider.value)));
  label.append(slider, percent);
  wrapper.append(label, readout);
  refreshPartControls();
  return wrapper;
}

/** Die temperature seen by the ADC's internal temperature sensor. */
function temperatureControl() {
  const label = document.createElement("label");
  label.textContent = "Die temperature (°C) ";
  const input = document.createElement("input");
  input.type = "number";
  input.id = "dieTemperature";
  input.min = "-40";
  input.max = "150";
  input.step = "0.5";
  input.value = String(state.dieCelsius);
  input.addEventListener("change", () => {
    const celsius = Number(input.value);
    if (!Number.isFinite(celsius) || celsius < -40 || celsius > 150) {
      input.value = String(state.dieCelsius);
      return;
    }
    state.dieCelsius = celsius;
    if (simulationLive()) {
      sendAnalog({ temperature: celsius });
    }
  });
  label.append(input);
  return label;
}

/** <option>s for a list of values, shown with `format`. */
function valueOptions(values, format = String) {
  return values.map((value) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = format(value);
    return option;
  });
}

/**
 * Chooses an attribute of a placed part. A saved value that is not in `values`
 * is listed as well, so that the choice never shows another one. `same`
 * compares two spellings of a value ("1k", "1000"); `onShow` follows the value.
 */
function attrSelect(part, key, values, { title = `${key[0].toUpperCase()}${key.slice(1)}`, format, same = (a, b) => a === b, onShow } = {}) {
  const label = document.createElement("label");
  label.textContent = `${title} `;
  const select = document.createElement("select");
  select.dataset.attr = key;
  refreshPartControls = () => {
    const current = findPart(history.diagram, part.id);
    if (!current) { // the part is gone (its Add was undone)
      renderSelectionPanel();
      return;
    }
    const value = current.attrs[key] ?? CATALOG[part.type].defaultAttrs[key];
    const listed = values.find((candidate) => same(candidate, value));
    select.replaceChildren(...valueOptions(listed === undefined ? [...values, value] : values, format));
    select.value = listed ?? value;
    onShow?.(value);
  };
  select.addEventListener("change", () => {
    const current = findPart(history.diagram, part.id);
    workspace.execute(commands.setAttr(part.id, key, current.attrs[key], select.value));
  });
  label.append(select);
  refreshPartControls();
  return label;
}

/** Pin table: on-board pins plus every board GPIO that is wired in the diagram. */
/** The analog source of an ADC-capable pin (see describeAnalogInput), or null. */
function analogInputOf(gpio) {
  const volts = state.analog.inputs[gpio];
  const applied = simulationLive() && volts !== undefined && state.appliedAnalog.get(gpio) === volts;
  return describeAnalogInput(gpio, state.analog, { applied });
}

function renderPinTable() {
  const live = simulationLive();
  const gpios = new Map([["PF0", "SW2"], ["PF1", "Red LED"], ["PF2", "Blue LED"], ["PF3", "Green LED"], ["PF4", "SW1"]]);
  for (const [from, to] of history.diagram.connections) {
    for (const endpoint of [from, to]) {
      const parsed = splitEndpoint(endpoint);
      const part = parsed && findPart(history.diagram, parsed.partId);
      if (part && CATALOG[part.type].kind === "board") {
        const role = BOARD_PART.role(parsed.pin);
        if (role?.kind === "gpio" && !gpios.has(role.gpio)) {
          gpios.set(role.gpio, `${parsed.pin} (wired)`);
        }
      }
    }
  }
  const rows = [...gpios].map(([gpio, role]) => {
    // An ADC input wired to a potentiometer shows its analog source, not the digital buffer state.
    const analog = analogInputOf(gpio);
    const { label, detail } = analog
      ? { label: analog.level, detail: analog.detail }
      : live ? describePin(state.board, gpio) : { label: "—", detail: "" };
    const row = document.createElement("tr");
    row.dataset.pin = gpio;
    row.className = analog ? (analog.level === "CONFLICT" ? "pin-conflict" : "pin-analog") : `pin-${label.toLowerCase()}`;
    for (const text of [gpio, role, label, detail]) {
      const cell = document.createElement("td");
      cell.textContent = text;
      row.append(cell);
    }
    return row;
  });
  elements.pinTable.replaceChildren(...rows);
}

function renderElfInfo(elf) {
  const hex = (value) => `0x${value.toString(16).toUpperCase().padStart(8, "0")}`;
  const entries = [
    ["Format", `${elf.class} ${elf.machine}`],
    ["Entry", `${hex(elf.entry)} (Reset_Handler, Thumb)`],
    ["Initial SP", elf.symbols._estack !== null ? hex(elf.symbols._estack) : "—"],
    ...elf.sections.map((s) => [s.name, `${hex(s.address)} · ${s.size} B`]),
    ["File size", `${elf.bytes} B`],
  ];
  elements.elfInfo.replaceChildren(
    ...entries.flatMap(([term, value]) => {
      const dt = document.createElement("dt");
      dt.textContent = term;
      const dd = document.createElement("dd");
      dd.textContent = value;
      return [dt, dd];
    }),
  );
}

function renderCapabilities() {
  elements.capabilityList.replaceChildren(
    ...CAPABILITIES.map(({ name, status }) => {
      const item = document.createElement("li");
      item.className = `capability ${status}`;
      item.title = STATUS_LABELS[status];
      const dot = document.createElement("span");
      dot.className = "capability-dot";
      dot.setAttribute("aria-hidden", "true");
      const text = document.createElement("span");
      text.textContent = name;
      const tag = document.createElement("small");
      tag.textContent = status === "verified" ? "tested" : status === "unverified" ? "unverified" : "not modeled";
      item.append(dot, text, tag);
      return item;
    }),
  );
}

/**
 * A small drawing of a part for the library: the part's own artwork (as the
 * canvas draws it, with its default attributes) and its pins.
 */
function partPreview(type, attrs = {}) {
  const definition = CATALOG[type];
  const part = { id: "preview", type, left: 0, top: 0, rotate: 0, attrs: { ...structuredClone(definition.defaultAttrs ?? {}), ...attrs } };
  const { width, height } = definition.size;
  const pad = 3;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "library-preview");
  svg.setAttribute("viewBox", `${-pad} ${-pad} ${width + 2 * pad} ${height + 2 * pad}`);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  // The catalog's render() output is the same trusted markup the canvas uses.
  svg.innerHTML = definition.render(part, {}) +
    definition.pins.map((pin) => `<circle class="preview-pin" cx="${pin.x}" cy="${pin.y}" r="1.6" />`).join("");
  return svg;
}

/** The component library: search, parts grouped by category, each with its drawing and status. */
function renderLibrary() {
  const search = document.createElement("input");
  search.id = "librarySearch";
  search.className = "library-search";
  search.type = "search";
  search.placeholder = "Search parts";
  search.setAttribute("aria-label", "Search parts");
  search.spellcheck = false;
  search.autocomplete = "off";
  const list = document.createElement("div");
  list.className = "library-list";
  const empty = document.createElement("p");
  empty.className = "library-empty";
  empty.textContent = "No part matches. Supported parts: LED, resistor, pushbutton, potentiometer, LCD1602.";
  empty.hidden = true;
  const items = [];
  for (const category of LIBRARY_CATEGORIES) {
    const types = LIBRARY.filter((type) => CATALOG[type].category === category);
    if (!types.length) {
      continue;
    }
    const heading = document.createElement("p");
    heading.className = "library-group";
    heading.textContent = category;
    list.append(heading);
    for (const type of types) {
      const definition = CATALOG[type];
      const button = document.createElement("button");
      button.type = "button";
      button.className = "library-item";
      button.dataset.type = type;
      button.dataset.search = `${definition.title} ${definition.kind} ${category} ${definition.description}`.toLowerCase();
      const text = document.createElement("span");
      text.className = "library-text";
      const name = document.createElement("strong");
      name.textContent = definition.title;
      const description = document.createElement("small");
      description.textContent = definition.description;
      text.append(name, description);
      const chip = document.createElement("span");
      chip.className = "status-chip";
      chip.dataset.status = definition.status;
      chip.textContent = definition.status === "simulated" ? "simulated" : "editor only";
      chip.title = definition.status === "simulated" ? "Behaviour comes from the simulator" : "Can be placed and wired; no electrical behaviour yet";
      button.append(partPreview(type), text, chip);
      const chosen = {}; // attributes chosen here, for the parts added from now on
      button.addEventListener("click", () => {
        setLibraryOpen(false);
        const part = workspace.addPart(type, chosen);
        flashPart(part.id);
      });
      heading.dataset.category = category;
      if (definition.kind === "resistor") {
        const row = document.createElement("div");
        row.className = "library-row";
        row.append(button, resistanceChoice((value) => {
          chosen.value = value;
          button.querySelector(".library-preview").replaceWith(partPreview(type, chosen));
        }));
        items.push({ button, row });
        list.append(row);
        continue;
      }
      items.push({ button, row: button });
      list.append(button);
    }
  }
  const foot = document.createElement("p");
  foot.className = "library-foot";
  foot.innerHTML = "Click a part to add it, then drag it into place. <kbd>A</kbd> opens this list; <kbd>↑</kbd> <kbd>↓</kbd> and <kbd>Enter</kbd> choose.";
  search.addEventListener("input", () => {
    const words = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const shown = new Set();
    for (const { button, row } of items) {
      button.hidden = row.hidden = !words.every((word) => button.dataset.search.includes(word));
      if (!button.hidden) {
        shown.add(button.dataset.type);
      }
    }
    for (const heading of list.querySelectorAll(".library-group")) {
      heading.hidden = !LIBRARY.some((type) => CATALOG[type].category === heading.dataset.category && shown.has(type));
    }
    empty.hidden = shown.size > 0;
  });
  // Arrow keys move between the visible parts (and from the search box into the list).
  elements.partLibrary.addEventListener("keydown", (event) => {
    if ((event.key !== "ArrowDown" && event.key !== "ArrowUp") || event.target.matches("select")) {
      return; // in the resistance choice they change the value
    }
    const visible = items.map(({ button }) => button).filter((button) => !button.hidden);
    if (!visible.length) {
      return;
    }
    event.preventDefault();
    const index = visible.indexOf(document.activeElement);
    const next = event.key === "ArrowDown"
      ? visible[index + 1] ?? visible[0]
      : index <= 0 ? search : visible[index - 1];
    next.focus();
  });
  search.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      items.map(({ button }) => button).find((button) => !button.hidden)?.click();
    }
  });
  elements.partLibrary.replaceChildren(search, list, empty, foot);
}

/** The resistance of the resistors added from now on, beside the library's resistor. */
function resistanceChoice(onChange) {
  const select = document.createElement("select");
  select.id = "newResistorValue";
  select.className = "library-choice";
  select.title = "Resistance of the resistor you add";
  select.setAttribute("aria-label", "Resistance of the resistor you add");
  select.append(...valueOptions(RESISTOR_VALUES, formatOhms));
  select.addEventListener("change", () => onChange(select.value));
  return select;
}

/** A short highlight on a part that was just added, so the eye finds it. */
function flashPart(id) {
  const node = elements.canvas.querySelector(`.part[data-part="${CSS.escape(id)}"]`);
  if (!node) {
    return;
  }
  node.classList.remove("just-added");
  void node.getBoundingClientRect();
  node.classList.add("just-added");
  setTimeout(() => node.classList.remove("just-added"), 1200);
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

async function api(path, options = {}) {
  const request = () => fetch(path, {
    method: options.body === undefined ? "GET" : "POST",
    headers: options.body === undefined ? {} : { "content-type": "application/json" },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  let response = await request();
  // A hosted preview can still answer 503 for a moment while it wakes from sleep (see index.html); reads are repeated.
  for (let tries = 0; response.status === 503 && options.body === undefined && tries < 10; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    response = await request();
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body.error ?? `${response.status} ${response.statusText}`);
  }
  return body;
}

async function compile() {
  const files = currentFiles();
  const source = projectKey(files);
  state.busy = "compiling";
  render();
  log(`Compiling ${fileNames(files)} with arm-none-eabi-gcc…`, "info", undefined, { category: "build" });
  try {
    const result = await api("/api/build", { body: { files } });
    showProblems(result.diagnostics ?? [], result.ok ? null : result.error, source);
    if (!result.ok) {
      state.build = null;
      const summary = summarize(state.problems.list);
      // One error message; the compiler's own output folds under it (and every problem is in the Problems tab).
      log(`Build failed: ${result.error}${summary ? ` (${summary}; see Problems)` : ""}`, "error", undefined, { category: "build", details: compilerOutput(result.log) });
      selectConsoleTab("problems");
      // Show where the first error is, without taking focus from the button that was used.
      const first = state.problems.list.find((p) => p.severity === "error" && isNavigable(p, files.map((file) => file.name)));
      if (first && projectKey(currentFiles()) === source) {
        openFile(first.file);
        const { line } = problemRange(elements.editor.value, first.line, first.column);
        scrollEditorToLine(line);
        markProblemLine({ line, severity: "error" });
      }
      return false;
    }
    state.build = { id: result.buildId, source, elf: result.elf };
    renderElfInfo(result.elf);
    const warnings = (result.diagnostics ?? []).filter((d) => d.severity === "warning").length;
    log(
      `Build succeeded in ${result.durationMs} ms: ${result.elf.bytes}-byte ELF, entry 0x${result.elf.entry.toString(16)}` +
        (warnings ? `, ${warnings} warning(s)` : ""),
      warnings ? "warning" : "success",
      undefined,
      { category: "build", details: warnings ? compilerOutput(result.log) : null },
    );
    return true;
  } catch (error) {
    log(`Build request failed: ${error.message}`, "error", undefined, { category: "build" });
    return false;
  } finally {
    state.busy = null;
    render();
  }
}

/** One run. `lastId` is the number of the newest message received; `inputs` and `unsent`: see sendChange. */
function newSession(sessionState) {
  return { id: null, state: sessionState, stream: null, lastId: 0, reconnecting: false, inputs: new Map(), unsent: new Set() };
}

function closeStream() {
  state.session.stream?.close();
  state.session.stream = null;
}

/** Follows the session's messages, from the first one this page has not received. Resolves to whether it connected. */
function openStream(session) {
  return new Promise((resolve) => {
    const stream = new EventSource(`/api/sessions/${session.id}/events?after=${session.lastId}`);
    session.stream = stream;
    stream.onopen = () => resolve(true);
    stream.onmessage = (message) => handleMessage(session.id, JSON.parse(message.data));
    stream.onerror = () => {
      stream.close();
      resolve(false);
      reconnect(session);
    };
  });
}

/** Whether nothing more is to come from `session`: it ended, or another run replaced it. */
function isOver(session) {
  return state.session !== session || ["stopped", "error"].includes(session.state);
}

/**
 * The connection broke (a network drop, a hosting proxy), but the run still
 * exists in the server. The page keeps what it shows, tries again until the
 * server answers, and then receives exactly the messages it missed.
 */
async function reconnect(session) {
  if (session.reconnecting || isOver(session)) {
    return;
  }
  session.reconnecting = true;
  closeStream();
  log("Connection to the simulator lost. Reconnecting to the same run…", "warning", undefined, { category: "run" });
  render();
  for (let wait = 500; ; wait = Math.min(2 * wait, 2_000)) {
    await new Promise((resolve) => setTimeout(resolve, wait));
    if (isOver(session)) {
      break;
    }
    const status = await fetch(`/api/sessions/${session.id}`, { signal: AbortSignal.timeout(10_000) }).then((response) => response.status, () => null);
    if (isOver(session)) {
      break;
    }
    if (status === 404) {
      session.state = "stopped";
      state.realTimeFactor = null;
      log("The simulation ended while this page was disconnected: the simulator was restarted, or another page started a run. Press Run to start again.", "error", undefined, { category: "run" });
      break;
    }
    if (status === 200 && await openStream(session)) {
      session.reconnecting = false;
      log("Reconnected to the same simulation.", "success", undefined, { category: "run" });
      for (const key of session.unsent) {
        session.unsent.delete(key);
        const [body, what] = session.inputs.get(key);
        if (body.analog || body.temperature !== undefined) {
          sendAnalog(body); // in line with the knob, which may be turning right now
        } else {
          sendChange(body, what);
        }
      }
      break;
    }
  }
  session.reconnecting = false;
  render();
}

async function startSession() {
  closeStream();
  state.board = createBoardState();
  state.appliedDrives.clear();
  state.appliedAnalog.clear();
  analogSender.clear();
  switchesSent = Promise.resolve(); // never wait for an unanswered request of an earlier run
  syncLcds({ restart: true });
  state.busy = "starting";
  const session = newSession("starting");
  state.session = session;
  render();
  log("Starting Renode and loading the ELF…", "info", undefined, { category: "run" });
  try {
    // Apply the circuit's inputs before the CPU runs (wired drives, potentiometers, die temperature).
    reevaluateCircuit();
    const drives = {};
    for (const [gpio, input] of Object.entries(state.circuit.boardInputs)) {
      if (input.level !== null) {
        drives[gpio] = input.level ? "high" : "low";
        state.appliedDrives.set(gpio, drives[gpio]);
      }
    }
    const analog = { ...state.analog.inputs };
    for (const [gpio, volts] of Object.entries(analog)) {
      state.appliedAnalog.set(gpio, volts);
    }
    const inputs = { drives, analog, temperature: state.dieCelsius };
    const { sessionId } = await api("/api/sessions", { body: { buildId: state.build.id, autoRun: true, inputs } });
    session.id = sessionId;
    if (session.state === "stopped") {
      await control("stop"); // Stop was pressed before the server had answered
    } else {
      openStream(session);
    }
  } catch (error) {
    session.state = "error";
    log(`Could not start the simulation: ${error.message}`, "error", undefined, { category: "run" });
  } finally {
    state.busy = null;
    render();
  }
}

async function run() {
  if (state.session.state === "paused" && buildIsCurrent()) {
    await control("run");
    return;
  }
  if (!buildIsCurrent()) {
    if (!(await compile())) {
      return;
    }
  }
  await startSession();
}

async function control(action) {
  if (!state.session.id) {
    return;
  }
  try {
    await api(`/api/sessions/${state.session.id}/control`, { body: { action } });
  } catch (error) {
    log(`${action} failed: ${error.message}`, "error", undefined, { category: "run" });
  }
}

async function stop() {
  const session = state.session;
  // A knob let go, or a temperature typed, just before: the server refuses a voltage that reaches it after the stop. What
  // still waits is dropped; what is on its way is answered first (within a step; not waited for when the connection hangs).
  await Promise.race([analogSender.clear(), new Promise((resolve) => setTimeout(resolve, 1_000))]);
  if (state.session !== session) {
    return;
  }
  await control("stop");
  // The session reports "stopped" on its event stream before this request is answered, which
  // enables Run: a new session may have started meanwhile. That one is not this stop's to end.
  if (state.session !== session) {
    return;
  }
  closeStream();
  state.session.state = "stopped";
  state.session.reconnecting = false;
  state.appliedDrives.clear();
  render();
}

/** Resolves when the last SW1/SW2 change has been answered. */
let switchesSent = Promise.resolve();

/**
 * Sends SW1/SW2 changes one at a time. Requests sent together can arrive in
 * either order, and a release handled before its press leaves the switch down.
 */
function sendInput(name, pressed) {
  const sessionId = state.session.id;
  if (!sessionId) {
    return;
  }
  switchesSent = switchesSent.then(async () => {
    if (state.session.id !== sessionId || !simulationLive()) {
      return; // that run ended while this change waited
    }
    await sendChange({ input: name, pressed }, `Input ${name}`);
  });
}

function drivePin(pin, level) {
  return sendChange({ pin, level }, `External drive ${pin}=${level}`);
}

/** What an input change is about: its newest value replaces the one before. */
const inputKey = (body) => body.input ?? body.pin ?? body.analog ?? "temperature";

/**
 * Sends a change of one input (a switch, a driven pin, a voltage, the
 * temperature). When the connection is down, the newest change of each input
 * is sent once the page is connected again, so that no switch stays pressed.
 */
async function sendChange(body, what) {
  const { session } = state;
  if (!session.id) {
    return;
  }
  const key = inputKey(body);
  session.inputs.set(key, [body, what]);
  if (session.reconnecting) {
    session.unsent.add(key);
    return;
  }
  try {
    await api(`/api/sessions/${session.id}/input`, { body });
  } catch (error) {
    if (error instanceof TypeError && !isOver(session)) { // no answer: fetch's network error
      session.unsent.add(key);
      reconnect(session);
      return;
    }
    log(`${what} failed: ${error.message}`, "error", undefined, { category: "input" });
  }
}

// ---------------------------------------------------------------------------
// Event handling
// ---------------------------------------------------------------------------

function describeEvent(event) {
  switch (event.type) {
  case "clock-gate-changed":
    return [`SYSCTL: ${event.peripheral} clock ${event.enabled ? "enabled" : "disabled"}`, "info"];
  case "digital-pin-changed": {
    if (event.state === "floating" && event.drive === "none") {
      return null;
    }
    const { label, detail } = describePin({ pins: { x: event } }, "x");
    return [`${event.pin.pinId} → ${label} (${detail})`, event.level === 1 ? "success" : "info"];
  }
  case "bus-fault":
    return [`Bus fault: ${event.access} of ${event.address} — ${event.reason}`, "error"];
  case "cpu-fault":
    return [`CPU entered ${event.exception} (PC ${event.pc}, CFSR ${event.cfsr}, HFSR ${event.hfsr}${event.bfar ? `, BFAR ${event.bfar}` : ""})`, "error"];
  case "unsupported-register-access":
    return [`Unsupported ${event.peripheral} register ${event.access} at ${event.address}: ${event.reason}`, "warning"];
  case "unimplemented-peripheral-access":
    return [`${event.reason} (${event.access} at ${event.address})`, "warning"];
  case "unsupported-feature":
    // A whole module is missing (UART0): the program cannot work as written.
    return event.feature === "module" ? [event.detail, "error"] : [`${event.peripheral}: ${event.detail}`, "warning"];
  case "commit-protected-write-ignored":
    return [`${event.peripheral} ${event.register}: bits ${event.bits} not committed — ${event.reason}`, "warning"];
  case "locked-register-write-ignored":
    return [`${event.peripheral} ${event.register} write ignored: GPIOLOCK is locked`, "warning"];
  case "floating-input-read":
    return [`${event.peripheral}: read of floating input bits ${event.bits} (${event.reason})`, "warning"];
  case "adc-input-warning":
    return [`${event.peripheral}: ${event.detail}`, "warning"];
  case "interrupt-line-changed":
    return [`${event.peripheral} interrupt ${event.asserted ? "asserted" : "cleared"}${event.asserted ? ` (MIS ${event.mis})` : ""}`, "info"];
  case "pin-changes-summarized":
    return [event.detail, "warning"];
  default:
    return null;
  }
}

let refreshScheduled = false;
function scheduleRefresh() {
  if (refreshScheduled) {
    return;
  }
  refreshScheduled = true;
  requestAnimationFrame(() => {
    refreshScheduled = false;
    reevaluateCircuit();
    render();
    refreshSelectionLive();
  });
}

function handleMessage(sessionId, message) {
  if (state.session.id !== sessionId || message.id <= state.session.lastId) {
    return; // of an earlier run, or already received
  }
  state.session.lastId = message.id;
  recordEvent(message);

  switch (message.type) {
  case "session-status": {
    const previous = state.session.state;
    state.session.state = message.state;
    if (message.virtualTimeNs !== undefined && BigInt(message.virtualTimeNs) > BigInt(state.board.virtualTimeNs)) {
      state.board.virtualTimeNs = message.virtualTimeNs;
    }
    state.realTimeFactor = message.state === "running" ? message.realTimeFactor ?? state.realTimeFactor : null;
    if (message.message) {
      log(message.message, message.state === "error" ? "error" : "info", message.virtualTimeNs, { category: "run" });
    } else if (previous !== message.state && message.state === "running") {
      log("CPU running.", "success", message.virtualTimeNs, { category: "run" });
    } else if (previous !== message.state && message.state === "paused") {
      log("CPU halted.", "info", message.virtualTimeNs, { category: "run" });
    }
    if (message.state === "stopped" || message.state === "error") {
      closeStream();
      state.appliedDrives.clear();
    }
    break;
  }
  case "simulator-event": {
    const event = message.event;
    applyEvent(state.board, event);
    feedLcds(event);
    const described = describeEvent(event);
    if (described) {
      log(described[0], described[1], event.virtualTimeNs, {
        category: event.type === "digital-pin-changed" ? "gpio" : "peripheral",
        key: event.pin?.pinId ?? event.peripheral ?? null,
      });
    }
    break;
  }
  case "mcu-reset":
    log("MCU reset: peripherals at reset values, CPU restarts from the vector table.", "info", message.virtualTimeNs, { category: "run" });
    break;
  case "board-input":
    log(`${message.input} ${message.pressed ? "pressed" : "released"}`, "info", message.virtualTimeNs, { category: "input" });
    break;
  case "analog-input":
    log(`External circuit applies ${message.volts === null ? "nothing (disconnected)" : `${message.volts.toFixed(3)} V`} to ${message.pin}`, "info", message.virtualTimeNs, { category: "input", key: message.pin });
    break;
  case "die-temperature":
    log(`Die temperature set to ${message.celsius} °C`, "info", message.virtualTimeNs, { category: "input" });
    break;
  case "external-drive":
    log(`External circuit drives ${message.pin} ${message.level === "release" ? "released" : message.level.toUpperCase()}`, "info", message.virtualTimeNs, { category: "input" });
    break;
  case "messages-missed":
    log(`The connection was lost for too long: ${message.count} messages are missing, so the board and the LCD may be wrong. Stop and run again to see the correct state.`, "error", undefined, { category: "run" });
    break;
  case "session-limit":
    log(`Session limit reached (${message.kind}).`, "error", undefined, { category: "run" });
    break;
  default:
    break;
  }
  scheduleRefresh();
}

// ---------------------------------------------------------------------------
// Examples and initialization
// ---------------------------------------------------------------------------

/** The circuit an example starts from: its diagram.json, or the bare LaunchPad. */
function exampleCircuitText(example) {
  const diagram = example.diagram ? parseDiagram(example.diagram, CATALOG).diagram : null;
  return serializeDiagram(diagram ?? createDiagram({ author: "" }));
}

function showExample(example) {
  elements.exampleSelect.value = example.id;
  elements.exampleSummary.textContent = `${example.summary} Expected: ${example.expected}.`;
  setAboutExpanded(false);
}

/** The example's description: one line, or all of it. */
function setAboutExpanded(expanded) {
  elements.exampleAbout.dataset.expanded = String(expanded);
  elements.aboutToggle.textContent = expanded ? "Less" : "More";
  elements.aboutToggle.setAttribute("aria-expanded", String(expanded));
}

/** Replaces the code and circuit with the example's own (callers confirm first). */
function loadExample(id) {
  const example = state.examples.find((e) => e.id === id);
  if (!example) {
    return;
  }
  showExample(example);
  setFiles(example.files);
  showProblems([], null);
  loadDiagramText(exampleCircuitText(example), `the "${example.title}" circuit`);
  state.baseline = { exampleId: example.id, source: projectKey(example.files), diagramText: serializeDiagram(history.diagram) };
  saveSourceDraft();
  render();
}

/**
 * First example load: work restored from this browser (or typed while the
 * examples were loading) is kept, and the example it started from becomes
 * the baseline again, so edits stay recognizable as edits.
 */
function restoreWork() {
  const draft = restored.source;
  const example = startingExample(state.examples, draft?.exampleId);
  if (!example) {
    return;
  }
  const keepSource = restoredFiles(draft) !== null || elements.editor.value !== "";
  const keepCircuit = restored.diagram !== null;
  if (!keepSource && !keepCircuit) {
    loadExample(example.id);
    return;
  }
  showExample(example);
  if (!keepSource) {
    setFiles(example.files);
  }
  if (!keepCircuit) {
    loadDiagramText(exampleCircuitText(example), `the "${example.title}" circuit`);
  }
  state.baseline = { exampleId: example.id, source: projectKey(example.files), diagramText: exampleCircuitText(example) };
  saveSourceDraft();
  const changes = compareWork(currentWork(), state.baseline);
  const what = [changes.source && fileNames(state.files), changes.circuit && "circuit"].filter(Boolean).join(" and ");
  if (what) {
    workspaceMessage(`Restored your ${what} from this browser (example "${example.title}").`);
    log(`Restored your edited ${what} from this browser's local storage (started from example "${example.title}").`, "success", undefined, { category: "workspace" });
  }
  render();
}

/** The edited files of a source draft (see draft-store.js), or null when it has none. */
function restoredFiles(draft) {
  return draft?.files ?? (draft?.source != null ? [{ name: "main.c", text: draft.source }] : null);
}

/** Asks before an example switch would replace edited code or circuit; true = go ahead. */
function confirmExampleSwitch(id) {
  const changes = compareWork(currentWork(), state.baseline);
  if (!changes.source && !changes.circuit) {
    return true;
  }
  const what = changes.source && changes.circuit ? `your edited ${fileNames(state.files)} and circuit` : changes.source ? `your edited ${fileNames(state.files)}` : "your circuit changes";
  const title = state.examples.find((e) => e.id === id)?.title ?? id;
  return window.confirm(
    `Load example "${title}"?\n\nThis replaces ${what} with the example's code and circuit, and cannot be undone.` +
      `\n\nChoose Cancel to keep working${changes.circuit ? " (Save downloads your circuit as diagram.json first)" : ""}.`,
  );
}

async function initialize() {
  renderCapabilities();
  renderLibrary();
  renderToolbar();
  renderSelectionPanel();
  updateCanvasHint();
  workspace.fit();
  render();
  try {
    const health = await api("/api/health");
    const { toolchain } = health;
    // Short enough to keep the notice on one line; the full version string is in the tooltip.
    const gccVersion = toolchain.gcc?.match(/\b\d+\.\d+\.\d+\b/)?.[0];
    elements.toolchainInfo.textContent = toolchain.gcc
      ? ` ${gccVersion ? `GCC ${gccVersion}` : toolchain.gcc} · Renode ${toolchain.renodePinned}`
      : " Toolchain missing — run `npm run setup:tools`.";
    elements.toolchainInfo.title = toolchain.gcc ? `${toolchain.gcc}; Renode ${toolchain.renodePinned}` : "";
    const { examples } = await api("/api/examples");
    state.examples = examples;
    // One group per lab; the lab's own examples first.
    elements.exampleSelect.replaceChildren(
      ...groupByLab(examples).map((lab) => {
        const group = document.createElement("optgroup");
        group.label = lab.label;
        group.append(...lab.examples.map((example) => {
          const option = document.createElement("option");
          option.value = example.id;
          option.textContent = example.title;
          return option;
        }));
        return group;
      }),
    );
    restoreWork();
    log("Workspace ready. Choose an example, then Run (compiles automatically).", "success");
  } catch (error) {
    log(`Cannot reach the local orchestrator: ${error.message}. Start it with \`npm start\`.`, "error");
    elements.compileButton.disabled = true;
    elements.runButton.disabled = true;
  }
}

// ---------------------------------------------------------------------------
// Wiring of controls
// ---------------------------------------------------------------------------

elements.exampleSelect.addEventListener("change", () => {
  const id = elements.exampleSelect.value;
  if (confirmExampleSwitch(id)) {
    loadExample(id);
  } else {
    elements.exampleSelect.value = state.baseline.exampleId; // Cancel: nothing changes
  }
});
elements.editor.addEventListener("input", () => {
  markProblemLine(null); // the marked line may have moved
  updateLineNumbers();
  updateCursorPosition();
  updateEditorStatus();
  saveSourceDraft();
});
elements.editor.addEventListener("click", updateCursorPosition);
elements.editor.addEventListener("keyup", updateCursorPosition);
elements.editor.addEventListener("scroll", () => {
  elements.lineNumbers.scrollTop = elements.editor.scrollTop;
  syncCodeColours();
  positionProblemLine();
});
new ResizeObserver(positionProblemLine).observe(elements.editor);
elements.editor.addEventListener("keydown", (event) => {
  if (event.key === "Tab") {
    event.preventDefault();
    elements.editor.setRangeText("    ", elements.editor.selectionStart, elements.editor.selectionEnd, "end");
    elements.editor.dispatchEvent(new Event("input"));
  } else if (event.key === "F8") {
    // Next problem (Shift+F8: previous), from the cursor's line, wrapping around.
    const target = nextProblem(state.problems.list, cursorLine(), event.shiftKey ? -1 : 1, state.openFile, state.files.map((file) => file.name));
    if (target) {
      event.preventDefault();
      goToProblem(target);
    }
  }
});

elements.fileTabs.addEventListener("click", (event) => {
  const tab = event.target.closest(".file-tab");
  if (tab) {
    openFile(tab.dataset.file);
  }
});
elements.fileTabs.addEventListener("keydown", (event) => {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  if (step) {
    event.preventDefault();
    event.stopPropagation(); // the arrow keys also move a selected part
    const index = state.files.findIndex((file) => file.name === state.openFile);
    openFile(state.files[(index + step + state.files.length) % state.files.length].name);
    elements.fileTabs.querySelector("[aria-selected=true]").focus();
  }
});
elements.addFileButton.addEventListener("click", addFile);
elements.removeFileButton.addEventListener("click", removeOpenFile);

elements.compileButton.addEventListener("click", () => {
  shell.finishRunHint();
  compile();
});
elements.runButton.addEventListener("click", () => {
  shell.finishRunHint();
  run();
});
elements.aboutToggle.addEventListener("click", () => setAboutExpanded(elements.exampleAbout.dataset.expanded !== "true"));

/** Library open (search box focused, all parts listed) or closed (the Add Part button and the A key). */
function setLibraryOpen(open) {
  const wasOpen = !elements.partLibrary.hidden;
  elements.partLibrary.hidden = !open;
  elements.addPartButton.setAttribute("aria-expanded", String(open));
  if (open && !wasOpen) {
    const search = elements.partLibrary.querySelector(".library-search");
    search.value = "";
    search.dispatchEvent(new Event("input"));
    search.focus();
  }
}
// A press outside the library (and its button) closes it.
document.addEventListener("pointerdown", (event) => {
  if (!elements.partLibrary.hidden && !event.target.closest?.("#partLibrary, #addPartButton")) {
    setLibraryOpen(false);
  }
}, true);

/**
 * Whether the circuit (its canvas, toolbar, or inspector) was used more recently than the code editor, the output
 * panel, the splitter, or the help.
 */
let circuitInUse = false;
const OTHER_PANES = "#editorPanel, #consolePanel, #splitter, #helpPanel";
for (const type of ["pointerdown", "focusin"]) {
  document.addEventListener(type, ({ target }) => {
    if (target.closest?.(".simulator-panel")) {
      circuitInUse = true;
    } else if (target.closest?.(OTHER_PANES)) {
      circuitInUse = false;
    }
  }, true);
}

/**
 * The circuit's keys after a toolbar action. Focus is then on the toolbar's button, or on nothing once that button is
 * disabled or the part list has closed, so the canvas does not see the key. Focus itself is never moved. Text fields,
 * the part list, and the other panes keep their keys, and Ctrl+C still copies selected text.
 */
function passKeyToCircuit(event) {
  const ctrl = event.ctrlKey || event.metaKey;
  if (!circuitInUse || event.defaultPrevented || event.altKey || isTyping(event.target)
    || event.target.closest?.(`#circuitCanvas, #partLibrary, ${OTHER_PANES}`)
    || (ctrl && event.key.toLowerCase() === "c" && !window.getSelection().isCollapsed)) {
    return;
  }
  workspace.handleKey(event);
}

// Application shortcuts. Single keys only act outside text fields; the circuit's own keys (R, Del, arrows, ...)
// are handled by the canvas when it has focus, and after a toolbar action (passKeyToCircuit).
document.addEventListener("keydown", (event) => {
  const ctrl = event.ctrlKey || event.metaKey;
  if (ctrl && !event.shiftKey && !event.altKey && event.key === "Enter") {
    event.preventDefault();
    if (!elements.runButton.disabled) {
      elements.runButton.click();
    }
  } else if (ctrl && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "b") {
    event.preventDefault();
    if (!elements.compileButton.disabled) {
      elements.compileButton.click();
    }
  } else if (event.key === "Escape" && (shell.helpOpen || !elements.partLibrary.hidden)) {
    if (!elements.partLibrary.hidden) {
      setLibraryOpen(false);
      elements.addPartButton.focus();
    }
    shell.setHelp(false);
  } else if (!ctrl && !event.altKey && !isTyping(event.target) && event.key === "?") {
    event.preventDefault();
    shell.setHelp(!shell.helpOpen);
  } else if (!ctrl && !event.altKey && !isTyping(event.target) && (event.key === "a" || event.key === "A")) {
    event.preventDefault();
    setLibraryOpen(true);
  } else {
    passKeyToCircuit(event);
  }
});
elements.pauseButton.addEventListener("click", () => control("pause"));
elements.resetButton.addEventListener("click", () => control("reset"));
elements.stopButton.addEventListener("click", stop);

elements.zoomInButton.addEventListener("click", () => workspace.zoom(1.25));
elements.zoomOutButton.addEventListener("click", () => workspace.zoom(0.8));
elements.fitButton.addEventListener("click", () => workspace.fit());
elements.gridToggle.addEventListener("click", () => { workspace.showGrid = !workspace.showGrid; });
elements.snapToggle.addEventListener("click", () => { workspace.snapToGrid = !workspace.snapToGrid; });
elements.undoButton.addEventListener("click", () => workspace.undo());
elements.redoButton.addEventListener("click", () => workspace.redo());
elements.rotateButton.addEventListener("click", () => workspace.rotateSelection());
elements.duplicateButton.addEventListener("click", () => workspace.duplicateSelection());
elements.deleteButton.addEventListener("click", () => workspace.deleteSelection());
elements.addPartButton.addEventListener("click", () => setLibraryOpen(elements.partLibrary.hidden));
elements.saveDiagramButton.addEventListener("click", () => {
  const blob = new Blob([serializeDiagram(history.diagram)], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "diagram.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1_000);
  workspaceMessage("Saved diagram.json.");
});
// A real button (Tab, Enter, Space) opens the hidden file input's chooser.
elements.loadDiagramButton.addEventListener("click", () => elements.loadDiagramInput.click());
elements.loadDiagramInput.addEventListener("change", async () => {
  const file = elements.loadDiagramInput.files?.[0];
  if (file) {
    importDiagramFile(await file.text(), file.name);
  }
  elements.loadDiagramInput.value = "";
});

elements.consoleTabs.forEach((tab) => tab.addEventListener("click", () => selectConsoleTab(tab.dataset.console)));
elements.consoleCategory.append(
  new Option("All sources", "all"),
  ...Object.entries(CATEGORIES).map(([value, label]) => new Option(label, value)),
);
elements.consoleTools.addEventListener("click", (event) => {
  const chip = event.target.closest(".console-chip");
  if (chip?.dataset.view) {
    setConsoleFilter({ view: chip.dataset.view });
  } else if (chip?.dataset.level) {
    // "Info" covers information and success messages; errors are not a choice (always shown).
    const levels = new Set(consoleView.filter.levels);
    const group = chip.dataset.level === "info" ? ["info", "success"] : [chip.dataset.level];
    const on = !levels.has(chip.dataset.level);
    group.forEach((level) => (on ? levels.add(level) : levels.delete(level)));
    setConsoleFilter({ levels });
  }
});
elements.consoleCategory.addEventListener("change", () => setConsoleFilter({ category: elements.consoleCategory.value }));
elements.consoleFilter.addEventListener("input", () => setConsoleFilter({ text: elements.consoleFilter.value.trim() }));
elements.clearConsoleButton.addEventListener("click", () => {
  consoleLog.clear();
  elements.consoleOutput.replaceChildren();
  renderConsole();
  elements.eventsOutput.replaceChildren();
  state.eventCount = 0;
  elements.eventCount.textContent = "0";
});
window.addEventListener("beforeunload", closeStream);

// Expose read-only hooks for automated browser tests.
window.__tm4c = Object.freeze({
  workspace,
  get diagram() {
    return history.diagram;
  },
  serialize: () => serializeDiagram(history.diagram),
  load: (text) => loadDiagramText(text, "test input"),
});

// Restore the student's source before anything else runs, so the asynchronous
// example load can tell it apart from an empty editor and keep it.
setFiles(restoredFiles(restored.source) ?? state.files);
if (restored.unreadable.length) {
  log(`A saved ${restored.unreadable.join(" and ")} draft could not be read; it was set aside and the example is shown instead.`, "warning", undefined, { category: "workspace" });
}
renderDraftStatus();
initialize();
