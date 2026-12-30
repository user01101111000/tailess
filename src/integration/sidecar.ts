/// <reference types="node" />
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { normalizeExtensions } from "../extract/collect.js";
import { markerProperty } from "../internal/marker.js";
import { shared } from "../internal/shared.js";
import { afterImports, afterStatements, buildPrelude, type PreludeOptions } from "./inject.js";
import { namesFiles, type Stylesheet } from "./reach.js";

/**
 * The candidate list lives in a small generated stylesheet that your entry
 * `@import`s, rather than inline in the entry itself.
 *
 * That indirection is the whole reason new classes work without restarting a dev
 * server. Tailwind reads `@source inline(...)` only when it *creates* its compiler,
 * and it only recreates that compiler when one of its own build dependencies — the
 * stylesheet and the files it imports — has a newer mtime. Your source files are not
 * build dependencies, so a list inlined into the entry freezes at whatever the first
 * build saw. An `@import`ed file *is* a dependency, so rewriting it is a guaranteed
 * trigger, and the rebuild uses the exact current list (a class you delete loses its
 * CSS too, rather than lingering).
 */
export interface Sidecar {
  /** Absolute path of the generated stylesheet. */
  readonly path: string;
  /** Whether `file` is that stylesheet, by its real path too once it has been written. */
  isAt(file: string): boolean;
  /**
   * Write the candidate list if it changed. Returns whether anything was written,
   * which is what callers use to decide if a dev-server update is worth pushing.
   */
  refresh(
    classes: readonly string[],
    options?: PreludeOptions,
  ): Promise<{ css: string; changed: boolean }>;
}

/**
 * The specifier a CSS `@import` in `from` finds `to` by, or `null` when none does.
 *
 * A relative one, which must begin with `./` or `../`: anything else is read as a bare
 * package specifier, so a cache directory like `.cache/…` would be looked up in
 * `node_modules` and fail to resolve.
 *
 * No relative path leads to another Windows drive, so a file there goes by its full one,
 * `D:/cache/tailess.css`. The list was inlined for that once, and `@tailwindcss/vite` reads
 * an inlined one once: every class added while a dev server ran had no CSS, and nothing said
 * so. A full path on a network share begins with `//`, which Tailwind does not resolve.
 */
export function importSpecifier(from: string, to: string): string | null {
  const rel = relative(dirname(from), to);
  if (rel === "") return null;
  const posix = rel.split(sep).join("/");
  if (isAbsolute(rel)) return posix.startsWith("//") ? null : posix;
  return posix.startsWith("./") || posix.startsWith("../") ? posix : `./${posix}`;
}

/**
 * Windows refuses a rename onto a file another handle has open, and reports it as
 * `EPERM`/`EACCES`/`EBUSY` rather than as the transient condition it usually is:
 * Tailwind reading the sidecar, a virus scanner, or the file indexer, all of which
 * let go before long. Retrying for a moment turns a spurious build failure
 * — or, in our callers, an unnecessary fall back to inlining — into a normal write.
 *
 * With two programs that did little but read the file, it was refused for about 20 ms at a
 * time, and for up to 263. A folder that cannot be written has no part in this: it refuses the
 * file that is to be renamed.
 */
