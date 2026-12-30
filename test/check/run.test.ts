import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { commandIn, jsonResult } from "../../src/check/result.js";
import { help, parse, run, version } from "../../src/check/run.js";
import { clearCache } from "../../src/extract/collect.js";
import { clearReported } from "../../src/integration/report.js";
import { withPnp } from "../helpers/pnp.js";

/**
 * The gate itself, run against real project directories and the real Tailwind
 * compiler. `verify.ts` proves the comparison; this proves the thing a CI job
 * actually invokes — that it finds the stylesheet, compiles it, and returns the exit
 * code someone can rely on.
 */

let dir = "";

beforeEach(async () => {
  clearCache();
  // The reporter de-duplicates for the life of the process, which is right for a dev
  // server and wrong for two runs in one test file.
  clearReported();
  // Inside node_modules so `@import "tailwindcss"` resolves the way it would in a
  // real project, and so the directory is already gitignored.
  dir = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-cli-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** The option set every command starts from, so a test only states what it changes. */
function base(cwd: string): Parameters<typeof run>[0] {
  return {
    command: "check",
    content: [cwd],
    css: undefined,
    dist: undefined,
    cwd,
    strict: false,
    extensions: [],
    ignore: [],
    json: false,
    max: 20,
    out: undefined,
    watch: false,
    write: false,
  };
}

/** A `package.json` whose scripts run Vite: what says a `vite.config` builds the app. */
const viteScripts = `{ "scripts": { "dev": "vite", "build": "vite build" } }\n`;

/** Run the check quietly, returning its exit code and what it printed. */
async function check(extra: Partial<Parameters<typeof run>[0]> = {}) {
  const out: string[] = [];
  vi.spyOn(console, "log").mockImplementation((m) => void out.push(String(m)));
  vi.spyOn(console, "error").mockImplementation((m) => void out.push(String(m)));
  // The diagnostics reporter warns; without this the gate's own findings are invisible.
  vi.spyOn(console, "warn").mockImplementation((m) => void out.push(String(m)));
  const code = await run({
    command: "check",
    content: [dir],
    css: undefined,
    dist: undefined,
    cwd: dir,
    strict: false,
    extensions: [],
    ignore: [],
    json: false,
    max: 20,
    out: undefined,
    watch: false,
    write: false,
    ...extra,
  });
  return { code, output: out.join("\n") };
}

/**
 * Write `tree` with a stylesheet beside it and run the gate the strict way. What comes back
 * is its verdict: the exit code, each class it failed with the files it named, how many it
 * says it checked, the kind of each diagnostic, and the error when it stopped short.
 */
async function verdict(tree: Record<string, string>, css = `@import "tailwindcss";`) {
  for (const [path, code] of Object.entries({ ...tree, "app.css": css })) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), code);
  }
  const { code, output } = await check({ json: true, strict: true });
  const {
    broken = [],
    checked,
    diagnostics = [],
    error,
  } = JSON.parse(output) as {
    broken?: Array<{ class: string; files: string[] }>;
    checked: number;
    diagnostics?: Array<{ kind: string }>;
    error?: string;
  };
  return {
    code,
    error,
    checked,
    broken: Object.fromEntries(broken.map((one) => [one.class, one.files])),
    diagnostics: diagnostics.map((one) => one.kind),
  };
}

/** A package in the project's own node_modules, with a manifest and one stylesheet. */
async function pkg(name: string, manifest: object, file: string, css: string) {
  const root = join(dir, "node_modules", ...name.split("/"));
  await mkdir(join(root, file, ".."), { recursive: true });
  await writeFile(join(root, "package.json"), JSON.stringify({ name, ...manifest }));
  await writeFile(join(root, file), css);
}

/** Leaves the project without Tailwind's Node host, as Bun does. */
const withoutHost = () =>
  pkg("@tailwindcss/node", { main: "./index.js" }, "index.js", "module.exports = {};");

describe("parsing the command line", () => {
  it("takes repeatable --content and a single --css", () => {
    expect(parse(["--content", "src", "--content", "app", "--css", "a.css"])).toMatchObject({
      content: ["src", "app"],
      css: "a.css",
    });
  });

  it("defaults to no roots, which means the working directory", () => {
    expect(parse([])).toMatchObject({ content: [], css: undefined });
  });

  it("asks for help", () => {
    expect(parse(["--help"])).toBe("help");
    expect(parse(["-h"])).toBe("help");
  });

  it("refuses an option with no value, rather than eating the next flag", () => {
    expect(() => parse(["--content"])).toThrow(/needs a path/);
    expect(() => parse(["--content", "--css"])).toThrow(/needs a path/);
  });

  it("refuses an empty value, which is what an unset variable expands to", () => {
    // `--content "$SRC_DIR"` with the variable unset scanned the whole working directory
    // and passed, and `--css ""` quietly went back to auto-detecting.
    for (const flag of ["--content", "--css", "--out", "--extensions", "--ignore"]) {
      expect(() => parse(["emit", flag, ""])).toThrow(/needs a/);
      expect(() => parse(["emit", flag, " , "])).toThrow(/needs a/);
    }
    expect(parse(["--content", "src,"])).toMatchObject({ content: ["src"] });
  });

  it("refuses an option it does not know", () => {
    expect(() => parse(["--bogus"])).toThrow(/unknown option/);
  });

  it("calls a word after the command an argument, not an unknown command", () => {
    // "unknown command doctor. Expected one of: check, emit, init, doctor." rejected the
    // very word it listed.
    expect(() => parse(["doctor", "doctor"])).toThrow(/^unexpected argument doctor$/);
    expect(() => parse(["check", "src"])).toThrow(
      /unexpected argument src — for a directory, --content src/,
    );
    expect(() => parse(["src"])).toThrow(/unknown command src/);
  });

  it("refuses a flag on a command it does nothing for", () => {
    // Each was accepted and ignored: `init --content apps/web` wrote the current
    // directory's config, and `doctor --strict` was the same doctor.
    expect(() => parse(["doctor", "--strict"])).toThrow(/--strict does not apply to doctor/);
    expect(() => parse(["init", "--content", "apps/web"])).toThrow(
      /--content does not apply to init/,
    );
    expect(() => parse(["check", "--write"])).toThrow(/--write does not apply to check/);
    expect(() => parse(["emit", "--out", "a.css", "--css", "b.css"])).toThrow(/--css/);
    expect(parse(["init", "--write", "--json"])).toMatchObject({ command: "init", write: true });
    expect(parse(["emit", "--out", "a.css", "--content", "src"])).toMatchObject({ out: "a.css" });
    expect(parse(["doctor", "--json"])).toMatchObject({ command: "doctor", json: true });
  });

  it("reads the subcommand, and treats a bare invocation as check", () => {
    expect(parse([])).toMatchObject({ command: "check" });
    expect(parse(["check"])).toMatchObject({ command: "check" });
    expect(parse(["emit", "--out", "a.css"])).toMatchObject({ command: "emit", out: "a.css" });
  });

  it("takes --watch on emit, which keeps a file and so needs one", () => {
    expect(parse(["emit", "--out", "a.css", "--watch"])).toMatchObject({ watch: true });
    expect(parse(["emit", "--out", "a.css"])).toMatchObject({ watch: false });
    // On stdout it would be one stylesheet after another; with --json, a candidate list
    // that nothing imports.
    expect(() => parse(["emit", "--watch"])).toThrow(/needs --out/);
    expect(() => parse(["emit", "--out", "a.json", "--watch", "--json"])).toThrow(/--json/);
    expect(() => parse(["check", "--watch"])).toThrow(/--watch does not apply to check/);
  });

  it("takes --extensions and --ignore, so the gate can be made to match the build", () => {
    expect(parse(["--extensions", "tsx,vue", "--ignore", "fixtures"])).toMatchObject({
      extensions: ["tsx", "vue"],
      ignore: ["fixtures"],
    });
    // Repeatable as well as comma-separated, and blank entries are dropped.
    expect(parse(["--extensions", "tsx", "--extensions", " vue , "])).toMatchObject({
      extensions: ["tsx", "vue"],
    });
  });

  it("takes --json, --max and --version", () => {
    expect(parse(["--json"])).toMatchObject({ json: true });
    expect(parse(["--max", "0"])).toMatchObject({ max: 0 });
    expect(parse([])).toMatchObject({ json: false, max: 20 });
    expect(parse(["--version"])).toBe("version");
    expect(parse(["-v"])).toBe("version");
    expect(() => parse(["--max", "lots"])).toThrow(/whole number/);
  });

  it("knows its own version", async () => {
    expect(await version()).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe("the check itself", () => {
  it("passes a project whose classes all have CSS", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ base: "flex", md: "p-4", hover: "underline" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    const { code, output } = await check();
    expect(code).toBe(0);
    expect(output).toContain("every one has CSS");
  });

  it("fails a project whose theme removed a breakpoint out from under a key", async () => {
    // The case the theme warning describes; here it is proved rather than guessed.
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4", lg: "p-6" })`);
    await writeFile(
      join(dir, "a.css"),
      `@import "tailwindcss";\n@theme { --breakpoint-md: initial; }`,
    );
    const { code, output } = await check();
    expect(code).toBe(1);
    expect(output).toContain("md:p-4");
    expect(output).not.toContain("lg:p-6");
  });

  it("reports nothing for the junk the scanner produces on purpose", async () => {
    // Every helper in the package, including the ones whose arguments are not classes.
    await writeFile(
      join(dir, "a.tsx"),
      `cn(ss({ md: data("state", "open", "p-2") }), supports("width: calc(100% - 2rem)", "grid"),` +
        ` match(size, { sm: "text-sm" }), group("row", "hover", "underline"), nth(3, "mt-2"))`,
    );
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    const { code } = await check();
    expect(code).toBe(0);
  });

  it("passes the junk when another class's selector or a hand-written rule names it", async () => {
    // Two healthy projects the gate used to fail. `group-[.open]` puts `.open` in a
    // selector and shadcn/ui's `.dark { … }` is a rule — so `md:open` and `md:dark`, junk
    // from helper arguments inside an `md` bucket, looked like classes that lost their CSS.
    await writeFile(
      join(dir, "a.tsx"),
      `cn(withPrefix("group-[.open]", "rotate-90"), ss({ md: data("state", "open", "flex") }),` +
        ` ss({ md: on(["dark", "hover"], "underline") }))`,
    );
    await writeFile(
      join(dir, "a.css"),
      `@import "tailwindcss";\n@custom-variant dark (&:is(.dark *));\n.dark { --background: black; }`,
    );
    const { code, output } = await check({ strict: true });
    expect(output).not.toContain("md:open");
    expect(output).not.toContain("md:dark");
    expect(code).toBe(0);
  });

  it("still fails a broken class in a stylesheet that writes rules of its own", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4", lg: on("hover", "underline") })`);
    await writeFile(
      join(dir, "a.css"),
      `@import "tailwindcss";\n@theme { --breakpoint-md: initial; }\n.dark { --background: black; }`,
    );
    const { code, output } = await check();
    expect(code).toBe(1);
    expect(output).toContain("md:p-4");
    expect(output).not.toContain("lg:hover:underline");
  });

  it("leaves out the note for a breakpoint the project declared a key for", async () => {
    await writeFile(
      join(dir, "a.tsx"),
      [
        `import { configure, ss } from "tailess";`,
        `configure({ keys: ["3xl"] });`,
        `ss({ "3xl": "p-4" });`,
      ].join("\n"),
    );
    await writeFile(
      join(dir, "a.css"),
      [`@import "tailwindcss";`, "@theme { --breakpoint-3xl: 120rem; }"].join("\n"),
    );
    const { code, output } = await check({ strict: true });
    expect(output).not.toContain('adds the "3xl" breakpoint');
    expect(output).toContain("every one has CSS");
    expect(code).toBe(0);
  });

  it("says so when there is no stylesheet to compile against", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    const { code, output } = await check();
    expect(code).toBe(2);
    expect(output).toContain("no Tailwind entry stylesheet");
  });

  it("fails rather than passing when it scanned no files at all", async () => {
    // A gate that cannot say "I checked nothing" is worse than no gate: a mistyped
    // --content or a task runner in the wrong directory used to print a cheerful line
    // and exit 0 forever after.
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    const { code, output } = await check();
    expect(code).toBe(2);
    expect(output).toContain("scanned no files");
    expect(output).toContain(dir);
  });

  it("names the glob case, since that is the usual reason a root matches nothing", async () => {
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    const { output } = await check({
      content: [join(dir, "**", "*.tsx")],
      css: join(dir, "a.css"),
    });
    expect(output).toContain("Wildcards are not expanded");
  });

  it("passes when it scanned real files that simply use no tailess", async () => {
    // The other half of the same distinction: this project is fine, and the count in
    // the message is what separates it from the case above in a CI log.
    await writeFile(join(dir, "a.tsx"), `export const x = <div className="p-4" />;`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    const { code, output } = await check();
    expect(code).toBe(0);
    expect(output).toContain("scanned 1 file");
    expect(output).toContain("nothing to check");
  });

  it("reports the build-time diagnostics it used to compute and discard", async () => {
    // These are exactly the failures compiling cannot find: the candidate carrying an
    // unusable value is dropped from the list before it ever reaches Tailwind, so no
    // amount of comparing generated CSS can notice it.
    await writeFile(
      join(dir, "a.tsx"),
      `import { ss, has } from "tailess";\nss({ md: "p-4" });\nhas('input[type="x]', "p-2");`,
    );
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    const { code, output } = await check();
    expect(output).toContain("no rule is ever generated for it");
    // Printed, but not fatal on its own — the exit code still reflects the classes.
    expect(code).toBe(0);
  });

  it("makes those diagnostics fail the gate under --strict", async () => {
    await writeFile(
      join(dir, "a.tsx"),
      `import { ss } from "tailess";\nss({ md: "p-4" });\nss({ base: "p-4 p-2" });`,
    );
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    const { code, output } = await check({ strict: true });
    // Every class here does have CSS — the gate fails on the diagnostic alone.
    expect(output).toContain("every one has CSS");
    expect(output).toContain("never reaches the element");
    expect(output).toContain("--strict");
    expect(code).toBe(1);
  });

  it("parses --strict", () => {
    expect(parse(["--strict"])).toMatchObject({ strict: true });
    expect(parse([])).toMatchObject({ strict: false });
  });

  it("says so when no build config mentions tailess, which it cannot see by compiling", async () => {
    // The first failure the troubleshooting section lists, and the one that unstyles a
    // whole app — yet the check scans the source itself, so a project with the plugin
    // deleted looks identical to one where it runs.
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    await writeFile(join(dir, "vite.config.ts"), `export default { plugins: [tailwindcss()] };`);
    const { code, output } = await check();
    expect(output).toContain("may not be running at");
    // A guess, so it warns; the classes themselves are fine.
    expect(code).toBe(0);
    expect((await check({ strict: true })).code).toBe(1);
  });

  it("stays quiet when a config does mention it", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    await writeFile(
      join(dir, "vite.config.ts"),
      `import tailess from "tailess/vite";\nexport default { plugins: [tailess()] };`,
    );
    expect((await check()).output).not.toContain("may not be running");
  });

  it("stays quiet where there is no config to read at all", async () => {
    // A bare directory is not a project root worth guessing about.
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    expect((await check()).output).not.toContain("may not be running");
  });

  it("does not take a dependency entry in package.json as evidence of wiring", async () => {
    // Every consumer's package.json names tailess; that proves it is installed and
    // nothing about whether the plugin runs. Reading the whole file made this check
    // unable to fire for anyone.
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    await writeFile(join(dir, "package.json"), `{ "dependencies": { "tailess": "^0.11.0" } }`);
    await writeFile(join(dir, "vite.config.ts"), `export default { plugins: [] };`);
    expect((await check()).output).toContain("may not be running at");
  });

  it("does read a postcss config written inside package.json", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    await writeFile(
      join(dir, "package.json"),
      `{ "dependencies": { "tailess": "^0.11.0" },
         "postcss": { "plugins": { "tailess/postcss": {}, "@tailwindcss/postcss": {} } } }`,
    );
    expect((await check()).output).not.toContain("may not be running");
  });

  it("survives a package.json that is not valid JSON", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    await writeFile(join(dir, "package.json"), `{ not json`);
    // A broken manifest also breaks Node's own resolution from this directory, so the
    // run cannot finish — but it has to get *past* the config scan to fail there, which
    // is what says the parse is guarded rather than fatal.
    await expect(check()).rejects.toThrow(/tailwindcss is not installed/);
  });

  it("names a Tailwind prefix nothing configures instead of reporting every class", async () => {
    // With prefix(tw) the working class is `tw:md:p-4`, and without configure({ prefix })
    // tailess builds `md:tw:p-4`, so every candidate fails at once. Reported class by
    // class that reads as "your theme moved a breakpoint", which is true only in the
    // sense that everything is wrong.
    await writeFile(join(dir, "a.tsx"), `ss({ md: "tw:p-4", hover: "tw:underline" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss" prefix(tw);`);
    const { code, output } = await check();
    expect(code).toBe(1);
    expect(output).toContain("prefix(tw)");
    expect(output).toContain('configure({ prefix: "tw" })');
    expect(output).not.toContain("md:tw:p-4\n");
  });

  it("checks a project that imports Tailwind with a prefix and configures it", async () => {
    await writeFile(
      join(dir, "a.tsx"),
      `import { configure, ss } from "tailess";\nconfigure({ prefix: "tw" });\n` +
        `ss({ base: "tw:flex", md: "tw:p-4", lg: { hover: "tw:underline" } })`,
    );
    await writeFile(join(dir, "a.css"), `@import "tailwindcss" prefix(tw);`);
    const { code, output } = await check({ json: true });
    expect(code).toBe(0);
    expect(JSON.parse(output)).toMatchObject({ checked: 2, broken: [], diagnostics: [] });
  });

  it("still finds a broken class behind a prefix", async () => {
    // A prefixed stylesheet resolves `tw:p-4`, never `p-4`. Asked the unprefixed question,
    // the utility never resolved, so every class dropped out as junk and the gate passed
    // a theme that removed the breakpoint.
    await writeFile(
      join(dir, "a.tsx"),
      `import { configure, ss } from "tailess";\nconfigure({ prefix: "tw" });\n` +
        `ss({ md: "tw:p-4" })`,
    );
    await writeFile(
      join(dir, "a.css"),
      `@import "tailwindcss" prefix(tw);\n@theme { --breakpoint-md: initial; }`,
    );
    const { code, output } = await check();
    expect(code).toBe(1);
    expect(output).toContain("tw:md:p-4");
    expect(output).toContain('"tw:p-4" resolves on its own');
    expect(output).toContain("Usually a @theme");
  });

  it("says a class written without the prefix needs it", async () => {
    await writeFile(
      join(dir, "a.tsx"),
      `import { configure, ss } from "tailess";\nconfigure({ prefix: "tw" });\n` +
        `ss({ md: "p-4", lg: "tw:p-6" })`,
    );
    await writeFile(join(dir, "a.css"), `@import "tailwindcss" prefix(tw);`);
    const { code, output } = await check({ json: true });
    expect(code).toBe(1);
    expect(JSON.parse(output).broken).toEqual([
      { class: "md:p-4", utility: "tw:p-4", files: ["a.tsx"], prefix: "tw" },
    ]);
    // Said in the line itself, so the trailer about themes and variants would mislead.
    const text = await check();
    expect(text.output).toContain('Put "tw:" in front of the class where the source writes it');
    expect(text.output).not.toContain("Usually a @theme");
  });

  it("finds a prefix only a @config file sets, once configure names it", async () => {
    // A v3 config's `prefix` is honoured by Tailwind v4 and never read here, since it is
    // JavaScript. The sentinel is offered behind the configured prefix instead.
    await writeFile(join(dir, "tw.config.cjs"), "module.exports = { prefix: 'tw' };\n");
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";\n@config "./tw.config.cjs";`);
    await writeFile(join(dir, "a.tsx"), `ss({ md: "tw:p-4" })`);
    const unnamed = await check({ json: true });
    expect(unnamed.code).toBe(2);
    expect(JSON.parse(unnamed.output)).toMatchObject({ error: "no-utilities" });

    await writeFile(
      join(dir, "a.tsx"),
      `import { configure, ss } from "tailess";\nconfigure({ prefix: "tw" });\n` +
        `ss({ md: "tw:p-4" })`,
    );
    clearCache();
    const named = await check({ json: true });
    expect(named.code).toBe(0);
    expect(JSON.parse(named.output)).toMatchObject({ checked: 1, broken: [] });
  });

  it("names the file a broken class came from", async () => {
    // Without it the report is a list of class names and the documented way to find
    // them is grepping escaped selectors in the built CSS by hand.
    await writeFile(join(dir, "Card.tsx"), `ss({ md: "p-4" })`);
    await writeFile(
      join(dir, "a.css"),
      `@import "tailwindcss";\n@theme { --breakpoint-md: initial; }`,
    );
    const { code, output } = await check();
    expect(code).toBe(1);
    expect(output).toContain("Card.tsx");
  });

  it("lists every broken class under --max 0", async () => {
    const many = Array.from({ length: 25 }, (_, i) => `ss({ md: "p-${i + 1}" })`).join(";\n");
    await writeFile(join(dir, "a.tsx"), many);
    await writeFile(
      join(dir, "a.css"),
      `@import "tailwindcss";\n@theme { --breakpoint-md: initial; }`,
    );
    const capped = await check();
    expect(capped.output).toContain("more. Pass --max 0");
    const all = await check({ max: 0 });
    expect(all.output).not.toContain("more. Pass --max 0");
    expect(all.output).toContain("md:p-25");
  });

  it("prints one JSON object under --json, and nothing else", async () => {
    await writeFile(
      join(dir, "Card.tsx"),
      `import { ss } from "tailess";\nss({ md: "p-4" });\nss({ base: "p-4 p-2" });`,
    );
    await writeFile(
      join(dir, "a.css"),
      `@import "tailwindcss";\n@theme { --breakpoint-md: initial; }`,
    );
    const { code, output } = await check({ json: true });
    expect(code).toBe(1);
    const parsed = JSON.parse(output);
    expect(parsed).toMatchObject({ tailess: 1, command: "check", ok: false, code: 1, checked: 1 });
    expect(parsed.broken).toEqual([{ class: "md:p-4", utility: "p-4", files: ["Card.tsx"] }]);
    expect(parsed.diagnostics[0]).toMatchObject({ kind: "dead-class", file: "Card.tsx" });
    expect(parsed.stylesheets).toEqual(["a.css"]);
  });

  it("lists a prefix nobody configures under the exit code it has", async () => {
    // `--help` had it under 2, "nothing could be checked", while the gate exits 1 for it.
    await writeFile(join(dir, "Card.tsx"), `import { ss } from "tailess";\nss({ md: "tw:p-4" });`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss" prefix(tw);`);
    const { code } = await check({});
    expect(code).toBe(1);
    const rows = help
      .slice(help.indexOf("Exit codes:"))
      .split(/\n(?= {2}\d {2})/)
      .slice(1);
    expect(rows.map((row) => row.trim()[0])).toEqual(["0", "1", "2"]);
    const named = rows.filter((row) => row.includes("prefix()"));
    expect(named.map((row) => Number(row.trim()[0]))).toEqual([code]);
  });

  it("writes paths with forward slashes, on every OS", async () => {
    // The contract above shows `Card.tsx`; one folder down, a Windows runner wrote
    // `src\Card.tsx` and a CI script matching on the path broke there alone.
    await mkdir(join(dir, "src"));
    await writeFile(
      join(dir, "src", "Card.tsx"),
      `import { ss } from "tailess";\nss({ md: "p-4" });\nss({ base: "p-4 p-2" });`,
    );
    await writeFile(
      join(dir, "src", "a.css"),
      `@import "tailwindcss";\n@theme { --breakpoint-md: initial; }`,
    );
    const parsed = JSON.parse((await check({ json: true })).output);
    expect(parsed.broken[0].files).toEqual(["src/Card.tsx"]);
    expect(parsed.diagnostics[0]).toMatchObject({ file: "src/Card.tsx" });
    expect(parsed.stylesheets).toEqual(["src/a.css"]);

    // The paths on the exits that are not a report: an unconfigured prefix, and emit's file.
    await writeFile(join(dir, "src", "a.css"), `@import "tailwindcss" prefix(tw);`);
    const prefixed = JSON.parse((await check({ json: true })).output);
    expect(prefixed).toMatchObject({
      error: "unconfigured-prefix",
      prefix: "tw",
      stylesheet: "src/a.css",
    });
    vi.restoreAllMocks();
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((m) => void out.push(String(m)));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const target = join(dir, "out", "candidates.json");
    await run({ ...base(dir), command: "emit", json: true, out: target });
    expect(JSON.parse(out.join("\n"))).toMatchObject({ out: "out/candidates.json" });
  });

  it("says a --css that is not a file is not a file, rather than crashing", async () => {
    // Node's raw "ENOENT: … open '…'" under `"error": "crashed"` read as a bug in the gate.
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await mkdir(join(dir, "styles"));
    for (const css of ["missing.css", "styles"]) {
      const prose = await check({ css });
      expect(prose.code).toBe(2);
      expect(prose.output).toContain(`--css ${css} is not a file`);
      expect(prose.output).not.toMatch(/ENOENT|EISDIR/);
      vi.restoreAllMocks();
      const { code, output } = await check({ css, json: true });
      expect(code).toBe(2);
      expect(JSON.parse(output)).toMatchObject({ ok: false, error: "no-stylesheet", css });
      vi.restoreAllMocks();
    }
  });

  it("says why it could not run, in JSON too", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    const { code, output } = await check({ json: true });
    expect(code).toBe(2);
    expect(JSON.parse(output)).toMatchObject({ ok: false, code: 2, error: "no-stylesheet" });
  });

  it("scans the extensions and ignores it was given, not the defaults", async () => {
    // The gate reading a different file set than the build is wrong in both
    // directions, and silently: `extensions` replaces the default list.
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "b.vue"), `ss({ lg: "p-6" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    const only = await check({ extensions: ["vue"], json: true, css: join(dir, "a.css") });
    expect(JSON.parse(only.output).checked).toBe(1);
    const both = await check({ json: true, css: join(dir, "a.css") });
    expect(JSON.parse(both.output).checked).toBe(2);
  });

  it("takes an explicit --css rather than looking for one", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "entry.css"), `@import "tailwindcss";`);
    const { code } = await check({ css: join(dir, "entry.css") });
    expect(code).toBe(0);
  });

  it("loads an @plugin, which Tailwind refuses to compile without", async () => {
    // `compile()` throws "No `loadModule` function provided" the moment it reaches an
    // `@plugin` line, so a project using typography or forms could not be checked at
    // all — a healthy project, exiting 2.
    await writeFile(
      join(dir, "plugin.cjs"),
      `module.exports = ({ addVariant }) => addVariant("sidebar-open", "&:is(.sidebar-open *)");`,
    );
    await writeFile(join(dir, "a.tsx"), `withPrefix("sidebar-open", "p-4")`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";\n@plugin "./plugin.cjs";`);
    const { code, output } = await check();
    expect(code).toBe(0);
    expect(output).toContain("every one has CSS");
  });

  it("counts a variant only the plugin defines, rather than calling it broken", async () => {
    // Loading the plugin is also what makes the answer right: without it the variant
    // does not exist, and the class that uses it would be reported as having no rule.
    await writeFile(join(dir, "a.tsx"), `withPrefix("sidebar-open", "p-4")`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    const { code, output } = await check();
    expect(code).toBe(1);
    expect(output).toContain("sidebar-open:p-4");
  });

  it("says which module it could not resolve", async () => {
    // Through Tailwind's Node host this is its resolver's message, which is the one the
    // build itself prints; through the bare compiler it is this file's. Both name it.
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";\n@plugin "./missing.cjs";`);
    await expect(check()).rejects.toThrow(
      /could not resolve "\.\/missing\.cjs"|Can't resolve '\.\/missing\.cjs'/,
    );
  });

  it("passes a class that works in one of several stylesheets", async () => {
    // A project can have more than one entry, and a component is styled by whichever
    // its page loads — so failing every one of them is what makes a class broken.
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(
      join(dir, "a.css"),
      `@import "tailwindcss";\n@theme { --breakpoint-md: initial; }`,
    );
    await writeFile(join(dir, "b.css"), `@import "tailwindcss";`);
    const { code } = await check();
    expect(code).toBe(0);
  });
});

