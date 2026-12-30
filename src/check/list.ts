/// <reference types="node" />
import { basename, dirname, isAbsolute, normalize, relative, resolve, sep } from "node:path";
import { collect } from "../extract/collect.js";
import { readPackage, readText } from "../extract/read.js";
import { importRulesIn } from "../integration/css.js";
import { isTailwindEntry, maxDepth } from "../integration/entry.js";
import type { Project } from "../integration/share.js";
import { packageOf, readStylesheet, remote } from "../integration/stylesheet.js";
import { markerProperty } from "../internal/marker.js";
import { repositoryOf } from "./read.js";

/**
 * The list `tailess emit` writes to a file, for a build that runs no plugin: Tailwind's own
 * CLI, Bun, Rspack's native CSS, Rsbuild's `pluginTailwindcss`.
 *
 * What such a build compiles is on disk. A stylesheet's `@import`s say which file holds the
 * list, and the `package.json` scripts whether a build writes it again first, so the two
 * are read together here.
 */

/** One command of a `package.json` script. */
export interface Command {
  /** The name of the script. */
  script: string;
  /** The folder of its `package.json`, which is where it runs. */
  dir: string;
  words: string[];
}

/**
 * The commands in `script`, as words. One quoted whole, which is how `concurrently` takes
 * them, is a command of its own as well.
 */
