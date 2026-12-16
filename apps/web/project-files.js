/*
 * The code files of a project: one main.c, or several files such as main.c,
 * lcd.c and lcd.h. A project is an array of { name, text } in tab order.
 * Pure module, used by the page and by the orchestrator's compiler, so both
 * accept the same files.
 */

export const MAX_FILES = 16;

/** Files the simulator adds to every project; a student file with one of these names would replace or clash with them. */
const PROVIDED_FILES = new Set(["tm4c123.h", "tm4c123gh6pm.h", "tm4c123_cm4.h", "system_tm4c123.h", "system_tm4c123.c"]);
const FILE_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,39}\.[ch]$/;
/** Device names that Windows does not allow as files, whatever the extension. */
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)\./i;

/** Why a project file may not have this name, or null when it may. */
export function checkFileName(name) {
  if (typeof name !== "string" || !FILE_NAME.test(name) || WINDOWS_DEVICE.test(name)) {
    return "File names need letters, digits, _ or -, then .c or .h (for example lcd.c).";
  }
  if (PROVIDED_FILES.has(name.toLowerCase())) {
    return `${name} is provided by the simulator; leave it out of the project.`;
  }
  return null;
}

/** Why these files cannot be kept together as one project, or null when they can. */
export function checkFiles(files) {
  if (!Array.isArray(files) || !files.length) {
    return "A project needs at least one file.";
  }
  if (files.length > MAX_FILES) {
    return `The project has ${files.length} files; the limit is ${MAX_FILES}.`;
  }
  const names = new Set();
  for (const file of files) {
    const problem = checkFileName(file?.name);
    if (problem) {
      return problem;
    }
    if (typeof file.text !== "string") {
      return `${file.name} has no text.`;
    }
    // Case-insensitive: the files may be written to a disk that does not tell LCD.c from lcd.c.
    if (names.has(file.name.toLowerCase())) {
      return `There are two files named ${file.name}.`;
    }
    names.add(file.name.toLowerCase());
  }
  return null;
}

/** Why this project cannot be compiled, or null when it can be tried. */
export function checkProject(files) {
  return checkFiles(files) ?? (files.some((file) => file.name.endsWith(".c")) ? null : "The project has no .c file to compile.");
}

/** One string per distinct project content, to tell whether the code changed. */
export function projectKey(files) {
  return JSON.stringify(files.map(({ name, text }) => [name, text]));
}

/** "main.c", "main.c and lcd.h", or "main.c, lcd.c and lcd.h". */
export function fileNames(files) {
  const names = files.map((file) => file.name);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
