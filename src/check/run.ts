/// <reference types="node" />
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  builtBy,
  collect,
  type FileDiagnostic,
  normalizeExtensions,
  skippedEverywhere,
} from "../extract/collect.js";
import { maskLiterals } from "../extract/scan.js";
import { isTailwindEntry, resolveWithNode } from "../integration/entry.js";
import { buildPrelude } from "../integration/inject.js";
import {
  explainMisreads,
  type Misread,
  mergeDiagnostics,
  misreadClasses,
} from "../integration/merge.js";
import { reportDiagnostics } from "../integration/report.js";
import { writeAtomically } from "../integration/sidecar.js";
import { collectTheme, themeDiagnostics } from "../integration/theme.js";
import { hasRule } from "../internal/selector.js";
import { type Built, readBuilt } from "./dist.js";
import { buildsAny, type Compiled, ownBroken } from "./foreign.js";
import { type DroppedList, droppedLists } from "./imports.js";
import { type Command, commands, jsonResult } from "./result.js";
import {
  findHost,
  importsEmittedList,
  nonCode,
  readWiring,
  runDoctor,
  runInit,
  type TailwindFirst,
  tailwindFirst,
} from "./setup.js";
import {
  type BrokenClass,
  type CompiledSheet,
  judgeAcross,
  probeList,
  utilityList,
  utilitySentinel,
} from "./verify.js";
import { watchSources } from "./watch.js";

/**
 * `tailess check` — compile the project for real and prove every class the runtime
 * can build has a rule behind it.
 *
 * The plugins guarantee the *bridge*: the scanner enumerates what the runtime builds
 * and hands the list to Tailwind. Nothing until now proved the far end. This does,
 * which is why it exits non-zero: it is meant to be a gate, not a warning.
 */

export interface Options {
  /** Which command to run. `check` compiles and verifies; `emit` writes the prelude. */
  command: Command;
  content: string[];
  css: string | undefined;
  /**
   * What the build wrote — a folder such as `dist` or `.next`, or one stylesheet — whose
   * CSS every class that compiles has to be in as well.
   */
  dist: string | undefined;
  cwd: string;
  /** Make the build-time diagnostics fail the gate too, not just print. */
  strict: boolean;
  /** File extensions to scan, replacing the default list. */
  extensions: string[];
  /** Extra directory names to skip, on top of the built-in list. */
  ignore: string[];
  /** Print one JSON object instead of prose, for a CI job that has to read it. */
  json: boolean;
  /** How many broken classes to name before summarising. `0` means all of them. */
  max: number;
  /** Where `emit` writes its stylesheet. */
  out: string | undefined;
  /** Keep `emit`'s `out` up to date as the source changes, until stopped. */
  watch: boolean;
  /** Let `init` actually change the config, rather than only showing the edit. */
  write: boolean;
}

/** Options that take a comma-separated list as well as being repeatable. */
const listOptions = new Set(["--content", "--extensions", "--ignore"]);
const pathOptions = new Set(["--css", "--dist", "--out"]);
/**
 * What each option's value actually is, for the message when it is missing.
 *
 * `--ignore` takes directory *names* and was told it needed a path, which sends the
 * reader looking for the wrong thing.
 */
const nouns: Record<string, string> = {
  "--content": "path",
  "--css": "path",
  "--dist": "path",
  "--out": "path",
  "--extensions": "list of extensions",
  "--ignore": "directory name",
};

/** The commands each flag means something to; `--json` and the rest apply to all four. */
const scoped: Record<string, Options["command"][]> = {
  "--content": ["check", "emit"],
  "--css": ["check"],
  "--dist": ["check"],
  "--extensions": ["check", "emit"],
  "--ignore": ["check", "emit"],
  "--strict": ["check"],
  "--max": ["check"],
  "--out": ["emit"],
  "--watch": ["emit"],
  "--write": ["init"],
};

/**
 * An error in how the command was invoked, as opposed to one from running it.
 *
 * The binary printed its whole usage text after *any* failure — including "tailwindcss is
 * not installed here" and a module-resolution error — which is thirty lines of noise
 * pushing the one useful line out of a CI log tail, and tells the reader to re-check
 * flags that were fine.
 */
export class UsageError extends Error {}

