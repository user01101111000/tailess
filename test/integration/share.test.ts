import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearCache, collect } from "../../src/extract/collect.js";
import { atRulesIn } from "../../src/integration/css.js";
import { readSheet } from "../../src/integration/reach.js";
import { entriesIn, shareOf } from "../../src/integration/share.js";
import { withPnp } from "../helpers/pnp.js";

let dir = "";

beforeEach(async () => {
  // Inside the repository, so that `@import "tailwindcss"` resolves.
  dir = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-e2e-"));
  clearCache();
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

type Files = Record<string, string>;

async function write(files: Files): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
}

const posix = (path: string): string => relative(dir, path).split(sep).join("/");

/** The class that a component builds and no other does, so that a list says whose it has. */
const classOf = (path: string): string => `p-[${Buffer.from(path).toString("hex")}]`;
const component = (path: string, code = ""): string =>
  `import { ss } from "tailess";\n${code}\nexport const cls = ss({ md: "${classOf(path)}" });\n`;

interface Options {
  roots?: string[];
  ignore?: string[];
}

/** The files whose classes a stylesheet of the project gets, and what had a say in it. */
async function share(entry: string, { roots = ["."], ignore }: Options = {}) {
  const scan = await collect({
    roots: roots.map((root) => join(dir, root)),
    ignore,
    provenance: true,
  });
  const file = join(dir, entry);
  const css = /<style>([\s\S]*)<\/style>/.exec(sources[entry] ?? "")?.[1] ?? sources[entry] ?? "";
  const sheet = await readSheet(file, atRulesIn(css));
  const { classes, others } = await shareOf(sheet, scan, { roots: [dir], ignore });
  const given = new Set(classes);
  return {
    files: scan.files.map(posix).filter((path) => given.has(`md:${classOf(path)}`)),
    others: others.map(posix).sort(),
  };
}

let sources: Files = {};

/** Write a project. A `.tsx` is a component that builds a class of its own. */
async function project(files: Files): Promise<void> {
  sources = { "package.json": "{}", ...files };
  await write(
    Object.fromEntries(
      Object.entries(sources).map(([path, code]) => [
        path,
        path.endsWith(".tsx") ? component(path, code) : code,
      ]),
    ),
  );
}

const automatic = `@import "tailwindcss";\n`;
const reads = (...folders: string[]): string =>
  `@import "tailwindcss" source(none);\n${folders.map((one) => `@source "${one}";\n`).join("")}`;
const html = (script: string) => `<!doctype html><script type="module" src="${script}"></script>`;

/** A site and its admin area, each a page of its own, with a stylesheet for its own files. */
const twoPages: Files = {
  "site.html": html("/src/site/main.tsx"),
  "admin.html": html("/src/admin/main.tsx"),
  "src/site/main.tsx": `import "./site.css"; import "./Hero"; import "../shared/Button";`,
  "src/site/Hero.tsx": "",
  "src/site/site.css": reads("./", "../shared"),
  "src/admin/main.tsx": `import "./admin.css"; import "./Table"; import "../shared/Button";`,
  "src/admin/Table.tsx": "",
  "src/admin/Users.tsx": "",
  "src/admin/admin.css": reads("./", "../shared"),
  "src/shared/Button.tsx": "",
  "src/loose/Widget.tsx": "",
};
const components = (files: Files): string[] =>
  Object.keys(files)
    .filter((path) => path.endsWith(".tsx"))
    .sort();
const all = components(twoPages);

describe("a stylesheet on pages of its own", () => {
  it("does without the classes of the files that only another one is for", async () => {
    await project(twoPages);
    expect(await share("src/site/site.css")).toEqual({
      files: all.filter((file) => !file.startsWith("src/admin/")),
      others: ["src/admin/admin.css"],
    });
    expect(await share("src/admin/admin.css")).toEqual({
      files: all.filter((file) => !file.startsWith("src/site/")),
      others: ["src/site/site.css"],
    });
  });

  it("keeps those of a file that its page imports, whoever reads it", async () => {
    const Hero = `import "../admin/Table";`;
    await project({ ...twoPages, "src/site/Hero.tsx": Hero });
    const { files } = await share("src/site/site.css");
    expect(files).toEqual(all.filter((file) => !/admin\/(?:main|Users)/.test(file)));
  });

  it("keeps those of a file that one of nobody's imports", async () => {
    // Content that a page finds by its folder can be on any of them.
    await project({ ...twoPages, "content/post.mdx": `import "../src/admin/Table";` });
    const { files } = await share("src/site/site.css");
    expect(files).toEqual(all.filter((file) => !/admin\/(?:main|Users)/.test(file)));
    // In the folder of the admin area it is the admin's.
    await project({ ...twoPages, "src/admin/post.mdx": `import "./Table";` });
    await rm(join(dir, "content"), { recursive: true });
    clearCache();
    expect((await share("src/site/site.css")).files).not.toContain("src/admin/Table.tsx");
  });

  it("goes by the pages alone when the other one reads all there is", async () => {
    await project({
      ...twoPages,
      "src/admin/admin.css": automatic,
      "src/admin/Users.tsx": `import "./Row";`,
      "src/admin/Row.tsx": "",
    });
    // Nothing leads to `Users`, and that Tailwind reads it for the admin's says little.
    expect((await share("src/site/site.css")).files).toEqual(
      ["src/admin/Row.tsx", ...all].filter((file) => !/admin\/(?:main|Table)/.test(file)),
    );
  });

  it("keeps a class that a file of its own builds as well", async () => {
    await project(twoPages);
    const both = component("src/site/Hero.tsx") + component("src/admin/Users.tsx");
    await write({ "src/site/Hero.tsx": both });
    expect((await share("src/site/site.css")).files).toContain("src/admin/Users.tsx");
  });

  it("does without what it leaves out by itself", async () => {
    const site = `${automatic}@source not "../admin";\n`;
    await project({ ...twoPages, "src/site/site.css": site, "src/admin/admin.css": automatic });
    const { files } = await share("src/site/site.css");
    expect(files).toEqual(all.filter((file) => !file.startsWith("src/admin/")));
    expect((await share("src/admin/admin.css")).files).toEqual(all);
  });

  it("goes by the HTML files that tailess is not told to scan, too", async () => {
    await project(twoPages);
    const { files, others } = await share("src/site/site.css", { roots: ["src"] });
    expect(files).toEqual(all.filter((file) => !file.startsWith("src/admin/")));
    expect(others).toEqual(["admin.html", "site.html", "src/admin/admin.css"]);
  });

  it("counts the stylesheets that another one imports among those with a say", async () => {
    await project({
      ...twoPages,
      "src/admin/admin.css": `@import "./parts.css";\n${reads("./")}`,
      "src/admin/parts.css": `@source "../shared";\n`,
    });
    const { others } = await share("src/site/site.css");
    expect(others).toEqual(["src/admin/admin.css", "src/admin/parts.css"]);
  });

  it("is told apart in the two root layouts of a Next.js app", async () => {
    const layout = (css: string) =>
      `import "${css}";\nexport default ({ children }) => <html><body>{children}</body></html>;`;
    const files = {
      "app/(admin)/admin.css": `@import "tailwindcss" source("./");\n`,
      "app/(admin)/layout.tsx": layout("./admin.css"),
      "app/(admin)/users/page.tsx": `import { Card } from "@/components/Card";`,
      "app/(site)/layout.tsx": layout("./site.css"),
      "app/(site)/page.tsx": "",
      "app/(site)/site.css": `@import "tailwindcss" source("./");\n@source "../../components";\n`,
      "components/Card.tsx": "",
      "components/Hero.tsx": "",
    };
    await project(files);
    expect((await share("app/(site)/site.css")).files).toEqual([
      "app/(site)/layout.tsx",
      "app/(site)/page.tsx",
      "components/Card.tsx",
      "components/Hero.tsx",
    ]);
    expect((await share("app/(admin)/admin.css")).files).toEqual([
      "app/(admin)/layout.tsx",
      "app/(admin)/users/page.tsx",
      "components/Card.tsx",
    ]);
  });

  it("is told apart in the layouts of an Astro site", async () => {
    const layout = (css: string) =>
      `---\nimport "../styles/${css}.css";\n---\n<!doctype html>\n<html><slot /></html>`;
    const page = (name: string, ...parts: string[]) =>
      `---\nimport Layout from "../layouts/${name}.astro";\n${parts.map((part) => `import "../${part}";\n`).join("")}---\n<Layout />`;
    await project({
      "src/admin/Table.tsx": "",
      "src/admin/Users.tsx": "",
      "src/layouts/Admin.astro": layout("admin"),
      "src/layouts/Site.astro": layout("site"),
      "src/pages/admin.astro": page("Admin", "admin/Table", "admin/Users"),
      "src/pages/index.astro": page("Site", "site/Hero"),
      "src/pages/post.mdx": `---\nlayout: ../layouts/Site.astro\n---\nimport "../admin/Table";`,
      "src/site/Hero.tsx": "",
      "src/styles/admin.css": reads("../admin", "../pages/*.astro"),
      "src/styles/site.css": reads("../site", "../pages/*.astro"),
    });
    const files = ["src/admin/Table.tsx", "src/admin/Users.tsx", "src/site/Hero.tsx"];
    expect((await share("src/styles/site.css")).files).toEqual([files[0], files[2]]);
    expect((await share("src/styles/admin.css")).files).toEqual(files.slice(0, 2));
  });

  it("is, whatever a third one on another page may read", async () => {
    await project({
      ...twoPages,
      "help.html": html("/src/help/main.tsx"),
      "src/help/help.css": `${reads("./")}@config "./x.js";`,
      "src/help/main.tsx": `import "./help.css";`,
    });
    const { files } = await share("src/site/site.css");
    expect(files.filter((file) => file.startsWith("src/admin/"))).toEqual([]);
  });

  it("is told apart from those of its own package alone, of several in one scan", async () => {
    const packages = (name: string): Files =>
      Object.fromEntries(Object.entries(twoPages).map(([path, code]) => [`${name}/${path}`, code]));
    await project({
      ...packages("a"),
      "a/package.json": "{}",
      ...packages("b"),
      "b/package.json": "{}",
    });
    const scan = await collect({ roots: [dir], provenance: true });
    for (const name of ["a", "b"]) {
      const file = join(dir, name, "src/site/site.css");
      const sheet = await readSheet(file, atRulesIn(twoPages["src/site/site.css"] as string));
      const { classes } = await shareOf(sheet, scan, { roots: [dir] });
      const missing = scan.files
        .map(posix)
        .filter((path) => !classes.includes(`md:${classOf(path)}`));
      expect(missing.filter((path) => path.endsWith(".tsx"))).toEqual(
        all.filter((path) => path.startsWith("src/admin/")).map((path) => `${name}/${path}`),
      );
    }
  });

  it("goes by the real path of a folder to scan that is a link", async () => {
    const admin = reads("./", "../shared", "../../packages/ui");
    await project({ ...twoPages, "src/admin/admin.css": admin });
    const found = "src/node_modules/@acme/ui/Card.tsx";
    await write({ "packages/ui/Card.tsx": component(found) });
    await mkdir(join(dir, "src/node_modules/@acme"), { recursive: true });
    await symlink(join(dir, "packages/ui"), join(dir, dirname(found)), "junction");
    const roots = ["src", dirname(found)];
    expect((await share("src/admin/admin.css", { roots })).files).toContain(found);
    expect((await share("src/site/site.css", { roots })).files).not.toContain(found);
  });

  it("may import a package that Yarn's Plug'n'Play has", async () => {
    await project({
      ...twoPages,
      "src/site/site.css": `@import "anim";\n${reads("./", "../shared")}`,
      "cache/anim/package.json": `{ "exports": { "style": "./anim.css" } }`,
      "cache/anim/anim.css": "",
    });
    withPnp(dir, { anim: "cache/anim/" });
    const { files } = await share("src/site/site.css");
    expect(files).toEqual(all.filter((file) => !file.startsWith("src/admin/")));
  });

  it("may be in one, which has a path of its own there", async () => {
    await project(twoPages);
    withPnp(dir);
    const scan = await collect({ roots: [dir], provenance: true });
    const from = async (folder: string) => {
      const rules = atRulesIn(twoPages["src/site/site.css"] as string);
      const sheet = await readSheet(join(dir, folder, "src/site/site.css"), rules);
      return shareOf(sheet, scan, { roots: [dir] });
    };
    const found = await from(".yarn/__virtual__/app-virtual-1/1");
    expect(found).toEqual(await from("."));
    expect(found.classes).not.toContain(`md:${classOf("src/admin/Table.tsx")}`);
  });

  it("may be a component's own", async () => {
    await project({
      ...twoPages,
      "src/site/site.css": "",
      "src/site/main.tsx": `import "./App.vue";`,
      "src/site/App.vue": `<script setup>import "../admin/Table";</script>\n<style>${reads("./")}</style>`,
    });
    const { files } = await share("src/site/App.vue");
    expect(files).toEqual(all.filter((file) => !/admin\/(?:main|Users)|shared/.test(file)));
  });
});

/**
 * Two stylesheets on one page need the same list: `hidden md:flex` in the first loses to the
 * `hidden` of the second, unless that one has `md:flex` as well.
 */
describe("a stylesheet has every class", () => {
  const { "admin.html": _, ...onePage } = twoPages;

  it.each<[string, Files]>([
    ["as the only one", { "src/admin/admin.css": "" }],
    ["when it names no files", { "src/site/site.css": automatic }],
    ["when it may name more", { "src/site/site.css": `${reads("./")}@config "./x.js";` }],
    ["when the other one may", { "src/admin/admin.css": `${reads("./")}@config "./x.js";` }],
    [
      "on a page with the other",
      { "site.html": twoPages["site.html"] + html("/src/admin/main.tsx") },
    ],
    ["when its page can load the other", { "src/site/Hero.tsx": `import("../admin/main");` }],
    ["when the other's can load it", { "src/admin/Table.tsx": `import "../site/main";` }],
    ["when a file no page is seen to load has it", { "src/boot.ts": `import "./site/site.css";` }],
    ["when such a file has the other", { "src/boot.ts": `import "./admin/admin.css";` }],
    [
      "when a config loads it",
      { "nuxt.config.ts": `export default { css: ["./src/site/site.css"] };` },
    ],
    ["when the other is another package's", { "src/admin/package.json": "{}" }],
    [
      "with one beside it that reads the files of the other",
      {
        "src/theme.css": reads("./admin"),
        "src/site/main.tsx": `import "../theme.css"; ${twoPages["src/site/main.tsx"]}`,
      },
    ],
    [
      "with one beside it that may read any",
      {
        "src/theme.css": `${automatic}@config "./x.js";`,
        "src/site/main.tsx": `import "../theme.css"; ${twoPages["src/site/main.tsx"]}`,
      },
    ],
  ])("%s", async (_when, files) => {
    await project({ ...twoPages, ...files });
    expect(await share("src/site/site.css")).toEqual({ files: all, others: [] });
  });

  it("in an app with one page", async () => {
    await project({ ...onePage, "src/site/Hero.tsx": `import("../admin/main");` });
    expect((await share("src/site/site.css")).files).toEqual(all);
    expect((await share("src/admin/admin.css")).files).toEqual(all);
  });

  it("where a framework puts layouts inside each other", async () => {
    const files = {
      "app/admin/admin.css": reads("./"),
      "app/admin/layout.tsx": `import "./admin.css";`,
      "app/layout.tsx": `import "./site.css";\nexport default () => <html><body /></html>;`,
      "app/page.tsx": "",
      "app/site.css": reads("./page.tsx", "./layout.tsx"),
    };
    await project(files);
    expect((await share("app/site.css")).files).toEqual(components(files));
    expect((await share("app/admin/admin.css")).files).toEqual(components(files));
  });

  it("of a file outside the package that neither names", async () => {
    // Tailwind finds by itself what is in the package, and `content` can name more than that.
    const app = Object.fromEntries(
      Object.entries(twoPages).map(([path, code]) => [`app/${path}`, code]),
    );
    await project({
      ...app,
      "app/package.json": "{}",
      "app/src/site/site.css": `${automatic}@source not "../admin";\n@source not "../../admin.html";\n`,
      "ui/Card.tsx": "",
    });
    const { files } = await share("app/src/admin/admin.css", { roots: ["app", "ui"] });
    expect(files).toContain("ui/Card.tsx");
    expect(files).not.toContain("app/src/site/Hero.tsx");
  });

  it("when the other one is in a folder to ignore", async () => {
    await project(twoPages);
    const { files } = await share("src/site/site.css", { ignore: ["admin"] });
    expect(files).toEqual(all.filter((file) => !file.startsWith("src/admin/")));
    expect((await share("src/site/site.css", { ignore: ["none"] })).others).toHaveLength(1);
  });

  it("of a file that is found through a link", async () => {
    await project(twoPages);
    await write({ "linked/Card.tsx": component("src/admin/linked/Card.tsx") });
    await symlink(join(dir, "linked"), join(dir, "src/admin/linked"), "junction");
    // Read for the admin's, and for the site's by a path of its own, which the scan has not.
    const { files } = await share("src/site/site.css", { roots: ["src"] });
    expect(files).toContain("src/admin/linked/Card.tsx");
    expect(files).not.toContain("src/admin/Users.tsx");
  });

  it("in a scan that says nothing of its files, or without a stylesheet to ask for", async () => {
    await project(twoPages);
    const scan = await collect({ roots: [dir], provenance: true });
    const project_ = { roots: [dir] };
    expect((await shareOf(undefined, scan, project_)).classes).toEqual(scan.classes);
    const { sources: _, ...bare } = scan;
    const sheet = await readSheet(
      join(dir, "src/site/site.css"),
      atRulesIn(twoPages["src/site/site.css"] as string),
    );
    expect((await shareOf(sheet, bare, project_)).classes).toEqual(scan.classes);
  });
});

describe("entriesIn", () => {
  it("finds each stylesheet that imports Tailwind, and skips what is to be ignored", async () => {
    await write({
      "src/app.css": automatic,
      "src/through.css": `@import "./app.css";\n`,
      "src/plain.css": "a { color: red }\n",
      "src/old/old.css": automatic,
      "node_modules/x/x.css": automatic,
      "dist/app.css": automatic,
    });
    const names = async (ignore?: string[]) =>
      (await entriesIn({ roots: [dir], ignore })).map(posix);
    expect(await names()).toEqual(["src/app.css", "src/old/old.css", "src/through.css"]);
    expect(await names(["old"])).toEqual(["src/app.css", "src/through.css"]);
  });
});
