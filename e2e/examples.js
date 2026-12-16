/* The examples the page must offer: one per folder of examples/ that has an example.json. */
import { existsSync, readdirSync } from "node:fs";

const folder = new URL("../examples/", import.meta.url);

export const EXAMPLE_COUNT = readdirSync(folder).filter((id) => existsSync(new URL(`${id}/example.json`, folder))).length;