describe("plugins and configs the real build loads", () => {
  it("loads an ESM-only @plugin package", async () => {
    // An exports map with only an `import` condition: resolved with `require`
    // conditions, the gate exited 2 with "could not resolve" while the build worked.
    const pkg = join(dir, "node_modules", "esm-only-plugin");
    await mkdir(pkg, { recursive: true });
    await writeFile(
      join(pkg, "package.json"),
      JSON.stringify({
        name: "esm-only-plugin",
        type: "module",
        exports: { ".": { import: "./index.js" } },
      }),
    );
    await writeFile(
      join(pkg, "index.js"),
      `export default function ({ addUtilities }) { addUtilities({ ".esm-util": { color: "red" } }); }\n`,
    );
    await writeFile(join(dir, "a.tsx"), `ss({ md: "esm-util" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";\n@plugin "esm-only-plugin";`);
    const { code, output } = await check();
    expect(output).not.toContain("could not resolve");
    expect(code).toBe(0);
  });

  it("loads a TypeScript @config the way Tailwind does, not only where Node strips types", async () => {
    await writeFile(
      join(dir, "tailwind.config.ts"),
      `const config: { theme: { extend: { screens: Record<string, string> } } } = {\n` +
        `  theme: { extend: { screens: { tablet: "40rem" } } },\n};\nexport default config;\n`,
    );
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" }, withPrefix("tablet", "p-6"))`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";\n@config "./tailwind.config.ts";`);
    const { code } = await check();
    expect(code).toBe(0);
  });
});

describe("--json while a Tailwind plugin prints", () => {
  it("keeps stdout to the one JSON object, and sends the plugin's output to stderr", async () => {
    // daisyUI prints a banner with console.log while it loads; inside the CLI that is
    // stdout, so `tailess check --json | jq -e .ok` failed to parse on a passing run.
    await writeFile(
      join(dir, "noisy.mjs"),
      `console.log("/*! banner at import */");\nexport default function () { console.log("banner at run"); }\n`,
    );
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";\n@plugin "./noisy.mjs";`);
    const stdout: string[] = [];
    const stderr: string[] = [];
    vi.spyOn(console, "log").mockImplementation((m) => void stdout.push(String(m)));
    vi.spyOn(console, "info").mockImplementation((m) => void stdout.push(String(m)));
    vi.spyOn(console, "error").mockImplementation((m) => void stderr.push(String(m)));
    vi.spyOn(console, "warn").mockImplementation((m) => void stderr.push(String(m)));
    const code = await run({ ...base(dir), json: true });
    expect(code).toBe(0);
    expect(stdout).toHaveLength(1);
    expect(JSON.parse(stdout[0] as string)).toMatchObject({ ok: true, code: 0 });
    expect(stderr.join("\n")).toContain("banner at import");
  });

  it("does the same while it asks for the variants of a class that has no rule", async () => {
    await writeFile(
      join(dir, "noisy.mjs"),
      `export default ({ matchVariant }) => matchVariant("tone", (value, { modifier }) => {
  console.log("asked for", modifier);
  return "&[data-tone=" + value + "]";
});\n`,
    );
    await writeFile(join(dir, "a.ts"), `ui.withPrefix("md:tone-[a]/loud", "p-4")`);
    await writeFile(
      join(dir, "a.css"),
      `@import "tailwindcss";\n@plugin "./noisy.mjs";\n@theme { --breakpoint-md: initial; }`,
    );
    const stdout: string[] = [];
    vi.spyOn(console, "log").mockImplementation((m) => void stdout.push(String(m)));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(await run({ ...base(dir), json: true })).toBe(1);
    expect(stdout).toHaveLength(1);
    expect(JSON.parse(stdout[0] as string)).toMatchObject({
      broken: [{ class: "md:tone-[a]/loud:p-4" }],
    });
  });
});

