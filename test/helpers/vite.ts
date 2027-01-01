/**
 * The Vite the tests build with: this repository's, or the one whose folder `TAILESS_VITE`
 * names. The README promises four majors and the lockfile has one, so CI's `example` job runs
 * each file that imports this again on the others.
 */
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Resolved as this loads: a test may tell the plugins that they run in another folder.
const other = process.env.TAILESS_VITE && resolve(process.env.TAILESS_VITE);

export function loadVite(): Promise<typeof import("vite")> {
  // The ES module by its path. Asked for by name, 5 and 6 can answer with a CommonJS build
  // that prints a deprecation notice.
  return import(other ? pathToFileURL(join(other, "dist/node/index.js")).href : "vite");
}