export function parse(argv: readonly string[]): Options | "help" | "version" {
  const content: string[] = [];
  const extensions: string[] = [];
  const ignore: string[] = [];
  let css: string | undefined;
  let dist: string | undefined;
  let out: string | undefined;
  let strict = false;
  let json = false;
  let watch = false;
  let write = false;
  let max = 20;
  // `tailess check …` and a bare `tailess …` are the same thing; `emit` is the one
  // other command, so the subcommand is read here rather than in the binary.
  let command: Options["command"] = "check";
  let rest = argv;
  if ((commands as readonly string[]).includes(rest[0] ?? "")) {
    command = rest[0] as Options["command"];
    rest = rest.slice(1);
  }

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i] as string;
    if (arg === "--help" || arg === "-h") return "help";
    if (arg === "--version" || arg === "-v") return "version";
    if (arg === "--strict") {
      strict = true;
      continue;
    }
    if (arg === "--write") {
      write = true;
      continue;
    }
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--watch") {
      watch = true;
      continue;
    }
    if (arg === "--max") {
      const value = rest[i + 1];
      if (value === undefined || !/^\d+$/.test(value)) {
        throw new UsageError("--max needs a whole number (0 for no limit)");
      }
      max = Number(value);
      i += 1;
      continue;
    }
    if (listOptions.has(arg) || pathOptions.has(arg)) {
      const value = rest[i + 1];
      // An empty value is what an unset `$SRC_DIR` expands to, and dropping it widened
      // `--content ""` to the whole working directory — a CI gate passing on files
      // nobody named — and turned `--css ""` into auto-detection.
      if (value === undefined || value.startsWith("-") || value.replace(/,/g, "").trim() === "") {
        throw new UsageError(`${arg} needs a ${nouns[arg] ?? "value"}`);
      }
      if (arg === "--css") css = value;
      else if (arg === "--dist") dist = value;
      else if (arg === "--out") out = value;
      else {
        const target = arg === "--content" ? content : arg === "--extensions" ? extensions : ignore;
        for (const part of value.split(",")) {
          const trimmed = part.trim();
          if (trimmed !== "") target.push(trimmed);
        }
      }
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) throw new UsageError(`unknown option ${arg}`);
    // A bare word in the first position was meant as a command, not an option, and
    // saying "unknown option" sends the reader to the flag list rather than the command
    // list — where the answer is. After a command it is an argument nothing takes:
    // "unknown command doctor. Expected one of: …, doctor" rejected the very word it
    // listed.
    if (i === 0 && rest === argv) {
      throw new UsageError(`unknown command ${arg}. Expected one of: ${commands.join(", ")}.`);
    }
    throw new UsageError(
      `unexpected argument ${arg}` +
        (command === "check" || command === "emit" ? ` — for a directory, --content ${arg}` : ""),
    );
  }

  // `--help` annotates the flags that belong to one command, and accepting them anywhere
  // else did nothing without saying so: `init --content apps/web` wrote to the current
  // directory's config, and `doctor --strict` was the same doctor.
  for (const flag of new Set(rest.filter((arg) => arg.startsWith("--")))) {
    const only = scoped[flag];
    if (only && !only.includes(command)) {
      throw new UsageError(
        `${flag} does not apply to ${command} (it is for ${only.join(" and ")})`,
      );
    }
  }
  // What `--watch` keeps up to date is a file: on stdout there would be one stylesheet
  // after another, and with `--json` a candidate list that nothing imports.
  if (watch && out === undefined) {
    throw new UsageError("--watch keeps a file up to date, so it needs --out <file>");
  }
  if (watch && json) {
    throw new UsageError("--watch writes the stylesheet, so it does not combine with --json");
  }

  return {
    command,
    content,
    css,
    dist,
    cwd: process.cwd(),
    strict,
    extensions,
    ignore,
    json,
    write,
    max,
    out,
    watch,
  };
}

export const help = `tailess — prove every class tailess builds has CSS behind it.

  npx tailess check [options]     compile the project and verify every class
  npx tailess doctor              say whether the plugin is wired up, and how
  npx tailess init [--write]      wire it up, after showing the edit
  npx tailess emit --out <file>   write the @source inline(...) stylesheet

  --content <dir>       where your source lives. Repeatable, or comma-separated.
                        Defaults to the working directory.
  --css <file>          your Tailwind entry stylesheet. Found automatically when it
                        is inside a --content root. (check only)
  --dist <path>         what your build wrote: dist, build, .next, or one stylesheet.
                        Every class that compiles must have a rule there too, which
                        proves your build ran the plugin rather than that it would
                        have. Build first. (check only)
  --extensions <list>   file extensions to scan, replacing the default list.
  --ignore <list>       extra directory names to skip.
  --strict              also fail on the build-time diagnostics, which are otherwise
                        printed and do not affect the exit code. (check only)
  --max <n>             how many broken classes to name before summarising.
                        Default 20; 0 for all of them. (check only)
  --json                print one JSON object instead of prose. On emit it also changes
                        what is produced: the candidate list, not the stylesheet — so
                        with --out the file holds that list and stdout holds an ack.
  --out <file>          where to write. (emit only)
  --watch               keep --out up to date as the source changes, until stopped.
                        (emit only)
  --write               let init change the config. Without it, it only shows the
                        edit it would make.
  --version, -v         print the version and exit.
  --help, -h            print this and exit.

Give --content, --extensions and --ignore the same values as the plugin, or the gate
checks a different set of files than your build does.

Exit codes:
  0  every runtime-built class has a rule (or the scan found no tailess calls)
  1  a class reaches the element with no rule behind it
  2  nothing could be checked — no stylesheet that generates utilities, no files
     scanned, no CSS under --dist, a Tailwind prefix(), or a bad option`;

/**
 * The package's own version, for `--version`.
 *
 * Walked up from this module rather than imported, because the same file runs from
 * `src/` under the test runner and from `dist/` as the binary, and the manifest sits
 * one level further up in the second case.
 */
