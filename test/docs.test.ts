import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { run } from "../src/check/run.js";
import { maxDepth } from "../src/integration/entry.js";

/**
 * What CONTRIBUTING.md and SECURITY.md say about the repository, held to the repository.
 * `readme.test.ts` does the same for the README.
 *
 * Nobody reads these two after a change, so they fall behind quietly: by 0.30 the guide gave
 * a Tailwind range package.json had left behind and a source tree without an entry point,
 * and the security notes said an `@import` was followed three levels deep, five short.
 */

const root = new URL("../", import.meta.url);
const read = (path: string) => readFile(new URL(path, root), "utf8");

const contributing = await read("CONTRIBUTING.md");
const security = await read("SECURITY.md");

describe("CONTRIBUTING.md", () => {
  it("gives the Tailwind range package.json asks for", async () => {
    const { peerDependencies } = JSON.parse(await read("package.json"));
    expect(contributing).toContain(
      `\`tailwindcss\` is a peer dependency at \`${peerDependencies.tailwindcss}\``,
    );
  });

  it("draws the source tree there is", async () => {
    const from = contributing.indexOf("```text\nsrc/\n");
    expect(from).toBeGreaterThan(-1);
    const drawn = contributing.slice(from, contributing.indexOf("\n```", from + 1));
    // `  name   # what it is`, and the lines of comment that follow it.
    const entries = new Map<string, string>();
    let last = "";
    for (const line of drawn.split("\n").slice(2)) {
      const [, name, text] = /^ {2}(\S+)\s+# (.*)$/.exec(line) ?? [];
      if (name) last = name;
      entries.set(last, `${entries.get(last) ?? ""} ${text ?? line.replace(/^\s*#/, "")}`);
    }

    const there = await readdir(new URL("src/", root), { withFileTypes: true });
    const names = there.map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name));
    expect([...entries.keys()].sort()).toEqual(names.sort());

    // Three folders are described file by file, so a file missing there is one nobody was
    // told about. In any folder, a file that is named has to exist.
    const inFull = ["check/", "extract/", "integration/"];
    for (const [folder, text] of entries) {
      if (!folder.endsWith("/")) continue;
      const files = await readdir(new URL(`src/${folder}`, root));
      const named: string[] = text.match(/\b[\w-]+\.ts\b/g) ?? [];
      expect(
        named.filter((file) => !files.includes(file)),
        `named in ${folder}, not there`,
      ).toEqual([]);
      if (!inFull.includes(folder)) continue;
      expect(
        files.filter((file) => !named.includes(file)),
        `in ${folder}, not named`,
      ).toEqual([]);
    }
  });

  it("sends nobody to an npm script that is not there", async () => {
    // The root's scripts, or an example's: `npm run verify` is one of those.
    const manifests = ["package.json"];
    for (const entry of await readdir(new URL("examples/", root), { withFileTypes: true })) {
      if (entry.isDirectory()) manifests.push(`examples/${entry.name}/package.json`);
    }
    const scripts = new Set<string>();
    for (const manifest of manifests) {
      for (const name of Object.keys(JSON.parse(await read(manifest)).scripts)) scripts.add(name);
    }
    const documents = ["CONTRIBUTING.md", "README.md", ".github/pull_request_template.md"];
    for (const file of documents) {
      const named = [...(await read(file)).matchAll(/npm run ([\w:-]+)/g)].map((m) => m[1]);
      expect(named.length, file).toBeGreaterThan(0);
      expect(
        named.filter((name) => !scripts.has(name as string)),
        file,
      ).toEqual([]);
    }
  });
});

describe("SECURITY.md", () => {
  it("says how deep a stylesheet's imports are followed", () => {
    const spelled = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight"];
    expect(spelled[maxDepth]).toBeDefined();
    expect(security).toContain(`up to ${spelled[maxDepth]} levels deep`);
  });

  it("names every command that executes code of the project, and what it executes", async () => {
    // A claim somebody relies on before running this in a repository they do not trust.
    // Each package here says so when it is loaded, which a process does once.
    const loaded: string[] = [];
    const key = "tailessLoaded";
    const shared = globalThis as { [key]?: string[] };
    shared[key] = loaded;
    const dir = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-docs-"));
    const put = async (file: string, text: string) => {
      await mkdir(dirname(join(dir, file)), { recursive: true });
      await writeFile(join(dir, file), text);
    };
    const compile = `export const compile = async () => ({ build: () => "", sources: [] });`;
    const packages = {
      vite: "export const parseSync = () => ({ errors: [] });",
      tailwindcss: compile,
      "@tailwindcss/node": compile,
    };
    for (const spy of ["log", "warn", "error"] as const) {
      vi.spyOn(console, spy).mockImplementation(() => {});
    }
    try {
      for (const [name, body] of Object.entries(packages)) {
        const exports = { ".": "./index.js", "./package.json": "./package.json" };
        const manifest = { name, version: "8.0.0", type: "module", exports };
        await put(`node_modules/${name}/package.json`, JSON.stringify(manifest));
        await put(`node_modules/${name}/index.js`, `globalThis.${key}.push("${name}");\n${body}\n`);
      }
      await put("package.json", JSON.stringify({ scripts: { build: "vite build" } }));
      await put(
        "vite.config.ts",
        `import tailwindcss from "@tailwindcss/vite";\nimport { defineConfig } from "vite";\n` +
          "export default defineConfig({ plugins: [tailwindcss()] });\n",
      );
      await put("src/app.css", `@import "tailwindcss";\n`);
      await put("src/a.ts", `import { ss } from "tailess";\nexport const a = ss({ md: "p-4" });\n`);

      const loads = async (command: "check" | "doctor" | "emit" | "init") => {
        loaded.length = 0;
        await run({
          command,
          content: [join(dir, "src")],
          css: undefined,
          dist: undefined,
          cwd: dir,
          strict: false,
          extensions: [],
          ignore: [],
          json: false,
          max: 20,
          out: command === "emit" ? join(dir, "list.css") : undefined,
          watch: false,
          write: false,
        });
        return [...loaded];
      };
      expect(await loads("doctor")).toEqual([]);
      expect(await loads("emit")).toEqual([]);
      expect(await loads("init")).toEqual(["vite"]);
      expect(await loads("check")).toEqual(["@tailwindcss/node"]);
    } finally {
      delete shared[key];
      vi.restoreAllMocks();
      await rm(dir, { recursive: true, force: true });
    }
    expect(security).toContain("`tailess check` **executes** two things from your project");
    expect(security).toContain("`tailess init`, with or without `--write`, executes your Vite");
    expect(security).toMatch(/`doctor` and\s+`emit` read the project and execute none of it/);
  });
});
