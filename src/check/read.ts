/// <reference types="node" />
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/** Reading a project's own files, for the modules that judge them. */

/** The text of `file`, or `undefined` when there is none to read. */
export async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return undefined;
  }
}

/** `package.json` in `dir`, parsed, or an empty object. */
export async function readPackage(dir: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
    return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The folder of the repository `dir` is in, or `undefined` outside one. */
export async function repositoryOf(dir: string): Promise<string | undefined> {
  for (let at = resolve(dir); ; at = dirname(at)) {
    // A folder, or the file a worktree and a submodule have.
    if (await stat(join(at, ".git")).catch(() => undefined)) return at;
    if (dirname(at) === at) return undefined;
  }
}

/**
 * The folder all of the project `dir` is in: its repository's. A container is often given
 * none, and the highest `package.json` above `dir` marks it there. One in the home folder
 * doesn't, since nothing else in that folder is the project's.
 */
export async function projectOf(dir: string): Promise<string> {
  const repository = await repositoryOf(dir);
  if (repository !== undefined) return repository;
  const home = resolve(homedir());
  let top = resolve(dir);
  for (let at = top; at !== home && dirname(at) !== at; at = dirname(at)) {
    if (await stat(join(at, "package.json")).catch(() => undefined)) top = at;
  }
  return top;
}

/** The folder of the package `file` is in: the nearest above it with a `package.json`. */
export async function packageOf(file: string): Promise<string | undefined> {
  for (let dir = dirname(resolve(file)); ; dir = dirname(dir)) {
    if ((await stat(join(dir, "package.json")).catch(() => undefined))?.isFile()) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}
