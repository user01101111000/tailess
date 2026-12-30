/// <reference types="node" />
import { type Dirent, existsSync, readFileSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { shared } from "../internal/shared.js";
import { prefixFirst } from "../internal/tailwind-prefix.js";
import {
  callsConfigureMerge,
  configuredPrefixes,
  configuresMerge,
  configuresRender,
  type Diagnostic,
  declaredKeys,
  diagnosticsIn,
  knownCalls,
  type Links,
  linksOf,
} from "./diagnose.js";
import { type Counts, classesIn, type IsKey, isOwnKey } from "./extract.js";
import { runningCode } from "./language.js";
import { type Named, namedIn, pathsAsked } from "./modules.js";
import { type Source, sourceOf } from "./names.js";
import { packageFolder } from "./packages.js";
import { readFolder, readText } from "./read.js";
import { helperNames } from "./scan.js";

/** The file extensions a scan reads when it is given none, without the dot. */
export const defaultExtensions: readonly string[] = [
  "tsx",
  "ts",
  "mts",
  "cts",
  "jsx",
  "js",
  "mjs",
  "cjs",
  "mdx",
  "md",
  "html",
  "vue",
  "svelte",
  "astro",
];

/**
 * Directory names skipped by default: dependencies, build output, caches and VCS
 * metadata. Everything else is scanned, including dot-directories — see {@link walk}.
 *
 * The plain-word build outputs in {@link outputDirs} are skipped only where a build
 * writes them; the rest wherever they are.
 */
export const defaultIgnore = [
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "dist",
  "build",
  "out",
  "coverage",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".astro",
  ".output",
  // SolidStart 1 and TanStack Start (vinxi), Nitro, React Router 7, Angular: build output
  // and caches. vinxi writes `.vinxi/build` before the client build runs, so its minified
  // server bundle was scanned — and reported — on the very first build.
  ".vinxi",
  ".nitro",
  ".react-router",
  ".tanstack",
  ".angular",
  ".vercel",
  ".netlify",
  ".turbo",
  ".cache",
  ".parcel-cache",
  ".vite",
  ".rollup.cache",
  ".yarn",
  ".pnpm-store",
  ".venv",
  ".expo",
  ".wrangler",
  ".docusaurus",
  ".idea",
  ".vscode",
] as const;

/**
 * The build outputs whose names are ordinary words, skipped only where a build writes
 * them: at the top of a content root, or beside a `package.json`.
 *
 * Anywhere else they are source. `app/build/page.tsx` is a Next.js route and
 * `src/coverage/` an insurance dashboard; skipping every directory with one of these
 * names dropped their runtime-built classes while Tailwind still styled the literals —
 * half a page, and a `check` that passed because it read the same walk.
 */
const outputDirs = new Set(["dist", "build", "out", "coverage"]);

/**
 * What is in the folder Next.js builds into. Its `distDir` can give that folder any name, so
 * no name tells. Next.js 16 has the development build in a `dev` of its own in there.
 *
 * `next dev` writes code to it on every compile. Read as the project's own, that code was a
 * change to the stylesheet, and so the next compile, for as long as the dev server ran.
 */
const nextOutput = ["build-manifest.json", "server", "static"];

/** Whether a folder with these in it is one that Next.js builds into; see {@link nextOutput}. */
export function isNextOutput(entries: readonly Dirent[]): boolean {
  return nextOutput.every((name) => entries.some((entry) => entry.name === name));
}

/**
 * The directory names the scan skips at any depth: {@link defaultIgnore} without the
 * position-sensitive {@link outputDirs}, plus the project's own `ignore`. What the scan
 * starts from, and what `tailess emit --watch` leaves unwatched — the two agreeing is what
 * keeps a watched file from being one the scan never reads, and the reverse.
 */
export function skippedEverywhere(extra: Iterable<string> = []): Set<string> {
  const skipped = new Set<string>(defaultIgnore.filter((name) => !outputDirs.has(name)));
  for (const name of extra) skipped.add(name);
  return skipped;
}

/**
 * What to scan. A single string stands for a list of one.
 *
 * The optional fields are spelled `| undefined` because that is what the callers
 * hand over: each plugin forwards its own `options.extensions` straight through, and
 * those are optional too. Under `exactOptionalPropertyTypes` a bare `?:` means
 * "absent, or a value" and refuses an explicit `undefined`.
 */
export interface CollectOptions {
  /** Files or directories to scan. A relative path starts from the working directory. */
  roots: Iterable<string>;
  /** File extensions to scan, in place of {@link defaultExtensions}. */
  extensions?: Iterable<string> | undefined;
  /**
   * Names of directories to skip, besides the ones no scan goes into: `node_modules`, the
   * folders a build writes to, caches, and version control.
   */
  ignore?: Iterable<string> | undefined;
  /**
   * Also record which files each class came from.
   *
   * Off by default because the plugins seldom ask: they hand Tailwind a flat list, and
   * a dev server rescans on every keystroke. Only a stylesheet that names the files its
   * Tailwind reads needs to know. `tailess check` always asks, because a report that names
   * a broken class without naming a file leaves the reader grepping escaped selectors by
   * hand.
   */
  provenance?: boolean | undefined;
}

/** What a scan found. A later version can add to it. */
export interface CollectResult {
  /** Sorted, de-duplicated classes tailess builds at runtime in the scanned files. */
  classes: string[];
  /** Absolute path of every file that was scanned, for watch/dependency tracking. */
  files: string[];
  /** Absolute roots that were walked. */
  roots: string[];
  /**
   * Where to watch for the files that come after the scan: the folders that hold nothing the
   * scan passes over, at any depth. A folder is not listed when one above it is. What a link
   * leads to is, since a watcher may not go through it, and so is a root that is not there
   * yet. The folder of a project is not: `node_modules` is in it, and what a build writes.
   */
  folders: string[];
  /**
   * The extensions that were scanned, normalized (lower-case, no leading dot).
   * Callers use it to describe the same file set to a bundler's watcher.
   */
  extensions: string[];
  /**
   * Problems the scanner could prove from the source, with the file they are in.
   * The runtime warns about most of these too, but only once the line runs — these
   * are found on every build, for every call site, and reach CI.
   */
  diagnostics: FileDiagnostic[];
  /**
   * Keys the project declares for its own CSS — in `configure({ keys })` or a
   * `CustomKeys` augmentation — sorted. The build's notes about a breakpoint or variant
   * the CSS adds go quiet for these, since they say how to declare one.
   */
  keys: string[];
  /**
   * Whether the app calls `configure()` with a merge, keys or a prefix — the settings a
   * render depends on, and so the ones a server-rendered page needs in the browser too.
   * The plugins mark it in the stylesheet, where the browser can tell whether the call
   * ran. Tests, stories and test setup files are not the app and do not count.
   */
  configures: boolean;
  /**
   * The Tailwind prefixes the project hands `configure({ prefix })` as a string, sorted —
   * nearly always none or one. Every class in {@link classes} already has its prefix
   * first, as the runtime builds it. The plugins compare these with the prefix the CSS
   * imports Tailwind with, since a mismatch leaves every variant class without a rule.
   */
  prefixes: string[];
  /**
   * Whether the project hands `configure()` a merge of its own — `merge: …`, `{ merge }`
   * — in any scanned file, directly or through one of its barrels. The build cannot run
   * that merge, so it says nothing about what it would keep: there are no dead-class
   * findings then, and no note about classes the default merge misreads.
   */
  ownMerge: boolean;
  /**
   * Class name to the absolute paths of the files that build it, present only when
   * `provenance` was asked for. Sorted, so a report reads the same on every run.
   */
  sources?: Map<string, string[]> | undefined;
  /**
   * The files of {@link files} found through a link, present with {@link sources}. A folder
   * is walked through the first link that leads to it, so others may lead to them as well.
   *
   * @internal Only for telling which stylesheet a class belongs to; see `share.ts`.
   */
  linked?: Set<string> | undefined;
}

/** A {@link Diagnostic} together with the file it was found in. */
export interface FileDiagnostic extends Diagnostic {
  /** Absolute path of the file. */
  file: string;
}

interface CacheEntry {
  mtimeMs: number;
  size: number;
  /** When the file was read, which decides whether its mtime can be trusted. */
  readAt: number;
  /** Whether the file configures a merge of its own; see `configuresMerge`. */
  merge: boolean;
  /** Whether it calls `configure()` with a merge, keys or a prefix; see `configuresRender`. */
  render: boolean;
  /** The prefixes the file hands `configure()`; see `configuredPrefixes`. */
  prefixes: { own: string[]; bare: string[] };
  /** Keys the file declares; see `declaredKeys`. */
  keys: string[];
  classes: string[];
  diagnostics: Diagnostic[];
  /** What the file hands on and takes; see `linksOf`. */
  links: Links;
  /** Whether it calls `configure({ merge })`, wherever `configure` came from. */
  mergeCall: boolean;
  /**
   * The diagnostics again, with the names the file took from a barrel checked too — and
   * which names those were, since a barrel that changes changes them without this file
   * changing at all.
   */
  through?: { names: string; diagnostics: Diagnostic[] };
  /** The modules a name standing where a class map can comes from; see `Source.imports`. */
  imports: string[];
  /**
   * The modules it asks for by a path, one a line; see {@link askedIn}. In one string of their
   * own, since each by itself could keep the whole text of the file in memory.
   */
  asked: string;
  /** What it says of the page it is part of, once {@link namesIn} was asked. */
  named?: Named;
  /** The file read together with those modules; see {@link readTogether}. */
  together?: Together;
}

/** What a file builds and gets wrong once the maps it imports are read too. */
interface Together {
  classes: string[];
  diagnostics: Diagnostic[];
  /** The names it took from a barrel, as in {@link CacheEntry.through}. */
  names: string;
  /** Each module asked for on the way, and what the scan had for it: what this rests on. */
  asked: Array<{ by: string; specifier: string; entry: CacheEntry | undefined }>;
}

/**
 * A test, a story, or a test runner's setup: code that runs under Vitest, Jest or
 * Storybook, never in the app's own browser, so a `configure()` there is not one the
 * app's pages were meant to run. Matched loosely — a miss here only means the browser
 * check stays quiet, which is the safe way to be wrong.
 */
const outsideTheApp =
  /(?:^|[\\/])(?:__tests__|__mocks__|tests?|e2e|\.storybook)[\\/]|\.(?:test|spec|stories)\.[cm]?[jt]sx?$|(?:^|[\\/])(?:setup-?tests|test-?setup|vitest\.setup|jest\.setup)\.[cm]?[jt]sx?$/i;

/**
 * How close to the read an mtime has to be before it cannot vouch for the content.
 *
 * Two seconds is the coarsest mtime in use (FAT and exFAT), and NTFS often leaves a
 * back-to-back rewrite with the same one. A same-length edit inside that window — a
 * formatter, a codemod, an agent — kept the old classes until the dev server restarted.
 * Git's "racy" rule, for the same reason: a file changed within a tick of being read is
 * read again, and one changed well before is trusted.
 */
const mtimeTick = 2000;

/**
 * Per-file extraction cache, keyed by absolute path and invalidated by
 * mtime + size. A dev server re-scans on every stylesheet rebuild, so without
 * this we'd re-read and re-parse the whole project on every keystroke.
 *
 * Process-level on purpose: the Vite and PostCSS integrations share it when they run in
 * the same process — and so do the ES module build and the CommonJS one, which each have
 * this module, so a module-level map left `clearCache()` from `tailess/build` unable to
 * reach the plugin's. The key names this entry shape.
 */
const cache = shared("tailess.scan-cache.9", () => new Map<string, CacheEntry>());

/**
 * Scans already running, keyed by their options. A build with many stylesheets asks
 * for the same scan several times at once (Next compiles each CSS entry separately);
 * sharing the in-flight walk turns that back into one. Entries are removed as soon
 * as they settle, so a later scan always sees fresh mtimes.
 */
const inFlight = new Map<string, Promise<CollectResult>>();

/**
 * Forget every file that was read, so that the next scan reads each one again. A scan does so
 * by itself for a file that changed: this is for giving the memory back, and for tests.
 */
export function clearCache(): void {
  cache.clear();
  inFlight.clear();
}

/**
 * An extension list reduced to the form {@link isScannable} compares against: no
 * leading dot, lower case.
 *
 * Exported because the Vite plugin needs the very same set to decide which watcher
 * events are worth a rescan. Building it a second time by hand is how the two
 * drifted: `extensions: [".tsx"]` scanned correctly and then matched nothing in the
 * watcher, so the first build was right and every class added afterwards silently
 * had no CSS until the dev server was restarted.
 */
export function normalizeExtensions(extensions: Iterable<string> = defaultExtensions): Set<string> {
  const out = new Set<string>();
  for (const ext of extensions) out.add(ext.replace(/^\./, "").toLowerCase());
  return out;
}

/** True if `file` has an extension we scan. */
export function isScannable(
  file: string,
  extensions: Set<string> = new Set(defaultExtensions),
): boolean {
  return extensions.has(extname(file).slice(1).toLowerCase());
}

/** What a scan came to through links. */
interface Followed {
  /** The folders they lead to, by their real paths, so that each is walked once. */
  folders: Set<string>;
  files: Set<string>;
  /** What of {@link CollectResult.folders} is behind them. */
  watch: string[];
}

/** What {@link walk} says of a folder. */
interface Walked {
  /** Whether nothing in it was passed over. */
  whole: boolean;
  /** What of {@link CollectResult.folders} it comes to: itself, when it is whole. */
  watch: string[];
}

const passedOver: Walked = { whole: false, watch: [] };

/** Recursively collect scannable files under `root`. */
async function walk(
  root: string,
  extensions: Set<string>,
  ignore: Set<string>,
  found: string[],
  outputs: ReadonlySet<string>,
  top: boolean,
  links: Followed,
): Promise<Walked> {
  const entries = await readFolder(root);
  if (entries === undefined) {
    // Not a directory (or unreadable) — `root` may still be a single file, but it
    // has to really be one. A glob such as `src/**/*.tsx` lands here too and has a
    // scannable extension, so counting it as a file that was read would leave
    // `files` non-empty with no classes in it — which is precisely the condition
    // the "content matched no files" warning tests, and the only thing standing
    // between a mistyped `content` and a silently unstyled build.
    const info = await stat(root).catch(() => undefined);
    if (!info?.isFile()) return { whole: true, watch: [root] };
    if (isScannable(root, extensions)) found.push(root);
    return passedOver;
  }
  if (!top && isNextOutput(entries)) return passedOver;

  // Where a build writes its output: the top of a root, or a package's own directory.
  const writesOutput = top || entries.some((e) => e.isFile() && e.name === "package.json");
  const nested: Array<Promise<Walked>> = [];
  const linked: Array<Promise<void>> = [];
  let whole = true;
  for (const entry of entries) {
    const full = join(root, entry.name);
    const folder = entry.isDirectory();
    if (folder || entry.isSymbolicLink()) {
      if (skips(entry.name, writesOutput, ignore, outputs)) whole = false;
      else if (folder) nested.push(walk(full, extensions, ignore, found, outputs, false, links));
      else linked.push(follow(full, root, extensions, ignore, found, outputs, links));
    } else if (entry.isFile() && isScannable(entry.name, extensions)) {
      found.push(full);
    }
  }
  await Promise.all(linked);
  const below = await Promise.all(nested);
  whole &&= below.every((folder) => folder.whole);
  return { whole, watch: whole ? [root] : below.flatMap((folder) => folder.watch) };
}

/**
 * Whether {@link walk} passes over a directory, or a link to one, named `name`;
 * `writesOutput` is whether the folder it sits in is where a build writes. The one rule
 * the walk and {@link scanReads} share, so a watcher asking about a new file and the scan
 * that will read it cannot disagree.
 *
 * Only the explicit list is skipped — no blanket rule for dot-directories. Real source
 * lives in some of them (`.storybook/preview.tsx`), and silently dropping those classes
 * is the exact failure this package exists to prevent.
 */
function skips(
  name: string,
  writesOutput: boolean,
  ignore: ReadonlySet<string>,
  outputs: ReadonlySet<string>,
): boolean {
  return ignore.has(name) || (writesOutput && outputs.has(name));
}

/**
 * Whether a scan of `roots` reads `file`, decided from its path: a scannable file under
 * one of them, reached through no directory the walk skips. `ignore` is the set
 * {@link skippedEverywhere} returns.
 *
 * For a watcher that has just seen `file` appear. The files a rescan reports cannot
 * answer that: a scan already running may have listed the folder before the file was
 * written, and a wrong "no" leaves its classes waiting for an unrelated save. A link is
 * not resolved, since the watcher names a file by the path it found it through, as the
 * walk does.
 */
export function scanReads(
  file: string,
  roots: readonly string[],
  extensions: Set<string>,
  ignore: ReadonlySet<string>,
): boolean {
  if (!isScannable(file, extensions)) return false;
  return roots.some((root) => {
    const path = relative(root, file);
    if (path === "") return true;
    if (path === ".." || path.startsWith(`..${sep}`) || isAbsolute(path)) return false;
    let parent = root;
    for (const [depth, name] of path.split(sep).slice(0, -1).entries()) {
      // The output names count only where a build writes, which takes a look at the disk;
      // no other name needs one.
      const writesOutput =
        depth === 0 || (outputDirs.has(name) && existsSync(join(parent, "package.json")));
      if (skips(name, writesOutput, ignore, outputDirs)) return false;
      const folder = join(parent, name);
      if (nextOutput.every((entry) => existsSync(join(folder, entry)))) return false;
      parent = folder;
    }
    return true;
  });
}

/**
 * Walk a symlink or junction the way Tailwind's own scanner does: into the folder or
 * file it points at.
 *
 * Skipped, a linked `shared/` folder — how monorepos put common components into an app —
 * had its literal classes styled by Tailwind and every tailess-built one unstyled, with
 * the check green. Each target is walked once per scan, and never when it is the
 * directory the link sits in or one above it, so a link back up the tree ends.
 */
async function follow(
  link: string,
  parent: string,
  extensions: Set<string>,
  ignore: Set<string>,
  found: string[],
  outputs: ReadonlySet<string>,
  links: Followed,
): Promise<void> {
  const info = await stat(link).catch(() => undefined);
  const reached: string[] = [];
  if (info?.isFile()) {
    if (isScannable(link, extensions)) reached.push(link);
  } else if (info?.isDirectory()) {
    const target = await realpath(link).catch(() => undefined);
    if (target === undefined || links.folders.has(target)) return;
    // Claimed before the next await: two links to one folder are followed concurrently.
    links.folders.add(target);
    const here = await realpath(parent).catch(() => parent);
    if (here === target || here.startsWith(target + sep)) return;
    const { watch } = await walk(link, extensions, ignore, reached, outputs, false, links);
    links.watch.push(...watch);
  }
  for (const file of reached) {
    found.push(file);
    links.files.add(file);
  }
}

/** Read one file, reusing the cached extraction when it hasn't changed. */
async function scanFile(file: string): Promise<CacheEntry> {
  const empty: CacheEntry = {
    mtimeMs: 0,
    size: -1,
    readAt: 0,
    merge: false,
    render: false,
    prefixes: { own: [], bare: [] },
    keys: [],
    classes: [],
    diagnostics: [],
    links: { fromTailess: [], passes: [], takes: [] },
    mergeCall: false,
    asked: "",
    imports: [],
  };
  let mtimeMs = 0;
  let size = -1;
  try {
    const info = await stat(file);
    mtimeMs = info.mtimeMs;
    size = info.size;
  } catch {
    cache.delete(file);
    return empty;
  }

  const cached = cache.get(file);
  if (
    cached &&
    cached.mtimeMs === mtimeMs &&
    cached.size === size &&
    mtimeMs < cached.readAt - mtimeTick
  ) {
    return cached;
  }

  const readAt = Date.now();
  const code = await readText(file);
  if (code === undefined) {
    // Gone since then, or not ours to read. Kept as an empty file, it would stay one.
    cache.delete(file);
    return empty;
  }
  // Both walks read the same text once; diagnostics are cached beside the classes so
  // an unchanged file costs a `stat` on the next scan, exactly as before.
  const source = sourceOf(code, file);
  const entry: CacheEntry = {
    mtimeMs,
    size,
    readAt,
    merge: configuresMerge(code, file),
    render: configuresRender(code, file),
    prefixes: configuredPrefixes(code, file),
    keys: declaredKeys(code, file),
    classes: classesIn(source),
    diagnostics: diagnosticsIn(source, file),
    links: linksOf(code, file),
    mergeCall: callsConfigureMerge(code, file),
    asked: pathsAsked(code).join("\n"),
    // Last: reading the calls is what fills it.
    imports: [...source.imports],
  };
  cache.set(file, entry);
  return entry;
}

/** What a module specifier's file can be named, extension and `index` included. */
const moduleExtensions = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const moduleExtension = /\.[cm]?[jt]sx?$/;
/** The helpers the scanner finds by name: renamed, every class they build is lost. */
const scannedHelpers = new Set<string>(helperNames);

/** The scanned files, as the modules an import can name. */
interface Modules {
  has(file: string): boolean;
  /** Every module whose path ends in `tail`, as a file or a folder's `index`. */
  fitting(tail: string): readonly string[];
}

/** {@link Modules} for one scan: each answer worked out on first need, then kept. */
function modulesOf(files: readonly string[]): Modules {
  let all: Set<string> | undefined;
  const fits = new Map<string, string[]>();
  return {
    has: (file) => {
      all ??= new Set(files);
      return all.has(file);
    },
    fitting: (tail) => {
      let found = fits.get(tail);
      if (found === undefined) {
        found = files.filter((file) => {
          const stem = file.replace(moduleExtension, "").split(sep).join("/");
          return stem.endsWith(`/${tail}`) || stem.endsWith(`/${tail}/index`);
        });
        fits.set(tail, found);
      }
      return found;
    },
  };
}

/**
 * The module of the project `specifier`, written in `from`, names — or `undefined` when it
 * names none.
 *
 * A relative one is resolved the way a bundler resolves it, to the first of these that
 * exists: as written, with an extension, or as a folder's `index` — so `./utils` is
 * `utils.ts` before `utils/index.ts`, and `./utils.js` names `utils.ts`, as TypeScript's ESM
 * output needs it to. An alias — `@/lib/utils`, `~/utils`, `$lib/utils` — is matched by
 * everything after its first segment against the project's modules, without reading the
 * alias config it came from, and counts only when exactly one module fits.
 */
function moduleFor(from: string, specifier: string, modules: Modules): string | undefined {
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    const path = resolve(dirname(from), specifier);
    const stem = path.replace(moduleExtension, "");
    const found = [path, ...moduleExtensions.map((ext) => stem + ext)].find(modules.has);
    return found ?? moduleExtensions.map((ext) => join(path, `index${ext}`)).find(modules.has);
  }
  const tail = specifier.split("/").slice(1).join("/");
  const fits = tail === "" ? [] : modules.fitting(tail);
  return fits.length === 1 ? fits[0] : undefined;
}

