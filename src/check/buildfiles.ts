/// <reference types="node" />
import { readdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readText } from "../extract/read.js";
import { scriptFolders } from "./list.js";
import { inside, projectOf } from "./read.js";

/**
 * The files that may say how a project's CSS is built, beside the configs that `doctor` reads
 * and the scripts of a `package.json`: a gulpfile, a workflow, a Makefile, the `.csproj` or
 * `mix.exs` of the server.
 */

/** What speaks of a command and never runs one. */
const prose = /\.(?:mdx?|markdown|txt|rst|adoc|html?|css|s[ac]ss|less)$/i;

/**
 * `tailess emit`, with a version or by its path, and as `["tailess", "emit"]` or a list in
 * YAML. Or the module that writes a list from code. Not one that goes on to `--watch`, as in
 * a `Procfile.dev`: that runs beside a dev server.
 */
export const runsEmit =
  /\btailess(?:@[\w.^~-]+|[\\/]dist[\\/]cli\.js)?(?:[ \t]+|["'`]?(?:\s*,|\s+-)\s*["'`]?)emit\b(?![^\n;&|"'`]*--watch\b)|\btailess\/build\b/;

/** One of the plugins, named by whatever builds with the file. */
export const namesPlugin = /\btailess\/(?:vite|postcss)\b/;

/**
 * Where a repository keeps what its CI and its people run, beside the files at its top. A
 * workflow that calls `./scripts/css.sh` doesn't say what is in it.
 */
const folders = [
  ".github/workflows",
  ".circleci",
  ".gitlab",
  "bin",
  "build",
  "ci",
  "scripts",
  "tools",
];

/**
 * The folders to look for such files in, for a build of `stylesheets`: the project's own of
 * {@link folders}, those of the files its scripts name, and every folder from `cwd`, `roots`
 * and the stylesheets up to the project's.
 */
export async function buildFolders(
  cwd: string,
  roots: readonly string[],
  stylesheets: readonly string[],
): Promise<Set<string>> {
  const top = await projectOf(cwd);
  const dirs = await scriptFolders(stylesheets);
  for (const name of folders) for (const dir of [top, cwd]) dirs.add(join(dir, name));
  for (const from of [cwd, ...roots, ...stylesheets.map((sheet) => dirname(sheet))]) {
    for (let dir = from; inside(top, dir); dir = dirname(dir)) dirs.add(dir);
  }
  return dirs;
}

/** The build files in `dir`, but for the `package.json`, which is read for what it holds. */
export async function* buildFiles(dir: string): AsyncGenerator<{ file: string; text: string }> {
  for (const name of await readdir(dir).catch(() => [])) {
    if (name === "package.json" || prose.test(name)) continue;
    const file = join(dir, name);
    // A lockfile or a bundle, past this size. And a pipe has no end to read to.
    const info = await stat(file).catch(() => undefined);
    if (!info?.isFile() || info.size > 1_000_000) continue;
    yield { file, text: (await readText(file)) ?? "" };
  }
}
