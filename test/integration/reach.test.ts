import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import tailwindcss from "@tailwindcss/postcss";
import postcss from "postcss";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { atRulesIn } from "../../src/integration/css.js";
import { namesFiles, readerOf, readSheet } from "../../src/integration/reach.js";
import { withPnp } from "../helpers/pnp.js";

/**
 * What `readSheet` makes of a stylesheet, held against the files Tailwind goes on to read for
 * it. A file that Tailwind reads and this leaves out could have no variants on a page that shows
 * it, so that must not happen. One that this has and Tailwind doesn't read is a class too many.
 */

let dir = "";

const { version } = createRequire(import.meta.url)("tailwindcss/package.json") as {
  version: string;
};
/** Whether this is a Tailwind from before the one with a fix. CI runs these on 4.1.0 as well. */
const olderThan = (fix: string): boolean => version.localeCompare(fix, "en", { numeric: true }) < 0;

const tree = [
  "other/O.tsx",
  "src/.hidden/H.tsx",
  "src/App.tsx",
  "src/ab.tsx",
  "src/ac.tsx",
  "src/admin/A.tsx",
  "src/admin/deep/D.tsx",
  "src/admin/deep/er/E.vue",
  "src/app/(group)/page.tsx",
  "src/app/[slug]/page.tsx",
  "src/app/a/page.tsx",
  "src/legacy/L.tsx",
  "src/legacy/keep/K.tsx",
  "src/site-old/Old.tsx",
  "src/site/S.tsx",
  "src/site/s.html",
  "src/x y/Space.tsx",
];
const admin = tree.filter((file) => file.startsWith("src/admin/"));
const site = tree.filter((file) => file.startsWith("src/site/"));

const automatic = `@import "tailwindcss";\n`;
const none = `@import "tailwindcss" source(none);\n`;

const parts = {
  "styles/parts/none.css": `${none}@source "../../src/site";\n`,
  "styles/parts/automatic.css": automatic,
  "styles/parts/admin.css": `@import "tailwindcss" source("../../src/admin");\n`,
  "styles/parts/sources.css": `@source "../../src/site";\n`,
  "styles/parts/not.css": `@source not "../../src/site";\n`,
  "styles/parts/late.css": `@tailwind utilities;\n@source "../../src/site";\n`,
  "styles/parts/own.css": `@tailwind utilities source("../../src/site");\n`,
  "styles/not.css": `@source not "../src/site";\n`,
  "styles/own.css": `@tailwind utilities source("../src/site");\n`,
};

const posix = (path: string): string => path.split(sep).join("/");

async function write(files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
}