/**
 * The barrel `specifier` names, or `undefined`. The one module that fits an alias and is
 * no barrel may be what the config points at, so it is not passed over for one that is. A
 * wrong match would check someone else's `on` as tailess's; a missed one leaves the file as
 * it was before.
 */
function barrelFor(
  from: string,
  specifier: string,
  barrels: ReadonlyMap<string, ReadonlySet<string>>,
  modules: Modules,
): string | undefined {
  if (barrels.size === 0) return undefined;
  const named = moduleFor(from, specifier, modules);
  return named !== undefined && barrels.has(named) ? named : undefined;
}

/**
 * Whether the module `specifier` names, written in `from`, may hand `name` on from tailess.
 *
 * {@link barrelFor} has to be certain, since on its word a file is checked as tailess's.
 * This one is asked about a class that has no rule, where a wrong no lets it through. So an
 * alias counts when any module that fits it is a barrel, and an installed package when it
 * depends on tailess, as a monorepo's `@acme/ui` does — unless the module it names is in the
 * scan, and is no barrel. An alias nothing fits — `#ui`, Nuxt's `#imports` — says only that
 * it is in the project, where a barrel that hands the name on is the likely reading.
 */
function mayHandOn(
  from: string,
  specifier: string,
  name: string,
  barrels: ReadonlyMap<string, ReadonlySet<string>>,
  modules: Modules,
): boolean {
  if (specifier === "tailess") return true;
  const hands = (file: string): boolean => barrels.get(file)?.has(name) === true;
  if (specifier.startsWith(".")) {
    // `"."` and `".."` are a folder's index, as `"./"` is.
    const barrel = barrelFor(from, specifier.replace(/^\.\.?$/, "$&/"), barrels, modules);
    return barrel !== undefined && hands(barrel);
  }
  const installed = installedPackage(from, specifier);
  if (installed?.usesTailess === false) return false;
  const alias = installed?.name ?? specifier.replace(/\/.*$/, "");
  const tail = specifier.slice(alias.length + 1);
  const fits = tail === "" ? [] : modules.fitting(tail);
  if (fits.length > 0) return fits.some(hands);
  return installed !== undefined || [...barrels.keys()].some(hands);
}

