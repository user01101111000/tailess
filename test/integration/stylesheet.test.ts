import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { importRulesIn } from "../../src/integration/css.js";
import { type ExportTarget, readImport, targetsOf } from "../../src/integration/stylesheet.js";

/**
 * The file an `@import` names, held against the one that Tailwind loads for it. Where the two
 * differ, a stylesheet that has Tailwind behind the import is not known for an entry: the build
 * passes, and no class that tailess builds has any CSS.
 */

let dir = "";

const require = createRequire(import.meta.url);
/** What `@tailwindcss/postcss` and `@tailwindcss/vite` compile with. */
const { compile } = createRequire(require.resolve("@tailwindcss/postcss"))("@tailwindcss/node") as {
  compile(
    css: string,
    options: { base: string; onDependency: (path: string) => void },
  ): Promise<unknown>;
};

beforeEach(async () => {
  // The temp folder is a link on macOS, and only the links below are what this asks about.
  dir = await realpath(await mkdtemp(join(tmpdir(), "tailess-stylesheet-")));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

type Files = Record<string, string | object>;

async function put(files: Files): Promise<void> {
  for (const [file, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, file)), { recursive: true });
    await writeFile(
      join(dir, file),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }
}

const posix = (path: string): string => relative(dir, path).split(sep).join("/");

/** Every stylesheet that Tailwind loads for `@import "<specifier>"` in `src/app.css`. */
async function loaded(specifier: string): Promise<string[] | undefined> {
  const files: string[] = [];
  const options = {
    base: join(dir, "src"),
    onDependency: (path: string) => void files.push(posix(path)),
  };
  try {
    await compile(`@import "${specifier}";`, options);
    return files;
  } catch (error) {
    expect(String(error)).toMatch(/Can't resolve|is not exported/);
    return undefined;
  }
}

/** Every stylesheet that `readImport` finds from there on. */
async function found(specifier: string): Promise<string[] | undefined> {
  const files: string[] = [];
  const follow = async (name: string, importer: string): Promise<boolean> => {
    const next = await readImport(name, importer);
    if (next === undefined) return false;
    files.push(posix(next.file));
    for (const { specifier } of importRulesIn(next.css)) {
      if (!(await follow(specifier, next.file))) return false;
    }
    return true;
  };
  return (await follow(specifier, join(dir, "src", "app.css"))) ? files : undefined;
}

const ui = "node_modules/@acme/ui";
/** A package with these fields in its manifest, and a stylesheet under every name used here. */
const pkg = (fields: object): Files => ({
  [`${ui}/package.json`]: { name: "@acme/ui", ...fields },
  ...Object.fromEntries(
    ["index.css", "own.css", "css/theme.css", "css/dark/theme.css", "styles/index.css"].map(
      (file) => [`${ui}/${file}`, ""],
    ),
  ),
  [`${ui}/index.js`]: "",
});

describe("the file an @import names is the one Tailwind loads", () => {
  const cases: Array<[what: string, files: Files, specifier: string, file: string | undefined]> = [
    ["a file", { "src/theme.css": "" }, "./theme.css", "src/theme.css"],
    ["a file, with no extension", { "src/theme.css": "" }, "./theme", "src/theme.css"],
    ["a name with a dot in it", { "src/ui.theme.css": "" }, "./ui.theme", "src/ui.theme.css"],
    ["a folder", { "src/styles/index.css": "" }, "./styles", "src/styles/index.css"],
    ["a folder, with a slash", { "src/styles/index.css": "" }, "./styles/", "src/styles/index.css"],
    ["the folder it is in", { "src/index.css": "" }, ".", "src/index.css"],
    ["the folder above", { "index.css": "" }, "..", "index.css"],
    [
      "a folder called like a file",
      { "src/ui.css/index.css": "" },
      "./ui.css",
      "src/ui.css/index.css",
    ],
    [
      "a file before the folder of that name",
      { "src/ui.css": "", "src/ui/index.css": "" },
      "./ui",
      "src/ui.css",
    ],
    [
      "the folder, where a slash says so",
      { "src/ui.css": "", "src/ui/index.css": "" },
      "./ui/",
      "src/ui/index.css",
    ],
    [
      "a folder whose manifest names the stylesheet",
      { "src/ui/package.json": { style: "own" }, "src/ui/own.css": "", "src/ui/index.css": "" },
      "./ui",
      "src/ui/own.css",
    ],
    [
      "a folder whose manifest names another folder",
      { "src/ui/package.json": { style: "./css" }, "src/ui/css/index.css": "" },
      "./ui",
      "src/ui/css/index.css",
    ],
    [
      "a folder whose manifest names nothing that is there",
      { "src/ui/package.json": { style: "none.css" }, "src/ui/index.css": "" },
      "./ui",
      "src/ui/index.css",
    ],
    ["a package", pkg({}), "@acme/ui", `${ui}/index.css`],
    ["a package with a style field", pkg({ style: "own.css" }), "@acme/ui", `${ui}/own.css`],
    ["a file of a package", pkg({}), "@acme/ui/css/theme", `${ui}/css/theme.css`],
    ["a folder of a package", pkg({}), "@acme/ui/styles", `${ui}/styles/index.css`],
    [
      "an export",
      pkg({ exports: { ".": { import: "./index.js", style: "./own.css" } } }),
      "@acme/ui",
      `${ui}/own.css`,
    ],
    [
      "the first of the conditions that counts",
      pkg({ exports: { default: "./own.css", style: "./index.css" } }),
      "@acme/ui",
      `${ui}/own.css`,
    ],
    [
      "the first of several targets that counts",
      pkg({ exports: { ".": [{ import: "./index.js" }, "./own.css"] } }),
      "@acme/ui",
      `${ui}/own.css`,
    ],
    [
      "an export by a pattern",
      pkg({ exports: { "./*": { style: "./css/*.css" } } }),
      "@acme/ui/theme",
      `${ui}/css/theme.css`,
    ],
    [
      // By a condition that Node does not know, or else its resolver makes up for a mistake.
      "an export by the closest of the patterns",
      pkg({
        exports: {
          "./*": { style: "./none/*" },
          "./dark/*": { style: "./css/dark/*" },
          "./dark*": { style: "./none*" },
        },
      }),
      "@acme/ui/dark/theme.css",
      `${ui}/css/dark/theme.css`,
    ],
    [
      "an export by the longer of two patterns that start the same",
      pkg({ exports: { "./*": { style: "./none/*" }, "./*.css": { style: "./css/*.css" } } }),
      "@acme/ui/theme.css",
      `${ui}/css/theme.css`,
    ],
    [
      "an import of the project's own package",
      { "package.json": { imports: { "#theme.css": "./css/theme.css" } }, "css/theme.css": "" },
      "#theme.css",
      "css/theme.css",
    ],
    [
      "an import of it by a pattern, from another package",
      { ...pkg({}), "package.json": { imports: { "#ui/*": { style: "@acme/ui/css/*.css" } } } },
      "#ui/theme",
      `${ui}/css/theme.css`,
    ],
    [
      "the project's own package, by its name",
      {
        "package.json": { name: "app", exports: { "./theme": { style: "./css/theme.css" } } },
        "css/theme.css": "",
      },
      "app/theme",
      "css/theme.css",
    ],
    // And nothing, where Tailwind ends the build.
    ["a file that is not there", { "src/theme.css": "" }, "./other.css", undefined],
    ["a folder with no index.css", { "src/ui/theme.css": "" }, "./ui", undefined],
    [
      "a folder whose manifest names a script alone",
      { "src/ui/package.json": { main: "own.css" }, "src/ui/own.css": "" },
      "./ui",
      undefined,
    ],
    ["a package that is not installed", pkg({}), "@acme/other", undefined],
    [
      "the project's own package, which exports nothing",
      { "src/theme.css": "" },
      "app/src/theme.css",
      undefined,
    ],
    [
      "a file a package keeps to itself",
      pkg({ exports: "./own.css" }),
      "@acme/ui/index",
      undefined,
    ],
    ["an alias", { "src/theme.css": "" }, "@/theme.css", undefined],
  ];
  it.each(cases)("%s", async (_, files, specifier, file) => {
    await put({ "package.json": { name: "app" }, "src/app.css": "", ...files });
    const expected = file === undefined ? undefined : [file];
    expect(await loaded(specifier)).toEqual(expected);
    expect(await found(specifier)).toEqual(expected);
  });
});

/** The plugin list of a build config can come from a package, which is a script that Node finds. */
describe("the file that a package exports is the one Node finds", () => {
  const conditions = ["node", "node-addons", "module-sync", "require", "default"];

  it.each<[exports: ExportTarget, path: string]>([
    ["./index.js", "."],
    ["./index.js", "./vite"],
    [{ require: "./own.js", default: "./index.js" }, "."],
    [{ import: "./own.js", default: "./index.js" }, "."],
    [{ import: "./own.js" }, "."],
    [{ ".": "./index.js", "./*": "./all/*.js" }, "."],
    [{ ".": "./index.js", "./*": "./all/*.js" }, "./vite"],
    [{ "./vite": { import: "./own.js" }, "./*": "./all/*.js" }, "./vite"],
    [{ "./vite": { node: { require: "./own.js" } }, "./*": "./all/*.js" }, "./vite"],
    [{ "./*": "./all/*.js", "./vite/*": "./own/*.js" }, "./vite"],
    [{ "./*": "./all/*.js", "./vite/*": "./own/*.js" }, "./vite/app"],
    [{ "./*": "./all/*.js", "./own/*": null }, "./own/app"],
    [{ "./*": "./all/*.js", "./*.css": "./css/*.css" }, "./vite"],
    [{ "./*": "./all/*.js", "./*.js": "./own/*.js" }, "./vite.js"],
    // The longest name is not the closest, and the closest has to be one for it.
    [{ "./*/config/vite": "./all/*.js", "./own/*": "./own/*.js" }, "./own/config/vite"],
    [{ "./*": "./all/*.js", "./own/*": "./own/*.js" }, "./vite/app"],
    [{ "./*": "./all/*.js", "./*.css": "./css/*.css" }, "./postcss"],
    [{ "./v*e": "./own/*.js" }, "./vite"],
    // What stands for the star is never nothing, nor are both ends the same letter.
    [{ "./v*e": "./own/*.js" }, "./ve"],
    [{ "./v*v": "./own/*.js" }, "./v"],
  ])("with %j, for %s", async (exports, path) => {
    const all = targetsOf(path, exports, (condition) => conditions.includes(condition));
    await put({ [`${ui}/package.json`]: { name: "@acme/ui", exports } });
    for (const target of all) await put({ [`${ui}/${target}`]: "" });
    const { resolve } = createRequire(join(dir, "vite.config.js"));
    const specifier = `@acme/ui${path.slice(1)}`;
    if (all.length === 0) expect(() => resolve(specifier)).toThrow("exports");
    else expect(posix(resolve(specifier))).toBe(posix(join(dir, ui, all[0] ?? "")));
  });
});

describe("a package behind a link", () => {
  /** pnpm's layout: what a package depends on is beside its real folder, and nowhere else. */
  const store = "node_modules/.pnpm/ui@1.0.0/node_modules";
  const layout = async (manifest: object): Promise<void> => {
    await put({
      "package.json": { name: "app" },
      "src/app.css": "",
      [`${store}/@acme/ui/package.json`]: { name: "@acme/ui", ...manifest },
      [`${store}/@acme/ui/app.css`]: `@import "@acme/base/tw.css";\n@import "./own.css";`,
      [`${store}/@acme/ui/own.css`]: "",
      [`${store}/@acme/base/package.json`]: { name: "@acme/base" },
      [`${store}/@acme/base/tw.css`]: "",
    });
    await mkdir(join(dir, "node_modules", "@acme"), { recursive: true });
    await symlink(join(dir, store, "@acme/ui"), join(dir, ui), "junction");
  };

  it("has what it imports looked for from its real folder", async () => {
    // By the link, `@acme/base` was not found. Where that is what brings Tailwind in, every
    // class tailess builds was without CSS.
    const files = [`${store}/@acme/ui/app.css`, `${store}/@acme/base/tw.css`];
    const all = [...files, `${store}/@acme/ui/own.css`];
    for (const manifest of [
      { style: "./app.css" },
      { exports: { ".": { style: "./app.css" } } },
      { exports: { ".": "./app.css" } },
    ]) {
      await rm(join(dir, "node_modules"), { recursive: true, force: true });
      await layout(manifest);
      expect(await loaded("@acme/ui")).toEqual(all);
      expect(await found("@acme/ui")).toEqual(all);
    }
  });

  it("keeps the path a file has where nothing on the way to it is a link", async () => {
    // The whole project can be behind one, and everything else has its files by that path.
    await put({ "real/src/app.css": "", "real/src/styles/index.css": "" });
    await symlink(join(dir, "real"), join(dir, "project"), "junction");
    const importer = join(dir, "project", "src", "app.css");
    const next = await readImport("./styles", importer);
    expect(next?.file).toBe(join(dir, "project", "src", "styles", "index.css"));
  });
});

it("finds what a stylesheet that is in no folder on the disk imports", async () => {
  // A bundler's plugin can make one up, and name it by a path.
  await put(pkg({ style: "own.css" }));
  const importer = join(dir, "made", "up", "app.css");
  expect((await readImport("@acme/ui", importer))?.file).toBe(join(dir, ui, "own.css"));
  const answer = () => join(dir, ui, "css", "theme.css");
  expect((await readImport("@/theme.css", importer, answer))?.file).toBe(answer());
});

describe("a stylesheet is never taken for", () => {
  it("the script that a package has under the same name", async () => {
    // Node and a bundler answer with it. Tailwind reads it as CSS, and finds none in there.
    await put({
      "package.json": { name: "app" },
      ...pkg({ exports: { ".": "./index.js", "./own": { style: ["./index.js", "./own.css"] } } }),
    });
    const importer = join(dir, "src", "app.css");
    const script = join(dir, ui, "index.js");
    expect(await readImport("@acme/ui", importer)).toBeUndefined();
    expect(await readImport("@acme/ui", importer, () => script)).toBeUndefined();
    const own = await readImport("@acme/ui/own", importer, () => script);
    expect(own && posix(own.file)).toBe(`${ui}/own.css`);
  });

  it("the file that a path from a resolver only starts to name", async () => {
    // Rollup marks a module that a plugin makes up with a null byte, and there is no such file.
    await put({ "src/virtual.css": "" });
    const importer = join(dir, "src", "app.css");
    for (const made of ["\0virtual.css", "virtual.css", ""]) {
      expect(await readImport("virtual:css", importer, () => made)).toBeUndefined();
    }
  });
});
