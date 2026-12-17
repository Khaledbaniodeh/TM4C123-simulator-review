/*
 * "Check wiring" for one LED: why it is off (or that it is lit), where to look
 * on the circuit, and one next step.
 *
 * It explains the circuit evaluation (netlist.js) and the live pin states of
 * the GPIO model; it decides nothing itself. The order is the order a student
 * can fix things in: the cathode, the anode, then the pin the firmware drives.
 * Only wiring faults can be told without a live reading; `live.reason` says
 * why there is none.
 *
 * Pure module — no DOM access.
 */
import { describePin } from "../board-state.js";
import { connectionsOf, findPart, splitEndpoint } from "./diagram.js";

const endpoint = (id, pin) => `${id}:${pin}`;
/** "J3 pin 2" for the board's endpoint "board1:J3.2". */
const boardPin = (at) => splitEndpoint(at).pin.replace(".", " pin ");

function roleOf(at, diagram, catalog) {
  const { partId, pin } = splitEndpoint(at);
  return catalog[findPart(diagram, partId).type].role?.(pin) ?? null;
}

/**
 * Everything `start` is connected to, nearest first: { at, role, wires }, with
 * the wires on the way there. Supply pins end a path (all GND pins are one).
 */
function reach(start, diagram, catalog, inputs) {
  const links = new Map();
  const join = (a, b, wire) => {
    for (const [from, to] of [[a, b], [b, a]]) {
      links.set(from, [...(links.get(from) ?? []), { to, wire }]);
    }
  };
  diagram.connections.forEach(([from, to], wire) => join(from, to, wire));
  for (const part of diagram.parts) {
    for (const link of catalog[part.type].links?.(part, inputs) ?? []) {
      join(endpoint(part.id, link.a), endpoint(part.id, link.b), null);
    }
  }
  const found = [];
  const seen = new Set([start]);
  const queue = [{ at: start, wires: [] }];
  while (queue.length) {
    const { at, wires } = queue.shift();
    const role = roleOf(at, diagram, catalog);
    found.push({ at, role, wires });
    if (role?.kind === "ground" || role?.kind === "power") {
      continue;
    }
    for (const { to, wire } of links.get(at) ?? []) {
      if (!seen.has(to)) {
        seen.add(to);
        queue.push({ at: to, wires: wire === null ? wires : [...wires, wire] });
      }
    }
  }
  return found;
}

/** The free end a new wire should start at: of a resistor already on this side of the LED, else the LED's own pin. */
function looseEnd(found, start, diagram, catalog) {
  const free = found.filter(({ at }) => at !== start
    && catalog[findPart(diagram, splitEndpoint(at).partId).type].kind !== "board"
    && !diagram.connections.some(([from, to]) => from === at || to === at));
  return free.at(-1)?.at ?? start;
}

/** The nearest board pin with this role, one without a wire if there is any. */
function nearestBoardPin(matches, from, diagram, catalog, pinPosition) {
  const origin = pinPosition(from);
  const candidates = diagram.parts.filter((part) => catalog[part.type].kind === "board").flatMap((part) =>
    catalog[part.type].pins.filter((pin) => matches(catalog[part.type].role(pin.name))).map((pin) => {
      const at = endpoint(part.id, pin.name);
      const { x, y } = pinPosition(at);
      const used = diagram.connections.some(([a, b]) => a === at || b === at);
      return { at, score: Math.hypot(x - origin.x, y - origin.y) + (used ? 1e6 : 0) };
    }));
  return candidates.sort((a, b) => a.score - b.score)[0]?.at ?? null;
}

/** C that writes `level` to a pin: GPIOF->DATA |= (1U << 1); */
const writeCode = (gpio, level) => `GPIO${gpio[1]}->DATA ${level ? `|= (1U << ${gpio[2]})` : `&= ~(1U << ${gpio[2]})`};`;

/**
 * @param id       the LED
 * @param context  {
 *   circuit       the last evaluateCircuit() result
 *   pinStates     GPIO name -> { level, state, drive } from the GPIO model
 *   live          { ok, reason, next }: whether pinStates are the running simulation's, or why not; `halted` when the CPU is
 *   pressed       pushbuttons held
 *   pinPosition   endpoint -> { x, y }, to point at the nearest GND pin
 * }
 * @returns {{
 *   status: "lit" | "wiring" | "pin" | "waiting",
 *   title: string, detail: string, next: string,
 *   pins: { at: string, label: string, tone: "problem"|"path"|"ok" }[],   // to highlight
 *   wires: number[], guide: [string, string] | null,                        // the wire to draw
 * }}
 */