/** The installed package `specifier` names, as seen from the file `from`, if it names one. */
function installedPackage(
  from: string,
  specifier: string,
): { name: string; usesTailess: boolean } | undefined {
  const name = /^(?:@[^/]+\/)?[^/]+/.exec(specifier)?.[0] ?? "";
  const folder = packageFolder(name, dirname(from));
  if (folder === undefined) return undefined;
  try {
    const manifest = readFileSync(join(folder, "package.json"), "utf8");
    return { name, usesTailess: /"tailess"\s*:/.test(manifest) };
  } catch {
    return undefined;
  }
}

/**
 * Every file of the project that hands on tailess's helpers, and which: the ones that
 * re-export from "tailess", then each that re-exports from one of those — an `index.ts`
 * over the barrel — until no file hands on anything new.
 */
function barrelsOf(
  files: readonly string[],
  entries: readonly CacheEntry[],
  modules: Modules,
): Map<string, Set<string>> {
  const barrels = new Map<string, Set<string>>();
  entries.forEach((entry, i) => {
    if (entry.links.fromTailess.length > 0) {
      barrels.set(files[i] as string, new Set(entry.links.fromTailess));
    }
  });
  for (let grew = true; grew; ) {
    grew = false;
    entries.forEach((entry, i) => {
      const file = files[i] as string;
      for (const pass of entry.links.passes) {
        const target = barrelFor(file, pass.from, barrels, modules);
        const offered = target === undefined ? undefined : barrels.get(target);
        if (!offered) continue;
        const own = barrels.get(file) ?? new Set<string>();
        for (const name of pass.names === "*" ? offered : pass.names) {
          if (offered.has(name) && !own.has(name)) {
            own.add(name);
            grew = true;
          }
        }
        if (own.size > 0) barrels.set(file, own);
      }
    });
  }
  return barrels;
}

