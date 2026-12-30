/// <reference types="node" />
import { existsSync, readFileSync } from "node:fs";
import module from "node:module";
import { dirname, join, resolve } from "node:path";

/** What this needs of the API that Yarn's Plug'n'Play has for a project. */
interface PlugnPlay {
  resolveToUnqualified(
    request: string,
    issuer: string,
    options: { considerBuiltins: boolean },
  ): string | null;
  resolveVirtual?(path: string): string | null;
}

/** The API of the project that `path` is in. Plug'n'Play adds it to `node:module` as it loads. */
const pnpFor = (path: string): PlugnPlay | null | undefined =>
  (module as { findPnpApi?: (path: string) => PlugnPlay | null }).findPnpApi?.(path);

const hasManifest = (folder: string): boolean => existsSync(join(folder, "package.json"));

/**
 * The folder of the package `name`, as a file in the folder `from` finds it. In `node_modules`
 * it is the nearest that `isOne` takes for a package.
 *
 * Found on disk rather than through Node's resolver: `require.resolve("<pkg>/package.json")`
 * goes through the package's `exports`, and a package of styles alone — tw-animate-css, which
 * shadcn/ui's stylesheet imports — has no reason to list its manifest there.
 */
export function packageFolder(
  name: string,
  from: string,
  isOne: (folder: string) => boolean = hasManifest,
): string | undefined {
  if (name === "") return undefined;
  const issuer = join(from, "_");
  try {
    const found = pnpFor(issuer)?.resolveToUnqualified(name, issuer, { considerBuiltins: false });
    // A folder ends with a slash. In what `pnpIgnorePatterns` leaves out, Node's own resolver is
    // asked, and that finds a file.
    if (found && /[\\/]$/.test(found)) return resolve(found);
  } catch {
    // It has no such package for this folder.
  }
  for (let dir = from; ; dir = dirname(dir)) {
    const folder = join(dir, "node_modules", name);
    if (isOne(folder)) return folder;
    if (dirname(dir) === dir) return undefined;
  }
}

/** The package that `specifier` is of, if it is of one: `@acme/ui` of `@acme/ui/theme.css`. */
export const packageNameIn = (specifier: string): string =>
  /^(?:@[^/]+\/)?[^/]+/.exec(specifier)?.[0] ?? "";

/**
 * An alias for a folder of the project, as in `@/ui/Table`: no package can be called so. Nuxt
 * has `~~/` and `@@/` too, and Parcel and Vite a bare `/`.
 */
export const folderAlias = /^[@~#$]{0,2}\//;

/** What is left of a path without its alias: `ui/Table` of `@/ui/Table` and of `@ui/Table`. */
export const withoutAlias = (path: string): string => path.replace(/^[@~#$]{0,2}\/?/, "");

/** The version of that package, when there is one and its manifest says. */
export function packageVersion(name: string, from: string): string | undefined {
  const folder = packageFolder(name, from);
  if (folder === undefined) return undefined;
  try {
    const text = readFileSync(join(folder, "package.json"), "utf8");
    const { version } = JSON.parse(text) as { version?: unknown };
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Where on the disk `path` is. For a package with peer dependencies, Plug'n'Play makes a path
 * up in `.yarn/__virtual__`. Only what goes through Node's `fs` finds a file there, and a scan
 * of the project comes to the same file by its own path.
 */
export const onDisk = (path: string): string => pnpFor(path)?.resolveVirtual?.(path) ?? path;

/**
 * `text` with the commands in it that this project runs. npx looks for `tailess` in
 * `node_modules`, and without one it fetches a copy that finds none of the project's packages.
 */
export const asRunHere = (text: string): string =>
  process.versions.pnp ? text.replaceAll("npx tailess", "yarn tailess") : text;