describe("a stylesheet that generates no utilities", () => {
  // The app's own entry removes `md`, so `md:p-4` has no rule in the real build. Each of
  // the stylesheets below generated no utilities at all, and a class counted as broken
  // only when *every* stylesheet failed it — so one of them next to the app's entry, or
  // passed as --css, vouched for everything and the gate went green.
  async function app() {
    await mkdir(join(dir, "src"), { recursive: true });
    await writeFile(join(dir, "src", "a.tsx"), `ss({ md: "p-4", hover: "underline" })`);
    await writeFile(
      join(dir, "src", "app.css"),
      `@import "tailwindcss";\n@theme { --breakpoint-md: initial; }`,
    );
  }

  it("cannot vouch for a class when it sits beside the real entry", async () => {
    for (const [name, css] of [
      ["tokens.css", `@import "tailwindcss/theme";`],
      ["legacy.css", `@tailwind utilities;`],
    ]) {
      await rm(join(dir, "src"), { recursive: true, force: true });
      await app();
      await writeFile(join(dir, "src", name as string), css as string);
      clearCache();
      const { code, output } = await check();
      expect(code, name).toBe(1);
      expect(output).toContain("md:p-4");
    }
  });

  it("is nothing to check when it is the only stylesheet", async () => {
    await app();
    await writeFile(
      join(dir, "src", "reset.css"),
      `html { margin: 0; }\n@import "tailwindcss/theme";`,
    );
    const { code, output } = await check({ css: join(dir, "src", "reset.css"), json: true });
    expect(code).toBe(2);
    expect(JSON.parse(output)).toMatchObject({ ok: false, code: 2, error: "no-utilities" });
  });

  it("names a prefix that hides in an import", async () => {
    // prefix() read off the entry alone missed this one, which the plugin itself warns
    // about, and the gate said only that the entry generates no utilities.
    await app();
    await writeFile(join(dir, "src", "tw.css"), `@import "tailwindcss" prefix(tw);`);
    await writeFile(join(dir, "src", "main.css"), `@import "./tw.css";`);
    const { code, output } = await check({ css: join(dir, "src", "main.css"), json: true });
    expect(code).toBe(1);
    expect(JSON.parse(output)).toMatchObject({ error: "unconfigured-prefix", prefix: "tw" });
  });

  it("still passes a split entry whose partials generate the utilities", async () => {
    await mkdir(join(dir, "src"), { recursive: true });
    await writeFile(join(dir, "src", "a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "src", "theme.css"), `@import "tailwindcss/theme.css";`);
    await writeFile(join(dir, "src", "utilities.css"), `@import "tailwindcss/utilities.css";`);
    await writeFile(
      join(dir, "src", "app.css"),
      `@import "./theme.css";\n@import "./utilities.css";`,
    );
    const { code } = await check({ css: join(dir, "src", "app.css") });
    expect(code).toBe(0);
  });
});

describe("a Tailwind older than the plugins can drive", () => {
  it("says which version it needs, rather than blaming the stylesheet", async () => {
    // `@source inline(…)` parses from 4.1.0. On 4.0.x the build died with Tailwind's
    // "`@source` paths must be quoted." — naming neither tailess nor the version — and
    // `check` put 29 missing keys down to a moved breakpoint.
    const tw = join(dir, "node_modules", "tailwindcss");
    await mkdir(tw, { recursive: true });
    await writeFile(
      join(tw, "package.json"),
      JSON.stringify({ name: "tailwindcss", version: "4.0.17", main: "index.js" }),
    );
    await writeFile(join(tw, "index.js"), "exports.compile = async () => ({ build: () => '' });");
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    // Thrown, like every "nothing could be checked" failure: the binary turns it into
    // exit 2 and prints the message.
    await expect(check()).rejects.toThrow(/tailwindcss 4\.1 or later.*4\.0\.17/);
  });
});

describe("a Tailwind that is not to be found", () => {
  beforeEach(async () => {
    // Outside of this repository, which has one.
    await rm(dir, { recursive: true });
    dir = await mkdtemp(join(tmpdir(), "tailess-cli-"));
    await mkdir(join(dir, "app"));
    await writeFile(join(dir, "app/a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "app/a.css"), `@import "tailwindcss";`);
  });

  it("is not installed", async () => {
    await expect(check()).rejects.toThrow("tailwindcss is not installed here");
    // Nor is it where the project's Plug'n'Play has none.
    await writeFile(join(dir, ".pnp.cjs"), "");
    withPnp(dir);
    await expect(check()).rejects.toThrow("tailwindcss is not installed here");
  });

  it("may be in Yarn's Plug'n'Play, which npx leaves out", async () => {
    await writeFile(join(dir, ".pnp.cjs"), "");
    await expect(check({ cwd: join(dir, "app") })).rejects.toThrow("Run `yarn tailess check`");
  });
});

describe("code that only looks like a tailess call", () => {
  it("passes event handlers and inline lookups, which are healthy code", async () => {
    // Each of these failed the gate: `end:animate-spin` from an EventEmitter handler,
    // `click:hidden` from jQuery, `primary:bg-blue-600` from an inline lookup object —
    // "3 of 3 runtime-built classes reach the element with no rule".
    await writeFile(
      join(dir, "stream.ts"),
      `stream.on("end", () => el.classList.remove("animate-spin"));\n` +
        `socket.on("message", () => el.classList.add("hidden"));\n`,
    );
    await writeFile(
      join(dir, "menu.ts"),
      `import { ss } from "tailess";\n` +
        `$("#menu").on("click", () => $("#nav").toggleClass("hidden flex"));\n` +
        `export const pill = (tone) => ss("rounded", { primary: "bg-blue-600", danger: "bg-red-600" }[tone]);\n` +
        `export const pad = (k) => ss({ md: { a: "p-2", b: "p-4" }[k] });\n`,
    );
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    const { code, output } = await check({ strict: true });
    expect(output).not.toContain("no rule");
    expect(code).toBe(0);
  });

  /**
   * Another library's call per file, each sharing a helper's name. All but the last three
   * failed the gate: "10 of 11 runtime-built classes reach the element with no rule", in a
   * project with no tailess in it. The value is a utility, and the "variant" the other
   * library's word.
   */
  const foreign: Record<string, string> = {
    "client.ts": `client.variants({ visibility: "visible" });`,
    "shop.ts": `shop.variants({ filter: { state: "hidden" } });`,
    "crypto.ts": `crypto.ss({ mode: "block" });`,
    "table.ts": `$(table).responsive("fast", { display: "block" });`,
    "own.ts": `function responsive(a, b) { return [a, b]; }\nresponsive("x", { position: "absolute" });`,
    "api.ts": `api.group("users", "list", "table");`,
    "net.ts": `net.peer("a", "b", "fixed");`,
    "clock.ts": `clock.until("noon", "static");`,
    "range.ts": `range.between("a", "b", "table");`,
    "path.ts": `path.withPrefix("tmp", "flex");`,
    "socket.ts": `socket.on("open", "hidden");`,
    "stream.ts": `stream.on("end", "animate-spin");`,
    "menu.ts": `$(el).on("click", "hidden");`,
  };
  const passed = { code: 0, broken: {}, diagnostics: [] };

  it("passes another library's calls that share a helper's name", async () => {
    expect(await verdict(foreign)).toEqual({ ...passed, checked: 0 });
  });

  it("passes them in files that use tailess as well", async () => {
    const beside = Object.entries(foreign).map(([file, code]) => [
      file,
      `import { cn, ss } from "tailess";\n${code}\nexport const own = cn(ss({ md: "p-4" }));\n`,
    ]);
    expect(await verdict(Object.fromEntries(beside))).toEqual({ ...passed, checked: 2 });
  });

  it("passes a bare call under a name the file got from somewhere else", async () => {
    // `./lib/ui` hands on every helper, which must not make the others' its own.
    const tree = {
      "lib/ui.ts": `export * from "tailess";`,
      "lib/dom.ts": `export const on = (event: string, target: string) => {};`,
      "relative.ts": `import { on } from "./lib/dom";\non("toggle", "hidden");`,
      "alias.ts": `import { on } from "@/lib/dom";\non("toggle", "hidden");`,
      "node_modules/solid-js/package.json": `{ "name": "solid-js" }`,
      "package.ts": `import { on } from "solid-js";\non("mode", "hidden");`,
      "parameter.ts": `export const listen = ({ on }) => on("toggle", "hidden");`,
      "public/bus.js": `function on(event, target) { return [event, target]; }`,
      "public/menu.js": `on("toggle", "hidden");`,
      "vendor.mjs": `on("toggle", "hidden");\n//# sourceMappingURL=vendor.mjs.map\n`,
      "Menu.vue":
        `<script>\nexport default { methods: { responsive(a, b) { return [a, b]; } } };\n</script>\n` +
        `<template><b @click="responsive('x', { position: 'absolute' })" /></template>\n`,
    };
    expect(await verdict(tree)).toEqual({ ...passed, checked: 0 });
  });

  it("passes a call that never runs", async () => {
    const tree = {
      "a.ts": `// was: responsive("x", { position: "absolute" })\nexport {};\n`,
      "branch.ts":
        `import { ss, withPrefix } from "tailess";\nexport const a = ss({\n  hover: open\n    ? "p-6"\n` +
        `    // : withPrefix("sidebar", "flex")\n    : /* on("toggle", "hidden") */ "p-2",\n});\n`,
      "README.md": '# Bus\n\n```js\non("toggle", "hidden");\n```\n',
      "index.html": `<button onclick="on('menu', 'hidden')">Menu</button>\n`,
    };
    // The two that do run: `hover:p-6` and `hover:p-2`.
    expect(await verdict(tree)).toEqual({ ...passed, checked: 2 });
  });

  it("passes a size and a declared key that nothing running builds", async () => {
    // Nobody else says `md:`, so these counted wherever they stood: behind the prefix each
    // failed a project over an example, or over the line somebody left for later.
    const page = (code: string) => `<p>http://x.io</p>\n${code}\n<p>src/*</p>\n`;
    const tree = {
      "setup.ts": `import { configure } from "tailess";\nconfigure({ prefix: "tw", keys: ["sidebar"] });\n`,
      "Card.tsx": `import { ss } from "tailess";\nexport const card = ss({ md: "tw:p-9" });\n`,
      "line.ts": `// was: ss({ md: "p-1" })\nexport {};\n`,
      "block.ts": `export const a = 1; /* ss({ sidebar: "p-1" }) */\n`,
      "doc.ts": `/**\n * @example\n * ss({ lg: "p-1", sidebar: "p-2" })\n */\nexport const a = 1;\n`,
      "Old.tsx": `export const A = () => <p>http://x.io {/* ss({ md: "p-2" }) */}</p>; // ss({ lg: "p-2" })\n`,
      "Old.vue": `<template>${page(`<!-- <b :class="ss({ md: 'p-3' })" /> -->`)}</template>\n`,
      "Old.svelte": page(`<!-- <b class={ss({ md: "p-4" })} /> -->{/* ss({ lg: "p-4" }) */ a}`),
      "Old.astro": page(`<!-- {ss({ md: "p-5" })} -->{/* ss({ lg: "p-5" }) */}`),
      "old.html": page(`<!-- <b onclick="ss({ md: 'p-6' })"></b> -->`),
      "README.md": page(
        `Not \`ss({ md: "p-7" })\`:\n\n\`\`\`ts\nss({ sidebar: "p-7" });\n\`\`\`\n\n    ss({ lg: "p-7" });\n`,
      ),
      "guide.mdx": page(
        `Not \`ss({ md: "p-8" })\`:\n\n\`\`\`ts\nss({ lg: "p-8" });\n\`\`\`\n\n{/* ss({ md: "p-8" }) */}`,
      ),
      "docusaurus.md": `import { ss } from "tailess"; // ss({ md: "p-9" })\n\n<p>{/* ss({ lg: "p-9" }) */}</p>\n`,
      "mdsvex.md": page(
        `<script>\nimport { ss } from "tailess";\n</script>\n<p>{/* ss({ md: "p-10" }) */ a}</p>`,
      ),
    };
    expect(await verdict(tree, `@import "tailwindcss" prefix(tw);`)).toEqual({
      ...passed,
      checked: 1,
    });
  });

  it("passes one inside a call of tailess's", async () => {
    const tree = {
      "a.ts":
        `import { ss } from "tailess";\nexport const a = ss({ md: client.variants({ visibility: "visible" }) });\n` +
        `export const b = ss({ lg: api.group("users", "list", "table") });\n`,
    };
    expect(await verdict(tree)).toMatchObject(passed);
  });

  it("passes a map of styles, whose sizes are variants and whose properties are not", async () => {
    const tree = {
      "theme.ts":
        `theme.variants({ md: { display: "block" }, sm: { visibility: "visible" } });\n` +
        `theme.variants({ primary: "bg-blue-500 hover:bg-blue-600", "*": "hidden" });\n`,
    };
    expect(await verdict(tree)).toMatchObject(passed);
  });

  it("passes a state or a query of somebody else's behind a Tailwind prefix", async () => {
    // `open` is a variant, and `open:hidden` has no rule only because nothing here is
    // written `tw:`. So it was reported as a class that forgot to be.
    const tree = {
      "setup.ts": `import { configure } from "tailess";\nconfigure({ prefix: "tw" });\n`,
      "Card.tsx": `import { ss } from "tailess";\nexport const card = ss({ md: "tw:p-4" });\n`,
      "a.ts":
        `socket.on("open", "hidden");\n$(document).on("focus", "table", select);\n` +
        `stream.on("end", "animate-spin");\n$(el).on("click", "hidden");\n` +
        `CSS.supports("display", "grid");\nparams.has("tab", "table");\nitems.nth(3, "table");\n` +
        `api.group("users", "open", "table");\n$(row).data("role", "row", "table");\n` +
        `router.variants({ "*": "hidden" });\n`,
    };
    const css = `@import "tailwindcss" prefix(tw);`;
    expect(await verdict(tree, css)).toEqual({ ...passed, checked: 1 });
  });

  it("passes another library's braces, which --strict read as a class Tailwind cannot take", async () => {
    const tree = {
      "a.ts":
        `import { ss } from "tailess";\nexport const title = i18n.has("greeting", "{name}");\n` +
        `router.data("path", "/users/[id]", "{id}");\n// ss({ md: "after:content-['{']" })\n` +
        `export const card = ss({ md: "p-4" });\n`,
    };
    expect(await verdict(tree)).toEqual({ ...passed, checked: 1 });
  });

  /** A project that takes only `cn` from tailess, which needs no plugin and no `configure()`. */
  const onlyCn = {
    "vite.config.ts": `import tailwind from "@tailwindcss/vite";\nexport default { plugins: [tailwind()] };`,
    "a.ts": `import { cn } from "tailess";\nexport const a = (more) => cn("flex", more);`,
  };

  it("does not ask for the plugin or the prefix on another library's account", async () => {
    const tree = {
      ...onlyCn,
      "b.ts":
        `socket.on("open", "hidden");\nclient.variants({ fadeIn: "visible" });\n` +
        `stream.on("end", "animate-spin");\n$(el).on("click", "hidden");\n`,
    };
    expect(await verdict(tree)).toEqual({ ...passed, checked: 0 });
    // Not under --strict, which fails on the prefix nobody configures with or without a call.
    await writeFile(join(dir, "app.css"), `@import "tailwindcss" prefix(tw);`);
    const { code, output } = await check();
    expect(output).toContain("nothing to check");
    expect(code).toBe(0);
  });

  /**
   * Calls that wait for an event called what a variant is: a size, a state, a key the
   * project declares. What tells them apart is that each is handed more than classes.
   */
  const waiting: Record<string, string> = {
    "arrow.ts": `breakpoints.on("md", () => nav.show("flex"));`,
    "function.ts": `breakpoints.on("md", function () { nav.style.display = "flex"; });`,
    "typed.ts": `bus.on("offline", async (event: Change<string>): Promise<void> => show("block"));`,
    "debounced.ts": `breakpoints.on("md", debounce(() => nav.show("flex"), 100));`,
    "bound.ts": `breakpoints.on("max-lg", function () { this.show("flex"); }.bind(this));`,
    "partial.ts": `bus.on("offline", banner.show.bind(banner, "block"));`,
    "returned.ts": `breakpoints.on("md", toggle("hidden"));\nbus.on("offline", on.show?.("block"));`,
    "delegated.ts": `$(document).on("offline", "table", refresh);`,
    "state.ts": `sensor.on("in-range", throttle(() => light.show("block")));`,
    "bare.ts": `import { on } from "./events";\non("lg", debounce(() => nav.show("flex")));`,
    "events.ts": `export const on = (event: string, run: () => void) => {};`,
  };

  it("passes a call that waits for an event with a variant's name", async () => {
    // Behind the prefix none of these has a rule, for want of a `tw:` nobody meant to write.
    const tree = {
      "setup.ts": `import { configure } from "tailess";\nconfigure({ prefix: "tw", keys: ["offline"] });\n`,
      "Card.tsx": `import { ss } from "tailess";\nexport const card = ss({ md: "tw:p-4" });\n`,
      ...waiting,
    };
    const css = `@import "tailwindcss" prefix(tw);\n@custom-variant offline (&:is(.offline *));`;
    expect(await verdict(tree, css)).toMatchObject(passed);
  });

  it("does not ask for the plugin or the prefix on account of one either", async () => {
    expect(await verdict({ ...onlyCn, ...waiting })).toEqual({ ...passed, checked: 0 });
    await writeFile(join(dir, "app.css"), `@import "tailwindcss" prefix(tw);`);
    const { code, output } = await check();
    expect(output).toContain("nothing to check");
    expect(code).toBe(0);
  });

  it("counts a class that an event's call and a map from another file both build", async () => {
    const tree = {
      "setup.ts": `import { configure } from "tailess";\nconfigure({ prefix: "tw" });`,
      "maps.ts": `export const box = { md: "flex" };`,
      "b.ts":
        `import { box } from "./maps";\nui.ss(box);\n` +
        `breakpoints.on("md", debounce(() => nav.show("flex")));`,
    };
    const { code, broken } = await verdict(tree, `@import "tailwindcss" prefix(tw);`);
    expect(broken).toEqual({ "md:flex": ["b.ts"] });
    expect(code).toBe(1);
  });

  it("does not ask for them on account of an example", async () => {
    // Our own `AGENTS.md` tells people to copy a page of these into their project.
    const examples = {
      "AGENTS.md": '- Never `ss({ md: size })`: write `ss({ md: cond ? "p-4" : "p-2" })`\n',
      "README.md": '# ui\n\n```tsx\nimport { ss } from "tailess";\nss({ md: "p-4" });\n```\n',
      "b.ts": `// was: ss({ md: "p-4" })\nexport {};\n`,
    };
    expect(await verdict({ ...onlyCn, ...examples })).toEqual({ ...passed, checked: 0 });
    await writeFile(join(dir, "app.css"), `@import "tailwindcss" prefix(tw);`);
    const { code, output } = await check();
    expect(output).toContain("nothing to check");
    expect(code).toBe(0);
  });

  it("asks for both as soon as tailess builds a class", async () => {
    for (const own of [
      // A state is anybody's word, so this one is known by its import.
      `import { ss } from "tailess";\nss({ hover: "flex" });`,
      `ui.ss({ "sidebar-open": { md: "flex" } });`,
      `ui.on("focus-visible", "flex");`,
      `breakpoints.on("md", debounce(() => nav.show("flex")));\nui.on("md", "flex");`,
      `breakpoints.on("md", debounce(() => nav.show("flex")));\nconst box = { md: "flex" };\nui.ss(box);`,
    ]) {
      const tree = { ...onlyCn, "b.ts": own };
      expect(await verdict(tree), own).toMatchObject({ code: 1, error: "plugin-unwired" });
      await rm(join(dir, "vite.config.ts"));
      const css = `@import "tailwindcss" prefix(tw);`;
      expect(await verdict({ "b.ts": own }, css), own).toMatchObject({
        code: 1,
        error: "unconfigured-prefix",
      });
    }
  });

  it("says there was nothing to check when every class was somebody else's", async () => {
    await writeFile(join(dir, "client.ts"), `client.variants({ visibility: "visible" });`);
    // A size is a reason to compile, and what it stands on here is not a class.
    await writeFile(join(dir, "theme.ts"), `theme.variants({ md: { display: "block" } });`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    const { code, output } = await check();
    expect(output).toContain("found no runtime-built classes — nothing to check");
    expect(code).toBe(0);
  });
});

/**
 * The other half of leaving other libraries alone. A helper reaches a file in more ways than
 * an import of the package, and a class it builds there without a rule is as unstyled.
 */
describe("a class with no rule, however its helper came to the file", () => {
  it("fails on a key nobody knows wherever the call is known to be tailess's", async () => {
    const tree = {
      "named.ts": `import { ss } from "tailess";\nss({ mdd: "p-1" });`,
      "namespace.ts": `import * as t from "tailess";\nt.ss({ mdd: "p-2" });`,
      "required.cjs": `const { ss } = require("tailess");\nss({ mdd: "p-3" });`,
      "lib/ui.ts": `export { ss, withPrefix } from "tailess";`,
      "lib/index.ts": `export * from "./ui";`,
      "relative.ts": `import { ss } from "./lib/ui";\nss({ mdd: "p-4" });`,
      "alias.ts": `import { ss } from "@/lib/ui";\nss({ mdd: "p-5" });`,
      "index.ts": `import { ss } from "./lib";\nss({ mdd: "p-6" });`,
      "whole.ts": `import * as ui from "./lib/ui";\nui.ss({ mdd: "p-7" });`,
      "Auto.vue": `<template><b :class="ss({ mdd: 'p-8' })">Turn it on, or off.</b></template>`,
      "Auto.tsx": `export const A = () => <b className={withPrefix("midnight", "p-9")} />;`,
      "nested.ts": `import { ss, withPrefix } from "tailess";\nss({ md: withPrefix("nope", "p-10") });`,
    };
    const { code, broken } = await verdict(tree);
    expect(broken).toEqual({
      "md:nope:p-10": ["nested.ts"],
      "mdd:p-1": ["named.ts"],
      "mdd:p-2": ["namespace.ts"],
      "mdd:p-3": ["required.cjs"],
      "mdd:p-4": ["relative.ts"],
      "mdd:p-5": ["alias.ts"],
      "mdd:p-6": ["index.ts"],
      "mdd:p-7": ["whole.ts"],
      "mdd:p-8": ["Auto.vue"],
      "midnight:p-9": ["Auto.tsx"],
      "nope:p-10": ["nested.ts"],
    });
    expect(code).toBe(1);
  });

  it("lists what on() builds through a barrel imported whole and through a wrapper", async () => {
    // Neither class was on the list, so neither had a rule, and the gate called every one it
    // knew of styled. `ss` was read through both all along.
    const tree = {
      "setup.ts": `import { configure } from "tailess";\nconfigure({ keys: ["sidebar-open"] });`,
      "lib/ui.ts": `export * from "tailess";`,
      "lib/wrap.ts": `import { on, ss } from "tailess";\nexport const ui = { on, ss };`,
      "barrel.ts": `import * as u from "./lib/ui";\nu.on("sidebar-open", "p-1");`,
      "wrapper.ts":
        `import { ui } from "./lib/wrap";\nui.on("sidebar-open", "p-2");\n` +
        `ui.on(["sidebar-open", "md"], "p-3");\nui.ss({ "sidebar-open": "p-4" });`,
    };
    const css = `@import "tailwindcss";\n@custom-variant sidebar-open (&:is(.open *));`;
    expect(await verdict(tree, css)).toEqual({ code: 0, broken: {}, diagnostics: [], checked: 4 });
    // And it answers for them: without the variant in the CSS, each is named.
    const { code, broken } = await verdict(tree);
    expect(broken).toEqual({
      "sidebar-open:md:p-3": ["wrapper.ts"],
      "sidebar-open:p-1": ["barrel.ts"],
      "sidebar-open:p-2": ["wrapper.ts"],
      "sidebar-open:p-4": ["wrapper.ts"],
    });
    expect(code).toBe(1);
  });

  it("fails on a key on() does not know, wherever the call is known to be tailess's", async () => {
    const tree = {
      "lib/ui.ts": `export * from "tailess";`,
      "whole.ts": `import * as u from "./lib/ui";\nu.on("sidebr-open", "p-1");`,
      // A function in the value makes a call look like an emitter's. This one is known.
      "memo.ts": `import { on } from "tailess";\non("sidebr-open", useMemo(() => "p-2", []));`,
      "theirs.ts": `bus.on("sidebr-open", "p-3");`,
    };
    const { code, broken } = await verdict(tree);
    expect(broken).toEqual({ "sidebr-open:p-1": ["whole.ts"], "sidebr-open:p-2": ["memo.ts"] });
    expect(code).toBe(1);
  });

  it("fails on a size the theme took away, through a wrapper or any other call", async () => {
    // Nothing says these are tailess's, and nothing has to: `md:p-4` can only be a class.
    const tree = {
      "lib/ui.ts": `import { ss as base } from "tailess";\nexport const ui = { ss: base };`,
      "object.ts": `import { ui } from "./lib/ui";\nui.ss({ dark: { md: "p-1" }, "max-md": "p-2" });`,
      "function.ts": `function responsive(a, b) { return base(a, b); }\nresponsive("p-2", { md: "p-3" });`,
      "stacked.ts": `ui.ss({ md: ui.has("[data-x]", "p-4") });\nui.until("md", "p-5");`,
      "client.ts": `client.variants({ md: "block" });`,
    };
    const css = `@import "tailwindcss";\n@theme { --breakpoint-md: initial; }`;
    const { code, broken } = await verdict(tree, css);
    expect(broken).toMatchObject({
      "dark:md:p-1": ["object.ts"],
      "max-md:p-2": ["object.ts"],
      "md:p-3": ["function.ts"],
      "md:has-[[data-x]]:p-4": ["stacked.ts"],
      "max-md:p-5": ["stacked.ts"],
      "md:block": ["client.ts"],
    });
    expect(code).toBe(1);
  });

  it("fails on a key the project declares and its CSS does not, through a wrapper", async () => {
    const tree = {
      "setup.ts": `import { configure } from "tailess";\nconfigure({ keys: ["sidebar", "3xl", "max-4xl"] });`,
      "a.ts":
        `ui.ss({ sidebar: "p-1", "3xl": { hover: "p-2" }, aside: "p-3" });\n` +
        `ui.between("md", "3xl", "p-4");\nui.ss({ "max-4xl": "p-5" });`,
    };
    const { code, broken } = await verdict(tree);
    expect(broken).toEqual({
      "3xl:hover:p-2": ["a.ts"],
      "max-4xl:p-5": ["a.ts"],
      "md:max-3xl:p-4": ["a.ts"],
      "sidebar:p-1": ["a.ts"],
    });
    expect(code).toBe(1);
  });

  it("knows a variant only the CSS has, in a class that fails for another reason", async () => {
    const tree = { "a.ts": `ui.ss({ "sidebar-open": { md: "p-1" }, sidebar: { md: "p-2" } });` };
    const { broken } = await verdict(
      tree,
      `@import "tailwindcss";\n@theme { --breakpoint-md: initial; }\n` +
        "@custom-variant sidebar-open (&:is(.open *));",
    );
    expect(broken).toEqual({ "sidebar-open:md:p-1": ["a.ts"] });
  });

  it("fails on a class without the Tailwind prefix, through a wrapper too", async () => {
    const tree = {
      "setup.ts": `import { configure } from "tailess";\nconfigure({ prefix: "tw" });\n`,
      "wrapper.ts": `ui.ss({ md: "p-1", "group-hover": "p-2", lg: "tw:p-3" });`,
      "auto.ts": `on("open", "p-4");`,
      "on.ts":
        `ui.on("md", cn("p-5", more));\nui.on("group-hover", (wide) ? "p-6" : "p-7");\n` +
        `ui.on("lg", [match(size, { a: "p-9" }), { "p-10": open }],);`,
      "memo.ts": `import { on } from "tailess";\non("md", useMemo(() => "p-8", []));`,
    };
    const { code, broken } = await verdict(tree, `@import "tailwindcss" prefix(tw);`);
    expect(broken).toEqual({
      "group-hover:p-2": ["wrapper.ts"],
      "group-hover:p-6": ["on.ts"],
      "group-hover:p-7": ["on.ts"],
      "lg:p-10": ["on.ts"],
      "lg:p-9": ["on.ts"],
      "md:p-1": ["wrapper.ts"],
      "md:p-5": ["on.ts"],
      "md:p-8": ["memo.ts"],
      "open:p-4": ["auto.ts"],
    });
    expect(code).toBe(1);
  });

  it("fails on a call after a // or a /* that is text of the page", async () => {
    // In the text of markup these are a URL and a glob. Read as comments they took the call
    // after them along, down to the import of tailess in a `<script>` further on.
    const own = `import { ss } from "tailess";\n`;
    const tree = {
      "setup.ts": `import { configure } from "tailess";\nconfigure({ prefix: "tw" });\n`,
      "Url.tsx": `${own}export const A = () => <a>http://x.io {ss({ open: "p-1" })}</a>;\n`,
      "Glob.tsx": `${own}export const A = () => <p>src/*.ts {ss({ open: "p-2" })} and dist/*/x</p>;\n`,
      "Below.js": `${own}export const A = () => <p>src/*</p>;\n\nexport const b = ss({ open: "p-3" });\n`,
      "Hole.vue": `<script setup>\n${own}</script>\n<template><a>http://x.io {{ ss({ open: "p-4" }) }}</a></template>\n`,
      "Last.vue": `<template><p>src/*</p><b :class="ss({ open: 'p-5' })" /></template>\n<script setup>\n${own}</script>\n`,
      "Text.svelte": `<script>\n${own}</script>\n<a href="http://x.io">// {ss({ open: "p-6" })}</a>\n`,
      "Text.astro": `---\n${own}---\n<a>http://x.io <b class={ss({ open: "p-7" })} /></a>\n`,
      "text.mdx": `${own}\nSee http://x.io <b className={ss({ open: "p-8" })} />\n`,
      // Docusaurus reads a `.md` as MDX, where an indented line is no block of code.
      "text.md": `${own}\n<Card>\n\n    http://x.io <b className={ss({ open: "p-10" })} />\n\n</Card>\n`,
      "Size.tsx": `export const A = () => <a>http://x.io {ui.ss({ md: "p-9" })}</a>;\n`,
      "maps.ts": `export const box = { open: "p-11" };\n`,
      "Map.tsx": `${own}import { box } from "./maps";\nexport const A = () => <a>http://x.io {ss(box)}</a>;\n`,
    };
    const { code, broken } = await verdict(tree, `@import "tailwindcss" prefix(tw);`);
    expect(broken).toEqual({
      "md:p-9": ["Size.tsx"],
      "open:p-1": ["Url.tsx"],
      "open:p-10": ["text.md"],
      "open:p-11": ["Map.tsx"],
      "open:p-2": ["Glob.tsx"],
      "open:p-3": ["Below.js"],
      "open:p-4": ["Hole.vue"],
      "open:p-5": ["Last.vue"],
      "open:p-6": ["Text.svelte"],
      "open:p-7": ["Text.astro"],
      "open:p-8": ["text.mdx"],
    });
    expect(code).toBe(1);
  });

  it("reads past a Tailwind prefix the class does have", async () => {
    const tree = {
      "setup.ts": `import { configure } from "tailess";\nconfigure({ prefix: "tw" });\n`,
      "a.ts":
        `ui.ss({ md: "tw:p-1" });\n` +
        `ui.ss({ "sidebar-open": { md: "tw:p-2" }, sidebar: { md: "tw:p-3" } });`,
    };
    const { broken } = await verdict(
      tree,
      `@import "tailwindcss" prefix(tw);\n@theme { --breakpoint-md: initial; }\n` +
        "@custom-variant sidebar-open (&:is(.open *));",
    );
    expect(broken).toEqual({ "tw:md:p-1": ["a.ts"], "tw:sidebar-open:md:p-2": ["a.ts"] });
  });

  it("fails on a key nobody knows in a map held in a variable or another file", async () => {
    const tree = {
      "maps.ts": `export const card = { mdd: "p-1" };\n`,
      "imported.ts": `import { ss } from "tailess";\nimport { card } from "./maps";\nss(card);`,
      "held.ts": `import { ss } from "tailess";\nconst box = { mdd: "p-2" };\nss(box);`,
      "recipe.ts":
        `import { variants } from "tailess";\nconst config = { variants: { tone: { a: { mdd: "p-3" } } } };\n` +
        "variants(config);",
      "auto.ts": `const box = { mdd: "p-4" };\nexport const own = ss(box);`,
      "theirs.ts": `const query = { visibility: "visible" };\nclient.ss(query);\nclient.variants(query);`,
    };
    const { code, broken } = await verdict(tree);
    expect(broken).toEqual({
      "mdd:p-1": ["imported.ts"],
      "mdd:p-2": ["held.ts"],
      "mdd:p-3": ["recipe.ts"],
      "mdd:p-4": ["auto.ts"],
    });
    expect(code).toBe(1);
  });

  it("names only the files where tailess builds the class", async () => {
    const tree = {
      "ours.ts": `import { ss } from "tailess";\nss({ mode: "block" });`,
      "theirs.ts": `crypto.ss({ mode: "block" });\nclient.variants({ visibility: "visible" });`,
    };
    const { broken, checked } = await verdict(tree);
    expect(broken).toEqual({ "mode:block": ["ours.ts"] });
    expect(checked).toBe(1);
  });

  it("and only those where the call runs", async () => {
    const tree = {
      "a.ts": `ui.ss({ md: "p-4" });`,
      "b.ts": `// was: ui.ss({ md: "p-4" });\nui.ss({ lg: "p-4" });`,
      "README.md": '```ts\nui.ss({ md: "p-4" });\n```\n',
    };
    const css = `@import "tailwindcss";\n@theme { --breakpoint-md: initial; }`;
    const { broken, checked } = await verdict(tree, css);
    expect(broken).toEqual({ "md:p-4": ["a.ts"] });
    expect(checked).toBe(2);
  });
});

/**
 * Shapes where the gate passed over an unstyled element: the scanner enumerated nothing
 * for the class the runtime built — or a different class — so there was nothing to fail.
 */
describe("shapes the gate used to pass over", () => {
  const stylesheet = `@import "tailwindcss";`;

  it("checks a class with a semicolon, and one past 255 characters, and finds them styled", async () => {
    // Both were dropped from the candidate list: unstyled, and "nothing to check".
    const image = "bg-[url(data:image/svg+xml;base64,PHN2Zz4=)]";
    const layer = "radial-gradient(at_40%_20%,hsla(28,100%,74%,1)_0px,transparent_50%)";
    const gradient = `bg-[${Array(5).fill(layer).join(",")}]`;
    await writeFile(
      join(dir, "a.tsx"),
      `import { ss } from "tailess";\nss({ md: "${image}" });\nss({ lg: "${gradient}" });\n`,
    );
    await writeFile(join(dir, "a.css"), stylesheet);
    const { code, output } = await check({ strict: true });
    expect(output).toContain("2 runtime-built classes checked");
    expect(output).toContain("every one has CSS");
    expect(code).toBe(0);
  });

  it("fails on a semicolon in a variant, which Tailwind refuses", async () => {
    // Carried now, so compiled — and `has-[a;b]:p-4` has no rule. It used to be dropped
    // and pass with a warning, over the same unstyled element.
    await writeFile(join(dir, "a.tsx"), `import { has } from "tailess";\nhas("a;b", "p-4");\n`);
    await writeFile(join(dir, "a.css"), stylesheet);
    const { code, output } = await check();
    expect(output).toContain("has-[a;b]:p-4");
    expect(code).toBe(1);
  });

  it("checks on() through a namespace import, with a key the project declares", async () => {
    await writeFile(
      join(dir, "a.tsx"),
      `import * as t from "tailess";\nt.configure({ keys: ["sidebar-open"] });\n` +
        `export const x = t.on("sidebar-open", "translate-x-0");\n`,
    );
    await writeFile(
      join(dir, "a.css"),
      `${stylesheet}\n@custom-variant sidebar-open (&:where([data-sidebar-open] *));\n`,
    );
    const styled = await check({ strict: true });
    expect(styled.output).toContain("1 runtime-built classes checked");
    expect(styled.code).toBe(0);
  });

  it("fails on that key when the stylesheet does not declare it", async () => {
    await writeFile(
      join(dir, "a.tsx"),
      `import * as t from "tailess";\nexport const x = t.on("sidebar-open", "translate-x-0");\n`,
    );
    await writeFile(join(dir, "a.css"), stylesheet);
    const { code, output } = await check();
    expect(output).toContain("sidebar-open:translate-x-0");
    expect(code).toBe(1);
  });

  it("checks the negative branch of a value, and fails a position no rule matches", async () => {
    await writeFile(
      join(dir, "a.tsx"),
      `import { data } from "tailess";\nexport const x = data("dir", forward ? 1 : -1, "-translate-x-full");\n`,
    );
    await writeFile(join(dir, "a.css"), stylesheet);
    const signed = await check({ strict: true });
    expect(signed.output).toContain("2 runtime-built classes checked");
    expect(signed.code).toBe(0);
  });

  it("fails the position the runtime builds for a negative branch", async () => {
    // `nth(-1, …)` builds `nth--1:`, a rule Tailwind never generates. The sweep read the
    // branch as `1`, and `check` passed on `nth-1:border-b-0`.
    await writeFile(
      join(dir, "a.tsx"),
      `import { nth } from "tailess";\nexport const x = nth(last ? -1 : 1, "border-b-0");\n`,
    );
    await writeFile(join(dir, "a.css"), stylesheet);
    const { code, output } = await check();
    expect(output).toContain("nth--1:border-b-0");
    expect(code).toBe(1);
  });

  it("fails --strict on a helper argument the scanner cannot read", async () => {
    // Each built a class nothing enumerated. `data` was the quietest: it enumerated the
    // presence form, which has CSS, and the gate called the build styled.
    await writeFile(
      join(dir, "a.tsx"),
      `import { on, data, until } from "tailess";\nexport const a = on("hover", size);\n` +
        `export const b = data("state", state, "opacity-100");\nexport const c = until(bp, "p-2");\n`,
    );
    await writeFile(join(dir, "a.css"), stylesheet);
    const { code, output } = await check({ strict: true });
    expect(output).toContain("on() is given `size` for its classes");
    expect(output).toContain("data() is given `state` for its value");
    expect(output).toContain("until() is given `bp` for its breakpoint");
    expect(code).toBe(1);
  });

  it("fails --strict on what a call inside a bucket hands on, and lists the rest", async () => {
    // The first four passed, each with a class on the page and no rule for it. The last
    // had one as well, and its class was not even in the count.
    await writeFile(
      join(dir, "a.tsx"),
      `import { cn, match, on, ss } from "tailess";
export const f = (tone, size, className) => [
  ss({ md: cn("p-1", className) }),
  ss({ md: match(tone, { a: "p-1", b: size }) }),
  on("hover", ss({ base: size })),
  ss({ lg: { a: "p-1", b: size }[tone] }),
];
export const g = (tone, open) => ss({ md: match(tone, { a: "p-1", b: { underline: open } }) });
`,
    );
    await writeFile(join(dir, "a.css"), stylesheet);
    const { code, output } = await check({ strict: true });
    expect(output).toContain('is set to `cn("p-1", className)`, and `className` in it');
    expect(output).toContain("and `size` in it");
    expect(output).toContain("on() is given `ss({ base: size })` for its classes");
    expect(output).toContain('the "lg" bucket is set to');
    // md:p-1, md:underline and lg:p-1.
    expect(output).toContain("3 runtime-built classes checked");
    expect(code).toBe(1);
  });

  it("tells a key of the project's own from an option, in what a typed call is given", async () => {
    // Going by tailess's own keys alone, the scan lost `3xl:p-1`: no CSS, and nothing said.
    await writeFile(
      join(dir, "setup.ts"),
      `import { configure } from "tailess";\nconfigure({ keys: ["3xl"] });\n`,
    );
    await writeFile(
      join(dir, "a.ts"),
      `import { ss } from "tailess";\nss(define<Box>({ "3xl": "p-1" }));\n` +
        `ss({ md: pick<Tone>(tone, { danger: "p-2" }) });\n`,
    );
    await writeFile(join(dir, "a.css"), `${stylesheet}\n@theme { --breakpoint-3xl: 120rem; }`);
    const styled = await check({ strict: true });
    expect(styled.output).toContain("2 runtime-built classes checked");
    expect(styled.code).toBe(0);
    await writeFile(join(dir, "a.css"), stylesheet);
    const lost = await check();
    expect(lost.output).toContain("3xl:p-1");
    expect(lost.output).not.toContain("danger");
    expect(lost.code).toBe(1);
  });

  it("passes a typed lookup, and fails --strict on what one hands on", async () => {
    // `md:a:p-1` was listed for the first two, and `check` failed without `--strict` too.
    const lines = [
      `ss({ md: match<Tone, Record<Tone, string>>(tone, { a: "p-1", b: "p-2" }) })`,
      `ss({ md: pick<Tone>(tone, { a: "p-1", b: "p-2" }) })`,
      `on("hover", match<Tone, Record<Tone, string>>(tone, { a: "p-1", b: size }))`,
      `ss({ lg: names.join(" ") })`,
    ];
    const write = (of: string[]) =>
      writeFile(
        join(dir, "a.tsx"),
        `import { match, on, ss } from "tailess";\nexport const f = (tone, size, names) => [\n${of.join(",\n")},\n];\n`,
      );
    await writeFile(join(dir, "a.css"), stylesheet);
    await write(lines.slice(0, 2));
    const passed = await check({ strict: true });
    expect(passed.output).toContain("2 runtime-built classes checked");
    expect(passed.code).toBe(0);
    await write(lines);
    const failed = await check({ strict: true });
    expect(failed.output).toContain("and `size` in it");
    expect(failed.output).toContain('the "lg" bucket is set to `names.join(" ")`');
    expect(failed.output).toContain("3 runtime-built classes checked");
    expect(failed.code).toBe(1);
  });

  it("fails --strict on what + puts together, and passes whole classes joined with it", async () => {
    // Each of the first three left a class on the page with no rule, and the gate passed.
    const broken = [
      `ss({ md: "p-1 text-" + size })`,
      `ss({ lg: "p-" + (open ? "4" : "2") })`,
      `data("state", "op" + tone, "p-1")`,
    ];
    const whole = [
      `ss({ md: "p-1 " + "p-2" })`,
      `ss({ lg: "p-1" + (open ? " p-2" : "") })`,
      `data("state", n + 1 > 1 ? "open" : "closed", "p-1")`,
    ];
    const write = (of: string[]) =>
      writeFile(
        join(dir, "a.tsx"),
        `import { data, ss } from "tailess";\nexport const f = (size, open, tone, n) => [\n${of.join(",\n")},\n];\n`,
      );
    await writeFile(join(dir, "a.css"), stylesheet);
    await write(whole);
    const passed = await check({ strict: true });
    expect(passed.output).toContain("6 runtime-built classes checked");
    expect(passed.code).toBe(0);
    await write([...broken, ...whole]);
    const failed = await check({ strict: true });
    expect(failed.output).toContain('is set to `"p-1 text-" + size`, and `size` in it');
    expect(failed.output).toContain('The `+` makes "p-4"');
    expect(failed.output).toContain('data() is given `"op" + tone` for its value');
    expect(failed.code).toBe(1);
  });

  it("prints them without failing a gate that is not strict", async () => {
    await writeFile(
      join(dir, "a.tsx"),
      `import { on } from "tailess";\nexport const a = on(state, "p-4");\n`,
    );
    await writeFile(join(dir, "a.css"), stylesheet);
    const { code, output } = await check();
    expect(output).toContain("on() is given `state` for its state");
    expect(code).toBe(0);
  });

  it("fails --strict on a class holding both kinds of quote", async () => {
    await writeFile(
      join(dir, "a.tsx"),
      'import { ss } from "tailess";\nexport const x = ss({ md: `after:content-[\'a"b\']` });\n',
    );
    await writeFile(join(dir, "a.css"), stylesheet);
    const { code, output } = await check({ strict: true });
    expect(output).toContain("both kinds of quote");
    expect(code).toBe(1);
  });

  it("checks a map or a config held in a variable, and finds each styled", async () => {
    // "Found no runtime-built classes — nothing to check", over seven unstyled elements.
    await writeFile(join(dir, "maps.ts"), `export const shared = { md: "p-7" };\n`);
    await writeFile(
      join(dir, "a.tsx"),
      `import { ss, variants } from "tailess";
import { shared } from "./maps";
const box = { base: "p-4", md: "p-1" };
const config = { base: { md: "p-2" } };
const sizes = { size: { lg: { md: "p-3" } } };
const base = { md: "p-4" };
const slots = { root: { md: "p-5" } };
const large = { md: "p-6" };
export const a = ss(box);
export const b = variants(config);
export const c = variants({ variants: sizes });
export const d = variants({ base });
export const e = variants({ slots });
export const f = variants({ variants: { size: { lg: large } } });
export const g = ss(shared);
`,
    );
    await writeFile(join(dir, "a.css"), stylesheet);
    const { code, output } = await check({ strict: true });
    expect(output).toContain("7 runtime-built classes checked");
    expect(output).toContain("every one has CSS");
    expect(code).toBe(0);
  });

  it("fails on such a map when the stylesheet has no rule for it", async () => {
    await writeFile(
      join(dir, "a.tsx"),
      `import { ss } from "tailess";\nconst box = { md: "p-8" };\nexport const x = ss(box);\n`,
    );
    await writeFile(join(dir, "a.css"), `${stylesheet}\n@theme { --breakpoint-md: initial; }\n`);
    const { code, output } = await check();
    expect(output).toContain("md:p-8");
    expect(code).toBe(1);
  });

  it("fails --strict on what is in a variable under a prefix, wherever the map is", async () => {
    await writeFile(
      join(dir, "maps.ts"),
      `const size = "p-8";\nexport const box = { md: size };\n`,
    );
    await writeFile(
      join(dir, "a.tsx"),
      `import { ss } from "tailess";\nimport { box } from "./maps";\n` +
        `const wide = "w-full";\nconst own = { lg: wide };\nexport const x = ss(box, own);\n`,
    );
    await writeFile(join(dir, "a.css"), stylesheet);
    const { code, output } = await check({ strict: true });
    expect(output).toContain('the "md" bucket is set to `size`');
    expect(output).toContain('the "lg" bucket is set to `wide`');
    expect(code).toBe(1);
  });

  it("passes maps of plain classes, and a name that stands for something else", async () => {
    // The first are styled as they are. Read as the lookup above it, each parameter would
    // be `primary:bg-blue-600`, a class Tailwind has no rule for: a failed build.
    await writeFile(join(dir, "card.module.css"), ".root { color: red }");
    await writeFile(
      join(dir, "a.tsx"),
      `import { ss, variants } from "tailess";
import styles from "./card.module.css";
const tone = { primary: "bg-blue-600", danger: "bg-red-600" };
const plain = { base: "p-4" };
export const a = ss(plain, tone[name], styles.root);
export const b = variants({ variants: { tone } });
export const c = (tone: Styles) => ss(tone);
export const d = ({ tone, className }: Props) => ss(tone, className);
export const e = () => { const tone = make(); return ss(tone); };
export const f = maps.map((tone) => ss(tone));
export const g = (props: Props) => { const open = true, { tone } = props; return ss(open && tone); };
export const h = ({ size = dense ? "p-1" : plain, tone }: Props) => ss(size, tone);
`,
    );
    // Nor is this one of ours: `visibility:visible` would be a class with no rule.
    await writeFile(
      join(dir, "shop.ts"),
      `const query = { visibility: "visible" };\nexport const all = client.variants(query);\n`,
    );
    await writeFile(join(dir, "a.css"), stylesheet);
    const { code, output } = await check({ strict: true });
    expect(output).toContain("found no runtime-built classes");
    expect(code).toBe(0);
  });

  it("passes a class that is a key, in cn() and where responsive() takes its base", async () => {
    // Each has its rule. Each was a value "the scanner cannot read", which fails --strict.
    await writeFile(
      join(dir, "a.tsx"),
      `import { cn, responsive, ss } from "tailess";
const look = { hidden: !open };
const box = { md: cn({ hidden: !open }) };
export const a = responsive(look, { md: "block" });
export const b = responsive({ hidden: !open }, { md: "block" });
export const c = ss(box);
`,
    );
    await writeFile(join(dir, "a.css"), stylesheet);
    const { code, output } = await check({ strict: true });
    expect(output).toContain("2 runtime-built classes checked");
    expect(output).toContain("every one has CSS");
    expect(code).toBe(0);
  });
});

describe("stylesheets imported from packages", () => {
  it("follows a style-only export whose manifest is not itself exported", async () => {
    // tw-animate-css's shape, which shadcn/ui's Tailwind v4 stylesheet imports: the
    // package's exports map lists "." with a `style` condition and nothing else — not
    // `./package.json`. The real build resolved it; the gate reached for the manifest
    // through that exports map, got ERR_PACKAGE_PATH_NOT_EXPORTED, and exited 2.
    await pkg(
      "tw-animate-like",
      { exports: { ".": { style: "./dist/animate.css" } } },
      "dist/animate.css",
      "@utility animate-wiggle { rotate: 3deg; }",
    );
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4", hover: "animate-wiggle" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";\n@import "tw-animate-like";`);
    const { code, output } = await check();
    expect(output).not.toContain("not defined by");
    expect(code).toBe(0);
  });

  it("finds a scoped package, rather than looking for @scope/package.json", async () => {
    await pkg(
      "@acme/tokens",
      { exports: { ".": { style: "./tokens.css" }, "./package.json": "./package.json" } },
      "tokens.css",
      "@theme { --color-brand: #123456; }",
    );
    await writeFile(join(dir, "a.tsx"), `ss({ md: "text-brand" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";\n@import "@acme/tokens";`);
    const { code } = await check();
    expect(code).toBe(0);
  });

  it("follows a style condition on a subpath export", async () => {
    await pkg(
      "@acme/ui",
      { exports: { "./theme": { style: "./css/theme.css", default: "./index.js" } } },
      "css/theme.css",
      "@theme { --color-accent: #abcdef; }",
    );
    await writeFile(join(dir, "a.tsx"), `ss({ md: "bg-accent" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";\n@import "@acme/ui/theme";`);
    const { code } = await check();
    expect(code).toBe(0);
  });

  it("still reads a package's top-level style field when there is no exports map", async () => {
    await pkg("old-style", { style: "main.css" }, "main.css", "@theme { --color-old: #000; }");
    await writeFile(join(dir, "a.tsx"), `ss({ md: "text-old" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";\n@import "old-style";`);
    const { code } = await check();
    expect(code).toBe(0);
  });

  it("compiles one whose Tailwind comes from a package, with what it adds itself", async () => {
    // It was not known for an entry, so a breakpoint of its own was nobody's, and the class a
    // build styles failed the gate.
    const exports = { ".": { style: "./tw.css", default: "./index.js" } };
    await pkg("@acme/tailwind", { exports }, "tw.css", `@import "tailwindcss";`);
    const css = `@import "@acme/tailwind";\n@theme { --breakpoint-3xl: 120rem; }`;
    const found = await verdict({ "a.tsx": `withPrefix("3xl", "p-4")` }, css);
    expect(found).toMatchObject({ code: 0, broken: {}, checked: 1 });
  });

  it("finds the file beside that an import names without a dot, as Vite does", async () => {
    // Tailwind's own resolver looks for a package called `base.css`, and the gate gave up on a
    // project that builds.
    const tree = {
      "a.tsx": `withPrefix("3xl", "p-4") + withPrefix("tall", "p-6")`,
      "base.css": `@import "tailwindcss";\n@import "styles/tall";`,
      "styles/tall.css": "@custom-variant tall (@media (min-height: 60rem));",
    };
    const css = `@import "base.css";\n@theme { --breakpoint-3xl: 120rem; }`;
    expect(await verdict(tree, css)).toMatchObject({ code: 0, broken: {}, checked: 2 });
    // The same where Tailwind has no Node host to ask, as in Bun.
    await withoutHost();
    expect(await verdict(tree, css)).toMatchObject({ code: 0, broken: {}, checked: 2 });
  });

  it("leaves the stylesheet of a package to Tailwind's own resolver", async () => {
    // That one goes by the `style` condition, where Node goes by `default`.
    const exports = { "./theme.css": { style: "./own.css", default: "./other.css" } };
    await pkg("@acme/theme", { exports }, "other.css", "");
    await pkg("@acme/theme", { exports }, "own.css", "@theme { --breakpoint-3xl: 120rem; }");
    const css = `@import "tailwindcss";\n@import "@acme/theme/theme.css";`;
    const found = await verdict({ "a.tsx": `withPrefix("3xl", "p-4")` }, css);
    expect(found).toMatchObject({ code: 0, broken: {}, checked: 1 });
  });

  it("stops at one it cannot find by path, with what Tailwind says of it", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";\n@import "./missing.css";`);
    await expect(check()).rejects.toThrow("Can't resolve './missing.css'");
    await withoutHost();
    await expect(check()).rejects.toThrow('could not resolve "./missing.css"');
  });
});

describe.each([
  ["Tailwind's Node host", async () => {}],
  ["its bare compiler, as in Bun", withoutHost],
])("an alias in a stylesheet, with %s", (_, prepare) => {
  // Only the bundler knows what it means, and each of these builds with one. `check` ended in
  // "Can't resolve '@/theme.css'", or called a class broken that has its CSS.
  beforeEach(async () => {
    await mkdir(join(dir, ".git"));
    await writeFile(join(dir, "package.json"), "{}");
    await prepare();
  });

  const theme =
    "@theme { --breakpoint-3xl: 120rem; }\n@custom-variant tall (@media (min-height: 60rem));";
  const page = `withPrefix("3xl", "p-4") + withPrefix("tall", "p-6")`;

  it("is followed to a theme, and to Tailwind itself", async () => {
    const tree = { "src/a.tsx": page, "src/styles/theme.css": theme };
    const css = `@import "tailwindcss";\n@import "@/styles/theme.css";`;
    expect(await verdict(tree, css)).toMatchObject({ code: 0, broken: {}, checked: 2 });

    const base = { "src/styles/tw.css": `@import "tailwindcss";\n@import "~/styles/theme";` };
    const found = await verdict({ ...tree, ...base }, `@import "@/styles/tw";`);
    expect(found).toMatchObject({ code: 0, broken: {}, checked: 2 });
  });

  it("is followed to a plugin and to a config", async () => {
    const tree = {
      "src/a.tsx": `withPrefix("hocus", "p-4") + withPrefix("tall", "p-6")`,
      "src/lib/hocus.cjs": `module.exports = ({ addVariant }) => addVariant("hocus", "&:hover");`,
      "tailwind.config.cjs": `module.exports = { theme: { screens: { tall: { raw: "(min-height: 60rem)" } } } };`,
    };
    const css = `@import "tailwindcss";\n@plugin "@/lib/hocus.cjs";\n@config "~~/tailwind.config.cjs";`;
    expect(await verdict(tree, css)).toMatchObject({ code: 0, broken: {}, checked: 2 });
  });

  it("hides nothing that the stylesheet behind it breaks", async () => {
    const tree = {
      "src/a.tsx": `ss({ md: "p-4", lg: "p-6" })`,
      "src/theme.css": "@theme { --breakpoint-md: initial; }",
    };
    const css = `@import "tailwindcss";\n@import "@/theme.css";`;
    expect(await verdict(tree, css)).toMatchObject({
      code: 1,
      broken: { "md:p-4": ["src/a.tsx"] },
      diagnostics: ["theme-drift"],
    });
    const prefixed = { ...tree, "src/tw.css": `@import "tailwindcss" prefix(tw);` };
    expect(await verdict(prefixed, `@import "@/tw.css";`)).toMatchObject({
      code: 1,
      error: "unconfigured-prefix",
    });
  });

  it("is followed to what Nuxt writes, for the stylesheet of a package", async () => {
    // `@import "@nuxt/ui"` starts with this one.
    await pkg("@nuxt/ui", { style: "./index.css" }, "index.css", `@import "#build/ui.css";`);
    const tree = { "a.tsx": page, ".nuxt/ui.css": theme };
    const css = `@import "tailwindcss";\n@import "@nuxt/ui";`;
    expect(await verdict(tree, css)).toMatchObject({ code: 0, broken: {}, checked: 2 });
    await rm(join(dir, ".nuxt"), { recursive: true });
    const { code, output } = await check();
    expect(output).toContain('"#build/ui.css" in node_modules/@nuxt/ui/index.css is neither');
    expect(output).toContain("run `nuxt prepare` first");
    expect(code).toBe(2);
  });

  it("is told apart from a broken class where it leads nowhere, or to one of several", async () => {
    // Nothing was checked: that is exit 2, and not Tailwind's own words for it.
    const tree = {
      "src/a.tsx": page,
      "src/theme.css": theme,
      "admin/theme.css": "",
      "src/b.css": `@plugin "@/none.js";`,
    };
    for (const [css, specifier, stylesheet, fits] of [
      [`@import "@/theme.css";`, "@/theme.css", "app.css", ["admin/theme.css", "src/theme.css"]],
      [`@import "@/none.css";`, "@/none.css", "app.css", []],
      [`@import "./src/b.css";`, "@/none.js", "src/b.css", []],
    ] as const) {
      const text = `@import "tailwindcss";\n${css}`;
      expect(await verdict(tree, text)).toMatchObject({ code: 2, error: "unresolved-import" });
      const { unresolved } = JSON.parse((await check({ json: true })).output);
      expect(unresolved).toEqual([{ import: specifier, stylesheet, fits }]);
      const { code, output } = await check();
      expect(output).toContain(`"${specifier}" in ${stylesheet} is neither a file nor`);
      expect(output).toContain(
        fits.length > 0 ? `and 2 files here fit: ${fits.join(", ")}.` : "and no file here fits.",
      );
      expect(code).toBe(2);
    }
  });

  it("is named once, by the stylesheet that stops the check", async () => {
    const app = `@import "tailwindcss";\n@import "../../packages/ui/index.css";`;
    const tree = {
      "apps/a/package.json": "{}",
      "apps/a/app.css": app,
      "apps/a/a.tsx": page,
      "apps/b/package.json": "{}",
      "apps/b/app.css": app,
      "packages/ui/package.json": "{}",
      "packages/ui/index.css": `@import "@/theme.css";`,
      // This has the same import, and no part in what fails.
      "packages/ui/card.module.css": `@import "@/theme.css";`,
    };
    const only = { import: "@/theme.css", stylesheet: "packages/ui/index.css" };
    for (const fits of [
      [],
      ["apps/a/one/theme.css", "apps/a/two/theme.css", "apps/b/one/theme.css", "apps/b/theme.css"],
      // These fit for both of the apps.
      ["packages/ui/one/theme.css", "packages/ui/two/theme.css"],
    ]) {
      const files = Object.fromEntries(fits.map((file) => [file, ""]));
      expect(await verdict({ ...tree, ...files }, "")).toMatchObject({
        error: "unresolved-import",
      });
      const { unresolved } = JSON.parse((await check({ json: true })).output);
      expect(unresolved).toEqual([{ ...only, fits }]);
      expect((await check()).output.split("is neither a file nor")).toHaveLength(2);
    }
  });

  it("is named with all others that lead nowhere, and only where one of them is at fault", async () => {
    // Tailwind stops at the first. Of the stylesheets with such an import, a third have several.
    const tree = {
      "src/a.tsx": page,
      "src/admin.css": `@import "tailwindcss";\n@import "@/c.css";`,
      "src/none.module.css": `@import "@/d.css";`,
    };
    const css = `@import "tailwindcss";\n@import "@/b.css";\n@import "@/a.css";`;
    expect(await verdict(tree, css)).toMatchObject({ code: 2, error: "unresolved-import" });
    const { unresolved } = JSON.parse((await check({ json: true })).output);
    expect(unresolved).toEqual([
      { import: "@/a.css", stylesheet: "app.css", fits: [] },
      { import: "@/b.css", stylesheet: "app.css", fits: [] },
      { import: "@/c.css", stylesheet: "src/admin.css", fits: [] },
    ]);
    expect((await check()).output.split("Only your bundler knows")).toHaveLength(2);

    // Tailwind follows no `url()`, so that one stops nothing.
    await rm(join(dir, "src", "admin.css"));
    const kept = `@import "tailwindcss";\n@import url("@/fonts.css");\n@theme { --breakpoint-3xl: 120rem; }`;
    const only = { "src/a.tsx": `withPrefix("3xl", "p-4")` };
    expect(await verdict(only, kept)).toMatchObject({ code: 0, broken: {}, checked: 1 });
    await expect(verdict(only, `${kept}\n.a { @apply none-such; }`)).rejects.toThrow("none-such");
  });

  it("is named as the project has it, where all of the project is behind a link", async () => {
    const tree = {
      "real/package.json": "{}",
      "real/src/a.tsx": page,
      "real/src/app.css": `@import "tailwindcss";\n@import "./b.css";`,
      "real/src/b.css": `@plugin "@/none.js";`,
    };
    await verdict(tree, "");
    await symlink(join(dir, "real"), join(dir, "link"), "junction");
    const cwd = join(dir, "link");
    const { unresolved } = JSON.parse((await check({ json: true, cwd, content: [cwd] })).output);
    expect(unresolved).toEqual([{ import: "@/none.js", stylesheet: "src/b.css", fits: [] }]);
  });

  it("is named where it may be what hides the entry", async () => {
    const tree = {
      "src/a.tsx": page,
      "src/b.css": `@import "@acme/b.css";\n@import "@acme/a.css";`,
    };
    expect(await verdict(tree, `@import "@acme/tailwind.css";`)).toMatchObject({
      code: 2,
      error: "no-stylesheet",
    });
    const { unresolved } = JSON.parse((await check({ json: true })).output);
    expect(unresolved).toEqual([
      { import: "@acme/tailwind.css", stylesheet: "app.css", fits: [] },
      { import: "@acme/a.css", stylesheet: "src/b.css", fits: [] },
      { import: "@acme/b.css", stylesheet: "src/b.css", fits: [] },
    ]);
    expect((await check()).output).toContain('"@acme/tailwind.css" in app.css is neither');
    // Where no stylesheet has an import, there is none to name.
    await rm(join(dir, "app.css"));
    await rm(join(dir, "src", "b.css"));
    const { output } = await check({ json: true });
    expect(JSON.parse(output)).toMatchObject({ code: 2, error: "no-stylesheet" });
    expect(JSON.parse(output)).not.toHaveProperty("unresolved");
  });
});

describe("tailess emit", () => {
  /** Run the emit command quietly, returning its exit code and what it printed. */
  async function emit(extra: Partial<Parameters<typeof run>[0]> = {}) {
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((m) => void out.push(String(m)));
    vi.spyOn(console, "error").mockImplementation((m) => void out.push(String(m)));
    const code = await run({
      command: "emit",
      content: [dir],
      css: undefined,
      dist: undefined,
      cwd: dir,
      strict: false,
      extensions: [],
      ignore: [],
      json: false,
      max: 20,
      out: join(dir, "tailess.css"),
      watch: false,
      write: false,
      ...extra,
    });
    return { code, output: out.join("\n") };
  }

  it("writes the stylesheet the plugins would have injected", async () => {
    // The escape hatch for every host that compiles Tailwind without a PostCSS chain
    // — the standalone CLI, Rspack, Bun — and the way a component library ships the
    // classes its consumers cannot scan out of a published `dist`.
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4", hover: "underline" })`);
    const { code, output } = await emit();
    expect(code).toBe(0);
    expect(output).toContain("tailess.css");

    const css = await readFile(join(dir, "tailess.css"), "utf8");
    expect(css).toContain("--tailess");
    expect(css).toContain("@source inline(");
    expect(css).toContain("md:p-4");
    expect(css).toContain("hover:underline");
  });

  it("creates the directory it was pointed at", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    const { code } = await emit({ out: join(dir, "deep", "nested", "t.css") });
    expect(code).toBe(0);
    expect(await readFile(join(dir, "deep", "nested", "t.css"), "utf8")).toContain("md:p-4");
  });

  it("writes to stdout when given no --out, keeping the note off it", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    const written: string[] = [];
    const original = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: string) => {
      written.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      const { code, output } = await emit({ out: undefined });
      expect(code).toBe(0);
      // The note goes to stderr so it is not mixed into the piped stylesheet.
      expect(output).toContain("to stdout");
      expect(written.join("")).toContain("@source inline(");
    } finally {
      process.stdout.write = original;
    }
  });

  it("refuses to write nothing when it scanned no files", async () => {
    const { code, output } = await emit();
    expect(code).toBe(2);
    expect(output).toContain("nothing to emit");
  });

  it("names the glob case, as check does", async () => {
    const { code, output } = await emit({ content: [join(dir, "**", "*.tsx")] });
    expect(code).toBe(2);
    expect(output).toContain("Wildcards are not expanded");
  });

  describe("beside the stylesheet a library publishes", () => {
    // The README's library recipe put `@source` above the `@import` of this file. CSS
    // ignores an `@import` there, and Vite inlines by that rule before a postcss.config
    // runs: a consumer on Vite and @tailwindcss/postcss got none of the built classes.
    const library = async (styles: string, exports: Record<string, string>) => {
      await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
      await writeFile(join(dir, "package.json"), JSON.stringify({ name: "@acme/ui", exports }));
      await writeFile(join(dir, "styles.css"), styles);
      return emit({ out: join(dir, "dist", "tailess.css") });
    };
    const published = { ".": "./dist/index.js", "./styles.css": "./styles.css" };

    it("says so when that stylesheet imports this file where CSS ignores it", async () => {
      const { code, output } = await library(
        `@source "./dist";\n@import "./dist/tailess.css";\n`,
        published,
      );
      expect(code).toBe(0);
      expect(output).toContain(
        "[tailess] styles.css:2 imports ./dist/tailess.css after @source, and CSS ignores",
      );
      expect(output).toContain("with Vite and @tailwindcss/postcss gets no rule for the 1 class");
      expect(output).toContain("Put the @import first in styles.css.");
    });

    it("names the stylesheet between them, and counts every class", async () => {
      await writeFile(join(dir, "b.tsx"), `ss({ lg: "p-8" })`);
      await writeFile(join(dir, "parts.css"), `@import "./dist/tailess.css";\n`);
      const { output } = await library(`:root { --x: 1 }\n@import "./parts.css";\n`, published);
      expect(output).toContain(
        "styles.css:2 imports ./parts.css (which imports dist/tailess.css) after a style rule",
      );
      expect(output).toContain("the 2 classes tailess builds");
    });

    it("says nothing when the @import comes first", async () => {
      const { output } = await library(
        `@import "./dist/tailess.css";\n@source "./dist";\n`,
        published,
      );
      expect(output).not.toContain("CSS ignores");
    });

    it("says nothing about a stylesheet the package does not publish", async () => {
      // Its own build reads it, and Tailwind's own `@import` reads one anywhere.
      const { output } = await library(`@source "./dist";\n@import "./dist/tailess.css";\n`, {
        ".": "./dist/index.js",
      });
      expect(output).not.toContain("CSS ignores");
    });
  });
});

describe("tailess emit --watch", () => {
  // For a host with no PostCSS chain and no tailess plugin — Tailwind's own CLI, Bun,
  // Rspack's native CSS. Each rebuilds when a stylesheet the entry imports changes, and
  // nothing changed this one: a class written after `emit` ran had no rule until someone
  // ran it again.
  let controller: AbortController | undefined;
  let running: Promise<number> | undefined;
  const target = () => join(dir, "tailess.css");
  const read = () => readFile(target(), "utf8").catch(() => "");
  const holds = async (cls: string) => (await read()).includes(cls);
  /** What `emit` said went wrong: a refresh that fails is reported, and not tried again. */
  let complaints: string[] = [];

  /**
   * Wait for `ready`, for up to ten seconds. A watcher hears of a write in milliseconds, and
   * a slow machine has taken five seconds over the rescan, so a change that is not in the file
   * by then was missed. Timed by the clock, since a timer asked for 20 ms takes 30 on Windows.
   * All the waits of one test have to fit in its limit, so that the one that fails can say
   * what the file held.
   */
  async function until(ready: () => Promise<boolean>): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (!(await ready())) {
      if (Date.now() > deadline) {
        const said = complaints.join("\n") || "nothing";
        throw new Error(`timed out. emit complained of ${said}. The file holds:\n${await read()}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  async function start(log: (line: string) => void = () => {}): Promise<void> {
    vi.spyOn(console, "log").mockImplementation((line) => log(String(line)));
    vi.spyOn(console, "error").mockImplementation((...said) => {
      complaints.push(said.map(String).join(" "));
    });
    controller = new AbortController();
    running = run({ ...base(dir), command: "emit", out: target(), watch: true }, controller.signal);
    await until(async () => (await read()).includes("@source inline("));
  }

  afterEach(async () => {
    controller?.abort();
    await running;
    controller = undefined;
    running = undefined;
    complaints = [];
  });

  it("rewrites the file as classes come and go, and returns 0 once stopped", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await start();
    expect(await holds("md:p-4")).toBe(true);

    await writeFile(join(dir, "b.tsx"), `ss({ lg: "gap-7" })`);
    await until(() => holds("lg:gap-7"));

    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-6" })`);
    await until(async () => (await holds("md:p-6")) && !(await holds("md:p-4")));

    await rm(join(dir, "b.tsx"));
    await until(async () => !(await holds("lg:gap-7")));

    controller?.abort();
    expect(await running).toBe(0);
  });

  it("follows a folder made after it started", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await start();
    await mkdir(join(dir, "late", "deeper"), { recursive: true });
    await writeFile(join(dir, "late", "deeper", "c.tsx"), `ss({ xl: "gap-9" })`);
    await until(() => holds("xl:gap-9"));
  });

  it("picks up what was saved after the first write and before it was watching", async () => {
    // No watch reports what came before it. A save there was too late for the first scan and
    // too early for the watch, and its classes had no rule until the next save.
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    let saved = false;
    await start((line) => {
      // Said once the file is written, with the watch still to start.
      if (saved || !line.includes("written to")) return;
      saved = true;
      writeFileSync(join(dir, "b.tsx"), `ss({ lg: "gap-7" })`);
      mkdirSync(join(dir, "late"));
      writeFileSync(join(dir, "late", "c.tsx"), `ss({ xl: "gap-9" })`);
    });
    expect(saved).toBe(true);
    await until(async () => (await holds("lg:gap-7")) && (await holds("xl:gap-9")));
  });

  it("runs until Ctrl+C when it was given no signal, as from the binary", async () => {
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    vi.spyOn(console, "log").mockImplementation(() => {});
    const before = { int: process.listeners("SIGINT"), term: process.listeners("SIGTERM") };
    const watching = run({ ...base(dir), command: "emit", out: target(), watch: true });
    // What Ctrl+C calls: the listener it added, and not every other one in this process.
    const added = (signal: "SIGINT" | "SIGTERM") =>
      process
        .listeners(signal)
        .filter((listener) => !before[signal === "SIGINT" ? "int" : "term"].includes(listener));
    // Not for the file: the listener is added a little after that is written.
    await until(async () => added("SIGINT").length > 0);
    expect(await holds("md:p-4")).toBe(true);
    added("SIGINT")[0]?.("SIGINT");
    expect(await watching).toBe(0);
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      for (const listener of added(signal)) process.removeListener(signal, listener);
    }
  });

  it("leaves the file alone when nothing it builds changed", async () => {
    // Every write is a rebuild for whatever watches the file.
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await start();
    const before = (await stat(target())).mtimeMs;
    await writeFile(join(dir, "notes.tsx"), `export const notes = "nothing to build";`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect((await stat(target())).mtimeMs).toBe(before);
  });
});

describe("whether the plugin is wired up", () => {
  async function checkWith(config: string) {
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((m) => void out.push(String(m)));
    vi.spyOn(console, "error").mockImplementation((m) => void out.push(String(m)));
    vi.spyOn(console, "warn").mockImplementation((m) => void out.push(String(m)));
    await writeFile(join(dir, "a.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    await writeFile(join(dir, "vite.config.ts"), config);
    await run({
      command: "check",
      content: [dir],
      css: undefined,
      dist: undefined,
      cwd: dir,
      strict: false,
      extensions: [],
      ignore: [],
      json: false,
      max: 20,
      out: undefined,
      watch: false,
      write: false,
    });
    return out.join("\n");
  }

  it("is not fooled by an import left behind when the call was deleted", async () => {
    // Exactly the shape this check exists to catch: someone removes `tailess()` from
    // the plugins array during a refactor and the import stays. Reading for the word
    // alone called that wired, which made the check unable to fire for the one case
    // it was written for.
    const output = await checkWith(
      `import tailess from "tailess/vite";\nexport default { plugins: [tailwindcss()] };`,
    );
    expect(output).toContain("may not be running");
  });

  it("accepts the plugin under whatever name it was imported as", async () => {
    const output = await checkWith(
      `import tw from "tailess/vite";\nexport default { plugins: [tw()] };`,
    );
    expect(output).not.toContain("may not be running");
  });

  it("accepts a CommonJS config", async () => {
    const output = await checkWith(
      `const tailess = require("tailess/vite");\nmodule.exports = { plugins: [tailess()] };`,
    );
    expect(output).not.toContain("may not be running");
  });
});

describe("tailess emit --json", () => {
  it("prints the candidate list itself, with where each class came from", async () => {
    // The documented way to answer "did the scanner see my class?" was reading escaped
    // selectors out of the built CSS by hand.
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((m) => void out.push(String(m)));
    await writeFile(join(dir, "Card.tsx"), `ss({ md: "p-4" })`);
    await writeFile(join(dir, "Row.tsx"), `on("hover", "underline"); ss({ md: "p-4" })`);
    const code = await run({
      command: "emit",
      content: [dir],
      css: undefined,
      dist: undefined,
      cwd: dir,
      strict: false,
      extensions: [],
      ignore: [],
      json: true,
      max: 20,
      out: undefined,
      watch: false,
      write: false,
    });
    expect(code).toBe(0);
    const parsed = JSON.parse(out.join("\n"));
    expect(parsed).toMatchObject({ tailess: 1, command: "emit", ok: true, files: 2 });
    expect(parsed.classes).toEqual([
      { class: "hover:underline", files: ["Row.tsx"] },
      { class: "md:p-4", files: ["Card.tsx", "Row.tsx"] },
    ]);
  });

  it("answers in JSON on stdout even when the list went to a file", async () => {
    // The one `--json` path in the binary that printed prose, so
    // `emit --out … --json | jq -e .ok` failed to parse on a run that exited 0.
    const out: string[] = [];
    const errors: string[] = [];
    vi.spyOn(console, "log").mockImplementation((m) => void out.push(String(m)));
    vi.spyOn(console, "error").mockImplementation((m) => void errors.push(String(m)));
    await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    const target = join(dir, "candidates.json");

    const code = await run({ ...base(dir), command: "emit", json: true, out: target });
    expect(code).toBe(0);
    expect(JSON.parse(out.join("\n"))).toMatchObject({
      tailess: 1,
      command: "emit",
      ok: true,
      code: 0,
      classes: 1,
    });
    // The file still holds the candidate list itself, which is what --json asks for.
    expect(JSON.parse(await readFile(target, "utf8")).classes).toEqual([
      { class: "md:p-4", files: ["a.tsx"] },
    ]);
    expect(errors).toEqual([]);
  });

  it("says so when --json writes the candidate list to a file named .css", async () => {
    // `--json` changes what emit *produces*, not just how it prints. A file named `.css`
    // holding the candidate list, imported into a stylesheet, enumerates nothing and
    // costs every runtime-built class its rule — silently, which is the whole failure
    // this package exists to prevent. The note goes to stderr so stdout stays parseable.
    const out: string[] = [];
    const errors: string[] = [];
    vi.spyOn(console, "log").mockImplementation((m) => void out.push(String(m)));
    vi.spyOn(console, "error").mockImplementation((m) => void errors.push(String(m)));
    await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);

    const code = await run({
      ...base(dir),
      command: "emit",
      json: true,
      out: join(dir, "tailess.css"),
    });
    expect(code).toBe(0);
    expect(() => JSON.parse(out.join("\n"))).not.toThrow();
    expect(errors.join("\n")).toContain("holds the candidate list");
    expect(errors.join("\n")).toContain("Drop --json");
  });

  it("answers in JSON when there is nothing to emit, as check does", async () => {
    // `--json` is documented as "one JSON object instead of prose", and the exit-code
    // table calls 2 the one worth an alert. This path printed prose, so a job doing
    // `tailess emit --json | jq -e .ok` got a parse error on the very condition it was
    // watching for — while `check --json` answered the identical condition in JSON.
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((m) => void out.push(String(m)));
    vi.spyOn(console, "error").mockImplementation((m) => void out.push(String(m)));
    const empty = join(dir, "empty");
    await mkdir(empty, { recursive: true });
    const code = await run({
      command: "emit",
      content: [empty],
      css: undefined,
      dist: undefined,
      cwd: dir,
      strict: false,
      extensions: [],
      ignore: [],
      json: true,
      max: 20,
      out: undefined,
      watch: false,
      write: false,
    });
    expect(code).toBe(2);
    expect(JSON.parse(out.join("\n"))).toMatchObject({
      tailess: 1,
      command: "emit",
      ok: false,
      code: 2,
      error: "no-files",
    });
  });
});

describe("the stylesheet's own build-time checks", () => {
  it("fails --strict on a @theme that removes a breakpoint, as the build does", async () => {
    // Both plugins run this check and fail a `diagnostics: "error"` build on it; the gate
    // documented as covering both never ran it, and exited 0 with `diagnostics: []`.
    await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    await writeFile(
      join(dir, "a.css"),
      `@import "tailwindcss";\n@theme { --breakpoint-2xl: initial; }`,
    );
    const lax = await check({ json: true });
    expect(lax.code).toBe(0);
    expect(JSON.parse(lax.output).diagnostics).toEqual([
      expect.objectContaining({ kind: "theme-drift", file: "a.css" }),
    ]);
    const { code, output } = await check({ strict: true });
    expect(code).toBe(1);
    expect(output).toContain('removes the "2xl" breakpoint');
  });

  it("does not fail --strict on a note: a variant the project adds works", async () => {
    await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    await writeFile(
      join(dir, "a.css"),
      `@import "tailwindcss";\n@custom-variant midnight (&:where(.midnight, .midnight *));`,
    );
    const { code, output } = await check({ strict: true });
    expect(code).toBe(0);
    expect(output).toContain('"midnight" variant');
  });
});

describe("classes the CSS adds that the default merge misreads", () => {
  /** A heading recipe whose size is a theme token and whose tone is a Tailwind color. */
  const heading = [
    `import { ss, variants } from "tailess";`,
    `export const heading = variants({`,
    `  base: "font-bold",`,
    `  variants: { size: { hero: "text-hero" }, tone: { danger: "text-red-500" } },`,
    `});`,
    `export const wide = ss({ md: "p-4" });`,
  ].join("\n");
  const theme = `@import "tailwindcss";\n@theme { --text-hero: 4rem; }`;

  it("names a theme token it reads as a color, with the line to paste — and passes --strict", async () => {
    // `heading({ size: "hero", tone: "danger" })` is "font-bold text-red-500": the size is
    // gone, and the gate said nothing.
    await writeFile(join(dir, "heading.tsx"), heading);
    await writeFile(join(dir, "a.css"), theme);
    const json = await check({ json: true, strict: true });
    expect(json.code).toBe(0);
    expect(JSON.parse(json.output).diagnostics).toEqual([
      expect.objectContaining({ kind: "merge-misread", file: "a.css" }),
    ]);
    const { output } = await check({ strict: true });
    expect(output).toContain('"text-hero" as a text color');
    expect(output).toContain(
      'configure({ merge: extendTailwindMerge({ extend: { classGroups: { "font-size": ["text-hero"] } } }) })',
    );
  });

  it("fails --strict on the token dropped in one string, and says why rather than call it unused", async () => {
    await writeFile(
      join(dir, "a.tsx"),
      `import { ss } from "tailess";\nss({ md: "text-hero text-red-500" });`,
    );
    await writeFile(join(dir, "a.css"), theme);
    const { code, output } = await check({ strict: true });
    expect(code).toBe(1);
    expect(output).toContain(
      '"text-hero" never reaches the element — the default merge reads it as a text color',
    );
    expect(output).not.toContain("Drop the unused one");
  });

  it("says nothing when the project hands configure() its own merge, shorthand included", async () => {
    await writeFile(
      join(dir, "a.tsx"),
      `import { ss } from "tailess";\nss({ md: "text-hero text-red-500" });`,
    );
    await writeFile(join(dir, "heading.tsx"), heading);
    await writeFile(
      join(dir, "setup.ts"),
      [
        `import { configure } from "tailess";`,
        `import { extendTailwindMerge } from "tailwind-merge";`,
        `const merge = extendTailwindMerge({ extend: { classGroups: { "font-size": ["text-hero"] } } });`,
        `configure({ merge });`,
      ].join("\n"),
    );
    await writeFile(join(dir, "a.css"), theme);
    const { code, output } = await check({ json: true, strict: true });
    expect(code).toBe(0);
    expect(JSON.parse(output).diagnostics).toEqual([]);
  });

  it("says nothing about a theme whose tokens it reads right", async () => {
    await writeFile(join(dir, "heading.tsx"), heading);
    await writeFile(
      join(dir, "a.css"),
      `@import "tailwindcss";\n@theme { --text-2xs: 0.6rem; --color-hero: red; --font-display: "Inter"; }`,
    );
    const { code, output } = await check({ json: true, strict: true });
    expect(code).toBe(0);
    expect(JSON.parse(output).diagnostics).toEqual([]);
  });
});

describe("which stylesheets vouch for a class", () => {
  it("leaves out a stylesheet under an --ignore'd directory", async () => {
    // A stale entry anywhere under --content vouched for the app's broken classes, since
    // a class only has to work in one stylesheet — and --ignore did not reach the search.
    await mkdir(join(dir, "legacy"));
    await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    await writeFile(
      join(dir, "app.css"),
      `@import "tailwindcss";\n@theme { --breakpoint-md: initial; }`,
    );
    await writeFile(join(dir, "legacy", "old.css"), `@import "tailwindcss";`);
    expect((await check({ json: true })).code).toBe(0);
    const { code, output } = await check({ json: true, ignore: ["legacy"] });
    expect(code).toBe(1);
    expect(JSON.parse(output).stylesheets).toEqual(["app.css"]);
  });
});

describe("the unwired-plugin guess", () => {
  it("counts only build configs, not every *rc and *.config.* file", async () => {
    // A monorepo root has an .npmrc and an eslint config and no build config: that "had a
    // config" which wired nothing, and --strict failed a correctly wired app.
    await writeFile(join(dir, ".npmrc"), "save-exact=true\n");
    await writeFile(join(dir, "eslint.config.js"), "export default [];\n");
    await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    const { code, output } = await check({ strict: true });
    expect(code).toBe(0);
    expect(output).not.toContain("may not be running");
  });

  it("reads the app's config from a monorepo root, above each --content root", async () => {
    const app = join(dir, "apps", "web");
    await mkdir(join(app, "src"), { recursive: true });
    await writeFile(join(dir, "package.json"), JSON.stringify({ workspaces: ["apps/*"] }));
    await writeFile(join(app, "src", "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    await writeFile(join(app, "src", "a.css"), `@import "tailwindcss";`);
    const config = (plugins: string) =>
      `import tailwindcss from "@tailwindcss/vite";\nimport tailess from "tailess/vite";\nexport default { plugins: [${plugins}] };\n`;

    await writeFile(join(app, "vite.config.ts"), config("tailwindcss(), tailess()"));
    const wired = await check({ strict: true, content: [join(app, "src")] });
    expect(wired.code).toBe(0);
    expect(wired.output).not.toContain("may not be running");

    await writeFile(join(app, "vite.config.ts"), config("tailwindcss()"));
    const unwired = await check({ strict: true, content: [join(app, "src")] });
    expect(unwired.code).toBe(1);
    expect(unwired.output).toContain("may not be running");
  });

  it("names the command that runs with Yarn's Plug'n'Play", async () => {
    await writeFile(join(dir, "vite.config.ts"), `export default { plugins: [tailwindcss()] };\n`);
    await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    withPnp(dir);
    expect((await check()).output).toContain("`yarn tailess doctor` says which.");
  });

  it("abstains when the config builds its plugin list somewhere it cannot follow", async () => {
    // `vite.base.js` is not a `*.config.*`, so the heuristic could not see the wiring and
    // concluded there was none — failing a correctly wired monorepo or preset under
    // `--strict`, which the code's own comment says a guess must never do.
    await writeFile(
      join(dir, "vite.config.ts"),
      `import { defineConfig } from "vite";\nimport base from "./vite.base.js";\nexport default defineConfig({ ...base });\n`,
    );
    await writeFile(
      join(dir, "vite.base.js"),
      `import tailess from "tailess/vite";\nexport default { plugins: [tailess()] };\n`,
    );
    await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);

    const { code, output } = await check({ strict: true });
    expect(code).toBe(0);
    expect(output).not.toContain("may not be running");
  });

  it("still catches a config that really does not wire it", async () => {
    await writeFile(
      join(dir, "vite.config.ts"),
      `import { defineConfig } from "vite";\nexport default defineConfig({ plugins: [] });\n`,
    );
    await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);

    const { code, output } = await check({ strict: true });
    expect(code).toBe(1);
    expect(output).toContain("may not be running");
  });

  it.each([
    [
      "listed after Tailwind's",
      `export default { plugins: { "@tailwindcss/postcss": {}, "tailess/postcss": {} } };\n`,
    ],
    [
      "imported and never listed",
      `import tailess from "tailess/postcss";\nimport tailwindcss from "@tailwindcss/postcss";\nexport default { plugins: [tailwindcss()] };\n`,
    ],
    [
      "switched off",
      `export default { plugins: { "tailess/postcss": false, "@tailwindcss/postcss": {} } };\n`,
    ],
  ])("catches a PostCSS plugin %s, which only names tailess", async (_, config) => {
    // Every one of these builds with no variant CSS and no error, and each passed
    // `--strict` because the file mentioned "tailess/postcss".
    await writeFile(join(dir, "postcss.config.mjs"), config);
    await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);

    const { code, output } = await check({ strict: true });
    expect(code).toBe(1);
    expect(output).toContain("may not be running");
  });

  it("passes a Vite project wired through the PostCSS config it gets Tailwind from", async () => {
    // Every build there has its classes; what it misses is a new file in dev, which is
    // doctor's to say. Failing the gate over it would fail a working build.
    await writeFile(join(dir, "package.json"), viteScripts);
    await writeFile(
      join(dir, "vite.config.ts"),
      `import { defineConfig } from "vite";\nexport default defineConfig({ plugins: [] });\n`,
    );
    await writeFile(
      join(dir, "postcss.config.mjs"),
      `export default { plugins: { "tailess/postcss": {}, "@tailwindcss/postcss": {} } };\n`,
    );
    await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);

    const { code, output } = await check({ strict: true });
    expect(code).toBe(0);
    expect(output).not.toContain("may not be running");
  });

  it("still catches one whose PostCSS config lists tailess after Tailwind", async () => {
    await writeFile(join(dir, "package.json"), viteScripts);
    await writeFile(
      join(dir, "vite.config.ts"),
      `import { defineConfig } from "vite";\nexport default defineConfig({ plugins: [] });\n`,
    );
    await writeFile(
      join(dir, "postcss.config.mjs"),
      `export default { plugins: { "@tailwindcss/postcss": {}, "tailess/postcss": {} } };\n`,
    );
    await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);

    const { code, output } = await check({ strict: true });
    expect(code).toBe(1);
    expect(output).toContain("may not be running");
  });

  it("still catches one whose Vite config reads ./package.json, which holds no plugins", async () => {
    // A version define or an `external` list. Taken for a module the plugin list might
    // come from, it made the guess abstain, and `--strict` passed a build with no variant
    // CSS.
    await writeFile(join(dir, "package.json"), viteScripts);
    await writeFile(
      join(dir, "vite.config.js"),
      `import { defineConfig } from "vite";\nimport pkg from "./package.json" with { type: "json" };\n\nexport default defineConfig({\n  plugins: [],\n  define: { VERSION: JSON.stringify(pkg.version) },\n});\n`,
    );
    await writeFile(
      join(dir, "postcss.config.mjs"),
      `export default { plugins: { "@tailwindcss/postcss": {} } };\n`,
    );
    await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);

    const { code, output } = await check({ strict: true });
    expect(code).toBe(1);
    expect(output).toContain("may not be running");
  });

  it("does not claim to have checked anything on that path", async () => {
    // Nothing is compiled before this returns, so `checked: N` told a consumer reading it
    // that a verification had happened.
    await writeFile(
      join(dir, "vite.config.ts"),
      `import { defineConfig } from "vite";\nexport default defineConfig({ plugins: [] });\n`,
    );
    await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);

    const { output } = await check({ strict: true, json: true });
    expect(JSON.parse(output)).toMatchObject({
      error: "plugin-unwired",
      checked: 0,
      found: 1,
    });
  });

  it("passes the plugin spread into an object, and fails one for the dev server alone", async () => {
    // How Vite's docs limit a plugin to one of the two. Built for real, the first has a rule
    // for every class and `--strict` failed it; the second has none.
    await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    const answer = async (apply: string) => {
      await writeFile(
        join(dir, "vite.config.ts"),
        `import tailwindcss from "@tailwindcss/vite";\nimport tailess from "tailess/vite";\nexport default { plugins: [{ ...tailess(), apply: "${apply}" }, tailwindcss()] };\n`,
      );
      return check({ strict: true });
    };
    const build = await answer("build");
    expect(build.code).toBe(0);
    expect(build.output).not.toContain("may not be running");
    const serve = await answer("serve");
    expect(serve.code).toBe(1);
    expect(serve.output).toContain("may not be running");
  });

  describe("in a webpack or Rspack config, which lists PostCSS plugins itself", () => {
    // `doctor` read these and failed what is unwired, while `check --strict` passed it.
    const config = (...plugins: string[]) =>
      `module.exports = { module: { rules: [{ test: /\\.css$/, use: ["css-loader", { loader: "postcss-loader", options: { postcssOptions: { plugins: ${JSON.stringify(plugins)} } } }] }] } };\n`;
    const answer = async (files: Record<string, string>) => {
      await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
      await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
      for (const [name, text] of Object.entries(files)) {
        await mkdir(dirname(join(dir, name)), { recursive: true });
        await writeFile(join(dir, name), text);
      }
      return check({ strict: true, json: true });
    };

    it.each([
      ["leaves tailess out", { "webpack.config.js": config("@tailwindcss/postcss") }],
      [
        "runs tailess after Tailwind",
        { "webpack.config.js": config("@tailwindcss/postcss", "tailess/postcss") },
      ],
      ["leaves tailess out of Rspack's", { "rspack.config.mjs": config("@tailwindcss/postcss") }],
      [
        "leaves it out in a local module",
        {
          "webpack.config.js": `const plugins = require("./build/plugins");\nmodule.exports = { module: { rules: [{ use: [{ loader: "postcss-loader", options: { postcssOptions: { plugins } } }] }] } };\n`,
          "build/plugins.js": `module.exports = ["@tailwindcss/postcss"];\n`,
        },
      ],
      [
        "leaves tailess out beside a postcss.config that names no Tailwind",
        {
          "webpack.config.js": config("@tailwindcss/postcss"),
          "postcss.config.js": `module.exports = { plugins: [require("./own.js")] };\n`,
          "own.js": `module.exports = () => ({ postcssPlugin: "own" });\n`,
        },
      ],
      [
        "compiles Tailwind in a loader of its own",
        {
          "webpack.config.js": `module.exports = { module: { rules: [{ use: ["css-loader", "@tailwindcss/webpack"] }] } };\n`,
        },
      ],
    ] satisfies Array<[string, Record<string, string>]>)("fails one that %s", async (_, files) => {
      const { code, output } = await answer(files);
      expect(code).toBe(1);
      expect(JSON.parse(output)).toMatchObject({ error: "plugin-unwired" });
    });

    it.each([
      [
        "runs tailess first",
        { "webpack.config.js": config("tailess/postcss", "@tailwindcss/postcss") },
      ],
      [
        "runs tailess first beside a postcss.config that names no Tailwind",
        {
          "webpack.config.js": config("tailess/postcss", "@tailwindcss/postcss"),
          "postcss.config.js": `module.exports = { plugins: ["autoprefixer"] };\n`,
        },
      ],
      [
        "takes its plugins from a module this cannot read",
        {
          "webpack.config.js": `const plugins = require("./missing");\nmodule.exports = { module: { rules: [{ use: [{ loader: "postcss-loader", options: { postcssOptions: { plugins } } }] }] } };\n`,
        },
      ],
      // Tailwind runs elsewhere, or nowhere at all, and this cannot say which.
      ["names no Tailwind", { "webpack.config.js": config("autoprefixer") }],
      ["is Next.js's, with no postcss.config", { "next.config.mjs": "export default {};\n" }],
    ] satisfies Array<[string, Record<string, string>]>)("passes one that %s", async (_, files) => {
      const { code, output } = await answer(files);
      expect(code).toBe(0);
      expect(JSON.parse(output)).not.toHaveProperty("error");
    });

    it("asks a PostCSS config above the app first, as its build does", async () => {
      const app = join(dir, "apps", "web");
      await mkdir(app, { recursive: true });
      await writeFile(join(app, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
      await writeFile(join(app, "a.css"), `@import "tailwindcss";`);
      await writeFile(join(app, "webpack.config.js"), config());
      const above = (...plugins: string[]) =>
        writeFile(
          join(dir, "postcss.config.mjs"),
          `export default { plugins: { ${plugins.map((name) => `"${name}": {}`).join(", ")} } };\n`,
        );
      const answered = () => check({ strict: true, cwd: app, content: [app] });
      await above("tailess/postcss", "@tailwindcss/postcss");
      expect((await answered()).code).toBe(0);
      await above("@tailwindcss/postcss");
      expect((await answered()).code).toBe(1);
      // Next.js reads its plugins from there as well, and lists none of its own.
      await rm(join(app, "webpack.config.js"));
      await writeFile(join(app, "next.config.mjs"), "export default {};\n");
      expect((await answered()).code).toBe(1);
    });

    it("finds the config of an app below the working directory", async () => {
      const app = join(dir, "apps", "web");
      await mkdir(app, { recursive: true });
      await writeFile(join(app, "webpack.config.js"), config("@tailwindcss/postcss"));
      await writeFile(join(app, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
      await writeFile(join(app, "a.css"), `@import "tailwindcss";`);
      expect((await check({ strict: true, content: [app] })).code).toBe(1);
    });
  });

  describe("beside a PostCSS config that the build never reads", () => {
    // Real builds, each with "tailess/postcss" listed right in a file that nothing loads. No
    // variant class had a rule in any of them, and `check --strict` said every one has CSS.
    const wired = `export default { plugins: { "tailess/postcss": {}, "@tailwindcss/postcss": {} } };\n`;
    const tailwind = `export default { plugins: { "@tailwindcss/postcss": {} } };\n`;
    const css = "tailwindcss -i app.css -o dist/app.css";
    const rule = (...loaders: string[]) =>
      `module.exports = { module: { rules: [{ use: [${loaders.join(", ")}] }] } };\n`;
    const angular = `{ "projects": { "app": { "root": "", "architect": { "build": { "builder": "@angular/build:application" } } } } }\n`;
    const nuxt = `import tailwindcss from "@tailwindcss/vite";\nexport default defineNuxtConfig({ vite: { plugins: [tailwindcss()] } });\n`;
    const answer = async (files: Record<string, string>, cwd = dir) => {
      const all = {
        ".git/HEAD": "ref: refs/heads/main\n",
        "app.css": `@import "tailwindcss";\n`,
        "page.js": `import { ss } from "tailess";\nss({ md: "p-4" });\n`,
        ...files,
      };
      for (const [name, text] of Object.entries(all)) {
        await mkdir(dirname(join(dir, name)), { recursive: true });
        await writeFile(join(dir, name), text);
      }
      const { code, output } = await check({ strict: true, json: true, cwd });
      return { code, error: (JSON.parse(output) as { error?: string }).error };
    };

    it.each([
      [
        "Tailwind's CLI compiles the stylesheet",
        "no-list",
        { "package.json": `{ "scripts": { "css": "${css}" } }`, "postcss.config.mjs": wired },
      ],
      [
        "Vite takes its plugins from its own config",
        "plugin-unwired",
        {
          "vite.config.ts": `import tailwind from "@tailwindcss/postcss";\nexport default { css: { postcss: { plugins: [tailwind()] } } };\n`,
          "postcss.config.mjs": wired,
        },
      ],
      [
        "Vite is told of another",
        "plugin-unwired",
        {
          "vite.config.ts": `export default { css: { postcss: "./etc" } };\n`,
          "etc/postcss.config.mjs": tailwind,
          "postcss.config.mjs": wired,
        },
      ],
      [
        "Nuxt looks for none",
        "plugin-unwired",
        { "nuxt.config.ts": nuxt, "postcss.config.mjs": wired },
      ],
      [
        "Angular reads another",
        "plugin-unwired",
        {
          "angular.json": angular,
          ".postcssrc.json": `{ "plugins": { "@tailwindcss/postcss": {} } }\n`,
          "postcss.config.mjs": wired,
        },
      ],
      [
        "Angular reads no file of that name",
        "plugin-unwired",
        { "angular.json": angular, "postcss.config.mjs": wired },
      ],
      [
        "Angular reads none, whatever is in it",
        "plugin-unwired",
        { "angular.json": angular, "postcss.config.mjs": tailwind },
      ],
      [
        "nothing but Next.js and Angular reads one in JSON",
        "plugin-unwired",
        {
          "webpack.config.js": rule('"postcss-loader"'),
          "postcss.config.json": `{ "plugins": { "tailess/postcss": {}, "@tailwindcss/postcss": {} } }\n`,
        },
      ],
      [
        "webpack's config names none",
        "plugin-unwired",
        {
          "webpack.config.js": rule(
            '{ loader: "postcss-loader", options: { postcssOptions: { config: false, plugins: ["autoprefixer"] } } }',
          ),
          "postcss.config.js": wired,
        },
      ],
      [
        "webpack has no postcss-loader",
        "plugin-unwired",
        { "webpack.config.js": rule('"@tailwindcss/webpack"'), "postcss.config.js": wired },
      ],
      [
        "webpack runs Tailwind's loader ahead of postcss-loader",
        "tailwind-before-postcss",
        {
          "webpack.config.js": rule('"postcss-loader"', '"@tailwindcss/webpack"'),
          "postcss.config.js": wired,
        },
      ],
    ] satisfies Array<[string, string, Record<string, string>]>)(
      "fails where %s",
      async (_, error, files) => {
        expect(await answer(files)).toEqual({ code: 1, error });
      },
    );

    it.each([
      [
        "a page loads the stylesheet, beside a script that gives it to Tailwind's CLI",
        {
          "package.json": `{ "scripts": { "css": "${css}" } }`,
          "postcss.config.mjs": wired,
          "page.js": `import "./app.css";\nimport { ss } from "tailess";\nss({ md: "p-4" });\n`,
        },
      ],
      [
        "Vite is told of that one",
        {
          "vite.config.ts": `export default { css: { postcss: "./etc" } };\n`,
          "etc/postcss.config.mjs": wired,
          "postcss.config.mjs": tailwind,
        },
      ],
      [
        "a script of the project's runs PostCSS",
        {
          "angular.json": angular,
          "postcss.config.mjs": wired,
          "tools/css.mjs": `import postcss from "postcss";\n`,
        },
      ],
      [
        "Nuxt builds with webpack",
        {
          "nuxt.config.ts": `export default defineNuxtConfig({ builder: "webpack" });\n`,
          "postcss.config.mjs": wired,
        },
      ],
      [
        "webpack runs postcss-loader ahead of Tailwind's",
        {
          "webpack.config.js": rule('"@tailwindcss/webpack"', '"postcss-loader"'),
          "postcss.config.js": `module.exports = { plugins: ["tailess/postcss"] };\n`,
        },
      ],
      [
        "webpack's config names that one",
        {
          "webpack.config.js": rule(
            '{ loader: "postcss-loader", options: { postcssOptions: { config: "./etc/postcss.config.js" } } }',
          ),
          "etc/postcss.config.js": wired,
          "postcss.config.js": tailwind,
        },
      ],
    ] satisfies Array<[string, Record<string, string>]>)(
      "passes where %s, which is read",
      async (_, files) => {
        expect(await answer(files)).toEqual({ code: 0, error: undefined });
      },
    );

    it("says which file that is, and why", async () => {
      await answer({ "angular.json": angular, "postcss.config.mjs": wired });
      const { code, output } = await check({ strict: true });
      expect(code).toBe(1);
      expect(output).toContain("no build config here calls the plugin");
      expect(output).toContain("postcss.config.mjs is never read: Angular takes PostCSS plugins");
    });

    it("says nothing where there is no config, or no telling what reads it", async () => {
      // An app with no PostCSS config has no styles at all. And a tool that this does not know
      // may read a file that none of those it knows do.
      const json = `{ "plugins": { "tailess/postcss": {}, "@tailwindcss/postcss": {} } }\n`;
      expect((await answer({ "postcss.config.json": json })).code).toBe(0);
      await rm(join(dir, "postcss.config.json"));
      expect((await answer({ "angular.json": angular })).code).toBe(0);
    });

    it("passes a workspace's Vite app that is wired at its root", async () => {
      const files = (root: string) => ({
        "package.json": root,
        "postcss.config.mjs": wired,
        "web/package.json": viteScripts,
        "web/vite.config.ts": "export default { plugins: [] };\n",
        "web/app.css": `@import "tailwindcss";\n`,
        "web/page.js": `import { ss } from "tailess";\nss({ md: "p-4" });\n`,
      });
      const web = join(dir, "web");
      expect((await answer(files(`{ "workspaces": ["web"] }\n`), web)).code).toBe(0);
      expect((await answer(files("{}\n"), web)).code).toBe(1);
    });
  });

  it("passes an entry that imports the list `tailess emit` writes, which needs no plugin", async () => {
    // The route the README gives a bundler plugin that compiles Tailwind before PostCSS.
    // With a Vite config beside it that calls no tailess(), `--strict` failed it, saying
    // the plugin "may not be running at all".
    await writeFile(join(dir, "package.json"), viteScripts);
    await writeFile(
      join(dir, "vite.config.ts"),
      `import tailwindcss from "@tailwindcss/vite";\nexport default { plugins: [tailwindcss()] };\n`,
    );
    await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";\n@import "./tailess.css";\n`);
    await writeFile(join(dir, "tailess.css"), `:root{--tailess:1}\n@source inline("md:p-4");\n`);
    const passed = await check({ strict: true });
    expect(passed.code).toBe(0);
    expect(passed.output).not.toContain("may not be running");

    // A list on disk that no entry imports hands Tailwind nothing.
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";\n`);
    const failed = await check({ strict: true });
    expect(failed.code).toBe(1);
    expect(failed.output).toContain("may not be running");
  });
});

describe("doctor and init under --json", () => {
  it("answers in the same envelope as the other two commands", async () => {
    // `--help` lists `--json` in the shared option block and annotates the flags that are
    // command-scoped, so its silence here read as "applies to all four" — and a job
    // wiring `doctor --json` got prose on stderr and an empty stdout.
    await writeFile(join(dir, "vite.config.ts"), `export default { plugins: [] };\n`);
    const out: string[] = [];
    vi.spyOn(console, "log").mockImplementation((m) => void out.push(String(m)));
    vi.spyOn(console, "error").mockImplementation((m) => void out.push(String(m)));

    const doctor = await run({ ...base(dir), command: "doctor", json: true });
    expect(doctor).toBe(1);
    expect(JSON.parse(out.join("\n"))).toMatchObject({
      tailess: 1,
      command: "doctor",
      ok: false,
      code: 1,
      wired: false,
    });

    out.length = 0;
    const init = await run({ ...base(dir), command: "init", json: true });
    expect(init).toBe(0);
    const parsed = JSON.parse(out.join("\n"));
    expect(parsed).toMatchObject({ command: "init", ok: true, written: false });
    expect(parsed.diff).toContain("tailess()");
  });
});

describe("the JSON contract, on the paths that throw", () => {
  it("names the command from argv, without a parsed config to read it from", () => {
    // The binary's catch has to fill this in after a throw that may have come from
    // `parse` itself, so it reads argv rather than options.
    expect(commandIn(["emit", "--json"])).toBe("emit");
    expect(commandIn(["doctor"])).toBe("doctor");
    expect(commandIn(["--content", "src"])).toBe("check");
    expect(commandIn([])).toBe("check");
    expect(commandIn(["nonsense"])).toBe("check");
  });

  it("has one shape, whatever produced it", () => {
    expect(JSON.parse(jsonResult("check", 2, { error: "crashed", message: "boom" }))).toEqual({
      tailess: 1,
      command: "check",
      ok: false,
      code: 2,
      error: "crashed",
      message: "boom",
    });
    expect(JSON.parse(jsonResult("emit", 0, { files: 3 }))).toMatchObject({ ok: true, code: 0 });
  });

  it("names the commands that run with Yarn's Plug'n'Play, as the help does", async () => {
    withPnp(dir);
    vi.resetModules();
    const { help } = await import("../../src/check/run.js");
    for (const text of [help, jsonResult("doctor", 1, { edit: "`npx tailess emit`" })]) {
      expect(text).toContain("yarn tailess emit");
      expect(text).not.toContain("npx");
    }
  });
});

describe("checking what the build wrote, with --dist", () => {
  // Everything else `check` does is a model: it compiles the project's stylesheet itself,
  // so a build that never handed Tailwind the list passed. The default Rsbuild template
  // was one — `check --strict` green, and no variant rule in what it shipped.
  const source = `import { ss } from "tailess";\nss({ md: "p-4", lg: "p-6" });`;

  async function project(built: string | undefined) {
    await writeFile(join(dir, "a.tsx"), source);
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";`);
    if (built === undefined) return;
    await mkdir(join(dir, "dist", "assets"), { recursive: true });
    await writeFile(join(dir, "dist", "assets", "index-4f2a.css"), built);
  }

  it("passes when every class that compiles has its rule in what the build wrote", async () => {
    // One spelled the way Tailwind writes it, one the way a minifier may: `\3a ` is `\:`.
    await project(
      ".md\\:p-4{padding:calc(var(--spacing)*4)}@media (width>=64rem){.lg\\3a p-6{padding:1.5rem}}",
    );
    const { code, output } = await check({ dist: "dist" });
    expect(code).toBe(0);
    expect(output).toContain("and the CSS your build wrote to dist — every one has CSS.");
  });

  it("fails on a build that never handed Tailwind the list, naming each class and its file", async () => {
    // Tailwind ran, and found the literals it could see: none of the runtime's.
    await project(".flex{display:flex}");
    const { code, output } = await check({ dist: "dist" });
    expect(code).toBe(1);
    expect(output).toContain(
      "2 of 2 classes that compile here have no rule in the CSS your build wrote to dist:",
    );
    expect(output).toContain("  md:p-4\n    a.tsx");
    expect(output).toContain("So your build never handed Tailwind tailess's list.");

    const json = JSON.parse((await check({ dist: "dist", json: true })).output);
    expect(json).toMatchObject({
      ok: false,
      code: 1,
      broken: [],
      dist: "dist",
      built: ["dist/assets/index-4f2a.css"],
    });
    expect(json.missing).toEqual(
      expect.arrayContaining([
        { class: "md:p-4", files: ["a.tsx"] },
        { class: "lg:p-6", files: ["a.tsx"] },
      ]),
    );
  });

  it("leaves out what only a README or a comment mentions", async () => {
    // The plugin was pointed at `src`, say, and had no reason to list the README's example.
    await project(".md\\:p-4{padding:1rem}");
    await writeFile(join(dir, "README.md"), '```ts\nss({ hover: "p-2", lg: "p-6" });\n```\n');
    await writeFile(join(dir, "b.ts"), `// was: ss({ sm: "p-2" })\nexport {};\n`);
    const { code, output } = await check({ dist: "dist", json: true });
    const json = JSON.parse(output);
    expect(json.missing).toEqual([{ class: "lg:p-6", files: ["a.tsx"] }]);
    expect(json.checked).toBe(2);
    expect(code).toBe(1);

    await writeFile(join(dir, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    expect(await check({ dist: "dist" })).toMatchObject({
      code: 0,
      output: expect.stringContaining("1 runtime-built classes checked"),
    });
  });

  it("lists at most --max of them", async () => {
    await project(".flex{display:flex}");
    const { output } = await check({ dist: "dist", max: 1 });
    expect(output).toContain("…and 1 more. Pass --max 0 to list them all.");
  });

  it("reports a class the theme broke apart from one the build left out", async () => {
    // Different causes, different fixes: the first is the stylesheet, the second the build.
    await writeFile(join(dir, "a.tsx"), source);
    await writeFile(
      join(dir, "a.css"),
      `@import "tailwindcss";\n@theme { --breakpoint-md: initial; }`,
    );
    await mkdir(join(dir, "dist"), { recursive: true });
    await writeFile(join(dir, "dist", "app.css"), ".flex{display:flex}");
    const { code, output } = await check({ dist: "dist" });
    expect(code).toBe(1);
    expect(output).toContain("1 of 2 runtime-built classes reach the element with no rule");
    expect(output).toContain("1 of 1 classes that compile here have no rule in the CSS");
  });

  it("stops with exit 2 when there is no build to read", async () => {
    await project(undefined);
    const missing = await check({ dist: "dist" });
    expect(missing.code).toBe(2);
    expect(missing.output).toContain("--dist dist does not exist. Build first");

    // A folder with no CSS in it: a build that inlines its styles into JavaScript, or the
    // wrong folder. Comparing against nothing would pass every class.
    await mkdir(join(dir, "dist"), { recursive: true });
    await writeFile(join(dir, "dist", "index.js"), "");
    const empty = await check({ dist: "dist", json: true });
    expect(empty.code).toBe(2);
    expect(JSON.parse(empty.output)).toMatchObject({ error: "no-dist-css", dist: "dist" });
  });

  it("trusts what the build wrote over the unwired-plugin guess", async () => {
    // The guess reads the config, and fails `--strict` on one it cannot see the plugin in.
    // A build whose output has every rule has already answered that.
    await writeFile(join(dir, "package.json"), viteScripts);
    await writeFile(
      join(dir, "vite.config.ts"),
      `import { defineConfig } from "vite";\nexport default defineConfig({ plugins: [] });\n`,
    );
    await project(".md\\:p-4{padding:1rem}.lg\\:p-6{padding:1.5rem}");
    expect((await check({ strict: true })).code).toBe(1);
    const { code, output } = await check({ strict: true, dist: "dist" });
    expect(code).toBe(0);
    expect(output).not.toContain("may not be running");
  });

  it("parses --dist as a path, for check alone", () => {
    expect(parse(["check", "--dist", "build"])).toMatchObject({ dist: "build" });
    expect(parse([])).toMatchObject({ dist: undefined });
    expect(() => parse(["--dist"])).toThrow(/needs a path/);
    expect(() => parse(["check", "--dist", ""])).toThrow(/needs a/);
    expect(() => parse(["emit", "--out", "a.css", "--dist", "dist"])).toThrow(
      /--dist does not apply to emit/,
    );
    expect(() => parse(["doctor", "--dist", "dist"])).toThrow(/--dist does not apply to doctor/);
  });
});

describe("a bundler plugin that compiles Tailwind before PostCSS", () => {
  // `create-rsbuild --tools tailwindcss` writes this. Its plugin compiles the stylesheet in
  // the @tailwindcss/webpack loader, before Rsbuild's postcss-loader runs "tailess/postcss":
  // measured, none of 11 variant classes had a rule, and `check --strict` passed.
  const rsbuild = [
    `import { defineConfig } from "@rsbuild/core";`,
    `import { pluginReact } from "@rsbuild/plugin-react";`,
    `import { pluginTailwindcss } from "@rsbuild/plugin-tailwindcss";`,
    ``,
    `export default defineConfig({`,
    `  plugins: [pluginReact(), pluginTailwindcss()],`,
    `});`,
    ``,
  ].join("\n");
  const postcssConfig = `export default { plugins: { "tailess/postcss": {}, "@tailwindcss/postcss": {} } };\n`;
  const app = async (root = dir) => {
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "rsbuild.config.ts"), rsbuild);
    await writeFile(join(root, "postcss.config.mjs"), postcssConfig);
    await writeFile(join(root, "a.tsx"), `import { ss } from "tailess";\nss({ md: "p-4" });`);
    await writeFile(join(root, "a.css"), `@import "tailwindcss";`);
  };

  it("says so though the PostCSS config is right, and fails --strict", async () => {
    await app();
    const loose = await check();
    expect(loose.code).toBe(0);
    expect(loose.output).toContain(
      "rsbuild.config.ts compiles Tailwind with @rsbuild/plugin-tailwindcss before PostCSS runs",
    );
    expect(loose.output).not.toContain("may not be running");

    const strict = await check({ strict: true, json: true });
    expect(strict.code).toBe(1);
    expect(JSON.parse(strict.output)).toMatchObject({
      error: "tailwind-before-postcss",
      file: "rsbuild.config.ts",
      checked: 0,
      found: 1,
    });
  });

  it("finds the config of an app below the working directory, as in a monorepo", async () => {
    const web = join(dir, "apps", "web");
    await app(web);
    const { code, output } = await check({ strict: true, content: [web] });
    expect(code).toBe(1);
    expect(output).toContain("apps/web/rsbuild.config.ts compiles Tailwind");
  });

  it("says nothing once the entry imports the stylesheet tailess emit writes", async () => {
    // That list is in the CSS before anything compiles it, so the plugin is no obstacle.
    await app();
    await writeFile(join(dir, "a.css"), `@import "tailwindcss";\n@import "./tailess.css";`);
    await writeFile(join(dir, "tailess.css"), `:root{--tailess:1}\n@source inline("md:p-4");\n`);
    const { code, output } = await check({ strict: true });
    expect(code).toBe(0);
    expect(output).not.toContain("compiles Tailwind with");
  });

  it("leaves the question to what the build wrote, under --dist", async () => {
    await app();
    await mkdir(join(dir, "dist"), { recursive: true });
    await writeFile(join(dir, "dist", "app.css"), ".md\\:p-4{padding:1rem}");
    const { code, output } = await check({ strict: true, dist: "dist" });
    expect(code).toBe(0);
    expect(output).not.toContain("compiles Tailwind with");
  });

  it("does not read an import nothing calls, or a call in a comment, as the plugin", async () => {
    await app();
    await writeFile(
      join(dir, "rsbuild.config.ts"),
      `import { pluginTailwindcss } from "@rsbuild/plugin-tailwindcss";\n// plugins: [pluginTailwindcss()],\nconst note = "pluginTailwindcss()";\nexport default { plugins: [] };\n`,
    );
    const { code, output } = await check({ strict: true });
    expect(code).toBe(0);
    expect(output).not.toContain("compiles Tailwind with");
  });
});