/** The helpers `entry` takes from a barrel: under their own names, and renamed. */
function takenThrough(
  file: string,
  entry: CacheEntry,
  barrels: ReadonlyMap<string, ReadonlySet<string>>,
  modules: Modules,
): { names: Set<string>; renamed: Array<{ imported: string; local: string; from: string }> } {
  const names = new Set<string>();
  const renamed: Array<{ imported: string; local: string; from: string }> = [];
  for (const take of entry.links.takes) {
    const target = barrelFor(file, take.from, barrels, modules);
    const offered = target === undefined ? undefined : barrels.get(target);
    if (!offered) continue;
    for (const { imported, local } of take.names) {
      if (!offered.has(imported)) continue;
      if (imported === local) names.add(local);
      else renamed.push({ imported, local, from: take.from });
    }
  }
  return { names, renamed };
}

/**
 * `entry`'s diagnostics with `names` — what it took from a barrel — checked as tailess's.
 * Read again only when the file or those names changed since the last time.
 */
async function diagnosedThrough(
  file: string,
  entry: CacheEntry,
  names: ReadonlySet<string>,
): Promise<Diagnostic[]> {
  const key = [...names].sort().join(",");
  if (entry.through?.names === key) return entry.through.diagnostics;
  const code = await readText(file);
  if (code === undefined) return entry.diagnostics;
  const diagnostics = diagnosticsIn(sourceOf(code, file), file, names);
  entry.through = { names: key, diagnostics };
  return diagnostics;
}