beforeAll(async () => {
  // Inside the repository, so that `@import "tailwindcss"` resolves.
  dir = await realpath(await mkdtemp(join(process.cwd(), "node_modules", ".tailess-e2e-")));
  await write(Object.fromEntries(tree.map((file) => [file, "p-4"])));
  await write({ ...parts, "node_modules/theme/theme.css": automatic });
  await write({
    "node_modules/theme/package.json": `{ "name": "theme", "exports": { "./*": "./*.css" } }`,
    "node_modules/theme/index.js": "",
    "node_modules/plugin/package.json": `{ "name": "plugin", "main": "index.js" }`,
    "node_modules/plugin/index.js": "module.exports = () => {};\n",
  });
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** What `readSheet` says of `styles/app.css` with this text. */
const sheetOf = (css: string) => readSheet(join(dir, "styles/app.css"), atRulesIn(css));

/** The files of the tree that it says Tailwind reads, or `undefined` where it can't tell. */
async function told(css: string, files = tree): Promise<string[] | undefined> {
  const { reach } = await sheetOf(css);
  if (reach === undefined) return undefined;
  const reads = await readerOf(reach, join(dir, "styles"));
  return files.filter((file) => reads(join(dir, file)));
}

/** The files of the tree that Tailwind does read, as it tells the host to watch them. */
async function read(css: string): Promise<string[]> {
  const from = join(dir, "styles/app.css");
  const { messages } = await postcss([tailwindcss({ base: dir })]).process(css, { from });
  return messages
    .filter((message) => message.type === "dependency")
    .map((message) => posix(relative(dir, message.file as string)))
    .filter((file) => tree.includes(file))
    .sort();
}

describe("a stylesheet names the files its Tailwind reads", () => {
  const asRead = async (_what: string, css: string): Promise<void> => {
    expect(await told(css)).toEqual(await read(css));
  };

  it.each([
    ["nothing", automatic],
    ["source() on the import", `@import "tailwindcss" source("../src/admin");`],
    ["single quotes", `@import 'tailwindcss' source('../src/admin');`],
    ["options around it", `@import "tailwindcss" layer(x) source("../src/admin") theme(static);`],
    ["a line of its own", `@import "tailwindcss"\n  source("../src/admin");`],
    ["source() twice", `@import "tailwindcss" source("../src/admin") source("../src/site");`],
    ["source(none)", none],
    ["several @source", `${none}@source "../src/admin/deep";\n@source '../src/site';`],
    ["no semicolon at the end", `${none}@source "../src/admin"`],
    [
      "a comment that looks like one",
      `${none}/* @source "../src/site"; */ @source "../src/admin";`,
    ],
    ["a glob that looks like a comment", `${none}@source "../src/admin/**/*"; /* */`],
    ["a string that looks like one", `${none}a { content: '@source "../src/site";'; }`],
    [
      "the parts of Tailwind",
      `@import "tailwindcss/theme"; @import "tailwindcss/utilities" source("../src/admin");`,
    ],
    [
      "source() on the reset",
      `@import "tailwindcss/preflight" source("../src/site"); @import "tailwindcss/utilities" source("../src/admin");`,
    ],
    ["Tailwind's own file", `@import "tailwindcss/index.css" source("../src/admin");`],
    // Before 4.1.2 Tailwind's PostCSS plugin passes over a stylesheet with `@tailwind` alone.
    ["@tailwind", `@import "tailwindcss/theme"; @tailwind utilities source("../src/admin");`],
    [
      "@tailwind in a layer",
      `@import "tailwindcss/theme"; @layer utilities { @tailwind utilities source("../src/admin"); }`,
    ],
    [
      "two of them",
      `@import "tailwindcss/utilities" source("../src/admin"); @import "tailwindcss/utilities" source("../src/site");`,
    ],
    ["an import that has its own", `@import "./parts/none.css";`],
    ["an import without the extension", `@import "./parts/none";`],
    ["an import of sources alone", `${none}@import "./parts/sources.css";`],
    ["one file twice", `${none}@import "./parts/sources.css"; @import "./parts/sources.css";`],
    ["an import from a package", `@import "theme/theme"; @source not "../src/admin";`],
    ["@reference", `@reference "./parts/none.css"; ${none}@source "../src/admin";`],
    [
      "an import in @media",
      `@media (width > 1px) { @import "tailwindcss" source("../src/admin"); }`,
    ],
    [
      "inline()",
      `${none}@source inline("md:p-4"); @source not inline("p-1"); @source "../src/admin";`,
    ],
    ["a plugin from a package", `${none}@plugin "plugin"; @source "../src/admin";`],
    ["a folder that is not there", `${none}@source "../src/nope"; @source "../src/admin";`],
    ["a trailing slash", `${none}@source "../src/admin/";`],
    ["a dot in the path", `${none}@source "./../src/./admin";`],
    ["a file", `${none}@source "../src/App.tsx";`],
    ["everything under a folder", `${none}@source "../src/admin/**";`],
    ["a list of folders", `${none}@source "../src/{admin,site}";`],
    ["a list in a list", `${none}@source "../src/{admin/{deep,none},site}";`],
    ["a name in parentheses", `${none}@source "../src/app/(group)";`],
    ["a name with a space", `${none}@source "../src/x y";`],
    ["a hidden folder", `${none}@source "../src/.hidden";`],
    ["not a folder", `${automatic}@source not "../src/admin";`],
    ["not a folder, with a slash", `${automatic}@source not "../src/admin/";`],
    ["not all that is in a folder", `${automatic}@source not "../src/admin/**/*";`],
    ["not a file", `${automatic}@source not "../src/App.tsx";`],
    ["not a list", `${automatic}@source not "../src/{admin,legacy}";`],
    ["not, from an import beside it", `${automatic}@import "./not.css";`],
    ["not a part of a folder", `${none}@source "../src/legacy"; @source not "../src/legacy/keep";`],
  ])("the ones it does read, for %s", asRead);

  // Before the fix, the utilities of the referenced one are taken for the first. The stylesheet
  // is left without a rule then, whatever it reads.
  it.skipIf(olderThan("4.1.6")).each([
    [
      "one that is referenced",
      `@import "./parts/automatic.css" reference; ${none}@source "../src/admin";`,
    ],
    ["@reference of one with @tailwind", `@reference "./parts/late.css"; ${none}`],
  ])("the ones it does read, for %s", asRead);

  // Before the fix, Tailwind looks for the folder from where `app.css` is, and gives an error.
  it.skipIf(olderThan("4.1.18")).each([
    ["an import from another folder", `@import "./parts/admin.css";`],
    ["an import from another folder, with @tailwind", `@import "./parts/own.css";`],
  ])("the ones it does read, for a source() in %s", asRead);

  // What else it is taken to read stands last.
  it.each([
    ["one extension", `${none}@source "../src/admin/**/*.vue";`, admin.slice(0, 2)],
    ["a folder's own files", `${none}@source "../src/admin/*";`, admin.slice(1)],
    ["a name in brackets", `${none}@source "../src/app/[slug]/*.tsx";`, ["(group)", "a"]],
    ["a folder at any depth", `${none}@source "../src/admin/**/deep/*.tsx";`, ["A", "E"]],
    ["part of a name", `${none}@source "../src/a?.tsx";`, ["src/"]],
    ["one of some letters", `${none}@source "../src/a[bc].tsx";`, ["src/"]],
    ["an outer source()", `@import "./parts/none.css" source("../src/admin");`, []],
    ["an outer none", `@import "./parts/admin.css" source(none);`, admin],
    ["an outer source(), @tailwind", `@import "./parts/late.css" source("../src/admin");`, []],
    ["an outer and an inner source()", `@import "./parts/admin.css" source("../src/site");`, admin],
    ["the same, @tailwind", `@import "./own.css" source("../src/admin");`, admin],
    ["not one extension", `${automatic}@source not "../src/admin/**/*.vue";`, ["E"]],
    ["not, from an import in another folder", `${automatic}@import "./parts/not.css";`, site],
    [
      "not a folder, but a part of it",
      `${automatic}@source not "../src/legacy"; @source "../src/legacy/keep";`,
      [],
    ],
    [
      "a part of a folder before the rest is not",
      `${automatic}@source "../src/legacy/keep"; @source not "../src/legacy";`,
      ["K"],
    ],
    [
      "not a folder, but a file in it",
      `${automatic}@source not "../src/legacy"; @source "../src/legacy/keep/K.tsx";`,
      [],
    ],
  ])("all it does read, and at most a few more, for %s", async (_what, css, more) => {
    const files = (await told(css)) ?? [];
    const theirs = await read(css);
    expect(files).toEqual(expect.arrayContaining(theirs));
    const extra = files.filter((file) => !theirs.includes(file));
    expect(extra.filter((file) => !more.some((name) => file.includes(name)))).toEqual([]);
  });

  it.each([
    ["a config of its own", `@config "./tailwind.config.js";`],
    ["a plugin of the project's", `@plugin "./plugin.js";`],
    ["a plugin by an alias", `@plugin "@/plugin.js";`],
    ["an import that is not found", `@import "@/theme.css";`],
    ["a source() that is no path", `@import "tailwindcss/utilities" source(theme(--x));`],
    ["a @source that is no path", `@source url(./site);`],
    ["a path with a backslash", `@source ".\\\\site";`],
    ["all of node_modules", `@source "../node_modules";`],
    ["what postcss-import makes of source()", `@media source("../src/site") { a { color: red } }`],
  ])("cannot be told with %s", async (_what, line) => {
    expect(await told(`${none}@source "../src/site";`)).toEqual(site);
    expect(await told(`${none}@source "../src/site";\n${line}`)).toBeUndefined();
  });

  it("cannot be told without utilities", async () => {
    expect(await told(`@source "../src/site";`)).toBeUndefined();
    expect(await told(`@import "tailwindcss/theme"; @source "../src/site";`)).toBeUndefined();
    expect(await told(`@reference "./parts/automatic.css";`)).toBeUndefined();
  });

  it("goes by the folder of the stylesheet as well, for postcss-import", async () => {
    // With the import in place of its line, `@tailwindcss/postcss` starts from `styles/`.
    await write({
      "styles/deep/er/part.css": `@source "../src/admin";\n`,
      "styles/deep/er/own.css": `@tailwind utilities source("../src/admin");\n`,
    });
    expect(await told(`${none}@import "./deep/er/part.css";`)).toEqual(admin);
    expect(await told(`@import "./deep/er/own.css";`)).toEqual(admin);
    // What is left out in such a line is another folder then, and the site is read.
    expect(await read(`${automatic}${parts["styles/parts/not.css"]}`)).toEqual(tree);
    expect(await told(`${automatic}@import "./parts/not.css";`)).toEqual(tree);
  });

  it("follows links the way Tailwind does", async () => {
    const packages = ["packages/icons/Icon.tsx", "packages/ui/Card.tsx"];
    await write(Object.fromEntries(packages.map((file) => [file, "p-4"])));
    await mkdir(join(dir, "node_modules/@acme"), { recursive: true });
    for (const name of ["ui", "icons"]) {
      await symlink(join(dir, "packages", name), join(dir, "node_modules/@acme", name), "junction");
    }
    const one = `${none}@source "../node_modules/@acme/ui";`;
    expect(await told(one, packages)).toEqual(["packages/ui/Card.tsx"]);
    const both = `${none}@source "../node_modules/@acme";`;
    expect(await told(both, packages)).toEqual(packages);
    // Left out by the way through the link, which is not the way it may be found.
    const not = `${automatic}@source not "../node_modules/@acme/ui";`;
    expect(await told(not, packages)).toEqual(packages);
  });

  it("finds a package that Yarn's Plug'n'Play has, and its files where they are", async () => {
    const styles = {
      "packages/theme/package.json": `{ "exports": { "./own": { "style": "./css/own.css" } } }`,
      "packages/theme/css/own.css": `@source "../parts";\n`,
    };
    const virtual = ".yarn/__virtual__/theme-virtual-1/1/";
    const files = ["packages/other/parts/Card.tsx", "packages/theme/parts/Card.tsx"];
    await write({ ...styles, ...Object.fromEntries(files.map((file) => [file, "p-4"])) });
    await write(Object.fromEntries(Object.entries(styles).map(([to, css]) => [virtual + to, css])));
    withPnp(dir, { "@acme/theme": `${virtual}packages/theme/` });
    const css = `${none}@import "@acme/theme/own";`;
    expect((await sheetOf(css)).imports).toEqual([join(dir, "packages/theme/css/own.css")]);
    expect(await told(css, files)).toEqual(files.slice(1));
    // For a stylesheet in the package itself as well, whose own folder counts too.
    const rules = atRulesIn(`${none}@import "./css/own.css";`);
    const { reach } = await readSheet(join(dir, virtual, "packages/theme/app.css"), rules);
    const folders = ["packages/theme/parts", "packages/parts"].map((folder) => join(dir, folder));
    expect(reach).toEqual({ all: false, in: folders, out: [] });
  });

  it("lists the stylesheets it imports", async () => {
    const { imports } = await sheetOf(
      `${none}@import "./parts/late.css"; @import "https://a.b/c.css"; @import "theme/theme";`,
    );
    expect(imports.map((file) => posix(relative(dir, file)))).toEqual([
      "styles/parts/late.css",
      "node_modules/theme/theme.css",
    ]);
  });

  it("lists one written without its extension by the name of the file", async () => {
    // Which of a project's stylesheets another imports is told by this list.
    const { imports } = await sheetOf(`${none}@import "./parts/late"; @import "parts/none";`);
    expect(imports.map((file) => posix(relative(dir, file)))).toEqual([
      "styles/parts/late.css",
      "styles/parts/none.css",
    ]);
  });

  it("asks a bundler's resolver first, and passes over the JavaScript it answers with", async () => {
    const css = `@import "@/base"; @import "theme/theme";`;
    const { reach, imports } = await readSheet(
      join(dir, "styles/app.css"),
      atRulesIn(css),
      async (name) =>
        name === "@/base"
          ? join(dir, "styles/parts/none.css")
          : join(dir, "node_modules/theme/index.js"),
    );
    expect(reach).toBeDefined();
    expect(imports.map((file) => posix(relative(dir, file)))).toEqual([
      "styles/parts/none.css",
      "node_modules/theme/theme.css",
    ]);
  });
});

describe("namesFiles", () => {
  const names = async (css: string) => namesFiles(await sheetOf(css));

  it("is false for one that has all it finds", async () => {
    expect(await names(automatic)).toBe(false);
    expect(await names(`${automatic}@source "../other";`)).toBe(false);
    expect(await names(`${automatic}@source not "../src/**/*.test.tsx";`)).toBe(false);
    expect(await names(`${none}@config "./tailwind.config.js";`)).toBe(false);
  });

  it("is true for one that has some of it", async () => {
    expect(await names(none)).toBe(true);
    expect(await names(`@import "tailwindcss" source("../src");`)).toBe(true);
    expect(await names(`${automatic}@source not "../src/admin";`)).toBe(true);
  });
});