export async function version(): Promise<string> {
  for (const up of ["../package.json", "../../package.json", "../../../package.json"]) {
    const text = await readFile(new URL(up, import.meta.url), "utf8").catch(() => undefined);
    if (text === undefined) continue;
    const pkg = JSON.parse(text) as { name?: string; version?: string };
    if (pkg.name === "tailess" && pkg.version) return pkg.version;
  }
  return "unknown";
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
 * resolver does not need it to, so the gate cannot either.
 */
async function packageDir(name: string, base: string): Promise<string | undefined> {
  for (let dir = base; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (await stat(join(candidate, "package.json")).catch(() => undefined)) return candidate;
    if (dirname(dir) === dir) return undefined;
  }
}

/**
 * Resolve an `@import` the way Tailwind's Node host does.
 *
 * A bare package root resolves to JavaScript, not CSS — `require.resolve("tailwindcss")`
 * hands back `dist/lib.js` — so the package's `style` condition is what to follow, on the
 * root or on a subpath (`@import "@acme/ui/theme"`). A subpath that names the file
 * (`tailwindcss/theme.css`) resolves directly.
 */
async function loadStylesheet(id: string, base: string) {
  let path: string | undefined;
  if (id.startsWith(".") || isAbsolute(id)) {
    path = resolve(base, id);
  } else {
    try {
      const resolved = createRequire(join(base, "_")).resolve(id);
      if (resolved.endsWith(".css")) path = resolved;
    } catch {
      // A style-only export has no `require` condition; the manifest is read below.
    }
    if (path === undefined) {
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
      path = target ? resolve(dir, target) : resolve(dir, subpath || (pkg.style ?? "index.css"));
    }
  }
  return { base: dirname(path), path, content: await readFile(path, "utf8") };
}

/**
 * Resolve an `@plugin` or `@config` the way Tailwind's own Node host would.
 *
 * Without this, `compile()` throws "No `loadModule` function provided" the moment the
 * stylesheet reaches an `@plugin` line, so a project using typography or forms — or a
 * v3 config kept through the migration — could not be checked at all. Loading them is
 * also what makes the answer right rather than merely available: a plugin registers
 * utilities and variants, and a class that only exists because of one would otherwise
 * be reported as broken.
 */
async function loadModule(id: string, base: string) {
  const req = createRequire(join(base, "_"));
  let resolved: string;
  try {
    resolved = id.startsWith(".") ? req.resolve(resolve(base, id)) : req.resolve(id);
  } catch {
    throw new Error(`could not resolve "${id}" from ${base}`);
  }
  // A plugin is usually CJS, which `import()` exposes under `default`; an ESM one
  // exposes the plugin itself. Tailwind's own loader makes the same choice.
  const mod = (await import(pathToFileURL(resolved).href)) as { default?: unknown };
  return { path: resolved, base: dirname(resolved), module: mod.default ?? mod };
}

/**
 * Run `task` with `console.log`, `console.info` and `console.debug` writing to stderr,
 * then put them back — so code this process runs on the project's behalf cannot put a
 * second thing on a stdout that promised one JSON object.
 */
async function toStderr<T>(task: () => Promise<T>): Promise<T> {
  const { log, info, debug } = console;
  const redirect = (...args: unknown[]) => console.error(...args);
  console.log = redirect;
  console.info = redirect;
  console.debug = redirect;
  try {
    return await task();
  } finally {
    console.log = log;
    console.info = info;
    console.debug = debug;
  }
}

/**
 * The version of the Tailwind whose entry file is at `from`, read off the nearest
 * manifest that names it — `tailwindcss/package.json` is not reached through `exports`.
 */
async function tailwindVersion(from: string): Promise<string | undefined> {
  for (let dir = from; ; dir = dirname(dir)) {
    const text = await readFile(join(dir, "package.json"), "utf8").catch(() => undefined);
    if (text !== undefined) {
      try {
        const pkg = JSON.parse(text) as { name?: unknown; version?: unknown };
        if (pkg.name === "tailwindcss" && typeof pkg.version === "string") return pkg.version;
      } catch {
        // Not a manifest worth reading; keep walking up.
      }
    }
    if (dirname(dir) === dir) return undefined;
  }
}

/** True for a v4 release before 4.1.0, the first to parse `@source inline(…)`. */
function olderThanFloor(version: string): boolean {
  const [major, minor] = version.split(".").map((part) => Number.parseInt(part, 10));
  return major === 4 && minor === 0;
}

/** The slice of Tailwind's own API this needs, so no dependency on it is declared. */
type Compile = (
  css: string,
  options: {
    base: string;
    loadModule: typeof loadModule;
    loadStylesheet: typeof loadStylesheet;
  },
) => Promise<{ build(candidates: string[]): string }>;

/** `compile()` from `@tailwindcss/node`, the host `@tailwindcss/postcss` and `/vite` run. */
type NodeHostCompile = (
  css: string,
  options: { base: string; onDependency: (path: string) => void },
) => Promise<{ build(candidates: string[]): string }>;

/**
 * Tailwind's own Node host, when the project has one — directly, or as the dependency of
 * the PostCSS or Vite plugin, which is where a strict package manager keeps it.
 *
 * It resolves `@import`, `@plugin` and `@config` exactly as the build does: `import`
 * conditions for an ESM-only plugin, `style` conditions for a stylesheet, and TypeScript
 * through its own loader rather than whatever the running Node happens to strip. The
 * gate answering for a different resolver than the build is how it came to exit 2 on an
 * ESM-only plugin the build loaded fine.
 */
async function loadNodeHost(cwd: string): Promise<NodeHostCompile | undefined> {
  const from = createRequire(join(cwd, "_"));
  const places = [
    () => from.resolve("@tailwindcss/node"),
    () => createRequire(from.resolve("@tailwindcss/postcss")).resolve("@tailwindcss/node"),
    () => createRequire(from.resolve("@tailwindcss/vite")).resolve("@tailwindcss/node"),
  ];
  for (const place of places) {
    let entry: string;
    try {
      entry = place();
    } catch {
      continue;
    }
    const mod = (await import(pathToFileURL(entry).href)) as {
      compile?: unknown;
      default?: { compile?: unknown };
    };
    const compile = mod.compile ?? mod.default?.compile;
    if (typeof compile === "function") return compile as NodeHostCompile;
  }
  return undefined;
}

/**
 * Load Tailwind from the project being checked, not from tailess' own tree.
 *
 * `tailwindcss` is the host's, exactly as it is for the plugins — resolving it from
 * here would check tailess' devDependency against the consumer's source. Tailwind's own
 * Node host is preferred when it is there; the bare compiler, with the loaders in this
 * file, is what is left for a project that has none.
 */
async function loadCompiler(cwd: string): Promise<Compile> {
  const req = createRequire(join(cwd, "_"));
  let entry: string;
  try {
    entry = req.resolve("tailwindcss");
  } catch {
    throw new Error("tailwindcss is not installed here, so there is nothing to compile against");
  }
  const version = await tailwindVersion(dirname(entry));
  if (version !== undefined && olderThanFloor(version)) {
    throw new Error(
      `tailess needs tailwindcss 4.1 or later, and this project has ${version}. The ` +
        `plugins inject @source inline(…), which Tailwind parses from 4.1.0 — on ${version} ` +
        "the build fails with Tailwind's own error, `@source` paths must be quoted.",
    );
  }
  const host = await loadNodeHost(cwd);
  if (host) return (css, { base }) => host(css, { base, onDependency: () => {} });
  // `require.resolve` picks the `require` condition, so this is usually Tailwind's
  // CJS build — importing that puts its named exports under `default`.
  const mod = (await import(pathToFileURL(entry).href)) as {
    compile?: unknown;
    default?: { compile?: unknown };
  };
  const compile = mod.compile ?? mod.default?.compile;
  if (typeof compile !== "function") {
    throw new Error("this copy of tailwindcss has no compile() — v4 is required");
  }
  return compile as Compile;
}

/** A local module a config pulls its plugin list from, which this cannot always follow. */
const localImport =
  /^[ \t]*import\b[^;]*?["'](\.[^"'\n]*)["']|\brequire\(\s*["'](\.[^"'\n]*)["']/gm;

/** True when `dir` is `root` or inside it. */
function inside(root: string, dir: string): boolean {
  const rel = relative(root, dir);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * True when nothing in the project's root config mentions tailess.
 *
 * The plugin not being wired up is the first failure the troubleshooting section
 * lists, and it is the one that unstyles an entire application — yet the check cannot
 * see it by compiling. It scans the source itself and hands the candidates straight to
 * Tailwind, so whether the *project's* build would have done that never comes into it,
 * and a project with the plugin deleted passes green.
 *
 * Compiling for the marker would not answer it either: the PostCSS plugin injects
 * `:root{--tailess:1}` into the AST and the Vite one imports a sidecar at transform
 * time, so neither reaches the stylesheet on disk. What is left is the config, which
 * is where a reader would look too. Heuristic, so it warns rather than failing unless
 * asked — a gate that fails on a guess is a gate teams delete.
 *
 * Read the way `doctor` reads it — the file the build loads, followed into a local
 * preset, a PostCSS entry counted only when listed ahead of Tailwind's — and only a
 * real build config counts. Any `*rc` and `*.config.*` did before, so a monorepo root
 * with an `.npmrc` "had a config" that wired nothing, and `--strict` failed a correctly
 * wired app. With no build config in the working directory, the nearest one above each
 * `--content` root inside it answers instead, which is where a monorepo keeps them.
 *
 * An entry that imports what `tailess emit` writes hands Tailwind the list itself, which
 * needs no plugin: `--strict` failed every project on that route with a Vite or PostCSS
 * config beside it, telling it the plugin "may not be running at all".
 */
async function pluginLooksUnwired(
  cwd: string,
  roots: readonly string[],
  entries: readonly string[],
): Promise<boolean> {
  if (await importsEmittedList(entries)) return false;
  const dirs = new Set<string>();
  if ((await findHost(cwd)).kind !== "unknown") dirs.add(cwd);
  else {
    for (const root of roots) {
      for (let dir = root; inside(cwd, dir) && dir !== cwd; dir = dirname(dir)) {
        if ((await findHost(dir)).kind === "unknown") continue;
        dirs.add(dir);
        break;
      }
    }
  }
  // No config at all means this is not a project root worth guessing about.
  if (dirs.size === 0) return false;

  for (const dir of dirs) {
    const host = await findHost(dir);
    if (host.kind === "unknown") continue;
    const { state } = await readWiring(host);
    // "postcss": a Vite project wired through its PostCSS config, which builds every class.
    if (state === "wired" || state === "unknown" || state === "postcss") return false;
    // A config that builds its plugin list somewhere else — `import base from
    // "./vite.base.js"`, the shape every monorepo and shared preset has — may do it
    // through a package this cannot read, and concluding "unwired" there failed a
    // correctly wired project under `--strict`. A guess that cannot see the whole config
    // has to abstain. `./package.json`, read for a version or a dependency list, holds no
    // plugins, and abstaining for it passed a project nothing wires.
    for (const match of maskLiterals(host.source).matchAll(localImport)) {
      if (!nonCode.test(match[1] ?? match[2] ?? "")) return false;
    }
  }
  return true;
}

/**
 * A bundler plugin that compiles Tailwind before PostCSS runs, in the config that decides
 * this project's build: the working directory's, or one above a `--content` root inside
 * it, where a monorepo keeps them.
 *
 * Not a guess, unlike {@link pluginLooksUnwired}: it answers only for a plugin that cannot
 * run after tailess, and it stays quiet when an entry imports the list `tailess emit`
 * writes, which works beside one.
 */
async function tailwindFirstNear(
  cwd: string,
  roots: readonly string[],
  entries: readonly string[],
): Promise<TailwindFirst | undefined> {
  const dirs = [cwd];
  for (const root of roots) {
    for (let dir = root; inside(cwd, dir) && dir !== cwd; dir = dirname(dir)) dirs.push(dir);
  }
  for (const dir of new Set(dirs)) {
    const first = await tailwindFirst(dir);
    if (first !== undefined) return (await importsEmittedList(entries)) ? undefined : first;
  }
  return undefined;
}

/**
 * Every Tailwind entry stylesheet under `roots`, skipping what `ignore` names.
 *
 * `--ignore` did not reach this search, so a stale `legacy/old-admin.css` anywhere under
 * `--content` stayed an entry — and since a class only has to work in one entry, it
 * vouched for the app's broken ones, with no way to leave it out short of `--css`.
 */
async function findEntries(roots: string[], ignore: readonly string[] = []): Promise<string[]> {
  const { files } = await collect({
    roots,
    extensions: ["css"],
    ...(ignore.length ? { ignore: [...ignore] } : {}),
  });
  const entries: string[] = [];
  for (const file of files) {
    const css = await readFile(file, "utf8").catch(() => undefined);
    if (css === undefined) continue;
    if (await isTailwindEntry(css, file, undefined, undefined, resolveWithNode)) entries.push(file);
  }
  return entries;
}

/** Absolute paths, relative to the project, sorted — what a report should print. */
function shown(paths: readonly string[] | undefined, cwd: string): string[] {
  return (paths ?? []).map((path) => posix(relative(cwd, path) || path));
}

/**
 * A path with forward slashes, on every OS. The JSON contract shows `src/app.css`, and a
 * CI script matching on it behaved differently on a Windows runner, which wrote
 * `src\app.css`.
 */
function posix(path: string): string {
  return path.split(sep).join("/");
}

/**
 * "Scanned no files", with the likeliest reason when there is one. Only `check` named the
 * unexpanded wildcard, so `emit` given a glob left the reader to find it.
 */
function noFiles(command: "check" | "emit", roots: readonly string[]): string {
  const glob = roots.some((path) => path.includes("*"))
    ? ' Wildcards are not expanded — pass a directory ("src") or a file, not a glob.'
    : "";
  return (
    `[tailess] scanned no files, so there is nothing to ${command}. Looked in: ` +
    `${roots.join(", ")}.${glob}`
  );
}

/** Resolve `--content` against the working directory, defaulting to it. */
function rootsFor(options: Options): string[] {
  return options.content.length
    ? options.content.map((path) => (isAbsolute(path) ? path : resolve(options.cwd, path)))
    : [options.cwd];
}

/**
 * The scan both commands run, with the options the plugin would have been given.
 *
 * `--extensions` and `--ignore` exist so this can be made to agree with the build. A
 * project narrowing either one had a plugin enumerating one set of files and a gate
 * reading another, which fails in both directions and silently.
 */
function scanOptions(options: Options, roots: string[]) {
  return {
    roots,
    ...(options.extensions.length ? { extensions: options.extensions } : {}),
    ...(options.ignore.length ? { ignore: options.ignore } : {}),
  };
}

/** "N runtime-built classes from M files", for each stylesheet `emit` writes. */
function emitted(classes: readonly string[], files: readonly string[]): string {
  return (
    `[tailess] ${classes.length} runtime-built class${classes.length === 1 ? "" : "es"} ` +
    `from ${files.length} file${files.length === 1 ? "" : "s"}`
  );
}

/**
 * What `emit` says about a stylesheet its package publishes that imports the list where
 * CSS ignores an `@import`. See {@link droppedLists}.
 */
function droppedNote(dropped: DroppedList, list: string, classes: number, cwd: string): string {
  const where = (path: string): string => posix(relative(cwd, path) || path);
  const through = dropped.direct ? "" : ` (which imports ${where(list)})`;
  const count = `${classes} class${classes === 1 ? "" : "es"}`;
  return (
    `[tailess] ${where(dropped.file)}:${dropped.line} imports ${dropped.specifier}${through} ` +
    `after ${dropped.after}, and CSS ignores an @import that follows another statement. ` +
    "Tailwind's own @import reads it anyway, so it works with @tailwindcss/vite. Vite " +
    "inlines @imports before a postcss.config runs and drops this one: a project that " +
    `builds your package's CSS with Vite and @tailwindcss/postcss gets no rule for the ` +
    `${count} tailess builds, and its build passes. Put the @import first in ` +
    `${where(dropped.file)}.`
  );
}

/** Aborted on Ctrl+C or a terminate signal: how long `emit --watch` runs from the binary. */
function untilStopped(): AbortSignal {
  const controller = new AbortController();
  const stop = (): void => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return controller.signal;
}

/**
 * `tailess emit --watch` — keep the stylesheet at `path` up to date until `signal` aborts.
 *
 * For a host that compiles Tailwind with no PostCSS chain and no tailess plugin — Tailwind's
 * own CLI, Bun, Rspack's native CSS. Their watchers rebuild when a stylesheet the entry
 * imports changes, and nothing changed this one: a class written after `emit` ran had no
 * rule until someone ran it again. The file is rewritten only when the list changed, since
 * every write is a rebuild, and by renaming over it, so a watcher never reads half of it.
 */
async function keepEmitting(
  options: Options,
  roots: string[],
  path: string,
  first: string,
  signal: AbortSignal,
): Promise<number> {
  const where = relative(options.cwd, path) || path;
  let written = first;
  const watcher = await watchSources(
    roots,
    skippedEverywhere(options.ignore),
    normalizeExtensions(options.extensions.length ? options.extensions : undefined),
    async () => {
      const { classes, files, configures } = await collect(scanOptions(options, roots));
      const css = buildPrelude(classes, { configures });
      if (css === written) return;
      await writeAtomically(path, css);
      written = css;
      console.log(`${emitted(classes, files)} written to ${where}.`);
    },
  );
  // Not one folder could be watched, and why has been said. With no watch to wait on, the
  // process ended by itself here: exit 0, right after saying it was watching.
  if (watcher === undefined) return 2;
  console.log("[tailess] watching for changes. Stop with Ctrl+C.");
  if (!signal.aborted) {
    await new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
  }
  await watcher.close();
  return 0;
}

/** `tailess emit` — write the stylesheet the plugins would have injected. */
async function runEmit(options: Options, signal?: AbortSignal): Promise<number> {
  const roots = rootsFor(options);
  const { classes, files, sources, configures } = await collect({
    ...scanOptions(options, roots),
    provenance: options.json,
  });

  if (files.length === 0) {
    // `check` answers this same condition in JSON; answering it in prose here left the
    // two commands' contracts disagreeing on the one exit code a CI job watches.
    if (options.json) {
      console.log(jsonResult("emit", 2, { error: "no-files", roots: shown(roots, options.cwd) }));
      return 2;
    }
    console.error(noFiles("emit", roots));
    return 2;
  }

  // The candidate list itself, for anyone who has to look at what the scanner found
  // rather than at the stylesheet it wrapped them in. The documented way to answer
  // "did it see my class?" was reading escaped selectors out of the built CSS.
  if (options.json) {
    const body = jsonResult("emit", 0, {
      files: files.length,
      classes: classes.map((cls) => ({
        class: cls,
        files: shown(sources?.get(cls), options.cwd),
      })),
    });
    if (options.out === undefined) {
      console.log(body);
      return 0;
    }

    const path = isAbsolute(options.out) ? options.out : resolve(options.cwd, options.out);
    const where = relative(options.cwd, path) || path;
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, body, "utf8");
    // An acknowledgement, in JSON. This was the one `--json` path in the whole binary
    // that answered in prose, so `emit --out … --json | jq -e .ok` failed to parse on a
    // run that exited 0 — which reads as a broken pipeline rather than a pass.
    console.log(
      jsonResult("emit", 0, { files: files.length, classes: classes.length, out: posix(where) }),
    );
    // `--json` changes *what emit produces*, not just how it prints: the file holds the
    // candidate list, not a stylesheet. Naming it `.css` and importing it is the shape
    // where that difference costs every runtime-built class its rule, silently — which is
    // the failure this package exists to prevent, so it is worth a line on stderr where
    // it cannot break the JSON on stdout.
    if (/\.css$/i.test(where)) {
      console.error(
        `[tailess] ${where} holds the candidate list because of --json, not a stylesheet — ` +
          "importing it into your CSS enumerates nothing. Drop --json to write the " +
          "stylesheet, or name the file .json.",
      );
    }
    return 0;
  }

  const css = buildPrelude(classes, { configures });
  const note = emitted(classes, files);

  if (options.out === undefined) {
    // The stylesheet on stdout so it can be piped; the note on stderr so it is not
    // mixed into the thing being piped.
    console.error(`${note} to stdout.`);
    process.stdout.write(css);
    return 0;
  }

  const path = isAbsolute(options.out) ? options.out : resolve(options.cwd, options.out);
  // Renamed over, not written in place: a `tailwindcss --watch` reading it mid-write would
  // build from half a list.
  await writeAtomically(path, css);
  console.log(`${note} written to ${relative(options.cwd, path) || path}.`);
  // A library's own build is the one place that sees the stylesheet it ships beside this
  // file, so this is where a misplaced `@import` of it gets said.
  for (const dropped of await droppedLists(path)) {
    console.error(droppedNote(dropped, path, classes.length, options.cwd));
  }
  if (options.watch) return keepEmitting(options, roots, path, css, signal ?? untilStopped());
  return 0;
}

/** `tailess check` — compile the project for real and look. */
async function runCheck(options: Options): Promise<number> {
  const roots = rootsFor(options);
  const quiet = options.json;
  const say = (message: string): void => {
    if (!quiet) console.log(message);
  };
  const complain = (message: string): void => {
    if (!quiet) console.error(message);
  };
  /** Print the JSON form, if that is what was asked for, and hand back the exit code. */
  const finish = (code: number, body: Record<string, unknown>): number => {
    if (quiet) console.log(jsonResult("check", code, body));
    return code;
  };

  const entries = options.css
    ? [isAbsolute(options.css) ? options.css : resolve(options.cwd, options.css)]
    : await findEntries(roots, options.ignore);

  if (entries.length === 0) {
    complain(
      "[tailess] no Tailwind entry stylesheet found. Pass one with --css, or point " +
        "--content at the directory that holds it.",
    );
    return finish(2, { error: "no-stylesheet", roots: shown(roots, options.cwd) });
  }

  // A mistyped --css surfaced as Node's own "ENOENT: … open '…'" (or "EISDIR" for a
  // folder), under a JSON error of "crashed" — which reads as a bug in the gate, not a
  // typo in the command.
  if (options.css !== undefined) {
    const [css] = entries as [string];
    if (
      !(await stat(css).then(
        (info) => info.isFile(),
        () => false,
      ))
    ) {
      complain(
        `[tailess] --css ${options.css} is not a file. Pass the stylesheet that imports ` +
          "Tailwind, or leave --css out to find it.",
      );
      return finish(2, { error: "no-stylesheet", css: posix(relative(options.cwd, css) || css) });
    }
  }

  // What the build wrote, read before anything compiles. Nothing there, or nothing that is
  // CSS, leaves nothing to compare with: a mistake in the command, or a build not yet run,
  // and a gate that compared against nothing would pass every class.
  let built: Built | undefined;
  const dist =
    options.dist === undefined
      ? undefined
      : isAbsolute(options.dist)
        ? options.dist
        : resolve(options.cwd, options.dist);
  if (dist !== undefined) {
    built = await readBuilt(dist);
    if (built === undefined || built.files.length === 0) {
      complain(
        built === undefined
          ? `[tailess] --dist ${options.dist} does not exist. Build first, then point --dist ` +
              "at what the build writes: dist, build, .next."
          : `[tailess] --dist ${options.dist} holds no CSS: no .css file, and no page with a ` +
              "<style> block. Build first, or point --dist at where the build writes its " +
              "stylesheets.",
      );
      return finish(2, { error: "no-dist-css", dist: posix(relative(options.cwd, dist) || dist) });
    }
  }

  const scanned = await collect({
    ...scanOptions(options, roots),
    provenance: true,
  });
  const { classes, files } = scanned;
  // The checks both plugins run over the stylesheet itself — a `@theme` that removes a
  // breakpoint, a `@custom-variant` — which a build under `diagnostics: "error"` fails
  // on. `--strict` is documented as the one gate covering both, and never ran them.
  const fromCss: FileDiagnostic[] = [];
  // Every class the stylesheets add that the default merge misreads, for the source
  // findings it explains: see `explainMisreads`.
  const misread: Misread[] = [];
  // The prefix each stylesheet imports Tailwind with, where it says so in an `@import`.
  const imported = new Map<string, string>();
  for (const entry of entries) {
    const css = await readFile(entry, "utf8").catch(() => undefined);
    if (css === undefined) continue;
    const theme = await collectTheme(css, entry);
    if (theme.prefix !== undefined) imported.set(entry, theme.prefix);
    const own = misreadClasses(theme.tokens, theme.utilities);
    misread.push(...own);
    for (const found of [
      ...themeDiagnostics(
        theme.breakpoints,
        theme.variants,
        theme.prefix,
        scanned.keys,
        scanned.prefixes,
      ),
      ...mergeDiagnostics(own, scanned.ownMerge),
    ]) {
      fromCss.push({ ...found, file: entry });
    }
  }
  const diagnostics = [...explainMisreads(scanned.diagnostics, misread), ...fromCss];
  // A note — a variant or breakpoint the project added, a width moved, a class the
  // default merge misreads — describes CSS that works, and fails nothing here any more
  // than it does in the build.
  const failing = diagnostics.filter((d) => d.informational !== true).length;
  const asJson = diagnostics.map((d) => ({
    kind: d.kind,
    file: posix(relative(options.cwd, d.file) || d.file),
    message: d.message,
  }));

  // A gate that cannot say "I checked nothing" is worse than no gate: a mistyped
  // --content, or a monorepo task runner in the wrong directory, would otherwise
  // print a cheerful line and exit 0 forever after.
  if (files.length === 0) {
    complain(noFiles("check", roots));
    return finish(2, { error: "no-files", roots: shown(roots, options.cwd) });
  }

  // The checks the scanner can prove from the source alone. `tailess check` computed
  // them on the way past and used to drop them — and they are precisely the failures
  // compiling cannot find, since a class carrying an unusable value never reaches the
  // compiler to be found missing.
  reportDiagnostics(diagnostics, options.cwd, quiet ? "off" : "warn");

  // Said once more after compiling, when all that was found proves to be another library's.
  const nothingToCheck = (): number => {
    say(
      `[tailess] scanned ${files.length} file${files.length === 1 ? "" : "s"} and found ` +
        "no runtime-built classes — nothing to check.",
    );
    const failed = options.strict && failing > 0;
    return finish(failed ? 1 : 0, { checked: 0, files: files.length, diagnostics: asJson });
  };
  if (!(await buildsAny(scanned))) return nothingToCheck();

  // What the build wrote answers this for certain, either way: a guess from the config
  // would only fail a build whose output already proves the plugin ran.
  const unwired = built === undefined && (await pluginLooksUnwired(options.cwd, roots, entries));
  if (unwired) {
    complain(
      "[tailess] no build config here calls the plugin, so it may not be running at " +
        "all — in which case every variant class on the page is unstyled and " +
        "this check cannot see it: it scans your source itself rather than reading what " +
        'your build produced. Add tailess() to vite.config, or "tailess/postcss" to ' +
        'postcss.config before "@tailwindcss/postcss".',
    );
    if (options.strict) {
      // Nothing was compiled on this path, so `checked` has to say zero: reporting the
      // class count told a consumer reading it that a verification had happened.
      return finish(1, {
        error: "plugin-unwired",
        checked: 0,
        found: classes.length,
        diagnostics: asJson,
      });
    }
  }

  // Positive evidence, unlike the guess above. What the build wrote, when given, settles
  // this as well, and has been read instead.
  const first =
    built === undefined ? await tailwindFirstNear(options.cwd, roots, entries) : undefined;
  if (first) {
    const config = posix(relative(options.cwd, first.file) || first.file);
    complain(
      `[tailess] ${config} compiles Tailwind with ${first.plugin} before PostCSS runs, so ` +
        '"tailess/postcss" never hands it the list, and no variant class on the page has CSS ' +
        "behind it. This check compiles your stylesheet itself, so it finds every class " +
        "styled all the same. `npx tailess doctor` says what to change, and `--dist` after a " +
        "build reads what the build wrote.",
    );
    if (options.strict) {
      return finish(1, {
        error: "tailwind-before-postcss",
        file: config,
        checked: 0,
        found: classes.length,
        diagnostics: asJson,
      });
    }
  }

  // Ask before compiling. A prefix the project never hands `configure()` fails every
  // candidate, so the report would be hundreds of classes under a heading blaming a moved
  // breakpoint — true only in the sense that everything is broken, and useless for
  // finding out why. The diagnostic above says why, and this stops on it.
  for (const [entry, prefix] of imported) {
    if (scanned.prefixes.includes(prefix)) continue;
    const stylesheet = posix(relative(options.cwd, entry) || entry);
    complain(
      `\n[tailess] nothing compiled: until the source calls configure({ prefix: ` +
        `"${prefix}" }) with the prefix written as a string, no class tailess builds can ` +
        `match a rule in ${stylesheet}.`,
    );
    return finish(1, { error: "unconfigured-prefix", prefix, stylesheet, diagnostics: asJson });
  }

  const compile = await loadCompiler(options.cwd);
  // A stylesheet that imports Tailwind with a prefix generates `tw:flex` rather than
  // `flex`, and resolves `tw:p-4` rather than `p-4`. Every prefix in play is offered both
  // ways, and the sentinel that comes back says which one a stylesheet has — so a prefix
  // only a v3 `@config` file sets, which is never read, is found as well.
  const prefixes = [...new Set([...scanned.prefixes, ...imported.values()])];
  const sentinel = (prefix: string): string =>
    prefix === "" ? utilitySentinel : `${prefix}:${utilitySentinel}`;
  const sentinels = ["", ...prefixes].map(sentinel);
  const probe = probeList(classes, prefixes);
  const utilities = [...utilityList(classes, prefixes), ...sentinels];

  // A class only has to work in *one* stylesheet — a project can have several, and a
  // component is styled by whichever one its page loads. So a class is broken only if
  // no entry has its rule — and only an entry that generates utilities at all has a say.
  const sheets: Array<CompiledSheet & Compiled> = [];
  const silent: string[] = [];
  // Compiling runs the project's `@plugin`s in this process, and some print — daisyUI's
  // banner goes through console.log. Under --json stdout is the one JSON object, so
  // anything they say goes to stderr for as long as they run.
  const guarded = quiet ? toStderr : <T>(task: () => Promise<T>): Promise<T> => task();
  await guarded(async () => {
    for (const entry of entries) {
      const source = await readFile(entry, "utf8");
      const compiler = await compile(source, { base: dirname(entry), loadModule, loadStylesheet });
      // In this order: `build` only ever adds, so each call returns everything offered
      // so far — what the stylesheet writes itself, then the bare utilities on top, then
      // every candidate. See `CompiledSheet` for why the check needs all three.
      const baseline = compiler.build([]);
      const bare = compiler.build(utilities);
      const css = compiler.build([...probe, ...sentinels]);
      const prefix = ["", ...prefixes].find((p) => hasRule(css, sentinel(p)));
      if (prefix !== undefined) sheets.push({ css, utilities: bare, baseline, prefix, compiler });
      else silent.push(entry);
    }
  });
  if (sheets.length === 0) {
    complain(
      `[tailess] ${shown(silent, options.cwd).join(", ")} ` +
        `${silent.length === 1 ? "generates" : "generate"} no Tailwind utilities — not even ` +
        `"${utilitySentinel}" — so there is nothing to check against. Point --css at the ` +
        "stylesheet that imports Tailwind for the app. If it does, it sets a prefix — a v3 " +
        "@config file can — that no configure({ prefix }) in the source names.",
    );
    return finish(2, { error: "no-utilities", stylesheets: shown(silent, options.cwd) });
  }
  const { broken: unstyled, styled } = judgeAcross(classes, sheets);
  const { broken, sources } = await guarded(() => ownBroken(unstyled, scanned, prefixes, sheets));
  // Every class that compiles here, and has no rule in what the build wrote. It had no
  // reason to write one that only a README or a comment mentions.
  const unwritten = built === undefined ? [] : styled.filter((cls) => !built.has(cls));
  const running = await builtBy(scanned, new Set(unwritten), () => true);
  const missing = unwritten.filter((cls) => running.has(cls));
  // Neither those nor what another library's call only seemed to build have been checked.
  const checked =
    classes.length - (unstyled.length - broken.length) - (unwritten.length - missing.length);
  if (checked === 0) return nothingToCheck();
  const distShown = dist === undefined ? "" : posix(relative(options.cwd, dist) || dist);

  const brokenJson = broken.map((b) => ({
    class: b.candidate,
    utility: b.utility,
    files: shown(sources.get(b.candidate), options.cwd),
    ...(b.prefix ? { prefix: b.prefix } : {}),
  }));
  const summary = {
    checked,
    files: files.length,
    stylesheets: shown(entries, options.cwd),
    broken: brokenJson,
    diagnostics: asJson,
    ...(unwired
      ? { warning: "plugin-unwired" }
      : first
        ? { warning: "tailwind-before-postcss" }
        : {}),
    ...(built
      ? {
          dist: distShown,
          built: shown(built.files, options.cwd),
          missing: missing.map((cls) => ({
            class: cls,
            files: shown(running.get(cls), options.cwd),
          })),
        }
      : {}),
  };

  if (broken.length === 0 && missing.length === 0) {
    const against = built ? ` and the CSS your build wrote to ${distShown}` : "";
    say(
      `[tailess] ${checked} runtime-built classes checked against ` +
        `${entries.length} stylesheet${entries.length === 1 ? "" : "s"}${against} — every one ` +
        "has CSS.",
    );
    if (options.strict && failing > 0) {
      complain(
        `\n[tailess] --strict: ${failing} build-time ` +
          `diagnostic${failing === 1 ? "" : "s"} above.`,
      );
      return finish(1, summary);
    }
    return finish(0, summary);
  }

  if (broken.length > 0) reportBroken(broken, checked, options, sources, complain);
  if (missing.length > 0) {
    if (broken.length > 0) complain("");
    complain(
      `[tailess] ${missing.length} of ${styled.length} classes that compile here have no rule ` +
        `in the CSS your build wrote to ${distShown}:\n`,
    );
    const listed = options.max > 0 ? missing.slice(0, options.max) : missing;
    for (const cls of listed) {
      const where = shown(running.get(cls), options.cwd);
      complain(where.length ? `  ${cls}\n    ${where.join(", ")}` : `  ${cls}`);
    }
    if (listed.length < missing.length) {
      complain(`  …and ${missing.length - listed.length} more. Pass --max 0 to list them all.`);
    }
    complain(
      "\nSo your build never handed Tailwind tailess's list. Nothing runs the plugin, or " +
        "Tailwind compiled the stylesheet before it ran (@tailwindcss/vite without tailess() " +
        "beside it, Rsbuild's pluginTailwindcss and the @tailwindcss/webpack loader all do), " +
        `or ${distShown} is older than the source. \`npx tailess doctor\` reads the wiring.`,
    );
  }
  return finish(1, summary);
}

/** The classes whose utility resolves and whose variant does not, listed. */
function reportBroken(
  broken: readonly BrokenClass[],
  total: number,
  options: Options,
  sources: ReadonlyMap<string, string[]>,
  complain: (message: string) => void,
): void {
  complain(
    `[tailess] ${broken.length} of ${total} runtime-built classes reach the ` +
      "element with no rule behind them:\n",
  );
  // `--max 0` means all of them: on a `@theme` that moved a breakpoint the list is the
  // whole project, and truncating it is what sends the reader to grep instead.
  const listed = options.max > 0 ? broken.slice(0, options.max) : broken;
  for (const { candidate, utility, prefix } of listed) {
    const where = shown(sources.get(candidate), options.cwd);
    complain(
      `  ${candidate}\n` +
        (where.length ? `    ${where.join(", ")}\n` : "") +
        (prefix
          ? `    "${utility}" resolves, but this class does not start with the "${prefix}:" ` +
            `your CSS imports Tailwind with. Put "${prefix}:" in front of the class where ` +
            "the source writes it."
          : `    "${utility}" resolves on its own, so the variant is what fails.`),
    );
  }
  if (listed.length < broken.length) {
    complain(`  …and ${broken.length - listed.length} more. Pass --max 0 to list them all.`);
  }
  // A class missing the prefix has said what is wrong with it; this is about the others.
  if (broken.some((one) => !one.prefix)) {
    complain(
      "\nUsually a @theme that moved a breakpoint, a variant your CSS redefines, or an " +
        "arbitrary value Tailwind rejects.",
    );
  }
}

/**
 * Run a parsed command. `signal` is what stops `emit --watch`; without one it runs until
 * Ctrl+C or a terminate signal, which is what the binary wants.
 */
export async function run(options: Options, signal?: AbortSignal): Promise<number> {
  if (options.command === "emit") return runEmit(options, signal);
  if (options.command === "doctor") return runDoctor(options.cwd, options.json);
  if (options.command === "init") return runInit(options.cwd, options.write, options.json);
  return runCheck(options);
}