/**
 * Reads a file together with the modules of the project it takes a class map from, or
 * `undefined` when it takes none.
 *
 * `import { box } from "./maps"; ss(box)` builds `md:p-8` in this file out of a map in
 * that one, so neither says so alone, and nothing about it can be reported either: from
 * here `box` could as well be a string. Nearly every file asks for nothing. For one that
 * does, the modules are read again, which is a few small files the disk still has at hand.
 *
 * What it finds is kept for as long as every module it asked for is the one the scan has:
 * a change in `maps.ts` changes this file's classes without touching the file.
 */
function readTogether(
  files: readonly string[],
  entries: readonly CacheEntry[],
  modules: Modules,
): (
  index: number,
  names: ReadonlySet<string>,
  alone: readonly Diagnostic[],
) => Together | undefined {
  let byFile: Map<string, CacheEntry> | undefined;
  const entryFor = (by: string, specifier: string): CacheEntry | undefined => {
    byFile ??= new Map(files.map((file, index) => [file, entries[index] as CacheEntry]));
    const named = moduleFor(by, specifier, modules);
    return named === undefined ? undefined : byFile.get(named);
  };

  const sources = new Map<string, Source>();
  /** What each file asked for, and the module it got. */
  const asked = new Map<string, Map<string, string | undefined>>();
  const open = (file: string): Source => {
    const known = sources.get(file);
    if (known) return known;
    const wanted = new Map<string, string | undefined>();
    let code = "";
    try {
      code = readFileSync(file, "utf8");
    } catch {
      // Deleted since the walk: it holds nothing, and the next scan does not list it.
    }
    const source = sourceOf(code, file, (specifier) => {
      const named = moduleFor(file, specifier, modules);
      wanted.set(specifier, named);
      return named === undefined ? undefined : open(named);
    });
    sources.set(file, source);
    asked.set(file, wanted);
    return source;
  };

  return (index, names, alone) => {
    const file = files[index] as string;
    const entry = entries[index] as CacheEntry;
    if (!entry.imports.some((specifier) => entryFor(file, specifier) !== undefined))
      return undefined;
    const taken = [...names].sort().join(",");
    const last = entry.together;
    if (
      last?.names === taken &&
      last.asked.every(({ by, specifier, entry }) => entryFor(by, specifier) === entry)
    ) {
      return last;
    }

    const source = open(file);
    const classes = classesIn(source);
    const known = new Set(alone.map(({ kind, message }) => `${kind} ${message}`));
    const from = () =>
      [...(asked.get(file) ?? [])]
        .flatMap(([specifier, named]) => (named === undefined ? [] : [`"${specifier}"`]))
        .join(" or ");
    // What only shows with the maps in view is in one of them, and not in the file named.
    const diagnostics = diagnosticsIn(source, file, names).map((d) =>
      known.has(`${d.kind} ${d.message}`)
        ? d
        : { ...d, message: `${d.message} (In what this file imports from ${from()}.)` },
    );
    const reached = new Set([file]);
    const rests: Together["asked"] = [];
    for (const by of reached) {
      for (const [specifier, named] of asked.get(by) ?? []) {
        rests.push({ by, specifier, entry: entryFor(by, specifier) });
        if (named !== undefined) reached.add(named);
      }
    }
    entry.together = { classes, diagnostics, names: taken, asked: rests };
    return entry.together;
  };
}

