/*
 * The example picker's order: one group per ENCS4110 lab ("experiment" in
 * example.json), the lab's own examples first in the lab's order
 * ("labExample"), then the simulator's extra examples by name.
 */

/** Each lab's topic, as the course names its experiment page. */
export const LAB_TOPICS = Object.freeze({
  5: "GPIO output",
  6: "GPIO inputs and interrupts",
  7: "Timers",
  8: "Character LCD",
  9: "ADC",
});

/** The picker's groups, in lab order: [{ label, examples }]. */
export function groupByLab(examples) {
  const labs = [...new Set(examples.map((example) => example.experiment ?? null))].sort((a, b) => (a ?? Infinity) - (b ?? Infinity));
  return labs.map((lab) => ({
    label: lab === null ? "Other examples" : LAB_TOPICS[lab] ? `Lab ${lab} · ${LAB_TOPICS[lab]}` : `Lab ${lab}`,
    examples: examples.filter((example) => (example.experiment ?? null) === lab).sort(inLabOrder),
  }));
}

function inLabOrder(a, b) {
  const byLab = (a.labExample ?? Infinity) - (b.labExample ?? Infinity);
  return Number.isNaN(byLab) || byLab === 0 ? a.title.localeCompare(b.title) : byLab;
}

/** The example a workspace starts from: the restored draft's, else the one marked "default", else the first. */
export function startingExample(examples, draftExampleId) {
  return examples.find((example) => example.id === draftExampleId) ?? examples.find((example) => example.default) ?? examples[0];
}
