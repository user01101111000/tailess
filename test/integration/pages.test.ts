import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { namedIn } from "../../src/extract/modules.js";
import { pagesOf } from "../../src/integration/pages.js";
import { withPnp } from "../helpers/pnp.js";

let home = "";

beforeAll(async () => {
  home = await realpath(await mkdtemp(join(tmpdir(), "tailess-pages-")));
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(home, path)), { recursive: true });
    await writeFile(join(home, path), text);
  };
  for (const name of ["react", "firebase", "@scope/admin"]) {
    await write(`node_modules/${name}/package.json`, "{}");
  }
  await write("packages/design/package.json", "{}");
  await mkdir(join(home, "node_modules/@acme"), { recursive: true });
  await symlink(join(home, "packages/design"), join(home, "node_modules/@acme/ui"), "junction");
});

afterAll(async () => {
  await rm(home, { recursive: true, force: true });
});

type Files = Record<string, string>;

const pages = (files: Files, stylesheets: readonly string[]) =>
  pagesOf(
    new Map(
      Object.entries(files).map(([file, code]) => [join(home, file), namedIn(code, file)] as const),
    ),
    stylesheets.map((file) => join(home, file)),
    home,
  );

const html = (...names: string[]) =>
  `<!doctype html>${names.map((name) => `<script src="${name}"></script>`).join("")}`;
const layout = (...names: string[]) =>
  `${names.map((name) => `import "${name}";`).join("\n")}\nexport default () => <html><body /></html>;`;

const site = "src/site/site.css";
const admin = "src/admin/admin.css";

/** A site and its admin area, each with an HTML file of its own. */
const twoPages: Files = {
  "site.html": html("/src/site/main.tsx"),
  "admin.html": `<!doctype html><link rel="stylesheet" href="/src/admin/admin.css">`,
  "src/site/main.tsx": `import { App } from "./App";`,
  "src/site/App.tsx": `import "./site.css";`,
};

/** Whether the two stylesheets are apart, which is the same for both. */
async function apart(files: Files, one = site, other = admin): Promise<boolean> {
  const { apart } = await pages(files, [one, other]);
  const answer = apart(join(home, one), join(home, other));
  expect(apart(join(home, other), join(home, one))).toBe(answer);
  return answer;
}