/** {@link CollectOptions}, each list read. */
interface Asked {
  roots: string[];
  extensions: string[] | undefined;
  ignore: string[];
  provenance: boolean;
}

/**
 * Read each list of `options`, once. An iterator such as `map.keys()` has nothing left for the
 * second reading, and a string gives its letters: a scan for the extensions `t`, `s` and `x`
 * found no files, and said nothing.
 */
function readLists({ roots, extensions, ignore, provenance }: CollectOptions): Asked {
  const list = (names: Iterable<string>): string[] =>
    typeof names === "string" ? [names] : [...names];
  return {
    roots: list(roots),
    extensions: extensions === undefined ? undefined : list(extensions),
    ignore: ignore === undefined ? [] : list(ignore),
    provenance: provenance === true,
  };
}

/**
 * Walk `roots` and return every class tailess could build at runtime, together
 * with the files that were read so the caller can register them as build
 * dependencies.
 */
export async function collect(options: CollectOptions): Promise<CollectResult> {
  const asked = readLists(options);
  const { roots, extensions, ignore, provenance } = asked;
  const key = JSON.stringify([
    [...roots].sort(),
    [...(extensions ?? [])].sort(),
    [...ignore].sort(),
    // Or a caller that asks for it is handed a scan already running without it.
    provenance,
  ]);

  const running = inFlight.get(key);
  if (running) return running;

  const scan = run(asked).finally(() => inFlight.delete(key));
  inFlight.set(key, scan);
  return scan;
}

