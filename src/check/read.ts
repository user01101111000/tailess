/// <reference types="node" />
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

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

/** A relative module a config imports, re-exports or requires. */
const localModule =
  /^[ \t]*(?:import|export)\b[^;"'`]*?\bfrom\s*["'](\.\.?\/[^"'\n]*)["']|^[ \t]*import\s*["'](\.\.?\/[^"'\n]*)["']|\brequire\s*\(\s*["'](\.\.?\/[^"'\n]*)["']/gm;

/**
 * A module that is not code. Listed rather than inferred: `./vite.shared` and
 * `./vite.base` are code with a dot in the name, and reading `.shared` as an extension
 * skipped exactly the preset this follows imports to find.
 */
export const nonCode =
  /\.(?:json5?|css|s[ac]ss|less|styl|svg|png|jpe?g|gif|webp|avif|ico|wasm|txt|md|html|ya?ml|toml|node)$/i;

/** The file a relative specifier names, trying what a config's loader would. */
export async function resolveLocal(from: string, specifier: string): Promise<string | undefined> {
  const base = join(dirname(from), specifier);
  // TypeScript's ESM spelling names `./shared.js` for `./shared.ts`.
  const stem = base.replace(/\.[cm]?js$/, "");
  const extensions = [".ts", ".mts", ".cts", ".js", ".mjs", ".cjs", ".tsx", ".jsx"];
  const candidates = [
    base,
    ...extensions.map((ext) => stem + ext),
    ...extensions.map((ext) => join(base, `index${ext}`)),
  ];
  for (const candidate of candidates) {
    if ((await stat(candidate).catch(() => undefined))?.isFile()) return candidate;
  }
  return undefined;
}

/** The relative modules `code` imports, but for those that are no code: `./package.json`. */
export const localModules = (code: string): string[] =>
  [...code.matchAll(localModule)]
    .map((match) => match[1] ?? match[2] ?? match[3] ?? "")
    .filter((specifier) => !nonCode.test(specifier));

/** True when `path` is `root` or inside it. */
export function inside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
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
