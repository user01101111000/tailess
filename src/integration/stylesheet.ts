/// <reference types="node" />
import { readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { packageFolder } from "../extract/packages.js";
import { readText } from "../extract/read.js";

/** The folder of the package `file` is in: the nearest above it with a `package.json`. */
export async function packageOf(file: string): Promise<string | undefined> {
  for (let dir = dirname(resolve(file)); ; dir = dirname(dir)) {
    if ((await stat(join(dir, "package.json")).catch(() => undefined))?.isFile()) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

/** An `exports` entry: a path, a map of conditions, or a list of fallbacks. */
type ExportTarget = string | null | ExportTarget[] | { [condition: string]: ExportTarget };

/**
 * The file an `exports` entry names for a stylesheet: the `style` condition, which is
 * what Tailwind's own resolver asks for, else `default` — whichever comes first, since
 * conditions match in the order the package wrote them.
 */
function styleTarget(target: ExportTarget | undefined): string | undefined {
  if (typeof target === "string") return target;
  if (Array.isArray(target)) {
    for (const option of target) {
      const found = styleTarget(option);
      if (found) return found;
    }
    return undefined;
  }
  if (!target) return undefined;
  for (const [condition, value] of Object.entries(target)) {
    if (condition === "style" || condition === "default") {
      const found = styleTarget(value);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * The file an `@import` in a stylesheet in `base` names, found the way Tailwind's Node host
 * does. It throws when there is no such package.
 *
 * A bare package root resolves to JavaScript, not CSS — `require.resolve("tailwindcss")`
 * hands back `dist/lib.js` — so the package's `style` condition is what to follow, on the
 * root or on a subpath (`@import "@acme/ui/theme"`). A subpath that names the file
 * (`tailwindcss/theme.css`) resolves directly.
 */
export async function stylesheetPath(id: string, base: string): Promise<string> {
  if (id.startsWith(".") || isAbsolute(id)) return resolve(base, id);
  try {
    const resolved = createRequire(join(base, "_")).resolve(id);
    if (resolved.endsWith(".css")) return resolved;
  } catch {
    // A style-only export has no `require` condition; the manifest is read below.
  }
  const segments = id.split("/");
  const nameLength = id.startsWith("@") ? 2 : 1;
  const name = segments.slice(0, nameLength).join("/");
  const subpath = segments.slice(nameLength).join("/");
  const dir = packageFolder(name, base);
  if (dir === undefined) throw new Error(`could not resolve "${id}" from ${base}`);
  const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as {
    exports?: ExportTarget;
    style?: string;
  };
  const key = subpath ? `./${subpath}` : ".";
  const { exports } = pkg;
  // `exports` is either a map of subpaths or, for a single-entry package, the
  // conditions for "." directly.
  const isSubpathMap =
    exports !== null &&
    typeof exports === "object" &&
    !Array.isArray(exports) &&
    Object.keys(exports).some((k) => k.startsWith("."));
  const entry = isSubpathMap
    ? (exports as Record<string, ExportTarget>)[key]
    : key === "."
      ? exports
      : undefined;
  const target = styleTarget(entry);
  return target ? resolve(dir, target) : resolve(dir, subpath || (pkg.style ?? "index.css"));
}

/** `https://…`, `data:…`, `//cdn…`: nothing on disk to follow. One letter is a drive. */
export const remote = /^(?:[a-z][a-z\d+.-]+:|\/\/)/i;

/** A stylesheet on disk. */
interface OnDisk {
  file: string;
  css: string;
}

/** Read the stylesheet at `path`, which an `@import` may write without its `.css`. */
async function readStylesheet(path: string): Promise<OnDisk | undefined> {
  for (const file of [path, `${path}.css`]) {
    const css = await readText(file);
    if (css !== undefined) return { file, css };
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
 * found there, and none of the classes tailess builds had any CSS. To Vite, `theme.css` with no
 * dot is the file beside, as it is to CSS.
 */
export async function readImport(
  specifier: string,
  importer: string,
  resolveImport?: ImportResolver,
): Promise<OnDisk | undefined> {
  const base = dirname(importer);
  const beside = () => resolve(base, specifier);
  const places = specifier.startsWith(".")
    ? [beside]
    : [() => resolveImport?.(specifier, importer), () => stylesheetPath(specifier, base), beside];
  for (const place of places) {
    let file: string | undefined;
    try {
      file = await place();
    } catch {
      // It found nothing, then: a stylesheet must not fail over an import it cannot resolve.
    }
    if (!file || !isAbsolute(file) || /\.[cm]?[jt]sx?$/.test(file)) continue;
    const found = await readStylesheet(file);
    if (found) return found;
  }
  return undefined;
}