/** Puts each of `prefixes` first in a class that has it, as the runtime does. */
function leadWith(prefixes: Iterable<string>): (cls: string) => string {
  return (cls) => {
    let out = cls;
    for (const prefix of prefixes) out = prefixFirst(out, prefix);
    return out;
  };
}

/** The files a scan reads, and how it came to them. */
interface Listing {
  files: string[];
  roots: string[];
  folders: string[];
  extensions: Set<string>;
  links: Followed;
}

/** Walk the roots, and read none of what is there. */
async function list(options: Asked): Promise<Listing> {
  const extensions = normalizeExtensions(options.extensions);
  // The output names are position-sensitive, unless the project names one itself — then
  // it is skipped wherever it is, like every other entry it lists.
  const ignore = skippedEverywhere(options.ignore);

  const roots = [...new Set(options.roots.map((p) => resolve(p)))];
  const walked: string[] = [];
  const links: Followed = { folders: new Set(), files: new Set(), watch: [] };
  const found = await Promise.all(
    roots.map((root) => walk(root, extensions, ignore, walked, outputDirs, true, links)),
  );
  const whole = new Set(found.flatMap(({ watch }) => watch));
  const folders = [...whole].filter((folder) => !isInside(folder, whole));
  // Overlapping roots — `src` and `src/components`, the whole project and one of its
  // folders — reach the same file twice. Read twice, it counted twice and reported every
  // diagnostic in it twice, which is what `check --json` then handed CI.
  return {
    files: [...new Set(walked)].sort(),
    roots,
    folders: [...new Set([...folders, ...links.watch])].sort(),
    extensions,
    links,
  };
}

/** Whether `path` is somewhere below one of `folders`. */
export function isInside(path: string, folders: ReadonlySet<string>): boolean {
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    if (folders.has(dir)) return true;
    if (dirname(dir) === dir) return false;
  }
}

/** The files a scan with these options reads. */
export async function listFiles(options: CollectOptions): Promise<string[]> {
  return (await list(readLists(options))).files;
}

async function run(options: Asked): Promise<CollectResult> {
  const { files, roots, folders, extensions, links } = await list(options);
  const classes = new Set<string>();
  const keys = new Set<string>();
  const diagnostics: FileDiagnostic[] = [];
  const sources = options.provenance ? new Map<string, string[]>() : undefined;
  const perFile = await Promise.all(files.map(scanFile));
  // The project's own barrels, and what each file took through one.
  const modules = modulesOf(files);
  const barrels = barrelsOf(files, perFile, modules);
  const taken = perFile.map((entry, index) =>
    takenThrough(files[index] as string, entry, barrels, modules),
  );
  // The dead-class check assumes the default merge; a project with its own gets none — and
  // a `configure({ merge })` reached through a barrel is the project's own as surely.
  const ownMerge = perFile.some(
    (entry, index) => entry.merge || (entry.mergeCall && taken[index]?.names.has("configure")),
  );
  // The prefix the runtime puts first is the one handed to `configure()`, so the classes
  // enumerated here get it first too. A plain `configure({ prefix })` call counts where the
  // file takes `configure` from one of the project's barrels.
  const prefixes = new Set<string>();
  perFile.forEach((entry, index) => {
    for (const prefix of entry.prefixes.own) prefixes.add(prefix);
    if (!taken[index]?.names.has("configure")) return;
    for (const prefix of entry.prefixes.bare) prefixes.add(prefix);
  });
  const lead = leadWith(prefixes);
  const together = readTogether(files, perFile, modules);
  const checked = await Promise.all(
    perFile.map(async (entry, index) => {
      const helpers = new Set([...(taken[index]?.names ?? [])].filter((n) => n !== "configure"));
      const diagnostics =
        helpers.size > 0
          ? await diagnosedThrough(files[index] as string, entry, helpers)
          : entry.diagnostics;
      return together(index, helpers, diagnostics) ?? { classes: entry.classes, diagnostics };
    }),
  );
  perFile.forEach((entry, index) => {
    const file = files[index] as string;
    for (const key of entry.keys) keys.add(key);
    for (const built of checked[index]?.classes ?? []) {
      const cls = lead(built);
      classes.add(cls);
      if (!sources) continue;
      const seen = sources.get(cls);
      if (seen) seen.push(file);
      else sources.set(cls, [file]);
    }
    for (const d of checked[index]?.diagnostics ?? []) {
      if (!(ownMerge && d.kind === "dead-class")) diagnostics.push({ ...d, file });
    }
    // Renamed on the way in from a barrel loses every class the same way a rename on the
    // way in from the package does, and nothing in this file's own imports says so. Only
    // for a helper the scanner finds by name: renaming `match` or `configure` costs nothing.
    for (const { imported, local, from } of taken[index]?.renamed ?? []) {
      if (!scannedHelpers.has(imported)) continue;
      diagnostics.push({
        kind: "renamed-import",
        file,
        message:
          `${imported}() is imported as "${local}" from "${from}", which hands it on from ` +
          `tailess — and the scanner finds calls by name, so every class ${local}() builds ` +
          "in this file reaches the element with no rule behind it. Import it under its own " +
          "name.",
      });
    }
  });

  return {
    classes: [...classes].sort(),
    files,
    roots,
    folders,
    extensions: [...extensions],
    diagnostics,
    keys: [...keys].sort(),
    configures: perFile.some(
      (entry, index) => entry.render && !outsideTheApp.test(files[index] as string),
    ),
    prefixes: [...prefixes].sort(),
    ownMerge,
    ...(sources ? { sources, linked: links.files } : {}),
  };
}

