import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse, run } from "../../src/check/run.js";
import { readWiring } from "../../src/check/setup.js";
import { clearCache } from "../../src/extract/collect.js";
import { clearReported } from "../../src/integration/report.js";
import { withPnp } from "../helpers/pnp.js";

/**
 * A plugin list that the config has from elsewhere: a package of the company's, one of the
 * monorepo's, or what a framework loads by its name.
 *
 * Each project of the first two lists was built as it stands here, with Vite 8, Next.js 16,
 * Astro 7 or Nuxt 4. Those of the first had a rule for the variant class, and yet `doctor` and
 * `check --strict` failed them, and `init` put a second `tailess()` beside the first. Those of
 * the second had none.
 */

let dir = "";

beforeEach(async () => {
  clearCache();
  clearReported();
  dir = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-presets-"));
  // A repository of its own, so that nothing of this one's is read.
  await mkdir(join(dir, ".git"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

type Files = Record<string, string>;

async function project(files: Files): Promise<void> {
  const app = {
    "src/app.css": `@import "tailwindcss";\n`,
    "src/Card.tsx": `import { ss } from "tailess";\nexport const card = ss({ md: "p-4" });\n`,
  };
  for (const [name, text] of Object.entries({ ...app, ...files })) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
}

/** What `tailess <line> --json` answers in the project, or in the package of it at `cwd`. */
async function answer(line: string, cwd = dir): Promise<Record<string, unknown>> {
  const out: string[] = [];
  const log = vi.spyOn(console, "log").mockImplementation((text) => void out.push(String(text)));
  const options = parse([...line.split(" "), "--json"]);
  if (typeof options === "string") throw new Error(`${line} runs nothing`);
  await run({ ...options, cwd });
  log.mockRestore();
  return JSON.parse(out[0] as string) as Record<string, unknown>;
}

const strict = "check --strict --content src";

/** A package as npm has it: `needs` are its dependencies, and `more` is for its manifest. */
function npm(name: string, needs: string[], files: Files, more: object = {}): Files {
  const manifest = {
    name,
    version: "1.0.0",
    type: "module",
    main: "./index.js",
    dependencies: Object.fromEntries(needs.map((need) => [need, "*"])),
    ...more,
  };
  const all = { "package.json": `${JSON.stringify(manifest)}\n`, ...files };
  return Object.fromEntries(
    Object.entries(all).map(([file, text]) => [`node_modules/${name}/${file}`, text]),
  );
}

const imports = `import tailwindcss from "@tailwindcss/vite";\nimport tailess from "tailess/vite";\n`;
const preset = `${imports}export default () => [tailwindcss(), tailess()];\n`;
const bare = `import tailwindcss from "@tailwindcss/vite";\nexport default () => [tailwindcss()];\n`;
const vite = (from: string, plugins = "preset()") => ({
  "vite.config.js": `import preset from "${from}";\nexport default { plugins: [${plugins}] };\n`,
});
const layer = `${imports}export default defineNuxtConfig({ vite: { plugins: [tailwindcss(), tailess()] } });\n`;
const nuxt = (options: string) => ({
  "nuxt.config.ts": `import tailwindcss from "@tailwindcss/vite";\n\nexport default defineNuxtConfig({\n  ${options}\n  vite: { plugins: [tailwindcss()] },\n});\n`,
});
/** A Nuxt module that adds `plugins`. */
const nuxtModule = (...plugins: string[]) =>
  `import { addVitePlugin, defineNuxtModule } from "@nuxt/kit";\n${imports}export default defineNuxtModule({\n  setup() {\n${plugins.map((plugin) => `    addVitePlugin(${plugin});\n`).join("")}  },\n});\n`;
const next = { "package.json": `{ "dependencies": { "next": "16.0.0" } }\n` };
const ordered = `{ "tailess/postcss": {}, "@tailwindcss/postcss": {} }`;
const reversed = `{ "@tailwindcss/postcss": {}, "tailess/postcss": {} }`;

type Case = [what: string, files: Files, via: string];

describe("a plugin list that a package has", () => {
  const cases: Case[] = [
    [
      "a package's default export",
      { ...vite("@acme/preset"), ...npm("@acme/preset", ["tailess"], { "index.js": preset }) },
      "@acme/preset",
    ],
    [
      "one of its paths",
      {
        ...vite("@acme/preset/vite"),
        ...npm(
          "@acme/preset",
          ["tailess"],
          { "index.js": "export {};\n", "dist/vite.mjs": preset, "dist/vite.browser.mjs": bare },
          {
            exports: {
              ".": "./index.js",
              "./vite": {
                types: "./dist/vite.d.mts",
                browser: "./dist/vite.browser.mjs",
                import: "./dist/vite.mjs",
              },
            },
          },
        ),
      },
      "@acme/preset/vite",
    ],
    [
      "a path of one without exports",
      {
        ...vite("@acme/preset/vite.js"),
        ...npm("@acme/preset", ["tailess"], { "vite.js": preset }),
      },
      "@acme/preset/vite.js",
    ],
    [
      "a whole config that a package has",
      {
        "vite.config.js": `export { default } from "@acme/preset";\n`,
        ...npm(
          "@acme/preset",
          ["tailess"],
          { "index.js": `${imports}export default { plugins: [tailwindcss(), tailess()] };\n` },
          { main: undefined, exports: { types: "./index.d.ts", default: "./index.js" } },
        ),
      },
      "@acme/preset",
    ],
    [
      "one that needs tailess as a peer",
      {
        ...vite("@acme/preset"),
        ...npm(
          "@acme/preset",
          [],
          { "index.js": preset },
          { peerDependencies: { tailess: ">=0.30" } },
        ),
      },
      "@acme/preset",
    ],
    [
      "one that has it from another package",
      {
        ...vite("@acme/app"),
        ...npm("@acme/app", ["@acme/preset"], {
          "index.js": `export { default } from "@acme/preset";\n`,
        }),
        ...npm("@acme/preset", ["tailess"], { "index.js": preset }, { main: undefined }),
      },
      "@acme/app",
    ],
    [
      "one that a module of the project's takes from",
      {
        ...vite("./config/vite.js"),
        "config/vite.js": `import preset from "@acme/preset";\nexport default () => preset({ theme: "dark" });\n`,
        ...npm("@acme/preset", ["tailess"], { "index.js": preset }),
      },
      "@acme/preset",
    ],
    [
      "a list that a module of the project's adds it to",
      {
        "vite.config.js": `import "./config/styles.js";\nimport { plugins } from "./config/plugins.js";\nexport default { plugins };\n`,
        "config/plugins.js": `import tailwindcss from "@tailwindcss/vite";\nexport const plugins = [tailwindcss()];\n`,
        "config/styles.js": `import tailess from "tailess/vite";\nimport { plugins } from "./plugins.js";\nplugins.push(tailess());\n`,
      },
      "config/styles.js",
    ],
    [
      "a file that the project's own package.json names",
      {
        ...vite("#config/vite"),
        "package.json": `{ "type": "module", "imports": { "#config/*": "./config/*.js" } }\n`,
        "config/vite.js": preset,
      },
      "config/vite.js",
    ],
    [
      "a path of the project's own package",
      {
        ...vite("web/config"),
        "package.json": `{ "name": "web", "type": "module", "exports": { "./config": "./config/vite.js" } }\n`,
        "config/vite.js": preset,
      },
      "web/config",
    ],
    [
      "one that hands on the plugin itself",
      {
        "vite.config.js": `import { styles, tailwind } from "@acme/preset";\nexport default { plugins: [tailwind(), styles()] };\n`,
        ...npm(
          "@acme/preset",
          ["tailess"],
          {
            "lib.js": `export { default as tailwind } from "@tailwindcss/vite";\nexport { default as styles } from "tailess/vite";\n`,
          },
          { main: undefined, exports: "./lib.js" },
        ),
      },
      "@acme/preset",
    ],
    [
      "one of two that the config takes from a CommonJS package",
      {
        ...vite("@acme/preset", "preset.base(), preset.styled()"),
        ...npm(
          "@acme/preset",
          ["tailess"],
          {
            "index.js": `const tailwindcss = require("@tailwindcss/vite");\nconst tailess = require("tailess/vite");\n\nexports.base = () => [tailwindcss.default()];\nexports.styled = () => [tailess()];\n`,
          },
          { type: "commonjs" },
        ),
      },
      "@acme/preset",
    ],
    [
      "one that asks for the plugin when it runs",
      {
        ...vite("@acme/preset", "await preset()"),
        ...npm("@acme/preset", ["tailess"], {
          "index.js": `const load = (name) => import(name).then((m) => m.default());\nexport default async () => [await load("@tailwindcss/vite"), await import("tailess/vite").then((m) => m.default())];\n`,
        }),
      },
      "@acme/preset",
    ],
    [
      "an integration of Astro's",
      {
        "astro.config.mjs": `import { defineConfig } from "astro/config";\nimport acme from "@acme/astro";\nexport default defineConfig({ integrations: [acme()] });\n`,
        ...npm("@acme/astro", ["tailess"], {
          "index.js": `${imports}export default () => ({\n  name: "acme",\n  hooks: {\n    "astro:config:setup": ({ updateConfig }) => {\n      updateConfig({ vite: { plugins: [tailwindcss(), tailess()] } });\n    },\n  },\n});\n`,
        }),
      },
      "@acme/astro",
    ],
    [
      "a PostCSS config of the monorepo's, in a Next.js app",
      {
        ...next,
        "postcss.config.mjs": `export { default } from "@workspace/ui/postcss.config";\n`,
        ...npm(
          "@workspace/ui",
          ["tailess"],
          {
            "postcss.config.mjs": `const config = {\n  plugins: ${ordered},\n};\n\nexport default config;\n`,
          },
          {
            exports: { "./postcss.config": "./postcss.config.mjs" },
          },
        ),
      },
      "@workspace/ui/postcss.config",
    ],
    [
      "a PostCSS config of a package, in a Vite app",
      {
        "package.json": `{ "type": "module", "scripts": { "build": "vite build" } }\n`,
        "vite.config.js": "export default {};\n",
        "postcss.config.mjs": `export { default } from "@acme/postcss";\n`,
        ...npm("@acme/postcss", ["tailess"], {
          "index.js": `export default { plugins: ${ordered} };\n`,
        }),
      },
      "@acme/postcss",
    ],
    [
      "a list of PostCSS plugins that the config puts ahead of Tailwind's",
      {
        "package.json": `{ "type": "module", "scripts": { "build": "vite build" } }\n`,
        "vite.config.js": "export default {};\n",
        "postcss.config.mjs": `import { styles } from "@acme/postcss";\nimport tailwindcss from "@tailwindcss/postcss";\nexport default { plugins: [...styles, tailwindcss()] };\n`,
        ...npm("@acme/postcss", ["tailess"], {
          "index.js": `import tailess from "tailess/postcss";\nexport const styles = [tailess()];\n`,
        }),
      },
      "@acme/postcss",
    ],
    [
      "a plugin of PostCSS's that is made after Tailwind's, and put ahead of it",
      {
        "package.json": `{ "type": "module", "scripts": { "build": "vite build" } }\n`,
        "vite.config.js": "export default {};\n",
        "postcss.config.mjs": `import { styles } from "@acme/postcss";\nimport tailwindcss from "@tailwindcss/postcss";\nconst tailwind = tailwindcss();\nconst list = styles();\nexport default { plugins: [list, tailwind] };\n`,
        ...npm("@acme/postcss", ["tailess"], {
          "index.js": `import tailess from "tailess/postcss";\nexport const styles = () => tailess();\n`,
        }),
      },
      "@acme/postcss",
    ],
    [
      // PostCSS looks for those names from the project, so the package can do without them.
      "a PostCSS config of a package that says nothing of tailess in its manifest",
      {
        "postcss.config.cjs": `module.exports = require("@acme/postcss");\n`,
        ...npm(
          "@acme/postcss",
          [],
          { "index.js": `module.exports = { plugins: ${ordered} };\n` },
          { type: "commonjs" },
        ),
      },
      "@acme/postcss",
    ],
    [
      "a layer of Nuxt's",
      {
        ...nuxt(`extends: ["@acme/layer"],`),
        ...npm(
          "@acme/layer",
          ["tailess"],
          { "nuxt.config.ts": layer },
          { main: "./nuxt.config.ts" },
        ),
      },
      "@acme/layer",
    ],
    [
      "a layer in a folder",
      {
        ...nuxt(`extends: "./base",`),
        "base/nuxt.config.ts": layer,
        "base/index.ts": "export {};\n",
      },
      "base/nuxt.config.ts",
    ],
    [
      "a layer in a folder that the config names like a package",
      { ...nuxt(`extends: ["base"],`), "base/nuxt.config.ts": layer },
      "base/nuxt.config.ts",
    ],
    [
      "a layer that nothing names",
      { ...nuxt(""), "layers/base/nuxt.config.ts": layer },
      "layers/base/nuxt.config.ts",
    ],
    [
      "a layer of a layer",
      {
        ...nuxt(`extends: ["~~/one"],`),
        "one/nuxt.config.ts": `export default defineNuxtConfig({ extends: ["../two"] });\n`,
        "two/nuxt.config.ts": layer,
      },
      "two/nuxt.config.ts",
    ],
    [
      "a module of Nuxt's",
      {
        ...nuxt(`modules: ["@nuxt/image", ["@acme/ui", { fonts: ["Inter"] }]],`),
        ...npm(
          "@acme/ui",
          ["tailess"],
          { "index.js": "export const button = 1;\n", "nuxt.mjs": nuxtModule("tailess()") },
          {
            exports: { ".": "./index.js", "./nuxt": "./nuxt.mjs" },
          },
        ),
      },
      "@acme/ui",
    ],
    [
      "a module of the project's, by an alias and by where it is",
      {
        ...nuxt(`modules: ["~~/tools/tailwind"],`),
        "tools/tailwind/module.ts": nuxtModule("tailess"),
      },
      "tools/tailwind/module.ts",
    ],
    [
      "a module that nothing names",
      { ...nuxt(""), "modules/tailwind/index.ts": nuxtModule("() => tailess()") },
      "modules/tailwind/index.ts",
    ],
    // Rolldown puts the strings of what it minifies in backticks, and gives `require` a letter.
    [
      "a package that rolldown has minified",
      {
        ...vite("@acme/preset"),
        ...npm("@acme/preset", ["tailess"], {
          "index.js":
            "var e=async()=>{let{default:e}=await import(`@tailwindcss/vite`),{default:t}=await import(`tailess/vite`);return[e(),t()]};export{e as default};\n",
        }),
      },
      "@acme/preset",
    ],
    [
      "a CommonJS package that rolldown has made an ES module of, and minified",
      {
        ...vite("@acme/preset"),
        ...npm("@acme/preset", ["tailess"], {
          "index.js":
            'import{createRequire as e}from"node:module";import t from"@tailwindcss/vite";var n=(e,t)=>()=>(t||(e((t={exports:{}}).exports,t),e=null),t.exports),r=e(import.meta.url),i=n(((e,n)=>{let i=r(`tailess/vite`);n.exports=()=>[t(),i()]}));export default i();export{};\n',
        }),
      },
      "@acme/preset",
    ],
    [
      "a PostCSS config that rolldown has minified, in a Next.js app",
      {
        ...next,
        ...npm("@acme/postcss", ["tailess"], {
          "index.js":
            "var e={plugins:[`tailess/postcss`,`@tailwindcss/postcss`]};export{e as default};\n",
        }),
        "postcss.config.mjs": `export { default } from "@acme/postcss";\n`,
      },
      "@acme/postcss",
    ],
    [
      "a module that a layer names by its own folder",
      {
        ...nuxt(`extends: ["./base"],`),
        "base/nuxt.config.ts": `import { createResolver } from "@nuxt/kit";\nconst { resolve } = createResolver(import.meta.url);\nexport default defineNuxtConfig({ modules: [resolve("./tailwind")] });\n`,
        "base/tailwind.ts": nuxtModule("tailess()"),
      },
      "base/tailwind.ts",
    ],
  ];

  it.each(cases)("passes when it is in %s", async (_, files, via) => {
    await project(files);
    const doctor = await answer("doctor");
    expect(doctor).toMatchObject({ code: 0, wired: true, via });
    // Tailwind's own plugin comes from there as well.
    expect(doctor).not.toHaveProperty("tailwind");
    expect(await answer("init --write")).toMatchObject({ code: 0, wired: true, written: false });
    expect(await answer(strict)).toMatchObject({ code: 0 });
  });

  /** An app in the monorepo `at`, with its plugins from a package there that forgets tailess. */
  const monorepo = async (at = ""): Promise<string> => {
    const app = join(dir, at, "apps", "web");
    // `exports` names what a build will write, and the sources are under a condition that only
    // this repository's tools ask for.
    await project({
      [`${at}apps/web/vite.config.ts`]: `import { defineConfig } from "vite";\nimport { shared } from "@repo/vite-config";\n\nexport default defineConfig({ plugins: shared() });\n`,
      [`${at}packages/vite-config/package.json`]: JSON.stringify({
        name: "@repo/vite-config",
        exports: { ".": { "@repo/source": "./src/index.ts", import: "./dist/index.js" } },
        imports: { "#styles": { "@repo/source": "./src/styles.ts", default: "./dist/styles.js" } },
      }),
      [`${at}packages/vite-config/src/index.ts`]: `import type { PluginOption } from "vite";\nimport { styles } from "#styles";\n\nexport const shared = (): PluginOption[] => [styles()];\n`,
      [`${at}packages/vite-config/src/styles.ts`]: `${imports}\nexport const styles = () => [tailwindcss(), tailess()];\n`,
    });
    // What a workspace installs is a link.
    await mkdir(join(app, "node_modules", "@repo"), { recursive: true });
    await symlink(
      join(dir, at, "packages", "vite-config"),
      join(app, "node_modules", "@repo", "vite-config"),
      "junction",
    );
    return app;
  };
  const found = { code: 0, wired: true, via: "@repo/vite-config" };

  it("follows a link to a package of the monorepo, whose sources TypeScript has yet to build", async () => {
    const app = await monorepo();
    expect(await answer("doctor", app)).toMatchObject(found);
    expect(await answer("init --write", app)).toMatchObject({ code: 0, written: false });
  });

  it("follows it from a project that is behind a link itself", async () => {
    await monorepo("node_modules/repo/");
    await symlink(join(dir, "node_modules", "repo"), join(dir, "repo"), "junction");
    expect(await answer("doctor", join(dir, "repo", "apps", "web"))).toMatchObject(found);
  });

  it("finds one that Yarn's Plug'n'Play has, in no node_modules", async () => {
    await project({
      ...vite("@acme/preset"),
      "cache/preset/package.json": `{ "name": "@acme/preset", "main": "index.js", "dependencies": { "tailess": "*" } }\n`,
      "cache/preset/index.js": preset,
    });
    withPnp(dir, { "@acme/preset": "cache/preset/" });
    expect(await answer("doctor")).toMatchObject({ code: 0, wired: true, via: "@acme/preset" });
  });
});

describe("a plugin list from elsewhere without tailess", () => {
  const cases: Array<[what: string, files: Files, also?: object]> = [
    [
      "a package without it",
      {
        ...vite("@acme/preset"),
        ...npm("@acme/preset", ["@tailwindcss/vite"], { "index.js": bare }),
      },
    ],
    [
      "a package that has tailess for its components alone",
      {
        ...vite("@acme/ui/vite"),
        ...npm(
          "@acme/ui",
          ["tailess"],
          {
            "index.js": `import { ss } from "tailess";\nexport const button = ss({ md: "p-4" });\n`,
            "vite.js": bare,
          },
          { exports: { ".": "./index.js", "./vite": "./vite.js" } },
        ),
      },
    ],
    [
      "a package that has it in an export the config doesn't take",
      {
        "vite.config.js": `import { base } from "@acme/preset";\nexport default { plugins: [base()] };\n`,
        ...npm("@acme/preset", ["tailess"], {
          "index.js": `${imports}export const base = () => [tailwindcss()];\nexport const styled = () => [...base(), tailess()];\n`,
        }),
      },
    ],
    [
      "a package that left the import behind",
      {
        ...vite("@acme/preset"),
        ...npm("@acme/preset", ["tailess"], {
          "index.js": `${imports}export default () => [tailwindcss()];\n`,
        }),
      },
    ],
    [
      "a package that names it for a bundler, and in a comment",
      {
        ...vite("@acme/preset"),
        ...npm("@acme/preset", ["tailess"], {
          "index.js": `import tailwindcss from "@tailwindcss/vite";\nimport "tailess/vite";\n// Add tailess() from "tailess/vite" yourself.\nexport default () => [tailwindcss(), { name: "x", config: () => ({ ssr: { external: ["tailess/vite"] } }) }];\n`,
        }),
      },
    ],
    [
      "a package that calls it where Vite runs no plugin of its own",
      {
        ...vite("@acme/preset", "...preset.plugins"),
        ...npm("@acme/preset", ["tailess"], {
          "index.js": `${imports}export default {\n  plugins: [tailwindcss()],\n  build: { rollupOptions: { external: ["react"], plugins: [tailess()] }, rolldownOptions: { plugins: [tailess()] } },\n  css: { postcss: { plugins: [tailess()] } },\n  optimizeDeps: { esbuildOptions: { plugins: [tailess()] } },\n  test: { projects: [{ plugins: [tailess()] }] },\n  worker: { plugins: () => [tailess()] },\n  $development: { plugins: [tailess()] },\n};\n`,
        }),
      },
    ],
    [
      "a package that adds it in dev alone",
      {
        ...vite("@acme/preset"),
        ...npm("@acme/preset", ["tailess"], {
          "index.js": `${imports}export default () => [tailwindcss(), { ...tailess(), apply: "serve" }];\n`,
        }),
      },
    ],
    [
      "a module of the project's that has it in an export the config doesn't take",
      {
        "vite.config.js": `import { base } from "./plugins.js";\nexport default { plugins: base };\n`,
        "plugins.js": `${imports}export const base = [tailwindcss()];\nexport const all = [...base, tailess()];\n`,
      },
    ],
    [
      "a module of the project's that the config has a type from as well",
      {
        "vite.config.ts": `import { base, Options } from "./plugins";\n\nexport default { plugins: base, server: { port: 3000 } as Options };\n`,
        "plugins.ts": `${imports}\nexport interface Options {\n  port: number;\n}\nexport const base = [tailwindcss()];\nexport const all = [...base, tailess()];\n`,
      },
    ],
    [
      "a module of the project's that hands on what another has beside it",
      {
        "vite.config.js": `import * as shared from "./shared.js";\nexport default { plugins: Object.values(shared) };\n`,
        "shared.js": `${imports}export { base } from "./plugins.js";\nawait import("./plugins.js");\nconst all = [tailess()];\nfunction list() {\n  return all;\n}\n`,
        "plugins.js": `${imports}export const base = [tailwindcss()];\nexport const all = [...base, tailess()];\n`,
      },
    ],
    [
      "a module of the project's that has it beside all of two others",
      {
        "vite.config.js": `import { base } from "./shared.js";\nexport default { plugins: base };\n`,
        "shared.js": `import tailess from "tailess/vite";\n\nexport * from "./base.js";\nexport * from "./styled.js";\nexport const own = [tailess()];\n`,
        "base.js": `import tailwindcss from "@tailwindcss/vite";\nexport const base = [tailwindcss()];\n`,
        "styled.js": `import tailess from "tailess/vite";\nexport const styled = [tailess()];\n`,
      },
    ],
    [
      "a module of the project's that has Tailwind's Vite plugin, which runs before any of PostCSS's",
      {
        "package.json": `{ "type": "module", "scripts": { "build": "vite build" } }\n`,
        "vite.config.js": `import { plugins } from "./plugins.js";\nexport default { plugins };\n`,
        "plugins.js": `import tailwindcss from "@tailwindcss/vite";\nexport const plugins = [tailwindcss()];\n`,
        "postcss.config.mjs": `export default { plugins: ${ordered} };\n`,
      },
    ],
    [
      "a package that has yet to be built, and that the config imports for nothing",
      {
        "vite.config.ts": `import tailwindcss from "@tailwindcss/vite";\nimport { dev, type Server } from "@acme/preset";\n\nexport default { plugins: [tailwindcss()], server: { port: 3000 } as Server };\n`,
        ...npm("@acme/preset", ["tailess"], {}, { main: "./dist/index.js" }),
      },
    ],
    [
      "a module of a PostCSS config that has the Vite plugin, for another app",
      {
        ...next,
        "postcss.config.mjs": `import shared from "./shared.mjs";\nexport default shared.postcss;\n`,
        "shared.mjs": `import tailess from "tailess/vite";\n\nexport default {\n  admin: { plugins: [tailess()] },\n  postcss: { plugins: { "@tailwindcss/postcss": {} } },\n};\n`,
      },
    ],
    [
      "a folder that only Nuxt would load",
      {
        "vite.config.js": `import tailwindcss from "@tailwindcss/vite";\nexport default { plugins: [tailwindcss()] };\n`,
        "modules/styles.js": `import tailess from "tailess/vite";\nexport default () => [tailess()];\n`,
      },
    ],
    [
      "a package of PostCSS plugins that has it after Tailwind's",
      {
        ...next,
        "postcss.config.mjs": `export { default } from "@workspace/ui/postcss.config";\n`,
        ...npm(
          "@workspace/ui",
          ["tailess"],
          { "postcss.config.mjs": `export default { plugins: ${reversed} };\n` },
          {
            exports: { "./postcss.config": "./postcss.config.mjs" },
          },
        ),
      },
      { order: "tailwind-first" },
    ],
    [
      "a package of PostCSS plugins that the config puts after Tailwind's",
      {
        ...next,
        "postcss.config.cjs": `const styles = require("@acme/postcss");\nmodule.exports = { plugins: [require("@tailwindcss/postcss")(), styles()] };\n`,
        ...npm(
          "@acme/postcss",
          ["tailess"],
          {
            "index.js": `const tailess = require("tailess/postcss");\nmodule.exports = () => tailess();\n`,
          },
          { type: "commonjs" },
        ),
      },
      { order: "tailwind-first" },
    ],
    [
      "a module of the project's that the PostCSS config puts after Tailwind's",
      {
        "package.json": `{ "type": "module", "scripts": { "build": "vite build" } }\n`,
        "vite.config.js": "export default {};\n",
        "postcss.config.mjs": `import tailwindcss from "@tailwindcss/postcss";\nimport { shared } from "./shared.js";\nexport default { plugins: [tailwindcss(), ...shared] };\n`,
        "shared.js": `import tailess from "tailess/postcss";\nexport const shared = [tailess()];\n`,
      },
      { order: "tailwind-first" },
    ],
    [
      "a layer of Nuxt's without it",
      {
        ...nuxt(`extends: ["@acme/docs"], srcDir: "./app",`),
        ...npm(
          "@acme/docs",
          [],
          { "nuxt.config.ts": "export default defineNuxtConfig({});\n" },
          { main: "./nuxt.config.ts" },
        ),
      },
    ],
    [
      "a layer's own layers, which Nuxt never loads",
      {
        ...nuxt(`extends: ["./base"],`),
        "base/nuxt.config.ts": "export default defineNuxtConfig({});\n",
        "base/layers/deep/nuxt.config.ts": layer,
      },
    ],
    [
      "a folder of modules/ that Nuxt passes over",
      { ...nuxt(""), "modules/tailwind/setup.ts": nuxtModule("tailess()") },
    ],
    [
      "a module of Nuxt's without it, paths in its options, and a name that is empty",
      {
        ...nuxt(
          `modules: [["@acme/ui", { paths: ["./nowhere", "@acme/preset"] }], process.env.CI_ONLY ? "@nuxt/image" : ""],`,
        ),
        ...npm("@acme/ui", ["tailess"], { "index.js": nuxtModule("tailwindcss()") }),
        ...npm("@acme/preset", ["tailess"], { "index.js": nuxtModule("tailess()") }),
      },
    ],
    [
      "a layer that only another option of the config names",
      {
        ...nuxt(`typescript: { tsConfig: { extends: "./base" } },`),
        "base/nuxt.config.ts": layer,
      },
    ],
  ];

  it.each(cases)("still fails with %s", async (_, files, also = {}) => {
    await project(files);
    expect(await answer("doctor")).toMatchObject({ code: 1, wired: false, ...also });
    // It says nothing of a config that imports a file of the project's, whatever is in there.
    const config = Object.keys(files).find((name) => /^\w+\.config\./.test(name)) ?? "";
    const abstains = /from "\.\//.test(files[config] ?? "");
    expect(await answer(strict)).toMatchObject(
      abstains ? { code: 0 } : { code: 1, error: "plugin-unwired" },
    );
  });

  it("has init add the plugin beside such a preset", async () => {
    await project({
      ...vite("@acme/preset"),
      ...npm("@acme/preset", ["tailess"], { "index.js": bare }),
    });
    expect(await answer("init --write")).toMatchObject({ code: 0, written: true });
    expect(await readFile(join(dir, "vite.config.js"), "utf8")).toContain("[tailess(), preset()]");
  });

  it("comes to an end with files that take from each other", async () => {
    await project({
      "vite.config.js": `import { one } from "./one.js";\nexport default { plugins: [one()] };\n`,
      "one.js": `import { two } from "./two.js";\nexport const one = () => two;\n`,
      "two.js": `import { one } from "./one.js";\nexport const two = () => one;\n`,
    });
    expect(await answer("doctor")).toMatchObject({ code: 1, wired: false });
  });

  it("reads no package that nothing leads from to tailess", async () => {
    // Every config imports a few, and one can be megabytes of code. What a published one has
    // for its own tests is not installed with it.
    const plain = `export default () => [{ name: "acme" }];\n`;
    await project({
      ...vite("@acme/preset"),
      ...npm("@acme/preset", ["@acme/deep", "not-installed"], { "index.js": plain }),
      ...npm(
        "@acme/deep",
        ["@acme/preset"],
        { "index.js": plain },
        { devDependencies: { tailess: "*", "@tailwindcss/vite": "*" } },
      ),
    });
    const source = await readFile(join(dir, "vite.config.js"), "utf8");
    const { sources } = await readWiring({
      kind: "vite",
      file: join(dir, "vite.config.js"),
      source,
    });
    expect(sources).toHaveLength(1);
  });
});

/** An app that Vite builds, and that has no Tailwind in its `vite.config`. */
const viteApp = {
  "package.json": `{ "type": "module", "scripts": { "build": "vite build" } }\n`,
  "vite.config.js": "export default {};\n",
};
const compiles = `export default { plugins: { "@tailwindcss/postcss": {} } };\n`;
/** The PostCSS config that a company has for its apps, with Tailwind's plugin and no tailess. */
const companys = npm("@acme/postcss", ["@tailwindcss/postcss"], {
  "index.js": `export { default } from "./config.js";\n`,
  "config.js": compiles,
});
/** One that leaves it to the apps to install the plugin, since PostCSS looks for it from there. */
const unnamed = npm("@acme/postcss", [], { "index.js": compiles });
const takes = (plugins: string, more = "") => ({
  "postcss.config.mjs": `import shared from "@acme/postcss";\nexport default { ${more}plugins: { ${plugins} } };\n`,
});
/** Two modules, each with a list that has one of the plugins. */
const lists = {
  "tailwind.js": `import tailwindcss from "@tailwindcss/postcss";\nexport const tailwind = [tailwindcss()];\n`,
  "styles.js": `import tailess from "tailess/postcss";\nexport const styles = [tailess()];\n`,
};
const both = (plugins: string) => ({
  ...lists,
  "postcss.config.js": `import { styles } from "./styles.js";\nimport { tailwind } from "./tailwind.js";\nexport default { plugins: [${plugins}] };\n`,
});
/** A config with Tailwind's plugin alone, and one that has both of them. */
const replaced = {
  "shared.js": `import tailwindcss from "@tailwindcss/postcss";\nexport default { plugins: [tailwindcss()] };\n`,
  "own.js": `import tailwindcss from "@tailwindcss/postcss";\nimport tailess from "tailess/postcss";\nexport default { plugins: [tailess(), tailwindcss()] };\n`,
};
/** Tailwind's plugin put last by a config that takes the rest of a shared list ahead of it. */
const refilled = (rest: string) => ({
  "postcss.config.js": `import tailess from "tailess/postcss";\nimport { tailwind } from "./tailwind.js";\nconst [compiler] = tailwind;\nconst without = (list, one) => list.filter((plugin) => plugin !== one);\nexport default { plugins: [${rest}, tailess(), compiler] };\n`,
});

describe("Tailwind from elsewhere, behind the tailess of the config", () => {
  const cases: Array<[what: string, files: Files]> = [
    [
      "a PostCSS config of a package's, in a Vite app",
      { ...viteApp, ...companys, ...takes(`"tailess/postcss": {}, ...shared.plugins`) },
    ],
    [
      "a PostCSS config of a package's, in a Next.js app",
      { ...next, ...unnamed, ...takes(`"tailess/postcss": {}, ...shared.plugins`) },
    ],
    [
      "all that such a config has, with its plugins once more",
      {
        ...viteApp,
        ...companys,
        ...takes(`"tailess/postcss": {}, ...shared.plugins`, "...shared, "),
      },
    ],
    [
      "a list of the project's",
      {
        ...viteApp,
        ...lists,
        "postcss.config.js": `import tailess from "tailess/postcss";\nimport { tailwind } from "./tailwind.js";\nexport default { plugins: [tailess(), ...tailwind] };\n`,
      },
    ],
    [
      "a list that comes after another with tailess",
      { ...viteApp, ...both("...styles, ...tailwind") },
    ],
    [
      "a list that is taken before tailess is made, and put behind it",
      {
        ...viteApp,
        ...lists,
        "postcss.config.js": `import tailess from "tailess/postcss";\nimport { tailwind } from "./tailwind.js";\nexport default () => {\n  const [compiler] = tailwind;\n  const styles = tailess();\n  return { plugins: [styles, compiler] };\n};\n`,
      },
    ],
    [
      "a list that has tailess ahead of it as well",
      {
        ...viteApp,
        "postcss.config.js": `import tailess from "tailess/postcss";\nimport { shared } from "./shared.js";\nexport default { plugins: [...shared, tailess()] };\n`,
        "shared.js": `import tailwindcss from "@tailwindcss/postcss";\nimport tailess from "tailess/postcss";\nexport const shared = [tailess(), tailwindcss()];\n`,
      },
    ],
    [
      "a PostCSS config that has it ahead as well, in a Next.js app",
      {
        ...next,
        ...npm("@acme/postcss", ["tailess"], {
          "index.js": `export default { plugins: ${ordered} };\n`,
        }),
        ...takes(`...shared.plugins, "tailess/postcss": {}`),
      },
    ],
    [
      "a list that the config puts one of its own in the place of",
      {
        ...viteApp,
        ...replaced,
        "postcss.config.js": `import own from "./own.js";\nimport shared from "./shared.js";\nexport default { ...shared, plugins: own.plugins };\n`,
      },
    ],
    [
      "a list that a config of the project's takes the place of",
      {
        ...viteApp,
        ...replaced,
        "postcss.config.js": `import own from "./own.js";\nimport shared from "./shared.js";\nexport default { plugins: shared.plugins, ...own };\n`,
      },
    ],
    [
      "a list that the config takes it out of, and puts it behind tailess",
      { ...viteApp, ...lists, ...refilled("...tailwind.filter((plugin) => plugin !== compiler)") },
    ],
    [
      "a list that it is cut off from, and put behind tailess",
      { ...viteApp, ...lists, ...refilled("...tailwind.slice(1)") },
    ],
    [
      "a list that a function takes it out of",
      { ...viteApp, ...lists, ...refilled("...without(tailwind, compiler)") },
    ],
    [
      "none, but a list with tailess ahead of the config's own two",
      {
        ...viteApp,
        ...lists,
        "postcss.config.js": `import tailwindcss from "@tailwindcss/postcss";\nimport tailess from "tailess/postcss";\nimport { styles } from "./styles.js";\nexport default { plugins: [...styles, tailwindcss(), tailess()] };\n`,
      },
    ],
    [
      "a preset of Vite's",
      {
        "vite.config.js": `import tailess from "tailess/vite";\nimport preset from "@acme/preset";\nexport default { plugins: [preset(), tailess()] };\n`,
        ...npm("@acme/preset", ["@tailwindcss/vite"], { "index.js": bare }),
      },
    ],
  ];

  it.each(cases)("passes, and says nothing of Tailwind, with %s", async (_, files) => {
    await project(files);
    const doctor = await answer("doctor");
    expect(doctor).toMatchObject({ code: 0, wired: true });
    expect(doctor).not.toHaveProperty("tailwind");
    expect(await answer(strict)).toMatchObject({ code: 0 });
  });
});

describe("Tailwind from elsewhere, ahead of the tailess of the config", () => {
  const cases: Array<[what: string, files: Files]> = [
    [
      "a PostCSS config of a package's, in a Vite app",
      { ...viteApp, ...companys, ...takes(`...shared.plugins, "tailess/postcss": {}`) },
    ],
    [
      "a PostCSS config of a package's, in a Next.js app",
      { ...next, ...unnamed, ...takes(`...shared.plugins, "tailess/postcss": {}`) },
    ],
    [
      "all that such a config has, with its plugins once more",
      {
        ...viteApp,
        ...companys,
        ...takes(`...shared.plugins, "tailess/postcss": {}`, "...shared, "),
      },
    ],
    [
      "a list of the project's",
      {
        ...viteApp,
        ...lists,
        "postcss.config.js": `import tailess from "tailess/postcss";\nimport { tailwind } from "./tailwind.js";\nexport default { plugins: [...tailwind, tailess()] };\n`,
      },
    ],
    [
      "a list that comes before another with tailess",
      { ...viteApp, ...both("...tailwind, ...styles") },
    ],
    [
      "a list that only what is empty is taken out of",
      { ...viteApp, ...both("...tailwind.filter(Boolean), ...styles") },
    ],
  ];

  it.each(cases)("fails with %s", async (_, files) => {
    await project(files);
    expect(await answer("doctor")).toMatchObject({
      code: 1,
      wired: false,
      order: "tailwind-first",
    });
    expect(await answer(strict)).toMatchObject({ code: 1, error: "plugin-unwired" });
  });
});

describe("a plugin list from elsewhere that nothing here can settle", () => {
  const cases: Array<[what: string, files: Files, unread: string]> = [
    [
      "a package that has yet to be built",
      {
        ...vite("@acme/preset"),
        ...npm("@acme/preset", ["tailess"], {}, { main: "./dist/index.js" }),
      },
      "@acme/preset",
    ],
    [
      "a path of the project's own package that has yet to be built",
      {
        ...vite("web/config"),
        "package.json": `{ "name": "web", "type": "module", "exports": { "./config": "./dist/config.js" }, "devDependencies": { "tailess": "*" } }\n`,
      },
      "web/config",
    ],
    [
      "a set of configs of which the config takes one",
      {
        ...vite("@acme/preset", "...preset.app.plugins"),
        ...npm("@acme/preset", ["tailess"], {
          "index.js": `${imports}const node = { plugins: [tailwindcss()] };\nexport default { node, app: { plugins: [tailwindcss(), tailess()] } };\n`,
        }),
      },
      "@acme/preset",
    ],
    [
      "a file that the project's own package.json names and that is not there",
      {
        ...vite("#config/vite"),
        "package.json": `{ "type": "module", "imports": { "#config/*": "./config/*.js" } }\n`,
      },
      "#config/vite",
    ],
    [
      "a name that the project's own package.json gives itself",
      {
        ...vite("#config/vite"),
        "package.json": `{ "type": "module", "imports": { "#config/vite": "#config/vite" } }\n`,
      },
      "#config/vite",
    ],
    ["a layer that Nuxt downloads", nuxt(`extends: ["github:acme/base"],`), "github:acme/base"],
    [
      "a module of Nuxt's that is not there",
      nuxt(`modules: ["./tools/tailwind"],`),
      "./tools/tailwind",
    ],
  ];

  it.each(cases)("says so for %s", async (_, files, unread) => {
    await project(files);
    expect(await answer("doctor")).toMatchObject({ code: 0, wired: null, unread });
    expect(await answer("init --write")).toMatchObject({ code: 2, unread });
    expect(await answer(strict)).toMatchObject({ code: 0 });
  });

  it("says so for a PostCSS config of one, and has init add the plugin that Vite needs", async () => {
    await project({
      "package.json": `{ "type": "module", "scripts": { "build": "vite build" } }\n`,
      "vite.config.js": "export default { plugins: [] };\n",
      "postcss.config.mjs": `export { default } from "@acme/postcss";\n`,
      ...npm("@acme/postcss", ["tailess"], {}, { main: "./dist/index.js" }),
    });
    expect(await answer("doctor")).toMatchObject({ code: 0, wired: null, unread: "@acme/postcss" });
    expect(await answer(strict)).toMatchObject({ code: 0 });
    expect(await answer("init --write")).toMatchObject({ code: 0, written: true });
  });
});