function commandsIn(script: string): string[][] {
  let words: string[] = [];
  const commands = [words];
  const part = /"((?:\\.|[^"\\])*)"|'([^']*)'|[;&|\r\n]+|[^\s"';&|]+/g;
  for (const [text, double, single] of script.matchAll(part)) {
    const quoted = double?.replace(/\\(["\\])/g, "$1") ?? single;
    if (quoted === undefined && /^[;&|\r\n]/.test(text)) {
      words = [];
      commands.push(words);
      continue;
    }
    words.push(quoted ?? text);
    if (quoted !== undefined && /\s/.test(quoted)) commands.push(...commandsIn(quoted));
  }
  return commands;
}

/** What a `package.json` holds, and the folder it is in. */
export interface Manifest {
  dir: string;
  manifest: Record<string, unknown>;
}

/**
 * The `package.json` in `dir` and in each folder above it, as far as its repository goes. One
 * above that is another project's.
 */
export async function manifestsAbove(dir: string): Promise<Manifest[]> {
  const found: Manifest[] = [];
  const top = await repositoryOf(dir);
  for (let at = resolve(dir); ; at = dirname(at)) {
    found.push({ dir: at, manifest: await readPackage(at) });
    if (at === top || dirname(at) === at) return found;
  }
}

/** Every command in the scripts of a `package.json`. */
export function commandsOf({ dir, manifest }: Manifest): Command[] {
  const found: Command[] = [];
  for (const [script, text] of Object.entries(manifest.scripts ?? {})) {
    if (typeof text !== "string") continue;
    for (const words of commandsIn(text)) found.push({ script, dir, words });
  }
  return found;
}

/** Every command in the scripts of the {@link manifestsAbove}. */
async function commandsAbove(dir: string): Promise<Command[]> {
  return (await manifestsAbove(dir)).flatMap(commandsOf);
}

/** A script that runs `tailess emit`. */
interface Emit {
  script: string;
  dir: string;
  /** The file it writes, or `undefined` where only running it would tell. */
  out: string | undefined;
  /** It keeps the file up to date beside a dev server, and writes nothing for a build. */
  watch: boolean;
}

/** `tailess`, `tailess@latest`, `./node_modules/.bin/tailess`, `…/tailess/dist/cli.js`. */
export const tailessBinary = /(?:^|[\\/])tailess(?:@[^\\/]+|[\\/]dist[\\/]cli\.js)?$/;

/** The `tailess emit` each of `commands` runs, where it runs one. */
export function emitsIn(commands: readonly Command[]): Emit[] {
  const found: Emit[] = [];
  for (const { script, dir, words } of commands) {
    const at = words.findIndex((word, i) => tailessBinary.test(word) && words[i + 1] === "emit");
    if (at === -1) continue;
    const flag = words.indexOf("--out", at);
    const out = flag === -1 ? undefined : words[flag + 1];
    // Piped to a file, named by a variable, or the candidates as JSON, which something else
    // goes on to read: where those end up is not in the script.
    const told = out !== undefined && !/[$%`]/.test(out) && !words.includes("--json");
    found.push({ script, dir, out: told ? out : undefined, watch: words.includes("--watch") });
  }
  return found;
}

/**
 * Whether `emit` writes `file`. A relative path counts from any folder above the file, as a
 * script may go there first: `cd apps/web && tailess emit --out src/tailess.css`.
 */
function writes({ out, dir }: Emit, file: string): boolean {
  if (out === undefined) return false;
  if (relative(resolve(dir, out), file) === "") return true;
  return !isAbsolute(out) && file.endsWith(sep + normalize(out));
}

/**
 * `tailwindcss`, `@tailwindcss/cli@latest`, `./node_modules/.bin/tailwindcss`, and the
 * binary that needs no Node: `./tailwindcss-linux-x64`.
 */
const tailwindBinary =
  /(?:^|[\\/])(?:tailwindcss(?:-(?:linux|macos|windows)-[\w.-]+)?|@tailwindcss[\\/]cli)(?:@[^\\/]+)?$/;

/** The files a command has Tailwind's CLI read and write. */
export interface CliRun {
  input: string;
  output?: string;
}

/** What `command` has Tailwind's CLI do, or `undefined` where it runs something else. */
export function cliRun({ dir, words }: Command): CliRun | undefined {
  const at = words.findIndex((word) => tailwindBinary.test(word));
  if (at === -1 || words.some((word) => word.startsWith("--cwd"))) return undefined;
  const given = words.slice(at + 1);
  const file = (flag: RegExp): string | undefined => {
    const found = given.findIndex((word) => flag.test(word));
    const path = found === -1 ? undefined : (given[found]?.split("=")[1] ?? given[found + 1]);
    return path === undefined ? undefined : resolve(dir, path);
  };
  const input = file(/^(?:-i|--input)(?:=|$)/);
  if (input === undefined) return undefined;
  const output = file(/^(?:-o|--output)(?:=|$)/);
  return { input, ...(output === undefined ? {} : { output }) };
}

/**
 * The one of `commands` that compiles `stylesheet` with Tailwind's CLI, if one does.
 *
 * v4's CLI runs no PostCSS and no plugin of a bundler's, so nothing adds a class to what the
 * stylesheet holds and what Tailwind finds in the source.
 */
function cliCommand(commands: readonly Command[], stylesheet: string): Command | undefined {
  return commands.find((command) => {
    const input = cliRun(command)?.input;
    return input !== undefined && relative(input, stylesheet) === "";
  });
}

/** Names what a command writes, which has nothing to say of how it came to be. */
const outputFlag = /^(?:-[od]|--(?:out|dist|dest)[\w-]*|--dir)(?=$|=)/i;

/**
 * The folders of the files that `package.json` scripts name, in and above those of
 * `stylesheets`: `scripts` for `node scripts/build.mjs`, which may run `tailess emit`
 * itself, and `config` for `vite build --config config/vite.config.ts`.
 */
export async function scriptFolders(stylesheets: readonly string[]): Promise<Set<string>> {
  const folders = new Set<string>();
  for (const stylesheet of stylesheets) {
    for (const { dir, words } of await commandsAbove(dirname(stylesheet))) {
      for (const [i, word] of words.entries()) {
        if (outputFlag.test(word) || outputFlag.test(words[i - 1] ?? "")) continue;
        const path = word.slice(word.indexOf("=") + 1);
        if (!/[\\/]/.test(path) || path.includes("node_modules")) continue;
        if (/\.\w+$/.test(path)) folders.add(dirname(resolve(dir, path)));
      }
    }
  }
  return folders;
}

/** A file a stylesheet imports. `css` is `undefined` when it is not there to be read. */
interface Imported {
  file: string;
  css: string | undefined;
}

/**
 * The files `sheet` imports by path or by one of the `aliases`, and what those import in turn
 * while they are its own package's. Another package's stylesheet brings in that package's list,
 * for that package's classes, and none of this one's.
 */
export async function importedBy(sheet: string, aliases?: Project["aliases"]): Promise<Imported[]> {
  const found: Imported[] = [];
  const seen = new Set([resolve(sheet)]);
  const own = await packageOf(sheet);
  const follow = async (from: string, css: string, depth: number): Promise<void> => {
    for (const { specifier } of importRulesIn(css)) {
      // A URL is never a file `emit` wrote. Anything else is tried beside the stylesheet,
      // which is where a package name fails to be found, too.
      if (remote.test(specifier)) continue;
      const path = resolve(dirname(from), (await aliases?.(sheet)(specifier, from)) ?? specifier);
      const { file, css: text } = (await readStylesheet(path)) ?? {
        // Not there yet, and `@import "./theme"` is `theme.css`, as Tailwind resolves it.
        file: path.endsWith(".css") ? path : `${path}.css`,
        css: undefined,
      };
      if (seen.has(file)) continue;
      seen.add(file);
      found.push({ file, css: text });
      if (text !== undefined && depth > 0 && (await packageOf(file)) === own) {
        await follow(file, text, depth - 1);
      }
    }
  };
  const css = await readText(sheet);
  if (css !== undefined) await follow(sheet, css, maxDepth);
  return found;
}

/** True for a stylesheet `tailess emit` wrote. */
const holdsList = (css: string | undefined): boolean =>
  css?.includes(`${markerProperty}:1`) === true;

/** A stylesheet that imports the file `tailess emit` writes, and that file. */
export interface EmittedList {
  stylesheet: string;
  list: string;
  /** The script that writes it for a build, where there is one. */
  script?: string;
}

/**
 * The first of `stylesheets` that imports the file `tailess emit` writes, with that file, or
 * `undefined`. That file carries the list in the CSS itself, before anything compiles it,
 * so it works whatever compiles Tailwind: the route to keep a bundler plugin that runs
 * before PostCSS, and the route of a build that runs no plugin at all.
 *
 * It is known by the marker in it, or by the script that writes it: a project that leaves
 * the file out of git has none until its first build.
 */
export async function emittedList(
  stylesheets: readonly string[],
  aliases?: Project["aliases"],
): Promise<EmittedList | undefined> {
  for (const stylesheet of stylesheets) {
    const emits = emitsIn(await commandsAbove(dirname(stylesheet)));
    for (const { file, css } of await importedBy(stylesheet, aliases)) {
      const by = emits.filter((emit) => writes(emit, file));
      if (by.length === 0 && !holdsList(css)) continue;
      const script = by.find((emit) => !emit.watch)?.script;
      return { stylesheet, list: file, ...(script === undefined ? {} : { script }) };
    }
  }
  return undefined;
}

/**
 * Every stylesheet under `cwd` the scanner would read, for questions about the project's
 * CSS: the same walk, and the same folders left out, as `check` finds its entries with.
 */
export async function stylesheetsIn(cwd: string): Promise<string[]> {
  return (await collect({ roots: [cwd], extensions: ["css"] })).files;
}

/**
 * The Tailwind entries of the package in `cwd`, and of no other: at a monorepo root, what one
 * app does says nothing about the rest, which is what `doctor` there would have answered for.
 *
 * Only an entry counts, as in `check`: a component library's `styles.css` imports its own
 * list for a consumer's entry to import in turn.
 */
export async function entriesOf(cwd: string, aliases?: Project["aliases"]): Promise<string[]> {
  const entries: string[] = [];
  for (const sheet of await stylesheetsIn(cwd)) {
    if (await inNestedPackage(cwd, sheet)) continue;
    const css = await readText(sheet);
    if (css === undefined) continue;
    if (await isTailwindEntry(css, sheet, { resolve: aliases?.(sheet) })) entries.push(sheet);
  }
  return entries;
}

/**
 * True when a `package.json` between `file` and `cwd` makes it another package's.
 *
 * Compared through `relative`, not as strings: the same folder spelled with the other
 * separator or a trailing one never equals `cwd`, and the project's own `package.json`
 * would then make its entry another package's.
 */
async function inNestedPackage(cwd: string, file: string): Promise<boolean> {
  const dir = await packageOf(file);
  if (dir === undefined) return false;
  const below = relative(cwd, dir);
  return below !== "" && !below.startsWith("..") && !isAbsolute(below);
}

/** A Tailwind entry whose build has only the files on disk to go by. See {@link asWritten}. */
export interface AsWritten {
  stylesheet: string;
  /** The list it imports, which no script writes again for a build. */
  list?: string;
  /** The script that writes that list with `--watch`, beside a dev server. */
  watched?: string;
  /** The script that compiles it with Tailwind's CLI, always there without a `list`. */
  script?: string;
  /** The folder that script runs in, which is where Tailwind looks for classes then. */
  base?: string;
}

/**
 * Those of `stylesheets` that a build compiles as they are, as far as the files here say.
 * Whether a plugin adds to them on the way is the caller's question.
 *
 * Two things show it: the package's own list among the imports, which nobody has unless the
 * build needs it, and a script that hands the stylesheet to Tailwind's CLI. A list that a
 * script writes again before Tailwind runs shows the opposite. What it holds between two
 * builds says nothing about the next one, and neither does a script that may write it.
 *
 * `byCli` has those that the CLI compiles for another's sake, which imports them. They come
 * last: the one a script names is the one to put a list in.
 */
export async function asWritten(
  stylesheets: readonly string[],
  byCli: ReadonlyMap<string, { script: string; dir: string }>,
  aliases?: Project["aliases"],
): Promise<AsWritten[]> {
  const found: AsWritten[] = [];
  const imports: AsWritten[] = [];
  for (const stylesheet of stylesheets) {
    const commands = await commandsAbove(dirname(stylesheet));
    const emits = emitsIn(commands);
    const imported = await importedBy(stylesheet, aliases);
    const again = emits.some(
      (emit) =>
        !emit.watch && (emit.out === undefined || imported.some(({ file }) => writes(emit, file))),
    );
    if (again) continue;

    const home = await packageOf(stylesheet);
    let list: string | undefined;
    for (const { file, css } of imported) {
      // An empty one has nothing but its name to go by, and the README gives it this one.
      const known = holdsList(css) || emits.some((emit) => writes(emit, file));
      if (!known && basename(file) !== "tailess.css") continue;
      if ((await packageOf(file)) !== home) continue;
      list = file;
      break;
    }
    const own = cliCommand(commands, stylesheet);
    const cli = own ?? byCli.get(stylesheet);
    if (list === undefined && cli === undefined) continue;
    const at = list;
    const watched = at && emits.find((emit) => writes(emit, at))?.script;
    (list === undefined && own === undefined ? imports : found).push({
      stylesheet,
      ...(list === undefined ? {} : { list }),
      ...(watched === undefined ? {} : { watched }),
      ...(cli === undefined ? {} : { script: cli.script, base: cli.dir }),
    });
  }
  return [...found, ...imports];
}