describe("two stylesheets are apart", () => {
  it.each<[string, Files]>([
    ["with an HTML file each", {}],
    [
      "with several for one of them",
      { "help.html": html("src/site/help.ts"), "src/site/help.ts": `import "./App";` },
    ],
    ["by an alias", { "src/site/App.tsx": `import "@/site/site.css";` }],
    ["by a path from the root", { "src/site/App.tsx": `import "/src/site/site.css?inline";` }],
    ["by a link to the file", { "src/site/App.tsx": `const css = "../site/site.css?url";` }],
    [
      "with a link from one page to the other",
      { "src/site/App.tsx": `import "./site.css"; open("./admin.html");` },
    ],
    [
      "with tests that load either",
      {
        "src/a.test.tsx": `import "./site/App";`,
        "src/__tests__/b.tsx": `import "../site/site.css"; import "../admin/admin.css";`,
      },
    ],
    ["with types of either", { "src/c.d.ts": `declare const app: typeof import("./site/App");` }],
    [
      "with a config that names their folders",
      {
        "vite.config.ts": `export default { resolve: { alias: { "@": "./src/site/App" } }, test: { include: ["src/**/*"] } };`,
      },
    ],
    [
      "with a config that names their pages",
      { "vite.config.ts": `export default { input: ["./site.html", "./admin.html"] };` },
    ],
    [
      "with a README that shows how",
      { "README.md": "Start with `src/site/App.tsx`.\n\n```ts\nimport './src/site/site.css'\n```" },
    ],
    [
      "with a file that both load",
      {
        "src/site/App.tsx": `import "./site.css"; import "../shared";`,
        "src/shared.tsx": `import "./shared.css";`,
      },
    ],
  ])("%s", async (_how, more) => {
    expect(await apart({ ...twoPages, ...more })).toBe(true);
  });

  it("in the root layouts of a Next.js app that has several", async () => {
    const files = {
      "app/(site)/layout.tsx": layout("./site.css"),
      "app/(site)/page.tsx": "export default () => <main />;",
      "app/(admin)/layout.tsx": layout("@/components/Providers"),
      "components/Providers.tsx": `import "../styles/admin.css";`,
    };
    expect(await apart(files, "app/(site)/site.css", "styles/admin.css")).toBe(true);
    const nested = {
      ...files,
      "app/(admin)/layout.tsx": `import "@/components/Providers";`,
    };
    expect(await apart(nested, "app/(site)/site.css", "styles/admin.css")).toBe(false);
  });

  const astro = (...layouts: string[]): Files => ({
    "src/pages/index.astro": `---\nimport Site from "../layouts/Site.astro";\n---\n<Site />`,
    "src/pages/admin.astro": `---\n${layouts.map((name) => `import ${name} from "../layouts/${name}.astro";`).join("\n")}\n---`,
    "src/layouts/Site.astro": `---\nimport "../site/site.css";\n---\n<html><slot /></html>`,
    "src/layouts/Admin.astro": `---\nimport "../admin/admin.css";\n---\n<html><slot /></html>`,
  });

  it("in the layouts of an Astro app, until a page imports both", async () => {
    expect(await apart(astro("Admin"))).toBe(true);
    // It gets the styles of all it imports, whichever it renders.
    expect(await apart(astro("Admin", "Site"))).toBe(false);
  });

  it("when a component has one of its own", async () => {
    const files = {
      ...twoPages,
      "src/site/main.tsx": `import App from "./App.vue";`,
      "src/site/App.vue": `<style>@import "tailwindcss";</style>`,
    };
    expect(await apart(files, "src/site/App.vue")).toBe(true);
  });

  it("with files of the same name beside their HTML", async () => {
    const files = {
      "site/index.html": `<!doctype html><link rel="stylesheet" href="app.css">`,
      "site/main.js": "",
      "admin/index.html": html("main.js"),
      "admin/main.js": `import "./app.css";`,
    };
    expect(await apart(files, "site/app.css", "admin/app.css")).toBe(true);
    // `/main.js` is one of two: the server's root may be `admin` or the folder above.
    const rooted = { ...files, "admin/index.html": html("/main.js"), "main.js": "" };
    expect(await apart(rooted, "site/app.css", "admin/app.css")).toBe(false);
  });

  it("on Linux, by all that two files say whose names differ in the case alone", async () => {
    const twin = { ...twoPages, "src/site/app.tsx": "" };
    expect(await apart(twin)).toBe(true);
    expect(await apart({ ...twin, "src/site/app.tsx": `import "../admin/admin.css";` })).toBe(
      false,
    );
    // One of them starts a page, and nothing is seen to load the other.
    const layouts = {
      "src/site/Layout.tsx": layout("./site.css"),
      "src/admin/layout.tsx": layout("./admin.css"),
    };
    expect(await apart(layouts)).toBe(true);
    expect(await apart({ ...layouts, "src/site/layout.tsx": `import "./site.css";` })).toBe(false);
  });
});

