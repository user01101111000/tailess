/// <reference types="node" />
import { readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, resolve } from "node:path";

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
 * The directory of an installed package, found on disk rather than through Node's
 * resolver.
 *
 * `require.resolve("<pkg>/package.json")` goes through the package's `exports` map, and
 * a style-only package — tw-animate-css, which shadcn/ui's stylesheet imports, or a
 * scoped design-token package — has no reason to export its manifest. Tailwind's own
 * resolver does not need it to, so nothing here can either.
 */
async function packageDir(name: string, base: string): Promise<string | undefined> {
  for (let dir = base; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (await stat(join(candidate, "package.json")).catch(() => undefined)) return candidate;
    if (dirname(dir) === dir) return undefined;
  }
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
  const dir = await packageDir(name, base);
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
