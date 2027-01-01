/// <reference types="node" />
import { realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { packageFolder, packageNameIn } from "../extract/packages.js";
import { readPackage, readText } from "../extract/read.js";

/** The folder of the package `file` is in: the nearest above it with a `package.json`. */
export async function packageOf(file: string): Promise<string | undefined> {
  for (let dir = dirname(resolve(file)); ; dir = dirname(dir)) {
    if ((await stat(join(dir, "package.json")).catch(() => undefined))?.isFile()) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

/** An `exports` entry: a path, a map of conditions, or a list of fallbacks. */
export type ExportTarget = string | null | ExportTarget[] | { [condition: string]: ExportTarget };

/**
 * The files an `exports` entry names under the conditions that `takes` says are met: the first
 * of those that has any, since conditions match in the order the package wrote them.
 */
function filesUnder(
  target: ExportTarget | undefined,
  takes: (condition: string) => boolean,
): string[] {
  if (typeof target === "string") return [target];
  if (Array.isArray(target)) return target.flatMap((one) => filesUnder(one, takes));
  for (const [condition, value] of Object.entries(target ?? {})) {
    const found = takes(condition) ? filesUnder(value, takes) : [];
    if (found.length > 0) return found;
  }
  return [];
}

/** The conditions of a stylesheet: Tailwind's own resolver asks for `style`. */
const forStyles = (condition: string): boolean => condition === "style" || condition === "default";

/**
 * The files that the `exports` of a `package.json` have under `key`, or its `imports`: `.`,
 * `#theme.css`, or `./theme`, which a `./*` stands for as well.
 */
export function targetsOf(key: string, exports: ExportTarget, takes = forStyles): string[] {
  // `exports` is either a map of subpaths or, for a single-entry package, the conditions for
  // "." directly.
  const map =
    exports !== null && typeof exports === "object" && !Array.isArray(exports) ? exports : {};
  const names = Object.keys(map);
  if (!names.some((name) => /^[.#]/.test(name))) {
    return key === "." ? filesUnder(exports, takes) : [];
  }
  if (key in map) return filesUnder(map[key], takes);
  // The most specific pattern is the one with the most in front of its star, and then the longest.
  names.sort((a, b) => b.indexOf("*") - a.indexOf("*") || b.length - a.length);
  for (const name of names) {
    const [before = "", after] = name.split("*");
    if (after === undefined || key.length < name.length) continue;
    if (!key.startsWith(before) || !key.endsWith(after)) continue;
    const star = key.slice(before.length, key.length - after.length);
    return filesUnder(map[name], takes).map((target) => target.replaceAll("*", () => star));
  }
  return [];
}

/** `https://…`, `data:…`, `//cdn…`: nothing on disk to follow. One letter is a drive. */
export const remote = /^(?:[a-z][a-z\d+.-]+:|\/\/)/i;

/** A stylesheet on disk. */
export interface OnDisk {
  file: string;
  css: string;
}

/** A package's JavaScript, which can have the same name as its stylesheet. */
const isCode = (file: string): boolean => /\.[cm]?[jt]sx?$/.test(file);

/**
 * Read the stylesheet at `path`, which an `@import` may name without its `.css`, or by its
 * folder: that has it in the `style` of its `package.json`, or in `index.css`.
 *
 * `@import "./styles"` was not followed into `styles/index.css`, where Tailwind goes. With the
 * `@import "tailwindcss"` in there, the build stayed green and no class tailess builds had CSS.
 */
export async function readStylesheet(path: string, isFolder = false): Promise<OnDisk | undefined> {
  const read = async (...files: string[]): Promise<OnDisk | undefined> => {
    for (const file of files.flatMap((name) => [name, `${name}.css`])) {
      const css = isCode(file) ? undefined : await readText(file);
      if (css !== undefined) return { file, css };
    }
    return undefined;
  };
  const found = isFolder ? undefined : await read(path);
  if (found !== undefined) return found;
  const { style } = await readPackage(path);
  const named = typeof style === "string" ? [join(path, style), join(path, style, "index")] : [];
  return read(...named, join(path, "index"));
}

/**
 * What `specifier` names in a package, for a file in the folder `base`. One with `exports` can
 * go by its own name in there.
 */
async function readFromPackage(specifier: string, base: string): Promise<OnDisk | undefined> {
  const name = packageNameIn(specifier);
  const home = await packageOf(join(base, "_"));
  const own = home === undefined ? {} : await readPackage(home);
  const folder = own.name === name && own.exports ? home : packageFolder(name, base);
  if (folder === undefined) return undefined;
  const path = `.${specifier.slice(name.length)}`;
  const { exports } = (await readPackage(folder)) as { exports?: ExportTarget };
  if (!exports) return readStylesheet(join(folder, path), path === "." || path.endsWith("/"));
  for (const target of targetsOf(path, exports)) {
    const found = await readStylesheet(join(folder, target));
    if (found) return found;
  }
  return undefined;
}

/** What `#theme.css` stands for in the `imports` of the package that the folder `base` is in. */
async function readFromImports(specifier: string, base: string): Promise<OnDisk | undefined> {
  const folder = specifier.startsWith("#") ? await packageOf(join(base, "_")) : undefined;
  if (folder === undefined) return undefined;
  const { imports = {} } = (await readPackage(folder)) as { imports?: ExportTarget };
  for (const target of targetsOf(specifier, imports)) {
    const path = join(folder, target);
    const found = await (target.startsWith(".")
      ? readStylesheet(path)
      : readFromPackage(target, folder));
    if (found) return found;
  }
  return undefined;
}

/**
 * A bundler's own way to the file that an `@import` in `importer` names, such as a Vite alias
 * for `@/styles/tailwind.css`. `undefined` when it knows none.
 */
export type ImportResolver = (
  specifier: string,
  importer: string,
) => string | undefined | Promise<string | undefined>;

/**
 * Find and read what the `@import` of `specifier` in the stylesheet `importer` names.
 *
 * The bundler is asked first, since nobody else knows an alias. Its answer for a package can be
 * the JavaScript that the package has under the same name, and so can Node's, while Tailwind
 * takes its stylesheet: `@import "@acme/ui"` was followed into `index.js`, no Tailwind was
 * found there, and none of the classes tailess builds had any CSS. To Vite, a package can have
 * its stylesheet in `main` too, as Node finds it, and `theme.css` with no dot is the file
 * beside, as it is to CSS.
 */
export async function readImport(
  specifier: string,
  importer: string,
  resolveImport?: ImportResolver,
): Promise<OnDisk | undefined> {
  const base = dirname(importer);
  const named = async (file: string | undefined) =>
    file && isAbsolute(file) ? readStylesheet(file) : undefined;
  const beside = () => readStylesheet(resolve(base, specifier), /[\\/]$/.test(specifier));
  const places = [
    async () => named(await resolveImport?.(specifier, importer)),
    () => readFromImports(specifier, base),
    () => readFromPackage(specifier, base),
    () => named(createRequire(join(base, "_")).resolve(specifier)),
    beside,
  ];
  for (const place of specifier.startsWith(".") ? [beside] : places) {
    try {
      const found = await place();
      if (found) return { ...found, file: await behindLinks(found.file, base) };
    } catch {
      // It found nothing, then: a stylesheet must not fail over an import it cannot resolve.
    }
  }
  return undefined;
}

/**
 * `file`, by its real path where a link is on the way to it from the folder `base`, as Tailwind
 * has it. What a stylesheet imports and has read is looked for from there: pnpm keeps what a
 * package depends on beside its real folder, and nothing of it beside the link.
 */
async function behindLinks(file: string, base: string): Promise<string> {
  // A bundler can have a stylesheet that is in no folder on the disk.
  const placeOf = (path: string): Promise<string> => realpath(path).catch(() => path);
  const real = await placeOf(file);
  return relative(base, file) === relative(await placeOf(base), real) ? file : real;
}