/** Each of these can put both on a page, or may: a class too few is not worth the bytes. */
describe("two stylesheets are not apart", () => {
  it.each<[string, Files]>([
    ["on one page", { "site.html": twoPages["site.html"] + (twoPages["admin.html"] as string) }],
    [
      "with a page for both besides",
      { "all.html": html("/src/site/App.tsx", "/src/admin/admin.css") },
    ],
    [
      "when one page can load the other's",
      { "src/site/App.tsx": `import "./site.css"; import("../admin/admin.css");` },
    ],
    [
      "when one page can load the other's script, in HTML without quotes",
      {
        "site.html": `${twoPages["site.html"]}<script type=module src=/src/admin/main.tsx></script>`,
        "src/admin/main.tsx": `import "./admin.css";`,
      },
    ],
    [
      "when it may, by a glob",
      { "src/site/App.tsx": `import "./site.css"; import.meta.glob("../**/*.css");` },
    ],
    [
      "when it may, by a name made on the spot",
      {
        "src/site/App.tsx":
          // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
          "import './site.css'; new URL(`../admin/${name}.css`, import.meta.url);",
      },
    ],
    ["when nothing is seen to load one", { "admin.html": "<!doctype html>" }],
    [
      "when only a loop leads to one",
      {
        "admin.html": "",
        "src/a.ts": `import "./b"; import "./admin/admin.css";`,
        "src/b.ts": `import "./a";`,
      },
    ],
    [
      "when a loop leads to one as well",
      { "src/a.ts": `import "./b"; import "./admin/admin.css";`, "src/b.ts": `import "./a";` },
    ],
    ["when something else does", { "src/boot.ts": `import "./admin/admin.css";` }],
    [
      "when a layout inside another one does",
      { "app/admin/layout.tsx": `import "../../src/admin/admin.css";` },
    ],
    [
      "when a SvelteKit layout does",
      { "src/routes/+layout.svelte": `<script>import "../admin/admin.css";</script>` },
    ],
    [
      "when a Nuxt layout does",
      {
        "layouts/admin.vue": `<script setup>import "~/src/admin/admin.css";</script><template><Html lang="en"><slot /></Html></template>`,
      },
    ],
    [
      "when a part of an HTML file does",
      { "templates/head.html": `<link rel="stylesheet" href="../src/admin/admin.css">` },
    ],
    ["when Storybook does", { ".storybook/preview.ts": `import "../src/admin/admin.css";` }],
    ["when a story does", { "src/site/App.stories.tsx": `import { App } from "./App";` }],
    [
      "when a config does",
      { "nuxt.config.ts": `export default { css: ["~/src/admin/admin.css"] };` },
    ],
    [
      "when a config starts with a module that does",
      { "webpack.config.js": `module.exports = { entry: "./src/site/main.tsx" };` },
    ],
    ["when a script names one", { "server.ts": `const css = "src/admin/admin.css";` }],
    [
      "with one file for all CSS",
      { "vite.config.ts": `export default { build: { cssCodeSplit: false } };` },
    ],
    ["with Turbo", { "src/site/App.tsx": `import "./site.css"; import "@hotwired/turbo";` }],
    [
      "with Turbo from a CDN",
      {
        "admin.html": `${twoPages["admin.html"]}<script src="https://cdn.jsdelivr.net/npm/@hotwired/turbo@8/dist/turbo.js"></script>`,
      },
    ],
  ])("%s", async (_when, more) => {
    expect(await apart({ ...twoPages, ...more })).toBe(false);
  });

  it("when a name may lead to another file than the one it fits", async () => {
    const { "src/site/App.tsx": _, ...rest } = twoPages;
    const files = {
      ...rest,
      "src/site/main.tsx": `import "./pages/start/App";`,
      "src/site/pages/start/App.tsx": `import "../../site.css";`,
    };
    expect(await apart(files)).toBe(true);
    for (const code of [
      `import.meta.glob("./pages/**/*.tsx");`,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
      "import(`./pages/${name}/App.tsx`);",
      `import("./pages/start/" + name);`,
      `import "@somewhere/App";`,
      `import "@acme/pages";`,
    ]) {
      expect([code, await apart({ ...files, "src/site/main.tsx": code })]).toEqual([code, false]);
    }
    const two = { ...files, "src/site/main.tsx": `import "@/App";`, "src/other/App.tsx": "" };
    expect(await apart(two)).toBe(false);
  });
});

/**
 * Which of `files` may be used with the site's stylesheet, when `own` are its own and `foreign`
 * are said to be another's: all of them, unless it is what a test is about.
 */
async function used(files: Files, own: string[] = [], foreign = Object.keys(files)) {
  const { usedWith } = await pages(files, [site, admin]);
  const paths = (list: string[]) => list.map((file) => join(home, file));
  const isUsed = usedWith(join(home, site), paths(own), paths(foreign));
  return Object.keys(files).filter((file) => isUsed(join(home, file)));
}