export function checkLed(diagram, catalog, id, { circuit, pinStates, live, pressed, pinPosition }) {
  const anode = endpoint(id, "A");
  const cathode = endpoint(id, "C");
  const inputs = { pressed };
  const fromAnode = reach(anode, diagram, catalog, inputs);
  const fromCathode = reach(cathode, diagram, catalog, inputs);
  const of = (found, kind) => found.filter(({ role }) => role?.kind === kind);
  const isOutput = ({ role }) => pinStates[role.gpio]?.drive === "output";
  const gpioOf = (found) => of(found, "gpio").find(isOutput) ?? of(found, "gpio")[0] ?? null;
  const led = circuit.leds[id];
  const problem = (title, detail, next, { pins, wires = [], guide = null }) => ({ status: "wiring", title, detail, next, pins, wires, guide });

  // The pin to suggest for the anode: one the running firmware drives, else the red LED's.
  const headerPins = diagram.parts.flatMap((part) => (catalog[part.type].kind === "board" ? catalog[part.type].pins.map((pin) => catalog[part.type].role(pin.name)?.gpio) : []));
  const driven = live.ok ? headerPins.find((gpio) => gpio && pinStates[gpio]?.drive === "output") : undefined;
  const suggested = driven ?? "PF1";

  // Where each side should get its level from.
  const high = gpioOf(fromAnode) ?? of(fromAnode, "power")[0] ?? null;
  const low = of(fromCathode, "ground")[0] ?? gpioOf(fromCathode);

  if (!high && of(fromAnode, "ground").length && !low) {
    const supply = of(fromCathode, "power")[0];
    if (supply) {
      return backwards(`its cathode (−) is on 3.3 V and its anode (+) on GND`, supply);
    }
  }
  if (!high && of(fromAnode, "ground").length && low?.role.kind === "gpio") {
    return backwards(`its anode (+) is on GND and its cathode (−) on ${low.role.gpio}`, low);
  }
  function backwards(how, other) {
    return problem(`${id} is the wrong way round`, `An LED only lights from anode (+) to cathode (−): ${how}.`, `Swap the two wires at ${id}.`, {
      pins: [{ at: anode, label: "Anode (+)", tone: "problem" }, { at: cathode, label: "Cathode (−)", tone: "problem" }],
      wires: [...new Set([...of(fromAnode, "ground")[0].wires, ...other.wires])],
    });
  }

  for (const side of [
    { start: cathode, found: fromCathode, source: low, name: "cathode (−)", label: "Cathode (−)", wrong: of(fromCathode, "power")[0], matches: (role) => role?.kind === "ground" },
    { start: anode, found: fromAnode, source: high, name: "anode (+)", label: "Anode (+)", wrong: of(fromAnode, "ground")[0], matches: (role) => role?.gpio === suggested },
  ]) {
    if (side.source) {
      continue;
    }
    const ground = side.start === cathode;
    // Wired through a pushbutton that is not pressed.
    const closed = reach(side.start, diagram, catalog, { pressed: { has: () => true } }).find(({ role }) => role?.kind === "gpio" || role?.kind === (ground ? "ground" : "power"));
    if (closed) {
      const button = buttonOnTheWay(side, closed);
      if (button) {
        return problem(`${button} is open`, `The ${side.name} of ${id} is wired through ${button}, which connects only while it is pressed.`, `Run the program, then press and hold ${button} on the circuit.`, {
          pins: [{ at: side.start, label: side.label, tone: "path" }, ...["1", "2"].map((pin) => ({ at: endpoint(button, pin), label: "", tone: "problem" }))],
          wires: closed.wires,
        });
      }
    }
    if (side.wrong) {
      const at = side.wrong.at;
      return problem(`The ${side.name} is on ${ground ? "3.3 V" : "GND"}`, `${id} lights when its cathode (−) is LOW and its anode (+) is HIGH.`,
        ground ? `Move the marked wire from ${boardPin(at)} to a GND pin.` : `Move the marked wire from ${boardPin(at)} (GND) to a GPIO pin, such as ${suggested}.`, {
          pins: [{ at: side.start, label: side.label, tone: "problem" }, { at, label: ground ? "3.3 V" : "GND", tone: "problem" }],
          wires: side.wrong.wires,
        });
    }
    const from = looseEnd(side.found, side.start, diagram, catalog);
    const to = nearestBoardPin(side.matches, from, diagram, catalog, pinPosition);
    const wired = connectionsOf(diagram, id).some(([a, b]) => a === side.start || b === side.start);
    const fromName = from === side.start ? `the ${side.name} of ${id}` : `the free end of ${splitEndpoint(from).partId}`;
    const target = ground ? `GND (${to && boardPin(to)})` : driven ? `${driven}, which your code drives (${to && boardPin(to)})` : `the GPIO pin your code drives, such as ${suggested} (${to && boardPin(to)})`;
    const path = [...new Set(side.found.flatMap(({ wires }) => wires))];
    return problem(
      wired ? `The ${side.name} does not reach ${ground ? "GND" : "a GPIO pin"}` : `The ${side.name} is not connected`,
      ground ? `Current leaves ${id} at its cathode, so the cathode needs a path to GND.` : `${id} lights when a GPIO pin drives its anode HIGH. Put a resistor of 220 Ω or 330 Ω on the way.`,
      `Drag a wire from ${fromName} to ${target}.`,
      {
        pins: [
          { at: from, label: from === side.start ? side.label : "Free end", tone: "problem" },
          ...(to ? [{ at: to, label: ground ? "GND" : suggested, tone: "problem" }] : []),
        ],
        wires: path,
        guide: to ? [from, to] : null,
      },
    );
  }

  function buttonOnTheWay(side, closed) {
    const before = new Set(side.found.map(({ at }) => at));
    return diagram.parts.find((part) => catalog[part.type].kind === "pushbutton" && !pressed.has(part.id)
      && ["1", "2"].some((pin) => before.has(endpoint(part.id, pin)))
      && reach(side.start, diagram, catalog, { pressed: new Set([...pressed, part.id]) }).some(({ at }) => at === closed.at))?.id ?? null;
  }

  // Both sides are wired: what the pins do decides.
  const name = ({ at, role }) => role.gpio ?? (role.kind === "ground" ? "GND" : `${role.net ?? "3.3 V"} (${boardPin(at)})`);
  const path = (tone) => ({
    pins: [
      { at: high.at, label: name(high), tone },
      { at: anode, label: "+", tone },
      { at: cathode, label: "−", tone },
      { at: low.at, label: name(low), tone },
    ],
    wires: [...new Set([...high.wires, ...low.wires])],
    guide: null,
  });
  const mark = (marks, at) => ({ ...marks, pins: marks.pins.map((pin) => (pin.at === at ? { ...pin, tone: "problem" } : pin)) });
  const gpios = [high, low].filter(({ role }) => role.kind === "gpio");

  if (!live.ok) {
    return { status: "waiting", title: "The wiring is correct", detail: `No live reading${gpios.length ? ` of ${gpios.map(name).join(" and ")}` : ""}: ${live.reason}.`, next: live.next, ...path("path") };
  }
  const halted = live.halted ? " The CPU is halted, so it stays like this until you resume." : "";
  if (led?.on) {
    return {
      status: "lit",
      title: `${id} is lit`,
      detail: `${name(high)} is HIGH and the cathode is on ${name(low)}${low.role.kind === "gpio" ? ", which is LOW" : ""}.${halted}`,
      next: led.warning ? `Add a 220 Ω resistor in series. ${led.warning}` : "Nothing to fix.",
      ...path("ok"),
    };
  }
  for (const [source, wanted] of [[high, 1], [low, 0]]) {
    const { gpio } = source.role;
    if (!gpio) {
      continue;
    }
    const state = pinStates[gpio];
    const marks = mark(path("path"), source.at);
    if (!state) {
      return { status: "waiting", title: "The wiring is correct", detail: `No live reading of ${gpio}: the simulator has not reported this pin yet.`, next: "Wait a moment; this check updates by itself.", ...marks };
    }
    const { label, detail } = describePin({ pins: pinStates }, gpio);
    if (state.drive === "conflict") {
      return {
        status: "pin",
        title: `${gpio} is driven from two sides`,
        detail: `Your code drives ${gpio}, and the circuit drives it to the other level.${halted}`,
        next: `Remove the wire that ties ${gpio} to a supply, a button, or another output.`,
        ...marks,
      };
    }
    if (state.drive !== "output") {
      return {
        status: "pin",
        title: `The wiring is correct, but ${gpio} is not an output`,
        detail: `Live reading: ${gpio} is ${label} (${detail}). ${id} needs ${gpio} to be a digital output.${halted}`,
        next: `In your code, enable the clock of port ${gpio[1]}, then set bit ${gpio[2]} in GPIO${gpio[1]}->DIR and GPIO${gpio[1]}->DEN.`,
        ...marks,
      };
    }
    if (state.level !== wanted) {
      return {
        status: "pin",
        title: `The wiring is correct, but ${gpio} is ${label}`,
        detail: `Live reading: ${gpio} is ${label} (${detail}). ${id} lights when ${gpio} is ${wanted ? "HIGH" : "LOW"}.${halted}`,
        next: `In your code, set ${gpio} ${wanted ? "HIGH" : "LOW"}, for example: ${writeCode(gpio, wanted)}`,
        ...marks,
      };
    }
  }
  return { status: "wiring", title: `${id} is off`, detail: circuit.errors[0] ?? `The circuit model says: ${led?.reason ?? "not evaluated"}.`, next: "Follow the marked wires: something else is connected to them.", ...path("problem") };
}
