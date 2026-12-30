/// <reference types="node" />
import { existsSync } from "node:fs";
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
import { asRunHere, packageFolder, packageNameIn } from "../extract/packages.js";
import { readPackage, readText } from "../extract/read.js";
import { maskLiterals } from "../extract/scan.js";
import { atRulesIn } from "../integration/css.js";
import { buildPrelude } from "../integration/inject.js";
import { explainMisreads, type Misread } from "../integration/merge.js";
import { readTheme, themeNotes } from "../integration/notes.js";
import { readSheet } from "../integration/reach.js";
import { reportDiagnostics } from "../integration/report.js";
import { entriesIn, shareOf } from "../integration/share.js";
import { writeAtomically } from "../integration/sidecar.js";
import { type ImportResolver, packageOf, readImport } from "../integration/stylesheet.js";
import { hasSelector } from "../internal/selector.js";
import { type Aliases, aliasesIn, type LostImport, lostNotes } from "./aliases.js";
import { buildFiles, buildFolders, namesPlugin, runsEmit } from "./buildfiles.js";
import { builtByCli } from "./cli.js";
import { type Built, readBuilt } from "./dist.js";
import { buildsAny, type Compiled, ownBroken } from "./foreign.js";
import { type DroppedList, droppedLists } from "./imports.js";
import { type AsWritten, asWritten, emittedList } from "./list.js";
import { inside, nonCode } from "./read.js";
import { type Command, commands, jsonResult } from "./result.js";
import {
  findHost,
  type Idle,
  idleNote,
  parentPostcss,
  readBundler,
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

export const help = asRunHere(`tailess — prove every class tailess builds has CSS behind it.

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
  --strict              also fail on what is otherwise printed and does not affect the
                        exit code: the build-time diagnostics, a config that does not
                        run the plugin, a list on disk that lacks a class. (check only)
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
  1  a class reaches the element with no rule behind it — every one of them, where
     the CSS has a Tailwind prefix() that no configure({ prefix }) names
  2  nothing could be checked — no stylesheet that generates utilities, an @import
     that leads nowhere, no files scanned, no CSS under --dist, or a bad option`);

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

/** Find and read what an `@import` in a stylesheet in `base` names; see {@link readImport}. */
async function loadStylesheet(id: string, base: string, aliases: ImportResolver) {
  const found = await readImport(id, join(base, "_"), aliases);
  if (found === undefined) throw new Error(`could not resolve "${id}" from ${base}`);
  return { base: dirname(found.file), path: found.file, content: found.css };
}

/**
 * The file beside that `@import "theme.css"`, with no dot, is to Vite. Tailwind's own resolver
 * looks for a package of that name, so `check` gave up on a project that builds. Everything
 * else is left to that resolver, but for an alias.
 */
async function besideIt(id: string, base: string): Promise<string | undefined> {
  if (id.startsWith(".") || packageFolder(packageNameIn(id), base)) return undefined;
  return (await readImport(`./${id}`, join(base, "_")))?.file;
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
async function loadModule(id: string, base: string, aliases: ImportResolver) {
  const from = join(base, "_");
  let resolved: string;
  try {
    const path = (await aliases(id, from)) ?? (id.startsWith(".") ? resolve(base, id) : id);
    resolved = createRequire(from).resolve(path);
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
interface Compiler {
  build(candidates: string[]): string;
  /** Where Tailwind looks for classes: what `source(…)` on its `@import` says, or `null`. */
  root?: "none" | null | { base: string; pattern: string };
  /** The files the stylesheet's own `@source`s add, and leave out. */
  sources?: Array<{ base: string; pattern: string; negated: boolean }>;
}

/** Compiles the text `css` of the stylesheet `entry`. */
type Compile = (css: string, entry: string) => Promise<Compiler>;

/** `compile()` from `tailwindcss`, which reads no file by itself. */
type BareCompile = (
  css: string,
  options: {
    base: string;
    loadModule: (id: string, base: string) => ReturnType<typeof loadModule>;
    loadStylesheet: (id: string, base: string) => ReturnType<typeof loadStylesheet>;
  },
) => Promise<Compiler>;

/** `compile()` from `@tailwindcss/node`, the host `@tailwindcss/postcss` and `/vite` run. */
type NodeHostCompile = (
  css: string,
  options: {
    base: string;
    onDependency: (path: string) => void;
    customCssResolver: (id: string, base: string) => Promise<string | undefined>;
    customJsResolver: (id: string, base: string) => Promise<string | undefined>;
  },
) => Promise<Compiler>;

/**
 * What a project installs to compile Tailwind, each of which brings Tailwind's own packages
 * along. The CLI is a binary alone, with nothing to resolve but its manifest.
 */
const compilers = [
  "@tailwindcss/postcss",
  "@tailwindcss/vite",
  "@tailwindcss/cli/package.json",
  "@tailwindcss/webpack",
  "@rsbuild/plugin-tailwindcss",
];

/**
 * Where the project keeps `name`, one of Tailwind's own packages: installed directly, or as
 * the dependency of one of the {@link compilers}, where a strict package manager leaves it.
 */
function tailwindPackage(cwd: string, name: string): string | undefined {
  const from = createRequire(join(cwd, "_"));
  for (const via of [undefined, ...compilers]) {
    try {
      return (via === undefined ? from : createRequire(from.resolve(via))).resolve(name);
    } catch {
      // Not there. The next one may have it.
    }
  }
  return undefined;
}

/**
 * Tailwind's own Node host, when the project has one.
 *
 * It resolves `@import`, `@plugin` and `@config` exactly as the build does: `import`
 * conditions for an ESM-only plugin, `style` conditions for a stylesheet, and TypeScript
 * through its own loader rather than whatever the running Node happens to strip. The
 * gate answering for a different resolver than the build is how it came to exit 2 on an
 * ESM-only plugin the build loaded fine.
 */
async function loadNodeHost(cwd: string): Promise<NodeHostCompile | undefined> {
  const entry = tailwindPackage(cwd, "@tailwindcss/node");
  if (entry === undefined) return undefined;
  const mod = (await import(pathToFileURL(entry).href)) as {
    compile?: unknown;
    default?: { compile?: unknown };
  };
  const compile = mod.compile ?? mod.default?.compile;
  return typeof compile === "function" ? (compile as NodeHostCompile) : undefined;
}

/**
 * Which of `wanted` stand written out in the source, where Tailwind finds them itself and
 * needs nobody's list: `className="md:p-4"` on one page styles the `ss({ md: "p-4" })` on
 * another.
 *
 * Asked of Tailwind's own scanner, which reads the files the build would: what `source(…)`
 * and `@source` name, or all of `base` that git does not ignore. Where that cannot be
 * loaded, as with Bun's own copy of Tailwind, the words of `files`, which this check has
 * scanned, and of the pages and notes in `base` come near enough.
 */
async function writtenOut(
  wanted: readonly string[],
  { root, sources = [] }: Compiler,
  base: string,
  files: readonly string[],
  cwd: string,
): Promise<Set<string>> {
  const found = (all: ReadonlySet<string>) => new Set(wanted.filter((cls) => all.has(cls)));
  const entry = tailwindPackage(cwd, "@tailwindcss/oxide");
  if (entry !== undefined) {
    const own = root === "none" ? [] : [{ ...(root ?? { base, pattern: "**/*" }), negated: false }];
    try {
      const mod = (await import(pathToFileURL(entry).href)) as {
        default: { Scanner: new (options: object) => { scan(): string[] } };
      };
      return found(new Set(new mod.default.Scanner({ sources: [...own, ...sources] }).scan()));
    } catch {
      // No binary for this platform, or a version that is asked some other way.
    }
  }
  const words = new Set<string>();
  const pages = await collect({ roots: [base], extensions: ["html", "md", "txt"] });
  for (const file of [...files, ...pages.files]) {
    for (const word of ((await readText(file)) ?? "").split(/[\s"'`]+/)) words.add(word);
  }
  return found(words);
}

/** Whether the project has its packages in Yarn's Plug'n'Play, and this runs without it. */
function outsidePnp(cwd: string): boolean {
  if (process.versions.pnp) return false;
  for (let dir = cwd; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".pnp.cjs"))) return true;
    if (dirname(dir) === dir) return false;
  }
}

/**
 * Load Tailwind from the project being checked, not from tailess' own tree.
 *
 * `tailwindcss` is the host's, exactly as it is for the plugins — resolving it from
 * here would check tailess' devDependency against the consumer's source. Tailwind's own
 * Node host is preferred when it is there; the bare compiler, with the loaders in this
 * file, is what is left for a project that has none.
 */
async function loadCompiler(cwd: string, aliases: Aliases): Promise<Compile> {
  const req = createRequire(join(cwd, "_"));
  let entry: string;
  try {
    entry = req.resolve("tailwindcss");
  } catch {
    throw new Error(
      outsidePnp(cwd)
        ? "tailwindcss cannot be found: this project keeps its packages in Yarn's Plug'n'Play, " +
            "which npx does not load. Run `yarn tailess check` instead."
        : "tailwindcss is not installed here, so there is nothing to compile against",
    );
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
  if (host) {
    return (css, entry) =>
      host(css, {
        base: dirname(entry),
        onDependency: () => {},
        customCssResolver: async (id, base) =>
          (await aliases.from(entry)(id, join(base, "_"))) ?? besideIt(id, base),
        customJsResolver: async (id, base) => aliases.moduleFrom(entry)(id, join(base, "_")),
      });
  }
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
  return (css, entry) =>
    (compile as BareCompile)(css, {
      base: dirname(entry),
      loadModule: (id, base) => loadModule(id, base, aliases.moduleFrom(entry)),
      loadStylesheet: (id, base) => loadStylesheet(id, base, aliases.from(entry)),
    });
}

/** A local module a config pulls its plugin list from, which this cannot always follow. */
const localImport =
  /^[ \t]*import\b[^;]*?["'](\.[^"'\n]*)["']|\brequire\(\s*["'](\.[^"'\n]*)["']/gm;

/**
 * The build config of the project when nothing in it mentions tailess.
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
 */
async function pluginLooksUnwired(
  cwd: string,
  roots: readonly string[],
): Promise<Config | undefined> {
  const own = await configIn(cwd);
  if (own) return own.wired ? undefined : own;
  const found: Config[] = [];
  for (const root of roots) {
    for (let dir = root; inside(cwd, dir) && dir !== cwd; dir = dirname(dir)) {
      const config = await configIn(dir);
      if (config === undefined) continue;
      found.push(config);
      break;
    }
  }
  // No config at all means this is not a project root worth guessing about.
  return found.some(({ wired }) => wired) ? undefined : found[0];
}

/** The build config of one folder, read for the plugin. */
interface Config {
  /** Whether it wires the plugin in, or may. */
  wired: boolean;
  /** The files that were read to say so. */
  files: string[];
  /** A PostCSS config beside them that the build never reads. */
  idle?: Idle;
}

/** What the build config in `dir` says of the plugin, or `undefined` where there is none. */
async function configIn(dir: string): Promise<Config | undefined> {
  const host = await findHost(dir);
  const bundler = host.kind === "vite" ? undefined : await readBundler(dir, host);
  if (bundler) {
    const { file, state, ...rest } = bundler;
    const files = host.kind === "postcss" ? [file, host.file] : [file];
    return { wired: state === "wired" || state === "unknown", files, ...rest };
  }
  if (host.kind === "unknown") return undefined;
  const { state } = await readWiring(host);
  // "postcss": a Vite project wired through its PostCSS config, which builds every class.
  let wired = state === "wired" || state === "unknown" || state === "postcss";
  // A config that builds its plugin list somewhere else — `import base from
  // "./vite.base.js"`, the shape every monorepo and shared preset has — may do it
  // through a package this cannot read, and concluding "unwired" there failed a
  // correctly wired project under `--strict`. A guess that cannot see the whole config
  // has to abstain. `./package.json`, read for a version or a dependency list, holds no
  // plugins, and abstaining for it passed a project nothing wires.
  for (const match of maskLiterals(host.source).matchAll(localImport)) {
    wired ||= !nonCode.test(match[1] ?? match[2] ?? "");
  }
  const files = [host.file];
  if (host.kind === "vite" && host.postcss) files.push(host.postcss.file);
  return { wired, files, ...(host.kind === "vite" && host.idle ? { idle: host.idle } : {}) };
}

/**
 * Whether anything may hand Tailwind the list, or write it again, while `entries` are built.
 *
 * This is asked where the files already say that a build has a stylesheet alone to go by,
 * and `--strict` fails on the answer. So it looks for any reason to doubt that: a config
 * that wires the plugin or may, and another build file that names a plugin or runs `tailess
 * emit`, be it a script that a `package.json` runs or a workflow of the project's.
 */
async function handedOver(
  cwd: string,
  roots: readonly string[],
  entries: readonly string[],
): Promise<boolean> {
  const dirs = await buildFolders(cwd, roots, entries);
  const above = await parentPostcss(cwd);
  if (above) dirs.add(dirname(above.file));

  for (const dir of dirs) {
    // A config above builds something else, unless PostCSS finds it from here.
    const builds = inside(cwd, dir) || dir === (above && dirname(above.file));
    const config = builds ? await configIn(dir) : undefined;
    // Whatever PostCSS lists comes too late where a plugin has compiled Tailwind before it.
    if (config?.wired && (await tailwindFirst(dir)) === undefined) return true;
    // Its scripts have been read, and what else it holds may run one: wireit, lint-staged.
    const { scripts, ...manifest } = await readPackage(dir);
    if (runsEmit.test(JSON.stringify(manifest))) return true;
    for await (const { file, text } of buildFiles(dir)) {
      // In a config that has been read, an import nothing calls hands over nothing.
      if (config?.files.includes(file)) continue;
      if (runsEmit.test(text) || (builds && namesPlugin.test(text))) return true;
    }
  }
  return false;
}

/**
 * A bundler plugin that compiles Tailwind before PostCSS runs, in the config that decides
 * this project's build: the working directory's, or one above a `--content` root inside
 * it, where a monorepo keeps them.
 *
 * Not a guess, unlike {@link pluginLooksUnwired}: it answers only for a plugin that cannot
 * run after tailess.
 */
async function tailwindFirstNear(
  cwd: string,
  roots: readonly string[],
): Promise<TailwindFirst | undefined> {
  const dirs = [cwd];
  for (const root of roots) {
    for (let dir = root; inside(cwd, dir) && dir !== cwd; dir = dirname(dir)) dirs.push(dir);
  }
  for (const dir of new Set(dirs)) {
    const first = await tailwindFirst(dir);
    if (first !== undefined) return first;
  }
  return undefined;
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

/** A stylesheet, compiled, and the file it was. */
type Sheet = CompiledSheet & Compiled & { entry: string; compiler: Compiler };

/**
 * Those of `styled` that have their CSS in this check and will have none in the build, where
 * the stylesheets in `written` are all the build has to go by: see {@link asWritten}. And
 * those of `written` that this goes for, without the ones another build may hand the list to.
 * One in `byCli` has no other build.
 *
 * The check offers Tailwind every class itself. So a list `tailess emit` wrote last week, or
 * an empty one, passed for a complete one, and every class added since was reported to have
 * CSS that nothing would generate.
 */
async function unlisted(
  options: Options,
  roots: readonly string[],
  written: readonly AsWritten[],
  byCli: ReadonlyMap<string, unknown>,
  styled: readonly string[],
  sheets: readonly Sheet[],
  files: readonly string[],
): Promise<{ classes: string[]; alone: readonly AsWritten[] }> {
  const { cwd } = options;
  const without = (alone: readonly AsWritten[]): string[] => {
    const own = new Set(alone.map(({ stylesheet }) => stylesheet));
    return styled.filter(
      (cls) =>
        !sheets.some(({ entry, css, baseline = css }) =>
          hasSelector(own.has(entry) ? baseline : css, cls),
        ),
    );
  };
  let alone = written;
  let left = without(alone);
  const others = written.flatMap(({ stylesheet }) => (byCli.has(stylesheet) ? [] : [stylesheet]));
  if (left.length > 0 && others.length > 0 && (await handedOver(cwd, roots, others))) {
    alone = written.filter(({ stylesheet }) => byCli.has(stylesheet));
    left = without(alone);
  }
  for (const { stylesheet, base } of alone) {
    const sheet = sheets.find(({ entry }) => entry === stylesheet);
    if (sheet === undefined || left.length === 0) continue;
    // Where the build runs, which is the folder Tailwind looks for classes in.
    const own = (await packageOf(stylesheet)) ?? cwd;
    const root = base ?? (inside(cwd, own) ? own : cwd);
    const out = await writtenOut(left, sheet.compiler, root, files, cwd);
    left = left.filter((cls) => !out.has(cls));
  }
  return { classes: left, alone };
}

/** The one of `written` to name for a class in `file`: a monorepo's apps have one each. */
function nearest(written: readonly AsWritten[], file: string): AsWritten | undefined {
  const shared = ({ stylesheet }: AsWritten): number => {
    const parts = file.split(sep);
    const other = stylesheet.split(sep).findIndex((part, i) => part !== parts[i]);
    return other === -1 ? parts.length : other;
  };
  return [...written].sort((a, b) => shared(b) - shared(a))[0];
}

/** `tailess check` — compile the project for real and look. */
async function runCheck(options: Options): Promise<number> {
  const roots = rootsFor(options);
  const quiet = options.json;
  const say = (message: string): void => {
    if (!quiet) console.log(asRunHere(message));
  };
  const complain = (message: string): void => {
    if (!quiet) console.error(asRunHere(message));
  };
  /** Print the JSON form, if that is what was asked for, and hand back the exit code. */
  const finish = (code: number, body: Record<string, unknown>): number => {
    if (quiet) console.log(jsonResult("check", code, body));
    return code;
  };

  const aliases = aliasesIn(options.cwd, options.ignore);
  const project = { ...scanOptions(options, [options.cwd, ...roots]), aliases: aliases.from };
  const entries = options.css
    ? [isAbsolute(options.css) ? options.css : resolve(options.cwd, options.css)]
    : await entriesIn({ ...project, roots });
  /** The imports that lead nowhere and stop this check, said once more in its JSON. */
  const unresolved = (lost: readonly LostImport[]) => {
    const where = (file: string): string => posix(relative(options.cwd, file) || file);
    // Each app of a monorepo asks for what a stylesheet they share imports. They are read side
    // by side, and a report has to be the same each time.
    const all = new Map<string, LostImport>();
    for (const one of lost) {
      const place = `${where(one.importer)}\n${one.specifier}`;
      const fits = new Set([...(all.get(place)?.fits ?? []), ...one.fits]);
      all.set(place, { ...one, fits: [...fits] });
    }
    const sorted = [...all].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, one]) => one);
    const notes = lostNotes(sorted, where).map((note) => `\n[tailess] ${note}`);
    if (notes.length > 0) complain(notes.join(""));
    return sorted.map(({ specifier, importer, fits }) => ({
      import: specifier,
      stylesheet: where(importer),
      fits: fits.map(where).sort(),
    }));
  };

  if (entries.length === 0) {
    complain(
      "[tailess] no Tailwind entry stylesheet found. Pass one with --css, or point " +
        "--content at the directory that holds it.",
    );
    const lost = unresolved(aliases.lost);
    return finish(2, {
      error: "no-stylesheet",
      roots: shown(roots, options.cwd),
      ...(lost.length > 0 ? { unresolved: lost } : {}),
    });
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
    const theme = await readTheme(css, entry, aliases.from(entry));
    if (theme.prefix !== undefined) imported.set(entry, theme.prefix);
    misread.push(...theme.misread);
    fromCss.push(...themeNotes(theme, entry, scanned));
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

  // An entry that imports what `tailess emit` writes hands Tailwind the list itself, which
  // needs no plugin, and works beside one that compiles Tailwind first. Without this,
  // `--strict` failed every project on that route with a config beside it. What the file
  // holds is another question, asked once the stylesheets have compiled.
  const emitted = built === undefined && (await emittedList(entries, aliases.from)) !== undefined;

  // Tailwind's CLI runs no plugin, so where it alone compiles the stylesheets no config here
  // says anything of the build, wired or not. The list each imports is what it has.
  const byCli = built ? new Map() : await builtByCli(entries, options.cwd, roots);
  const read = built === undefined && !emitted && entries.some((entry) => !byCli.has(entry));

  // What the build wrote answers this for certain, either way: a guess from the config
  // would only fail a build whose output already proves the plugin ran.
  const unwired = read ? await pluginLooksUnwired(options.cwd, roots) : undefined;
  if (unwired) {
    const where = (file: string): string => posix(relative(options.cwd, file) || file);
    complain(
      "[tailess] no build config here calls the plugin, so it may not be running at " +
        "all — in which case every variant class on the page is unstyled and " +
        "this check cannot see it: it scans your source itself rather than reading what " +
        `your build produced.${idleNote(unwired.idle, where)} ` +
        'Add tailess() to vite.config, or "tailess/postcss" to ' +
        'postcss.config before "@tailwindcss/postcss". `npx tailess doctor` says which.',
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
  const first = read ? await tailwindFirstNear(options.cwd, roots) : undefined;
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

  const compile = await loadCompiler(options.cwd, aliases);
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
  // One whose pages are told from the others' has that say on the classes of its own: a rule
  // in the CSS of the admin area does nothing for a page of the site.
  const classesFor = async (entry: string, source: string): Promise<Set<string> | undefined> => {
    const sheet = await readSheet(entry, atRulesIn(source), aliases.from(entry));
    const share = await shareOf(sheet, scanned, project);
    return share.classes.length === classes.length ? undefined : new Set(share.classes);
  };
  const sheets: Sheet[] = [];
  const silent: string[] = [];
  // Compiling runs the project's `@plugin`s in this process, and some print — daisyUI's
  // banner goes through console.log. Under --json stdout is the one JSON object, so
  // anything they say goes to stderr for as long as they run.
  const guarded = quiet ? toStderr : <T>(task: () => Promise<T>): Promise<T> => task();
  const compileAll = async (): Promise<void> => {
    for (const entry of entries) {
      const source = await readFile(entry, "utf8");
      const own = await classesFor(entry, source);
      const compiler = await compile(source, entry);
      // In this order: `build` only ever adds, so each call returns everything offered
      // so far — what the stylesheet writes itself, then the bare utilities on top, then
      // every candidate. See `CompiledSheet` for why the check needs all three.
      const baseline = compiler.build([]);
      const bare = compiler.build(utilities);
      const css = compiler.build([...probe, ...sentinels]);
      const prefix = ["", ...prefixes].find((p) => hasSelector(css, sentinel(p)));
      if (prefix === undefined) silent.push(entry);
      else sheets.push({ entry, css, utilities: bare, baseline, prefix, compiler, own });
    }
  };
  try {
    await guarded(compileAll);
  } catch (error) {
    // Tailwind stops at the first that it cannot find, and does not say which stylesheet has it.
    const lost = aliases.lost.filter(({ entry }) => entries.includes(entry));
    if (!lost.some(({ specifier }) => String(error).includes(specifier))) throw error;
    return finish(2, {
      error: "unresolved-import",
      unresolved: unresolved(lost),
      diagnostics: asJson,
    });
  }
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
  // With `--css` that can be fewer than there are.
  const asked = classes.filter((cls) => sheets.some(({ own }) => own?.has(cls) ?? true));
  const { broken: unstyled, styled } = judgeAcross(asked, sheets);
  const { broken, sources } = await guarded(() => ownBroken(unstyled, scanned, prefixes, sheets));
  // Every class that compiles here, and has no rule in what the build wrote. It had no
  // reason to write one that only a README or a comment mentions.
  const unwritten = built === undefined ? [] : styled.filter((cls) => !built.has(cls));
  const running = await builtBy(scanned, new Set(unwritten), () => true);
  const missing = unwritten.filter((cls) => running.has(cls));
  // And with no build to read, every one the build has to find in a file that lacks it.
  const written = built || unwired || first ? [] : await asWritten(entries, byCli, aliases.from);
  const lacking = await unlisted(options, roots, written, byCli, styled, sheets, files);
  const late = await guarded(() =>
    ownBroken(
      lacking.classes.map((candidate) => ({ candidate })),
      scanned,
      prefixes,
      sheets,
    ),
  );
  const [stale] = late.broken;
  const at = stale && nearest(lacking.alone, late.sources.get(stale.candidate)?.[0] ?? "");
  // Neither those nor what another library's call only seemed to build have been checked.
  const checked =
    asked.length - (unstyled.length - broken.length) - (unwritten.length - missing.length);
  if (checked === 0) return nothingToCheck();
  const distShown = dist === undefined ? "" : posix(relative(options.cwd, dist) || dist);

  const sheetAt = (at: number): string => sheets[at]?.entry ?? "";
  const brokenJson = broken.map((b) => ({
    class: b.candidate,
    utility: b.utility,
    files: shown(sources.get(b.candidate), options.cwd),
    ...(b.prefix ? { prefix: b.prefix } : {}),
    ...(b.sheet === undefined ? {} : { stylesheet: shown([sheetAt(b.sheet)], options.cwd)[0] }),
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
    ...(at
      ? {
          [options.strict ? "error" : "warning"]: at.list ? "list-out-of-date" : "no-list",
          stylesheet: posix(relative(options.cwd, at.stylesheet)),
          ...(at.list ? { list: posix(relative(options.cwd, at.list)) } : {}),
          missing: late.broken.map(({ candidate }) => ({
            class: candidate,
            files: shown(late.sources.get(candidate), options.cwd),
          })),
        }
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

  if (broken.length === 0 && missing.length === 0 && at === undefined) {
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

  if (broken.length > 0) reportBroken(broken, checked, options, sources, sheetAt, complain);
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
  if (at) {
    if (broken.length > 0) complain("");
    reportUnlisted(at, late.broken, late.sources, styled.length, options, complain);
    // A guess about the build, however much points to it: the script that writes the list
    // may be somewhere this did not look.
    if (broken.length === 0 && !options.strict) return finish(0, summary);
  }
  return finish(1, summary);
}

/** The classes no list gives the build, listed, with what would. */
function reportUnlisted(
  { stylesheet, list, script, watched }: AsWritten,
  missing: ReadonlyArray<{ candidate: string }>,
  sources: ReadonlyMap<string, string[]>,
  total: number,
  options: Options,
  complain: (message: string) => void,
): void {
  const where = (path: string): string => posix(relative(options.cwd, path) || path);
  const entry = where(stylesheet);
  complain(
    `[tailess] ${missing.length} of ${total} classes that compile here ` +
      (list === undefined
        ? `have no rule in what ${entry} compiles to on its own:\n`
        : `are not in ${where(list)}, the list ${entry} imports:\n`),
  );
  const listed = options.max > 0 ? missing.slice(0, options.max) : missing;
  for (const { candidate } of listed) {
    const files = shown(sources.get(candidate), options.cwd);
    complain(files.length ? `  ${candidate}\n    ${files.join(", ")}` : `  ${candidate}`);
  }
  if (listed.length < missing.length) {
    complain(`  …and ${missing.length - listed.length} more. Pass --max 0 to list them all.`);
  }
  const scan = [
    ["--content", options.content],
    ["--extensions", options.extensions],
    ["--ignore", options.ignore],
  ].flatMap(([flag, values]) => (values?.length ? [flag, String(values)] : []));
  const emit = (out: string): string =>
    ["tailess emit", ...scan, "--out", out]
      .map((word, i) => (i > 0 && /\s/.test(String(word)) ? `"${word}"` : word))
      .join(" ");
  const settled =
    "If your build does that where this cannot see it, build first and pass `--dist`, which " +
    "reads what the build wrote.";
  complain(
    list === undefined
      ? `\nThe "${script}" script compiles it with Tailwind's CLI, which runs no plugin, and it ` +
          "imports no list of these classes. Have `tailess emit` write one first, in the same " +
          "script, and @import it beside Tailwind:\n\n" +
          `  ${emit(where(join(dirname(stylesheet), "tailess.css")))}\n\n` +
          `  @import "tailwindcss";\n  @import "./tailess.css";\n\n${settled}`
      : "\nYour build has that file alone to go by: no config here calls the plugin, and no " +
          "package.json script writes the file again for a build" +
          (watched ? ` ("${watched}" does, with --watch, beside a dev server)` : "") +
          ". Run this ahead of Tailwind, in the script that builds your CSS:\n\n" +
          `  ${emit(where(list))}\n\n${settled}`,
  );
}

/** The classes whose utility resolves and whose variant does not, listed. */
function reportBroken(
  broken: readonly BrokenClass[],
  total: number,
  options: Options,
  sources: ReadonlyMap<string, string[]>,
  sheetAt: (at: number) => string,
  complain: (message: string) => void,
): void {
  complain(
    `[tailess] ${broken.length} of ${total} runtime-built classes reach the ` +
      "element with no rule behind them:\n",
  );
  // `--max 0` means all of them: on a `@theme` that moved a breakpoint the list is the
  // whole project, and truncating it is what sends the reader to grep instead.
  const listed = options.max > 0 ? broken.slice(0, options.max) : broken;
  for (const { candidate, utility, prefix, sheet } of listed) {
    const where = shown(sources.get(candidate), options.cwd);
    // Another stylesheet can have a rule for the class, and not be on the pages it is on.
    const by = sheet === undefined ? "on its own" : `in ${shown([sheetAt(sheet)], options.cwd)}`;
    complain(
      `  ${candidate}\n` +
        (where.length ? `    ${where.join(", ")}\n` : "") +
        (prefix
          ? `    "${utility}" resolves, but this class does not start with the "${prefix}:" ` +
            `your CSS imports Tailwind with. Put "${prefix}:" in front of the class where ` +
            "the source writes it."
          : `    "${utility}" resolves ${by}, so the variant is what fails.`),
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