describe("the files a stylesheet is used with", () => {
  const Table = "src/admin/Table.tsx";
  const theirs = [Table, "src/admin/index.ts", "src/admin/deep/Row.tsx"];
  /** The admin's files that a file of the site leads to, with `code` in it. */
  const from = (code: string, more: Files = {}) =>
    used(
      {
        ...Object.fromEntries(theirs.map((file) => [file, ""])),
        "src/site/Hero.tsx": code,
        ...more,
      },
      ["src/site/Hero.tsx"],
    ).then((files) => files.filter((file) => theirs.includes(file)));

  it("are the ones it is on a page with", async () => {
    const files = {
      "site.html": html("/src/site/main.tsx"),
      "admin.html": html("/src/admin/main.tsx"),
      "src/site/main.tsx": `import "./site.css"; import "./App"; import "../shared/Button";`,
      "src/site/App.tsx": `import("./Lazy");`,
      "src/site/Lazy.tsx": `import "./App";`,
      "src/site/Unused.tsx": "",
      "src/shared/Button.tsx": "",
      "src/admin/main.tsx": `import "./admin.css"; import "../shared/Button"; import "./Users";`,
      "src/admin/Users.tsx": "",
    };
    const page = [
      "site.html",
      "src/site/main.tsx",
      "src/site/App.tsx",
      "src/site/Lazy.tsx",
      "src/shared/Button.tsx",
    ];
    expect(await used(files)).toEqual(page);
    // Tailwind may read the other page as well, which doesn't put it on this one.
    expect(await used(files, ["admin.html", "src/admin/main.tsx"])).toEqual(page);
  });

  it("include one that nothing is known of, and what it leads to", async () => {
    const files = {
      "site.html": html("/src/site/main.tsx"),
      "admin.html": html("/src/admin/main.tsx"),
      "src/site/main.tsx": `import "./site.css";`,
      "src/admin/main.tsx": `import "./admin.css"; import "./Table"; import "./Users";`,
      "src/admin/Table.tsx": "",
      "src/admin/Users.tsx": "",
      "src/content/post.mdx": `import { Table } from "../admin/Table";`,
      "src/admin/Table.test.tsx": `import "./Users";`,
    };
    const page = ["site.html", "src/site/main.tsx"];
    expect(await used(files)).toEqual(page);
    // The admin's page has its files without a word from anyone, and a test is on no page.
    expect(await used(files, [], [])).toEqual([
      ...page,
      "src/admin/Table.tsx",
      "src/content/post.mdx",
    ]);
  });

  it("include what the pages in a layout import, and the pages", async () => {
    const files = {
      "src/layouts/Site.astro": `---\nimport "../site/site.css";\n---\n<html><slot /></html>`,
      "src/pages/index.astro": `---\nimport S from "../layouts/Site.astro";\nimport H from "../H";\n---`,
      "src/H.tsx": "",
      "src/pages/post.md": `---\ntitle: Post\nlayout: ../layouts/Site.astro\n---\nimport "../M";`,
      "src/M.tsx": "",
      "src/pages/admin.astro": "",
    };
    expect(await used(files)).toEqual(Object.keys(files).slice(0, 5));
  });

  it("are none more when nothing leads there", async () => {
    expect(await from("")).toEqual([]);
    expect(await from(`import React from "react"; import x from "./admin";`)).toEqual([]);
    expect(await from(`<a href="/admin/Table">{"a.b".split(".")}</a>`)).toEqual([]);
    // From npm or a server, whatever it is called. `Table` is a name a project has too.
    expect(await from(`import { initializeApp } from "firebase/table";`)).toEqual([]);
    expect(await from(`import { Admin } from "@scope/admin";`)).toEqual([]);
    expect(await from(`import x from "some-package/dist/index.js";`)).toEqual([]);
    expect(await from(`import("https://esm.sh/admin/Table.js");`)).toEqual([]);
  });

  it.each([
    ["a path", `import "../admin/Table";`],
    ["a path with the extension", `import "../admin/Table.tsx";`],
    ["a path as ESM output has it", `import "../admin/Table.js";`],
    ["a path in another case", `import "../Admin/table";`],
    ["a path from the root", `import "/src/admin/Table.tsx";`],
    ["an alias", `import "@/admin/Table";`],
    ["an alias for a folder", `import "@admin/Table";`],
    ["an alias that its folder has nothing of", `import "#backoffice/Table";`],
    ["baseUrl", `import "src/admin/Table";`],
  ])("follow %s", async (_how, code) => {
    expect(await from(code)).toEqual([Table]);
  });

  it.each([
    ["a glob", `import.meta.glob("../admin/**/*.tsx");`],
    ["a glob from the root", `import.meta.glob("/src/admin/*.tsx");`],
    ["a glob through an alias", `import.meta.glob("@/admin/*.tsx");`],
    ["a glob for all there is", `import.meta.glob("@/**/*.tsx");`],
    ["a list of globs", `import.meta.glob<Page>(["./[id].tsx", "/src/admin/**"]);`],
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
    ["a name made on the spot", "import(`../admin/${name.trim()}.tsx`);"],
    ["a name put together", `import("../admin/" + name);`],
    ["a folder", `require.context("../admin", true, /tsx$/);`],
  ])("are all in the folder for %s", async (_how, code) => {
    expect(await from(code)).toEqual(theirs);
  });

  it("are none of the folder next to it", async () => {
    for (const folder of ["../admin", "/src/admin", "@/admin", "@admin"]) {
      const files = {
        [Table]: "",
        "src/shop/Table.tsx": "",
        "src/site/Hero.tsx": `import.meta.glob("${folder}/*.tsx");`,
      };
      expect([folder, await used(files, ["src/site/Hero.tsx"])]).toEqual([
        folder,
        [Table, "src/site/Hero.tsx"],
      ]);
    }
  });

  it("are the folder's index for a folder", async () => {
    const index = { "src/admin/index.ts": `export * from "./Table";` };
    expect(await from(`import "../admin";`, index)).toEqual([Table, "src/admin/index.ts"]);
    expect(await from(`import "@/admin";`, index)).toEqual([Table, "src/admin/index.ts"]);
    expect(await from(`import "../admin/deep";`)).toEqual([]);
  });

  it("are the files of a package that is linked from the project, or scanned", async () => {
    const files = {
      "src/site/Hero.tsx": `import { Card } from "@acme/ui"; import "@acme/icons/Star";`,
      "packages/design/src/Card.tsx": "",
      "packages/icons/src/Star.tsx": "",
      "packages/other/src/Other.tsx": "",
    };
    expect(await used(files, ["src/site/Hero.tsx"])).toEqual(Object.keys(files).slice(0, 3));
    // By its name, for a linked one whose files the scan has by another path.
    const moved = { "src/site/Hero.tsx": `import "@acme/ui";`, "libs/ui/Card.tsx": "" };
    expect(await used(moved, ["src/site/Hero.tsx"])).toEqual(Object.keys(moved));
    const scanned = { "node_modules/@scope/admin/dist/index.js": "" };
    const hero = { "src/site/Hero.tsx": `import "@scope/admin";`, ...scanned };
    expect(await used(hero, ["src/site/Hero.tsx"])).toEqual(Object.keys(hero));
  });

  it("are those of any folder that is linked in node_modules, with no manifest too", async () => {
    await mkdir(join(home, "packages/bits"), { recursive: true });
    await symlink(join(home, "packages/bits"), join(home, "node_modules/parts"), "junction");
    const files = { "src/site/Hero.tsx": `import "parts";`, "packages/bits/Card.tsx": "" };
    expect(await used(files, ["src/site/Hero.tsx"])).toEqual(Object.keys(files));
  });

  it("are the same for a package that Yarn's Plug'n'Play has", async () => {
    withPnp(home, {
      "@acme/kit": ".yarn/__virtual__/kit-virtual-1/1/packages/design/",
      preact: "cache/preact.zip/node_modules/preact/",
    });
    const files = {
      "src/site/Hero.tsx": `import { Card } from "@acme/kit"; import "preact/hooks";`,
      "packages/design/src/Card.tsx": "",
      "packages/other/src/Other.tsx": "",
      "src/preact/hooks.ts": "",
    };
    expect(await used(files, ["src/site/Hero.tsx"])).toEqual(Object.keys(files).slice(0, 2));
  });

  it("are not those of a folder that the project itself is in", async () => {
    const above = home.split(sep).at(-2);
    expect(await from(`import "${above}"; import "@x/${home.split(sep).at(-1)}";`)).toEqual([]);
  });
});