/**
 * What each file of `scan`, and each of `more`, says of the page it is part of. A file is read
 * for it once, until it changes, and none is for a project that has one stylesheet.
 */
export async function namesIn(
  scan: Pick<CollectResult, "files">,
  more: readonly string[],
): Promise<Map<string, Named>> {
  const read = async (file: string, entry: CacheEntry): Promise<[string, Named]> => {
    const code = entry.named ? undefined : await readText(file);
    if (code !== undefined) entry.named = namedIn(code, file);
    return [file, entry.named ?? namedIn("", file)];
  };
  return new Map(
    await Promise.all([
      // The scan has just seen to it that these are up to date.
      ...scan.files.map(async (file) => read(file, cache.get(file) ?? (await scanFile(file)))),
      ...more.map(async (file) => read(file, await scanFile(file))),
    ]),
  );
}

/**
 * The modules that each file of `scan` asks for by a path, as written there. Perhaps only in a
 * comment, or in a string that reads like code: see {@link pathsAsked}.
 */
export function askedIn(scan: CollectResult): Array<[file: string, paths: string[]]> {
  return scan.files.flatMap((file) => {
    const asked = cache.get(file)?.asked;
    return asked ? [[file, asked.split("\n")]] : [];
  });
}

/** Opens what runs of a file of the scan's, with the modules it imports a class map from. */
function opener(modules: Modules): (file: string) => Source {
  const sources = new Map<string, Source>();
  const open = (file: string): Source => {
    const known = sources.get(file);
    if (known) return known;
    let code = "";
    try {
      code = readFileSync(file, "utf8");
    } catch {
      // Deleted since the scan.
    }
    const source = sourceOf(runningCode(code, file), file, (specifier) => {
      const named = moduleFor(file, specifier, modules);
      return named === undefined ? undefined : open(named);
    });
    sources.set(file, source);
    return source;
  };
  return open;
}

/**
 * Which of `wanted` a call known to be tailess's builds, and in which files. `scan` is a
 * scan with `provenance` that enumerated them.
 *
 * A scan reads any call with a helper's name, because a class nothing uses costs the
 * stylesheet nothing. A class that fails the gate costs a project its build, and there it
 * matters whose call it was: see {@link knownCalls}. The gate asks about the few classes in
 * doubt, after the scan, so nothing is read or kept for it on the way.
 */
export async function builtByTailess(
  scan: CollectResult,
  wanted: ReadonlySet<string>,
): Promise<Map<string, string[]>> {
  if (wanted.size === 0) return new Map();
  const { files } = scan;
  const entries = await Promise.all(files.map(scanFile));
  const modules = modulesOf(files);
  const barrels = barrelsOf(files, entries, modules);
  return builtWhere(scan, wanted, (code, file) =>
    knownCalls(code, file, (specifier, name) => mayHandOn(file, specifier, name, barrels, modules)),
  );
}

/**
 * Which of `wanted` the calls `counts` accepts build, and in which files: for the gate to
 * ask about a kind of call, where {@link builtByTailess} asks whose a call is. It stops at
 * the file that brings the answer to `enough` classes.
 */
export function builtBy(
  scan: CollectResult,
  wanted: ReadonlySet<string>,
  counts: Counts,
  enough = Number.POSITIVE_INFINITY,
): Promise<Map<string, string[]>> {
  return builtWhere(scan, wanted, () => counts, enough);
}

/**
 * The files of `scan` where code that runs builds a class of `wanted`, by the class.
 * `countsIn` says which calls of a file count.
 *
 * The scan reads the comments too, and a README's code fences. A call there puts no class on
 * an element, so there is none to miss a rule.
 */
async function builtWhere(
  scan: CollectResult,
  wanted: ReadonlySet<string>,
  countsIn: (code: string, file: string) => Counts,
  enough = Number.POSITIVE_INFINITY,
): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  const lead = leadWith(scan.prefixes);
  const open = opener(modulesOf(scan.files));
  const declared = new Set(scan.keys);
  const isKey: IsKey = (name) => isOwnKey(name) || declared.has(name);
  const suspects = new Set([...wanted].flatMap((cls) => scan.sources?.get(cls) ?? []));
  for (const file of [...suspects].sort()) {
    // The import patterns start at the beginning of a line, and a byte order mark is not it.
    const code = ((await readText(file)) ?? "").replace(/^\uFEFF/, "");
    for (const cls of new Set(classesIn(open(file), countsIn(code, file), isKey).map(lead))) {
      if (wanted.has(cls)) found.set(cls, [...(found.get(cls) ?? []), file]);
    }
    if (found.size >= enough) break;
  }
  return found;
}
