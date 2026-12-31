/**
 * A consumer's TypeScript, run over a few files in a scratch directory.
 *
 * By default it is this repository's own, through its API. With `TAILESS_TSC` naming
 * another one's `bin/tsc`, it is that one instead, run as a program over a tsconfig.json
 * that holds the same options: TypeScript 7 ships no API these tests could call, and it
 * is the compiler a project created today installs. CI has `test/types` ask that one, and
 * 5.0, the oldest the README promises.
 */
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import ts from "typescript";

/** The `bin/tsc` of the TypeScript to ask instead of this repository's, if there is one. */
export const otherCompiler = process.env.TAILESS_TSC || undefined;

const version = otherCompiler
  ? (JSON.parse(readFileSync(join(dirname(otherCompiler), "..", "package.json"), "utf8"))
      .version as string)
  : ts.version;

/** Whether the compiler asked is this version or a later one: an option comes and goes. */
export function atLeast(major: number, minor = 0): boolean {
  const [ours = 0, oursMinor = 0] = version.split(".").map(Number);
  return ours > major || (ours === major && oursMinor >= minor);
}

/**
 * What the compiler reports for `files` in `dir`, as one flattened message per diagnostic.
 *
 * `options` are spelled as in a tsconfig.json — `module: "esnext"`, not the API's enum —
 * because that is the one spelling both ways of asking can read. Whatever they have it emit
 * is written, as `tsc` would.
 *
 * Without a `lib` of their own, the browser's types are left out: the published declarations
 * mention none, and reading them was 60% of a file's first compile. One of those took 14.6 s
 * on a slow CI machine.
 */
export async function diagnose(
  dir: string,
  files: readonly string[],
  options: Record<string, unknown>,
): Promise<string[]> {
  return (await diagnoseLines(dir, files, options)).map(({ message }) => message);
}

/** What the compiler reports, with the line it is reported at, counted from 1. */
export interface Reported {
  line: number | undefined;
  message: string;
}

/** {@link diagnose}, for a file with a case on every line: which of them are refused. */
export async function diagnoseLines(
  dir: string,
  files: readonly string[],
  options: Record<string, unknown>,
): Promise<Reported[]> {
  const json = { lib: ["es2022"], ...options };
  return otherCompiler
    ? await runCompiler(otherCompiler, dir, files, json)
    : callCompiler(dir, files, json);
}

function callCompiler(
  dir: string,
  files: readonly string[],
  json: Record<string, unknown>,
): Reported[] {
  const { options, errors } = ts.convertCompilerOptionsFromJson(json, dir);
  if (errors.length > 0) throw new Error(errors.map((d) => flatten(d.messageText)).join("\n"));
  const program = ts.createProgram(
    files.map((file) => join(dir, file)),
    options,
    hostWithLibrary(options),
  );
  const found = ts.getPreEmitDiagnostics(program).map(({ file, start = 0, messageText }) => ({
    line: file && file.getLineAndCharacterOfPosition(start).line + 1,
    message: flatten(messageText),
  }));
  if (!options.noEmit) program.emit();
  return found;
}

/**
 * TypeScript's own library, parsed once for a file of tests rather than once per compile. It
 * is most of what a compile reads, and none of the options asked for changes how it parses.
 */
const library = new Map<string, ts.SourceFile | undefined>();

function hostWithLibrary(options: ts.CompilerOptions): ts.CompilerHost {
  const host = ts.createCompilerHost(options);
  const folder = `${host.getDefaultLibLocation?.()}/`;
  const read = host.getSourceFile;
  host.getSourceFile = (name, ...rest) => {
    if (!name.startsWith(folder)) return read(name, ...rest);
    if (!library.has(name)) library.set(name, read(name, ...rest));
    return library.get(name);
  };
  return host;
}

function flatten(message: string | ts.DiagnosticMessageChain): string {
  return ts.flattenDiagnosticMessageText(message, "\n");
}

const run = promisify(execFile);

/** Where a printed diagnostic came from, which the API's flattened message leaves out. */
const location = /^(?:.*?\((\d+),\d+\): )?error TS\d+: /;

async function runCompiler(
  tsc: string,
  dir: string,
  files: readonly string[],
  options: Record<string, unknown>,
): Promise<Reported[]> {
  await writeFile(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: options, files }));
  let printed: string;
  try {
    ({ stdout: printed } = await run(process.execPath, [tsc, "-p", dir, "--pretty", "false"]));
  } catch (error) {
    // It exits non-zero whenever it reports anything, which is most of what it is asked to
    // do here — so only an exit with nothing printed is a failure to run.
    const failed = error as { stdout?: string };
    if (!failed.stdout) throw error;
    printed = failed.stdout;
  }
  // One diagnostic per line that starts at the margin; its chain is indented under it.
  return printed
    .replace(/\r\n/g, "\n")
    .split(/\n(?=\S)/)
    .map((entry) => {
      const line = location.exec(entry)?.[1];
      return {
        line: line === undefined ? undefined : Number(line),
        message: entry.replace(location, "").trimEnd(),
      };
    })
    .filter(({ message }) => message !== "");
}