async function renameWithRetry(from: string, to: string): Promise<void> {
  const delays = [1, 5, 15, 40, 80, 160, 320];
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const retryable = code === "EPERM" || code === "EACCES" || code === "EBUSY";
      const delay = delays[attempt];
      if (!retryable || delay === undefined) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

/**
 * Every sidecar path a tailess integration in this process writes, as {@link pathKey}s.
 *
 * Process-level, so a `vite.config` loading the ES module build and a `postcss.config`
 * requiring the CommonJS one still see each other's files.
 */
const sidecars = shared("tailess.sidecars.1", () => new Set<string>());

/** What each is called, in a directory of its own or not. */
const fileName = "tailess.css";

/** `path` as one spelling: absolute, and in one case where the file system ignores case. */
function pathKey(path: string): string {
  const absolute = resolve(path);
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

/**
 * True when `css` — a stylesheet's own text, as its host handed it to PostCSS — already
 * carries a tailess candidate list: an `@import` of a sidecar a tailess integration in
 * this process writes, among the stylesheet's leading imports, or the list inlined where
 * that import would be.
 *
 * This is how `tailess/postcss` knows `tailess/vite` got to the stylesheet first. Vite
 * runs PostCSS after every `pre` transform, so a project with both — a `postcss.config`
 * shared with Next.js, under Storybook's `nextjs-vite` — reaches the PostCSS plugin with
 * the Vite plugin's injection already in the text. The PostCSS plugin still adds its own
 * list, which its options may make wider; this only tells it what the Vite plugin has
 * made moot: the order of the PostCSS plugins, and new files in dev.
 *
 * Read from the text, not the tree: Vite's own `postcss-import` has inlined the sidecar
 * by then, and once Tailwind has compiled, its output attributes those rules to the
 * entry. The text is also what this run was handed, so no state from an earlier run, or
 * an earlier config, can answer. Only the leading imports count, since postcss-import
 * deletes any other: see `afterImports`.
 */
export function carriesList(css: string, from: string | undefined): boolean {
  let at = afterStatements(css);
  while (at < css.length && /\s/.test(css[at] as string)) at += 1;
  // tailess's own inline form, which no stylesheet is written with by hand.
  if (css.startsWith(`:root{${markerProperty}:1`, at)) return true;
  if (from === undefined || sidecars.size === 0) return false;
  const base = dirname(from);
  const imports = css.slice(0, afterImports(css));
  for (const match of imports.matchAll(/@import\s+(?:url\(\s*)?(["'])(.+?)\1/gi)) {
    if (sidecars.has(pathKey(resolve(base, match[2] as string)))) return true;
  }
  return false;
}

let serial = 0;

/**
 * Write `text` to `path` by writing beside it and renaming over it. Rename is atomic, so
 * Tailwind reading the file concurrently — a dev server, or `tailwindcss --watch` reading
 * what `tailess emit --watch` keeps up to date — sees either the old list or the new one,
 * never a truncated file mid-write.
 */
export async function writeAtomically(path: string, text: string): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  serial += 1;
  const temporary = join(directory, `.tailess.${process.pid}.${serial}.tmp`);
  try {
    await writeFile(temporary, text, "utf8");
    await renameWithRetry(temporary, path);
  } catch (error) {
    try {
      await rm(temporary, { force: true });
    } catch {
      // Left behind is better than masking the error that matters.
    }
    throw error;
  }
}

/** What one instance scans: all its candidate list depends on. */
export interface Scan {
  /** The roots it scans. A relative one resolves against the working directory. */
  readonly roots: readonly string[];
  readonly extensions?: readonly string[] | undefined;
  readonly ignore?: readonly string[] | undefined;
}

/**
 * The directory of its own a sidecar needs under `cacheDir`, or `undefined` when it
 * needs none.
 *
 * A list depends on nothing but what an instance scans, so only instances that scan the
 * same thing can share a file. The cache directory a root implies when none is set,
 * `<root>/node_modules/<own>`, is written only by instances that scan that root. One
 * that scans it with the default extensions and ignore list keeps the plain path. Any
 * other instance gets a directory keyed on its roots, extensions and ignore list.
 *
 * The list for a `sheet` that names the files its Tailwind reads depends on those too: see
 * `shareOf`. So each like that has a directory of its own, whether or not its list turns out
 * to be shorter: a list that moved to another file would be one that Tailwind isn't told of.
 *
 * Without that, two apps shared a file wherever they shared a cache directory: two Vite
 * roots under one package.json, which Vite gives one `<package>/node_modules/.vite`, or
 * apps given one `cacheDir`. Built in parallel, each could compile the other's list. Its
 * own variant classes had no rule, the marker was there, and nothing was printed.
 */
export function sidecarScope(
  cacheDir: string,
  own: string,
  scan: Scan,
  sheet?: Stylesheet,
): string | undefined {
  const named = sheet !== undefined && namesFiles(sheet) ? [sheet.file, sheet.reach] : [];
  const roots = scan.roots.map((root) => resolve(root));
  const [root, ...more] = roots;
  const plain =
    named.length === 0 &&
    root !== undefined &&
    more.length === 0 &&
    scan.extensions === undefined &&
    scan.ignore === undefined &&
    pathKey(cacheDir) === pathKey(join(root, "node_modules", own));
  if (plain) return undefined;
  const key = JSON.stringify([
    roots,
    scan.extensions === undefined ? null : [...normalizeExtensions(scan.extensions)].sort(),
    scan.ignore === undefined ? null : [...scan.ignore].sort(),
    ...named,
  ]);
  return createHash("sha256").update(key).digest("hex").slice(0, 10);
}

/**
 * Create a sidecar writer rooted at `cacheDir`.
 *
 * `scope` gives the file a directory of its own: see {@link sidecarScope}, which says
 * when one is needed.
 */
export function createSidecar(cacheDir: string, scope?: string): Sidecar {
  const path = join(resolve(cacheDir), "tailess", ...(scope ? [scope] : []), fileName);
  sidecars.add(pathKey(path));
  /** What it is called: as above, and as a resolver has it that follows the links on the way. */
  const names = new Set([pathKey(path)]);

  /**
   * Refreshes are serialized. Both integrations can ask for one from several
   * places at once — a build with many stylesheets transforms them in parallel,
   * and in dev a watcher tick can land mid-transform — and two overlapping writes
   * to one path can interleave into a stylesheet that parses as neither list.
   */
  let queue: Promise<void> = Promise.resolve();

  async function write(css: string): Promise<void> {
    await writeAtomically(path, css);
  }

  async function refreshNow(
    classes: readonly string[],
    options?: PreludeOptions,
  ): Promise<{ css: string; changed: boolean }> {
    const css = buildPrelude(classes, options);

    // The file is the only truth. Memory of having written it is stale when the cache
    // directory was wiped (`vite --force`, a clean script) or another writer replaced it,
    // and it is empty in a fresh instance — which postcss-cli and postcss-loader create
    // for every rebuild. Rewriting identical bytes there bumped the mtime of a file
    // Tailwind reported as a dependency, so the watcher rebuilt, forever.
    const changed = (await readFile(path, "utf8").catch(() => undefined)) !== css;
    if (changed) await write(css);
    names.add(pathKey(await realpath(path).catch(() => path)));
    return { css, changed };
  }

  return {
    path,
    // Asked of every file of a build, so the name goes first: it is the cheap half.
    isAt: (file) => file.endsWith(fileName) && names.has(pathKey(file)),
    refresh(classes, options) {
      const result = queue.then(() => refreshNow(classes, options));
      // The caller owns the error through `result`; the chain itself must stay
      // settled so one failed refresh can't reject every later one.
      queue = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    },
  };
}
