/// <reference types="node" />
import type { Dirent } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * How many files are open at one time, however many are asked for.
 *
 * There is a limit to what a process can have open: 8,189 on Windows. A scan that opened all
 * of the project's files at once took each one past it for an empty file. So in a project of
 * 12,000, the classes of 3,812 had no CSS, and nothing said so.
 */
const atOnce = 64;
let open = 0;
const waiting: Array<() => void> = [];

/** The text of `file`, or `undefined` when there is none to read. */
export async function readText(file: string): Promise<string | undefined> {
  if (open < atOnce) open += 1;
  else await new Promise<void>((go) => waiting.push(go));
  try {
    return await whatIsThere(() => readFile(file, "utf8"));
  } finally {
    // Whoever waits takes this place.
    const next = waiting.pop();
    if (next) next();
    else open -= 1;
  }
}

/** `package.json` in `dir`, parsed, or an empty object. */
export async function readPackage(dir: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse((await readText(join(dir, "package.json"))) ?? "");
    return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** What is in `folder`, or `undefined` when that cannot be listed: it can be a file. */
export const readFolder = (folder: string): Promise<Dirent[] | undefined> =>
  whatIsThere(() => readdir(folder, { withFileTypes: true }));

/** The errors for too many open files. The rest of the process can have opened them. */
const noRoom = new Set(["EMFILE", "ENFILE"]);

async function whatIsThere<T>(read: () => Promise<T>): Promise<T | undefined> {
  for (let tries = 1; ; tries += 1) {
    try {
      return await read();
    } catch (error) {
      if (!noRoom.has((error as NodeJS.ErrnoException).code ?? "")) return undefined;
      // It passes, as a rule. Where it doesn't, a build has to fail: something is there, and
      // whoever took it for nothing would leave its classes without CSS.
      if (tries === 100) throw error;
      await new Promise((again) => setTimeout(again, 50));
    }
  }
}
