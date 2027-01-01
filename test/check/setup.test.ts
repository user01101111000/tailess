import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkEdit,
  diffOf,
  type Edit,
  findHost,
  planEdit,
  pluginFor,
  readWiring,
  runDoctor,
  runInit,
  wired,
  wiring,
} from "../../src/check/setup.js";
import { withPnp } from "../helpers/pnp.js";
import { loadVite } from "../helpers/vite.js";

/**
 * Setup is the one failure nothing else catches. Wiring the plugin is four hand-edited
 * variants across two config shapes, ordering matters in one of them, and getting it
 * wrong produces no build error at all — the classes reach the element and no rule is
 * generated, which is discovered in a browser rather than in CI.
 */

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-setup-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** A `package.json` whose scripts run Vite: what says a `vite.config` builds the app. */
const viteScripts = `{ "scripts": { "dev": "vite", "build": "vite build" } }\n`;

/** Run a command quietly, returning its exit code and what it printed. */
async function capture(fn: () => Promise<number>) {
  const out: string[] = [];
  vi.spyOn(console, "log").mockImplementation((m) => void out.push(String(m)));
  vi.spyOn(console, "error").mockImplementation((m) => void out.push(String(m)));
  return { code: await fn(), output: out.join("\n") };
}

describe("reading whether the plugin is wired up", () => {
  it("wants the plugin called, not merely named", () => {
    // A leftover import after a deleted `tailess()` is the case this exists to catch.
    expect(wired(`import tailess from "tailess/vite";\nplugins: [tailess()]`)).toBe(true);
    expect(wired(`import tailess from "tailess/vite";\nplugins: [tailwindcss()]`)).toBe(false);
  });

  it("follows the name the plugin was imported as", () => {
    expect(wired(`import tw from "tailess/vite";\nplugins: [tw()]`)).toBe(true);
    expect(wired(`const t = require("tailess/vite");\nplugins: [t()]`)).toBe(true);
  });

  it("takes the postcss string form as wiring, since there is nothing to call", () => {
    expect(wired(`plugins: { "tailess/postcss": {} }`)).toBe(true);
  });

  it("does not read a comment as wiring", () => {
    // The comment left behind by deleting the call is the likeliest artefact of exactly
    // the deletion this check exists to catch, so reading it green is the worst answer.
    expect(
      wired(`import { defineConfig } from "vite";
// we removed tailess() from the plugins array
export default defineConfig({ plugins: [] });`),
    ).toBe(false);
    expect(
      wired(`module.exports = {
  // plugins: { "tailess/postcss": {}, "@tailwindcss/postcss": {} }
  plugins: { "@tailwindcss/postcss": {} },
};`),
    ).toBe(false);
    expect(wired(`/* plugins: [tailess()] */\nplugins: []`)).toBe(false);
  });

  it("does not read a code sample in a template as wiring", () => {
    expect(wired("const doc = `plugins: [tailess()]`;\nplugins: []")).toBe(false);
  });

  describe("the Vite plugin, called where Vite runs it", () => {
    const vite = (source: string) =>
      wired(`import tailess from "tailess/vite";\n${source}`, "vite");

    it("counts the config's own list, however the config is built", () => {
      expect(vite(`export default defineConfig({ plugins: [tailess()] });`)).toBe(true);
      expect(vite(`export default defineConfig(() => ({ plugins: [tailess()] }));`)).toBe(true);
      expect(
        vite(`export default defineConfig(() => {\n  return { plugins: [tailess()] };\n});`),
      ).toBe(true);
      expect(vite(`export default mergeConfig(base, { plugins: [tailess()] });`)).toBe(true);
      expect(vite(`const plugins = [tailwindcss(), tailess()];\nexport default { plugins };`)).toBe(
        true,
      );
      expect(vite(`export default c ? { plugins: [x()] } : { plugins: [tailess()] };`)).toBe(true);
      expect(wired(`module.exports = { plugins: [require("tailess/vite")()] };`, "vite")).toBe(
        true,
      );
    });

    it("does not count one in an option nested inside it", () => {
      // Vite ignores a plugin's dev-server hooks in rollupOptions.plugins: the build has the
      // CSS and the dev server has none, with nothing printed.
      expect(vite(`export default { build: { rollupOptions: { plugins: [tailess()] } } };`)).toBe(
        false,
      );
      expect(vite(`export default { worker: { plugins: () => [tailess()] } };`)).toBe(false);
    });

    it("counts one spread into an object, which is how Vite's docs limit one to a build", () => {
      // The spread's dots read as a member access, so every one of these was "not called":
      // `doctor` and `check --strict` failed builds that had a rule for every class.
      for (const plugin of [
        `{ ...tailess(), apply: "build" }`,
        `{ apply: "build", ...tailess({ content: ["src"] }) }`,
        `{\n    ...tailess(),\n    enforce: "pre",\n  }`,
        `{ ...require("tailess/vite")(), name: "own" }`,
        `{ ... tailess() }`,
      ]) {
        expect(vite(`export default { plugins: [${plugin}, tailwindcss()] };`), plugin).toBe(true);
      }
      expect(vite(`const own = { ...tailess() };\nexport default { plugins: [own] };`)).toBe(true);
    });

    it("does not count one that Vite applies to the dev server alone", () => {
      // Built for real, neither order has a rule for any class tailess builds.
      for (const plugin of [
        `{ ...tailess(), apply: "serve" }`,
        `{ apply: 'serve', ...tailess({ content: ["src"] }) }`,
        `{ ...require("tailess/vite")(), apply: "serve" }`,
      ]) {
        expect(vite(`export default { plugins: [${plugin}, tailwindcss()] };`), plugin).toBe(false);
      }
      // Another plugin's `apply` is that plugin's, beside this one or in its options.
      for (const plugins of [
        `{ ...tailess(), enforce: "pre" }, { name: "x", apply: "serve" }`,
        `{ ...inspect(), apply: "serve" }, tailess()`,
        `tailess(), { ...inspect(), apply: "serve" }`,
        `{ ...tailess(), apply: "serve" }, { ...tailess(), apply: "build" }`,
      ]) {
        expect(vite(`export default { plugins: [${plugins}] };`), plugins).toBe(true);
      }
    });

    it("does not count a member that only shares its name", () => {
      expect(vite(`export default { plugins: [presets.tailess(), presets?.tailess()] };`)).toBe(
        false,
      );
    });

    it("does not count tailess/postcss beside @tailwindcss/vite", () => {
      // The README's own warning: that PostCSS plugin cannot work on Vite's Tailwind.
      const source = `import tailwindcss from "@tailwindcss/vite";\nexport default {\n  plugins: [tailwindcss()],\n  css: { postcss: { plugins: [require("tailess/postcss")()] } },\n};`;
      expect(pluginFor("vite.config.ts")).toBe("vite");
      expect(wired(source, pluginFor("vite.config.ts"))).toBe(false);
    });

    it("asks a Vite config that runs Tailwind through PostCSS for the Vite plugin too", () => {
      // There tailess/postcss builds every class but misses a file created while the dev
      // server runs. `readWiring` reports that as a state of its own; see the suite on it.
      const source = `export default {\n  css: { postcss: { plugins: [require("tailess/postcss")(), require("@tailwindcss/postcss")()] } },\n};`;
      expect(pluginFor("vite.config.ts")).toBe("vite");
      expect(wired(source, pluginFor("vite.config.ts"))).toBe(false);
    });
  });

  describe("the PostCSS plugin, listed ahead of Tailwind's", () => {
    const postcss = (source: string) => wiring(source, "postcss");

    it("counts every form a loader reads", () => {
      expect(
        postcss(
          `module.exports = { plugins: { "tailess/postcss": {}, "@tailwindcss/postcss": {} } };`,
        ),
      ).toBe("wired");
      expect(postcss(`export default { plugins: { "tailess/postcss": { cacheDir: "x" } } };`)).toBe(
        "wired",
      );
      expect(
        postcss(`module.exports = { plugins: ["tailess/postcss", "@tailwindcss/postcss"] };`),
      ).toBe("wired");
      expect(
        postcss(`module.exports = { plugins: [["tailess/postcss", {}], "@tailwindcss/postcss"] };`),
      ).toBe("wired");
      expect(
        postcss(
          `module.exports = { plugins: [require("tailess/postcss")(), require("@tailwindcss/postcss")()] };`,
        ),
      ).toBe("wired");
      expect(
        postcss(
          `import tailess from "tailess/postcss";\nimport tailwindcss from "@tailwindcss/postcss";\nexport default { plugins: [tailess(), tailwindcss()] };`,
        ),
      ).toBe("wired");
      expect(
        postcss(
          `const tailess = require("tailess/postcss");\nmodule.exports = { plugins: [tailess, require("@tailwindcss/postcss")] };`,
        ),
      ).toBe("wired");
    });

    it("does not count an import or require whose name is never used", () => {
      // The README's array form with its call deleted: the build loads only Tailwind and
      // prints nothing, and naming the package passed doctor and check --strict.
      expect(
        postcss(
          `import tailess from "tailess/postcss";\nimport tailwindcss from "@tailwindcss/postcss";\nexport default { plugins: [tailwindcss()] };`,
        ),
      ).toBe("unwired");
      expect(
        postcss(
          `const tailess = require("tailess/postcss");\nmodule.exports = { plugins: [require("@tailwindcss/postcss")()] };`,
        ),
      ).toBe("unwired");
      expect(
        postcss(
          `import type { TailessPostcssOptions } from "tailess/postcss";\nexport default { plugins: [] };`,
        ),
      ).toBe("unwired");
    });

    it("does not count the plugin for Vite", () => {
      expect(
        postcss(`import tailess from "tailess/vite";\nexport default { plugins: [tailess()] };`),
      ).toBe("unwired");
    });

    it("does not count one that a message names", () => {
      expect(
        postcss('console.warn(`Put "tailess/postcss" first.`);\nexport default { plugins: [] };'),
      ).toBe("unwired");
    });

    it("does not count a plugin switched off with false", () => {
      expect(
        postcss(
          `export default { plugins: { "tailess/postcss": false, "@tailwindcss/postcss": {} } };`,
        ),
      ).toBe("unwired");
    });

    it("tells a plugin listed after Tailwind's from one listed before it", () => {
      expect(
        postcss(
          `export default { plugins: { "@tailwindcss/postcss": {}, "tailess/postcss": {} } };`,
        ),
      ).toBe("misordered");
      expect(
        postcss(
          `module.exports = { plugins: [require("@tailwindcss/postcss")(), require("tailess/postcss")()] };`,
        ),
      ).toBe("misordered");
      expect(
        postcss(
          `import tailess from "tailess/postcss";\nimport tailwindcss from "@tailwindcss/postcss";\nexport default { plugins: [tailwindcss(), tailess()] };`,
        ),
      ).toBe("misordered");
    });

    it.each([
      `import tailwindcss from "@tailwindcss/postcss";\nimport tailess from "tailess/postcss";`,
      `const tailwindcss = require("@tailwindcss/postcss");\nconst tailess = require("tailess/postcss");`,
      `const { default: tailwindcss } = await import("@tailwindcss/postcss");\nconst { default: tailess } = await import("tailess/postcss");`,
    ])("takes the order from the list, and not from where each is loaded:\n%s", (loaded) => {
      expect(postcss(`${loaded}\nexport default { plugins: [tailess(), tailwindcss()] };`)).toBe(
        "wired",
      );
      expect(postcss(`${loaded}\nexport default { plugins: [tailwindcss(), tailess()] };`)).toBe(
        "misordered",
      );
    });
  });
});

describe("finding which integration a project needs", () => {
  it("prefers Vite when both configs exist", async () => {
    // A Vite project with a postcss.config still compiles its CSS through Vite.
    await writeFile(join(dir, "vite.config.ts"), "export default {};");
    await writeFile(join(dir, "postcss.config.mjs"), "export default {};");
    expect((await findHost(dir)).kind).toBe("vite");
  });

  it("finds a postcss config in any of its spellings", async () => {
    await writeFile(join(dir, "postcss.config.mjs"), "export default {};");
    expect((await findHost(dir)).kind).toBe("postcss");
  });

  it("says so when there is neither", async () => {
    expect((await findHost(dir)).kind).toBe("unknown");
  });

  it("reads the Vite config Vite loads, not the first one the directory lists", async () => {
    // Vite tries js, mjs, ts, cjs, mts, cts; a stale `vite.config.cjs` beside the `.ts`
    // was read instead and a wired project failed.
    await writeFile(
      join(dir, "vite.config.ts"),
      `import tailwindcss from "@tailwindcss/vite";\nimport tailess from "tailess/vite";\nexport default { plugins: [tailwindcss(), tailess()] };\n`,
    );
    await writeFile(join(dir, "vite.config.cjs"), `module.exports = { plugins: [] };\n`);
    const host = await findHost(dir);
    expect(host.kind === "vite" && basename(host.file)).toBe("vite.config.ts");
  });

  it("answers for the Vite config when a Vite project gets Tailwind from PostCSS", async () => {
    // Only the Vite plugin follows a file created while the dev server runs. The PostCSS
    // config rides along, so a `tailess/postcss` wired there is not read as missing.
    await writeFile(join(dir, "package.json"), viteScripts);
    await writeFile(join(dir, "vite.config.ts"), `export default { plugins: [react()] };\n`);
    await writeFile(
      join(dir, "postcss.config.mjs"),
      `export default { plugins: { "tailess/postcss": {}, "@tailwindcss/postcss": {} } };\n`,
    );
    const host = await findHost(dir);
    expect(host.kind).toBe("vite");
    expect(host.kind === "vite" && basename(host.postcss?.file ?? "")).toBe("postcss.config.mjs");
    const { code } = await capture(() => runDoctor(dir));
    expect(code).toBe(0);
  });

  it("leaves the PostCSS config off a Vite project that compiles Tailwind with its plugin", async () => {
    await writeFile(
      join(dir, "vite.config.ts"),
      `import tailwindcss from "@tailwindcss/vite";\nexport default { plugins: [tailwindcss()] };\n`,
    );
    await writeFile(
      join(dir, "postcss.config.mjs"),
      `export default { plugins: { "@tailwindcss/postcss": {} } };\n`,
    );
    const host = await findHost(dir);
    expect(host.kind === "vite" && host.postcss).toBeUndefined();
  });

  describe("PostCSS configs that are data, in every place postcss-load-config looks", () => {
    const wiredObject = { plugins: { "tailess/postcss": {}, "@tailwindcss/postcss": {} } };
    const unwiredObject = { plugins: { "@tailwindcss/postcss": {} } };

    it.each([
      ["package.json", JSON.stringify({ name: "app", postcss: wiredObject })],
      [".postcssrc", JSON.stringify(wiredObject)],
      [".postcssrc.json", JSON.stringify(wiredObject)],
      [
        ".postcssrc.yml",
        `# PostCSS\nplugins:\n  tailess/postcss: {}\n  "@tailwindcss/postcss": {}\n`,
      ],
      [".postcssrc.yaml", `plugins:\n  - tailess/postcss\n  - "@tailwindcss/postcss"\n`],
      [
        ".postcssrc.js",
        `module.exports = { plugins: { "tailess/postcss": {}, "@tailwindcss/postcss": {} } };\n`,
      ],
    ])("passes one wired in %s", async (file, text) => {
      // Each of these exited 2 — "no postcss.config here" — on a working project.
      await writeFile(join(dir, file), text);
      const { code } = await capture(() => runDoctor(dir));
      expect(code).toBe(0);
    });

    it.each([
      ["package.json", JSON.stringify({ name: "app", postcss: unwiredObject }), '"postcss": {'],
      [".postcssrc.json", JSON.stringify(unwiredObject), '"plugins": {'],
      [
        ".postcssrc.yml",
        `plugins:\n  tailess/postcss: false\n  "@tailwindcss/postcss": {}\n`,
        "plugins:\n",
      ],
    ])("fails one unwired in %s, with the line in its own syntax", async (file, text, snippet) => {
      await writeFile(join(dir, file), text);
      const { code, output } = await capture(() => runDoctor(dir));
      expect(code).toBe(1);
      expect(output).toContain(snippet);
    });

    it("reads them, and does not edit them", async () => {
      const text = JSON.stringify({ name: "app", postcss: unwiredObject });
      await writeFile(join(dir, "package.json"), text);
      const { code, output } = await capture(() => runInit(dir, true));
      expect(code).toBe(2);
      expect(output).toContain("data rather than code");
      expect(await readFile(join(dir, "package.json"), "utf8")).toBe(text);
    });

    it("ignores a package.json with no postcss key", async () => {
      await writeFile(join(dir, "package.json"), JSON.stringify({ name: "app" }));
      expect((await findHost(dir)).kind).toBe("unknown");
    });
  });

  describe("frameworks that run Vite from their own config", () => {
    it.each([
      ["astro.config.mjs", "Astro"],
      ["nuxt.config.ts", "Nuxt"],
    ])("reads vite.plugins in %s", async (file, framework) => {
      // The README lists Astro under Vite; doctor exited 2 and blamed a monorepo.
      await writeFile(
        join(dir, file),
        `import tailwindcss from "@tailwindcss/vite";\nimport tailess from "tailess/vite";\nexport default defineConfig({ vite: { plugins: [tailwindcss(), tailess()] } });\n`,
      );
      const host = await findHost(dir);
      expect(host.kind === "vite" && host.framework).toBe(framework);
      expect((await capture(() => runDoctor(dir))).code).toBe(0);
    });

    it("fails one that is not wired, says where it goes, and leaves the file alone", async () => {
      const text = `import tailwindcss from "@tailwindcss/vite";\nexport default defineConfig({ vite: { plugins: [tailwindcss()] } });\n`;
      await writeFile(join(dir, "astro.config.mjs"), text);
      const doctor = await capture(() => runDoctor(dir));
      expect(doctor.code).toBe(1);
      expect(doctor.output).toContain("vite: { plugins: [tailwindcss(), tailess()] }");
      const init = await capture(() => runInit(dir, true));
      expect(init.code).toBe(2);
      expect(init.output).toContain("Astro's own config");
      expect(await readFile(join(dir, "astro.config.mjs"), "utf8")).toBe(text);
    });

    it("takes app.config for SolidStart's only when it is", async () => {
      await writeFile(
        join(dir, "app.config.ts"),
        `export default defineAppConfig({ title: "x" });\n`,
      );
      expect((await findHost(dir)).kind).toBe("unknown");
      await writeFile(
        join(dir, "app.config.ts"),
        `import { defineConfig } from "@solidjs/start/config";\nexport default defineConfig({ vite: { plugins: [] } });\n`,
      );
      const host = await findHost(dir);
      expect(host.kind === "vite" && host.framework).toBe("SolidStart");
    });
  });
});

describe("a plugin list built in another file", () => {
  const preset = `import tailwindcss from "@tailwindcss/vite";\nimport tailess from "tailess/vite";\n\nexport const sharedPlugins = () => [tailwindcss(), tailess()];\n`;

  it.each([
    ["called", "plugins: sharedPlugins()"],
    ["spread", "plugins: [...sharedPlugins()]"],
  ])("is followed when %s from a local preset", async (_, plugins) => {
    // The shape every monorepo has. doctor failed it, and init registered the plugin a
    // second time.
    await writeFile(join(dir, "vite.shared.ts"), preset);
    const config = `import { defineConfig } from "vite";\nimport { sharedPlugins } from "./vite.shared";\n\nexport default defineConfig({ ${plugins} });\n`;
    await writeFile(join(dir, "vite.config.ts"), config);
    const doctor = await capture(() => runDoctor(dir));
    expect(doctor.code).toBe(0);
    expect(doctor.output).toContain("through vite.shared.ts");
    const init = await capture(() => runInit(dir, true));
    expect(init.code).toBe(0);
    expect(await readFile(join(dir, "vite.config.ts"), "utf8")).toBe(config);
  });

  it("names a preset in a folder with forward slashes, on every OS", async () => {
    // The JSON contract shows `src/app.css`; a Windows runner wrote `config\\vite.ts`,
    // so a script matching on the path passed on one OS and failed on the other.
    await mkdir(join(dir, "config"));
    await writeFile(join(dir, "config", "vite.ts"), preset);
    await writeFile(
      join(dir, "vite.config.ts"),
      `import { sharedPlugins } from "./config/vite";\nexport default { plugins: sharedPlugins() };\n`,
    );
    const doctor = await capture(() => runDoctor(dir, true));
    expect(doctor.code).toBe(0);
    expect(JSON.parse(doctor.output)).toMatchObject({ via: "config/vite.ts" });
  });

  it("still fails when the preset does not wire it either", async () => {
    await writeFile(
      join(dir, "vite.shared.ts"),
      `import tailwindcss from "@tailwindcss/vite";\nexport const sharedPlugins = () => [tailwindcss()];\n`,
    );
    await writeFile(
      join(dir, "vite.config.ts"),
      `import { sharedPlugins } from "./vite.shared.js";\nexport default { plugins: sharedPlugins() };\n`,
    );
    expect((await capture(() => runDoctor(dir))).code).toBe(1);
  });

  it("says it cannot tell when the preset cannot be read, rather than failing the build", async () => {
    await writeFile(
      join(dir, "vite.config.ts"),
      `import { sharedPlugins } from "./presets/vite";\nexport default { plugins: sharedPlugins() };\n`,
    );
    const doctor = await capture(() => runDoctor(dir));
    expect(doctor.code).toBe(0);
    expect(doctor.output).toContain("loads ./presets/vite, which doctor could not follow");
    expect((await capture(() => runInit(dir, true))).code).toBe(2);
  });

  it("does not take package.json, or any other non-code import, for a preset", async () => {
    // `with { type: "json" }` is how an ESM config reads its version; it has no plugins.
    await writeFile(
      join(dir, "vite.config.ts"),
      `import pkg from "./package.json" with { type: "json" };\nexport default { plugins: [] };\n`,
    );
    expect((await capture(() => runDoctor(dir))).code).toBe(1);
  });
});

describe("a config that answers for itself", () => {
  // One of its other imports can be a file that a build writes first, and tells nothing then.
  it.each([
    [
      "vite.config.ts",
      `import tailess from "tailess/vite";\nimport { routes } from "./routes.gen";\nexport default { plugins: [tailess(), routes()] };\n`,
      { state: "wired" },
    ],
    [
      "postcss.config.mjs",
      `import tokens from "./tokens.gen.mjs";\nexport default { plugins: ["@tailwindcss/postcss", "tailess/postcss", tokens] };\n`,
      { state: "misordered" },
    ],
  ] as const)("needs nothing of what else a %s imports", async (name, source, state) => {
    const kind = pluginFor(name) as "vite" | "postcss";
    const { sources, ...reading } = await readWiring({ kind, file: join(dir, name), source });
    expect(reading).toEqual(state);
  });

  it("is all that is read, when it has Tailwind's plugin too", async () => {
    // Most have both, and one of their other imports can be megabytes of code.
    await writeFile(join(dir, "routes.ts"), "export const routes = () => [];\n");
    const { sources } = await readWiring({
      kind: "vite",
      file: join(dir, "vite.config.ts"),
      source: `import tailwindcss from "@tailwindcss/vite";\nimport tailess from "tailess/vite";\nimport { routes } from "./routes";\nexport default { plugins: [routes(), tailwindcss(), tailess()] };\n`,
    });
    expect(sources).toHaveLength(1);
  });
});

describe("a Vite project that gets Tailwind from PostCSS", () => {
  // Vite rebuilds a stylesheet only for files it already depends on, so tailess/postcss
  // there builds every class but misses a file created while the dev server runs. The
  // Vite plugin, which has the dev server's watcher, is the one to ask for.
  const viteConfig = `import { defineConfig } from "vite";\nimport react from "@vitejs/plugin-react";\n\nexport default defineConfig({\n  plugins: [react()],\n});\n`;
  const wiredPostcss = `export default {\n  plugins: { "tailess/postcss": {}, "@tailwindcss/postcss": {} },\n};\n`;
  const tailwindOnly = `export default {\n  plugins: { "@tailwindcss/postcss": {} },\n};\n`;
  const misordered = `export default {\n  plugins: { "@tailwindcss/postcss": {}, "tailess/postcss": {} },\n};\n`;

  const project = async (postcss: string, vite = viteConfig) => {
    await writeFile(join(dir, "package.json"), viteScripts);
    await writeFile(join(dir, "vite.config.ts"), vite);
    await writeFile(join(dir, "postcss.config.mjs"), postcss);
  };

  it("passes it where an import of Tailwind's Vite plugin was left behind", async () => {
    // Built for real, the page has its classes: nothing runs a plugin that no list has.
    await project(wiredPostcss, `import tailwindcss from "@tailwindcss/vite";\n${viteConfig}`);
    expect((await capture(() => runDoctor(dir))).code).toBe(0);
    await project(misordered, `import tailwindcss from "@tailwindcss/vite";\n${viteConfig}`);
    expect((await capture(() => runDoctor(dir))).code).toBe(1);
  });

  it("passes tailess/postcss there, and says what it misses in dev", async () => {
    // Every build has its classes, and the README advised this setup, so failing it would
    // fail a working build.
    await project(wiredPostcss);
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(0);
    expect(output).toContain('postcss.config.mjs runs "tailess/postcss"');
    expect(output).toContain("a file created after it was built");
    expect(output).toContain("npx tailess init");
    // Tailwind stays in PostCSS: a `tailwindcss()` beside it would compile it twice.
    expect(output).toContain("plugins: [tailess()]");
    expect(output).not.toContain("tailwindcss()");
    expect(output).not.toContain("note:");
  });

  it("says so in --json, beside wired: true", async () => {
    await project(wiredPostcss);
    const { code, output } = await capture(() => runDoctor(dir, true));
    expect(code).toBe(0);
    expect(JSON.parse(output)).toMatchObject({
      host: "vite",
      file: "vite.config.ts",
      wired: true,
      via: "postcss.config.mjs",
      through: "postcss.config.mjs",
      newFiles: false,
      fixable: true,
    });
  });

  it("has init add the Vite plugin and leave the PostCSS config as it is", async () => {
    await project(wiredPostcss);
    const init = await capture(() => runInit(dir, true));
    expect(init.code).toBe(0);
    expect(init.output).toContain("misses a file created while Vite's dev server runs");
    const after = await readFile(join(dir, "vite.config.ts"), "utf8");
    expect(after).toContain(`import tailess from "tailess/vite";`);
    expect(after).toContain("plugins: [tailess(), react()]");
    expect(await readFile(join(dir, "postcss.config.mjs"), "utf8")).toBe(wiredPostcss);

    const doctor = await capture(() => runDoctor(dir));
    expect(doctor.code).toBe(0);
    expect(doctor.output).toContain("vite.config.ts calls the plugin. Nothing to do.");
    expect(doctor.output).not.toContain("tailess/postcss");
  });

  it("asks for the Vite plugin when neither is there", async () => {
    await project(tailwindOnly);
    const doctor = await capture(() => runDoctor(dir));
    expect(doctor.code).toBe(1);
    expect(doctor.output).toContain("vite.config.ts does not call the plugin");
    expect(doctor.output).toContain(`import tailess from "tailess/vite";\n  plugins: [tailess()]`);
    expect(doctor.output).not.toContain("note:");

    const init = await capture(() => runInit(dir, true));
    expect(init.code).toBe(0);
    expect(init.output).not.toContain("could not follow");
    expect(await readFile(join(dir, "vite.config.ts"), "utf8")).toContain("[tailess(), react()]");
    expect(await readFile(join(dir, "postcss.config.mjs"), "utf8")).toBe(tailwindOnly);
  });

  it("fails tailess/postcss listed after Tailwind, and has the Vite plugin fix it", async () => {
    // The Vite plugin runs before PostCSS, so the order there stops mattering: init can
    // write that, where for a PostCSS project it refuses and asks for a hand reorder.
    await project(misordered);
    const json = await capture(() => runDoctor(dir, true));
    expect(json.code).toBe(1);
    expect(JSON.parse(json.output)).toMatchObject({
      host: "vite",
      wired: false,
      through: "postcss.config.mjs",
      order: "tailwind-first",
      fixable: true,
    });
    const prose = await capture(() => runDoctor(dir));
    expect(prose.output).toContain('postcss.config.mjs lists "tailess/postcss" after');
    expect(prose.output).toContain("order stops mattering");
    expect(prose.output).toContain("plugins: [tailess()]");

    const init = await capture(() => runInit(dir, true));
    expect(init.code).toBe(0);
    expect(await readFile(join(dir, "vite.config.ts"), "utf8")).toContain("tailess()");
    expect(await readFile(join(dir, "postcss.config.mjs"), "utf8")).toBe(misordered);
  });

  it("reads the plugins a Vite config lists in its own css.postcss", async () => {
    const config = `import tailwindcss from "@tailwindcss/postcss";\nimport tailessPostcss from "tailess/postcss";\n\nexport default {\n  plugins: [],\n  css: { postcss: { plugins: [tailessPostcss(), tailwindcss()] } },\n};\n`;
    await writeFile(join(dir, "vite.config.ts"), config);
    const doctor = await capture(() => runDoctor(dir, true));
    expect(doctor.code).toBe(0);
    expect(JSON.parse(doctor.output)).toMatchObject({
      wired: true,
      newFiles: false,
      through: "vite.config.ts",
    });

    expect((await capture(() => runInit(dir, true))).code).toBe(0);
    const after = await readFile(join(dir, "vite.config.ts"), "utf8");
    // Into Vite's own list, not the PostCSS one beside it.
    expect(after).toContain("  plugins: [tailess()],\n");
    expect(after).toContain("plugins: [tailessPostcss(), tailwindcss()]");
  });

  it("says it cannot tell what a PostCSS preset adds, and still has init wire Vite", async () => {
    await project(
      `import preset from "./postcss.preset.js";\nexport default { plugins: { ...preset, "@tailwindcss/postcss": {} } };\n`,
    );
    const doctor = await capture(() => runDoctor(dir));
    expect(doctor.code).toBe(0);
    expect(doctor.output).toContain(
      "postcss.config.mjs, where Tailwind comes from, loads ./postcss.preset.js",
    );
    const init = await capture(() => runInit(dir, true));
    expect(init.code).toBe(0);
    expect(await readFile(join(dir, "vite.config.ts"), "utf8")).toContain("tailess()");
  });

  it("says nothing about PostCSS once the Vite plugin is there", async () => {
    // A `postcss.config` shared with Next.js keeps tailess/postcss, which goes quiet.
    await project(
      wiredPostcss,
      `import tailess from "tailess/vite";\nexport default { plugins: [tailess()] };\n`,
    );
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(0);
    expect(output).toBe("[tailess] vite.config.ts calls the plugin. Nothing to do.");
  });

  it("passes tailess/postcss when the Vite config imports a module doctor cannot read", async () => {
    // Every build has its classes whatever that module holds. Whether it adds the Vite
    // plugin, which follows new files, is all it leaves open — and a second `tailess()` is
    // not an edit to make on a guess.
    await project(
      wiredPostcss,
      `import { defineConfig } from "vite";\nimport { alias } from "./shared-config";\n\nexport default defineConfig({\n  plugins: [react()],\n  resolve: { alias },\n});\n`,
    );
    const json = await capture(() => runDoctor(dir, true));
    expect(json.code).toBe(0);
    expect(JSON.parse(json.output)).toMatchObject({
      host: "vite",
      wired: true,
      newFiles: null,
      unread: "./shared-config",
      fixable: false,
    });
    const prose = await capture(() => runDoctor(dir));
    expect(prose.output).toContain("loads ./shared-config, which doctor could not follow");
    expect(prose.output).not.toContain("no variant class on the page has CSS");
    expect(prose.output).not.toContain("npx tailess init");

    const before = await readFile(join(dir, "vite.config.ts"), "utf8");
    const init = await capture(() => runInit(dir, true));
    expect(init.code).toBe(0);
    expect(init.output).toContain("Nothing was written");
    expect(await readFile(join(dir, "vite.config.ts"), "utf8")).toBe(before);
  });

  it("cannot tell, past a module it cannot read, whether a misordered PostCSS list matters", async () => {
    // If that module adds the Vite plugin, the order there is moot and the build is whole:
    // failing it on a guess would fail a working build.
    await project(
      misordered,
      `import { defineConfig } from "vite";\nimport { plugins } from "./shared-config";\n\nexport default defineConfig({ plugins });\n`,
    );
    const { code, output } = await capture(() => runDoctor(dir, true));
    expect(code).toBe(0);
    expect(JSON.parse(output)).toMatchObject({ wired: null, unread: "./shared-config" });
  });

  it("has init wire tailess/postcss when it cannot edit the Vite config", async () => {
    // With no plugins list to add `tailess()` to, the PostCSS config still takes the plugin
    // that builds every class: the one-command fix this setup had before.
    const bare = `export default { server: { port: 3000 } };\n`;
    await project(tailwindOnly, bare);
    const json = await capture(() => runDoctor(dir, true));
    expect(json.code).toBe(1);
    expect(JSON.parse(json.output)).toMatchObject({ host: "vite", wired: false, fixable: true });
    expect((await capture(() => runDoctor(dir))).output).toContain(
      'It adds "tailess/postcss" to postcss.config.mjs instead',
    );

    const init = await capture(() => runInit(dir, true));
    expect(init.code).toBe(0);
    expect(init.output).toContain('so this adds "tailess/postcss" to postcss.config.mjs instead');
    expect(await readFile(join(dir, "vite.config.ts"), "utf8")).toBe(bare);
    const written = await readFile(join(dir, "postcss.config.mjs"), "utf8");
    expect(written.indexOf('"tailess/postcss"')).toBeGreaterThan(-1);
    expect(written.indexOf('"tailess/postcss"')).toBeLessThan(
      written.indexOf('"@tailwindcss/postcss"'),
    );

    // Wired that way the project passes, and init has nothing left it can do.
    expect((await capture(() => runDoctor(dir))).code).toBe(0);
    const again = await capture(() => runInit(dir, true));
    expect(again.code).toBe(0);
    expect(again.output).toContain("nothing was written");
  });

  it("leaves a framework's postcss.config alone when it cannot edit the framework config", async () => {
    // Nuxt reads its own `postcss` key and no `postcss.config`, so wiring that file would
    // be an edit that does nothing.
    const config = `export default defineNuxtConfig({\n  css: ["~/assets/app.css"],\n});\n`;
    await writeFile(join(dir, "nuxt.config.ts"), config);
    await writeFile(join(dir, "postcss.config.mjs"), tailwindOnly);
    const doctor = await capture(() => runDoctor(dir, true));
    expect(doctor.code).toBe(1);
    expect(JSON.parse(doctor.output)).toMatchObject({ file: "nuxt.config.ts", fixable: false });
    expect((await capture(() => runInit(dir, true))).code).toBe(2);
    expect(await readFile(join(dir, "postcss.config.mjs"), "utf8")).toBe(tailwindOnly);
  });

  it("reads a framework config's own postcss key the same way, and does not edit it", async () => {
    const config = `export default defineNuxtConfig({\n  postcss: { plugins: { "tailess/postcss": {}, "@tailwindcss/postcss": {} } },\n});\n`;
    await writeFile(join(dir, "nuxt.config.ts"), config);
    const doctor = await capture(() => runDoctor(dir));
    expect(doctor.code).toBe(0);
    expect(doctor.output).toContain('nuxt.config.ts runs "tailess/postcss"');
    expect(doctor.output).toContain("vite: { plugins: [tailess()] }");

    // Every build has its classes, so a config init does not edit is no failure here.
    const init = await capture(() => runInit(dir, true));
    expect(init.code).toBe(0);
    expect(init.output).toContain("Nuxt's own config");
    expect(init.output).toContain("nothing was written");
    // Nothing about what it would add, since it adds nothing.
    expect(init.output).not.toContain("follows those too");
    expect(await readFile(join(dir, "nuxt.config.ts"), "utf8")).toBe(config);
  });
});

describe("a vite.config that only configures Vitest", () => {
  // Next.js reads the postcss.config and never the vite.config, which a Next app keeps for
  // Vitest. Read as a Vite project, init wired the Vitest config, and doctor and
  // `check --strict` then passed a build with no variant CSS.
  const vitest = `import { defineConfig } from "vitest/config";\n\nexport default defineConfig({\n  plugins: [],\n  test: { environment: "jsdom" },\n});\n`;
  const tailwindOnly = `export default {\n  plugins: { "@tailwindcss/postcss": {} },\n};\n`;
  const wiredPostcss = `export default {\n  plugins: { "tailess/postcss": {}, "@tailwindcss/postcss": {} },\n};\n`;

  const project = async (manifest: object, postcss = tailwindOnly) => {
    await writeFile(join(dir, "package.json"), JSON.stringify(manifest));
    await writeFile(join(dir, "vite.config.ts"), vitest);
    await writeFile(join(dir, "postcss.config.mjs"), postcss);
  };

  it("reads a Next.js app's postcss.config, and has init wire that", async () => {
    await project({
      scripts: { dev: "next dev", build: "next build", test: "vitest" },
      dependencies: { next: "16.0.0" },
    });
    const doctor = await capture(() => runDoctor(dir, true));
    expect(doctor.code).toBe(1);
    expect(JSON.parse(doctor.output)).toMatchObject({
      host: "postcss",
      file: "postcss.config.mjs",
      wired: false,
      fixable: true,
    });

    expect((await capture(() => runInit(dir, true))).code).toBe(0);
    expect(await readFile(join(dir, "vite.config.ts"), "utf8")).toBe(vitest);
    expect(await readFile(join(dir, "postcss.config.mjs"), "utf8")).toContain(
      `"tailess/postcss": {}, "@tailwindcss/postcss": {}`,
    );
    const after = await capture(() => runDoctor(dir));
    expect(after.code).toBe(0);
    expect(after.output).toBe("[tailess] postcss.config.mjs calls the plugin. Nothing to do.");
  });

  it("is not fooled by a tailess() an earlier init put in the Vitest config", async () => {
    // What a project wired by the misreading looks like: the Vitest config calls the
    // plugin, Next never loads it, and the build has no variant CSS.
    await project({ scripts: { test: "vitest" }, devDependencies: { next: "16.0.0" } });
    await writeFile(
      join(dir, "vite.config.ts"),
      `import tailess from "tailess/vite";\nexport default { plugins: [tailess()], test: {} };\n`,
    );
    const { code, output } = await capture(() => runDoctor(dir, true));
    expect(code).toBe(1);
    expect(JSON.parse(output)).toMatchObject({ host: "postcss", wired: false });
  });

  it("knows Next.js by its config too, and says nothing about new files", async () => {
    // A monorepo app whose `next` is declared at the root, say.
    await project({ scripts: { test: "vitest" } }, wiredPostcss);
    await writeFile(join(dir, "next.config.ts"), "export default {};\n");
    await writeFile(
      join(dir, "vite.config.ts"),
      `import tailess from "tailess/vite";\nexport default { plugins: [tailess()], test: {} };\n`,
    );
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(0);
    expect(output).toBe("[tailess] postcss.config.mjs calls the plugin. Nothing to do.");
  });

  it("is a PostCSS project when no script runs Vite", async () => {
    // `vitest --config vite.config.ts` names the file, and runs no build.
    await project({ scripts: { build: "webpack", test: "vitest --config vite.config.ts" } });
    expect((await findHost(dir)).kind).toBe("postcss");
  });

  it("is a Vite project when a script runs Vite, however it is spelled", async () => {
    for (const script of [
      "vite",
      "tsc -b && vite build",
      "node_modules/.bin/vite --port 3000",
      "react-router dev",
      "remix vite:build",
    ]) {
      await project({ scripts: { build: script } });
      expect((await findHost(dir)).kind, script).toBe("vite");
    }
  });

  it("is a Vite project when the vite.config calls the plugin, scripts or not", async () => {
    await project({});
    await writeFile(
      join(dir, "vite.config.ts"),
      `import tailess from "tailess/vite";\nexport default { plugins: [tailess()] };\n`,
    );
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(0);
    expect(output).toBe("[tailess] vite.config.ts calls the plugin. Nothing to do.");
  });
});

describe("a config with no Tailwind plugin at all", () => {
  it("is noted, not failed, since a preset package can bring Tailwind in unseen", async () => {
    // Nothing is styled at all in this project, and doctor called it healthy.
    await writeFile(
      join(dir, "vite.config.ts"),
      `import tailess from "tailess/vite";\nexport default { plugins: [tailess()] };\n`,
    );
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(0);
    expect(output).toContain("does not load @tailwindcss/vite either");
  });

  it("is quiet when Tailwind's plugin is there", async () => {
    await writeFile(
      join(dir, "vite.config.ts"),
      `import tailwindcss from "@tailwindcss/vite";\nimport tailess from "tailess/vite";\nexport default { plugins: [tailwindcss(), tailess()] };\n`,
    );
    const { output } = await capture(() => runDoctor(dir));
    expect(output).not.toContain("note:");
  });

  it("is quiet when a file of the project's has it in the PostCSS plugins", async () => {
    await writeFile(
      join(dir, "vite.config.ts"),
      `import tailess from "tailess/vite";\nimport { postcss } from "./postcss";\nexport default { plugins: [tailess()], css: { postcss } };\n`,
    );
    await writeFile(
      join(dir, "postcss.ts"),
      `import tailwindcss from "@tailwindcss/postcss";\nexport const postcss = { plugins: [tailwindcss()] };\n`,
    );
    const { output } = await capture(() => runDoctor(dir));
    expect(output).not.toContain("note:");
  });
});

describe("tailess doctor", () => {
  it("passes a project that calls the plugin", async () => {
    await writeFile(
      join(dir, "vite.config.ts"),
      `import tailess from "tailess/vite";\nexport default { plugins: [tailess()] };`,
    );
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(0);
    expect(output).toContain("Nothing to do");
  });

  it("fails a project that does not, and says nothing else reports it", async () => {
    await writeFile(join(dir, "vite.config.ts"), `export default { plugins: [tailwindcss()] };`);
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(1);
    expect(output).toContain("does not call the plugin");
    expect(output).toContain("the build succeeds");
    expect(output).toContain("tailess()");
  });

  it("names the ordering rule for PostCSS, which is the half people get wrong", async () => {
    await writeFile(join(dir, "postcss.config.mjs"), `export default { plugins: {} };`);
    const { output } = await capture(() => runDoctor(dir));
    expect(output).toContain("tailess must come first");
  });

  it("fails a PostCSS config that lists tailess after Tailwind, and says to move it", async () => {
    // Its own advice is "tailess must come first"; passing a config that breaks it left
    // a build log line as the only sign that no variant class had CSS.
    await writeFile(
      join(dir, "postcss.config.cjs"),
      `module.exports = { plugins: [require("@tailwindcss/postcss")(), require("tailess/postcss")()] };\n`,
    );
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(1);
    expect(output).toContain('after "@tailwindcss/postcss"');
    expect(output).toContain(
      'plugins: [require("tailess/postcss")(), require("@tailwindcss/postcss")()]',
    );
  });

  it("names the command that runs with Yarn's Plug'n'Play, and so does init", async () => {
    await writeFile(join(dir, "vite.config.ts"), `export default { plugins: [tailwindcss()] };`);
    withPnp(dir);
    expect((await capture(() => runDoctor(dir))).output).toContain("Run `yarn tailess init`");
    await rm(join(dir, "vite.config.ts"));
    await writeFile(
      join(dir, "postcss.config.cjs"),
      `module.exports = { plugins: [require("@tailwindcss/postcss")(), require("tailess/postcss")()] };\n`,
    );
    expect((await capture(() => runInit(dir, false))).output).toContain("`yarn tailess doctor`");
  });

  it("fails a PostCSS config that imports tailess and never lists it", async () => {
    await writeFile(
      join(dir, "postcss.config.mjs"),
      `import tailess from "tailess/postcss";\nimport tailwindcss from "@tailwindcss/postcss";\nexport default { plugins: [tailwindcss()] };\n`,
    );
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(1);
    expect(output).toContain('import tailess from "tailess/postcss"');
  });

  it("fails a Vite config whose only tailess() is in build.rollupOptions.plugins", async () => {
    await writeFile(
      join(dir, "vite.config.ts"),
      `import tailess from "tailess/vite";\nimport tailwindcss from "@tailwindcss/vite";\nconst plugins = [tailwindcss()];\nexport default { plugins, build: { rollupOptions: { plugins: [tailess()] } } };\n`,
    );
    const { code } = await capture(() => runDoctor(dir));
    expect(code).toBe(1);
  });

  it("exits 2 where there is no build config at all", async () => {
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(2);
    expect(output).toContain("no build config here that doctor reads");
  });
});

describe("tailess init", () => {
  it("shows the edit and writes nothing without --write", async () => {
    const before = `import tailwindcss from "@tailwindcss/vite";\nexport default { plugins: [tailwindcss()] };\n`;
    await writeFile(join(dir, "vite.config.ts"), before);
    const { code, output } = await capture(() => runInit(dir, false));
    expect(code).toBe(0);
    expect(output).toContain("nothing written");
    expect(output).toContain('import tailess from "tailess/vite"');
    expect(await readFile(join(dir, "vite.config.ts"), "utf8")).toBe(before);
  });

  it("writes the Vite edit, import and all", async () => {
    await writeFile(
      join(dir, "vite.config.ts"),
      `import tailwindcss from "@tailwindcss/vite";\nexport default { plugins: [tailwindcss()] };\n`,
    );
    const { code } = await capture(() => runInit(dir, true));
    expect(code).toBe(0);
    const after = await readFile(join(dir, "vite.config.ts"), "utf8");
    expect(after).toContain('import tailess from "tailess/vite";');
    expect(after).toContain("plugins: [tailess(), tailwindcss()]");
    expect(wired(after)).toBe(true);
  });

  it("writes the PostCSS edit first in the object, since order decides whether it works", async () => {
    await writeFile(
      join(dir, "postcss.config.mjs"),
      `export default { plugins: { "@tailwindcss/postcss": {} } };\n`,
    );
    await capture(() => runInit(dir, true));
    const after = await readFile(join(dir, "postcss.config.mjs"), "utf8");
    expect(after.indexOf("tailess/postcss")).toBeLessThan(after.indexOf("@tailwindcss/postcss"));
    expect(wired(after)).toBe(true);
  });

  it("is idempotent", async () => {
    await writeFile(
      join(dir, "vite.config.ts"),
      `import tailess from "tailess/vite";\nexport default { plugins: [tailess()] };\n`,
    );
    const { code, output } = await capture(() => runInit(dir, true));
    expect(code).toBe(0);
    expect(output).toContain("already calls the plugin");
  });

  it("refuses to guess at a config it does not recognise", async () => {
    // A wrong edit to a build config is worse than no edit.
    await writeFile(join(dir, "vite.config.ts"), `export default someFactory();\n`);
    const { code, output } = await capture(() => runInit(dir, true));
    expect(code).toBe(2);
    expect(output).toContain("nothing was written");
    expect(await readFile(join(dir, "vite.config.ts"), "utf8")).toBe(
      "export default someFactory();\n",
    );
    expect(planEdit(await findHost(dir))).toBeNull();
  });

  /**
   * Every one of these wrote a broken build config and reported success. The command
   * exists to make setup safe, so a plausible diff over a file that no longer loads is
   * the worst thing it can do — worse than refusing, which `doctor` already covers.
   */
  describe("never writes a config that does not load", () => {
    /** Write `source` as the project's Vite config, run `init --write`, read it back. */
    async function initVite(source: string) {
      await writeFile(join(dir, "vite.config.ts"), source);
      const { code } = await capture(() => runInit(dir, true));
      return { code, after: await readFile(join(dir, "vite.config.ts"), "utf8") };
    }

    it("brings the import when the file does not begin with one", async () => {
      // A leading comment is ordinary in a build config, and the insertion regex was not
      // multiline — so it silently no-opped and left a `tailess()` call with no import.
      const { code, after } = await initVite(
        `// Build config for the app.\nimport { defineConfig } from "vite";\n\nexport default defineConfig({\n  plugins: [],\n});\n`,
      );
      expect(code).toBe(0);
      expect(after).toContain('import tailess from "tailess/vite";');
      expect(after.startsWith("// Build config for the app.")).toBe(true);
      expect(wired(after)).toBe(true);
    });

    it("puts the import after a multi-line one rather than inside it", async () => {
      // A formatter produces this shape past its print width; the old capture stopped at
      // the first newline and landed the new import between the brace and the specifiers.
      const { code, after } = await initVite(
        `import {\n  defineConfig,\n  loadEnv,\n} from "vite";\n\nexport default defineConfig({\n  plugins: [],\n});\n`,
      );
      expect(code).toBe(0);
      expect(after).toContain(`} from "vite";\nimport tailess from "tailess/vite";`);
      expect(after).not.toContain(`import {\nimport tailess`);
      expect(wired(after)).toBe(true);
    });

    it("leaves a `/// <reference>` at the top of the file", async () => {
      const { after } = await initVite(
        `/// <reference types="vite/client" />\nexport default { plugins: [] };\n`,
      );
      expect(after.startsWith('/// <reference types="vite/client" />')).toBe(true);
      expect(wired(after)).toBe(true);
    });

    it("writes into the config's own list, never into css.postcss.plugins before it", async () => {
      // `css.postcss.plugins` is a documented Vite option and can precede the top-level
      // array; a first-match replace put the Vite plugin in the PostCSS list and left the
      // one that matters untouched.
      const { code, after } = await initVite(
        `import { defineConfig } from "vite";\n\nexport default defineConfig({\n  css: { postcss: { plugins: [] } },\n  plugins: [],\n});\n`,
      );
      expect(code).toBe(0);
      expect(after).toContain("css: { postcss: { plugins: [] } },\n  plugins: [tailess()],");
    });

    it("refuses when two lists are both the config's own", async () => {
      const source = `import { defineConfig } from "vite";\nexport default defineConfig(({ command }) =>\n  command === "build" ? { plugins: [a()] } : { plugins: [b()] },\n);\n`;
      const { code, after } = await initVite(source);
      expect(code).toBe(2);
      expect(after).toBe(source);
    });

    it.each([
      ["build.rollupOptions.plugins", "build: { rollupOptions: { plugins: [banner()] } }"],
      ["css.postcss.plugins", "css: { postcss: { plugins: [noop] } }"],
    ])("does not take %s for the list a plugins variable holds", async (_, option) => {
      // With `plugins` in a variable the nested literal was the only one left, and writing
      // there lost every variant class in dev with nothing printed (rollupOptions) or
      // failed the build (css.postcss) — with `doctor` calling both wired afterwards.
      const source = `import tailwindcss from "@tailwindcss/vite";\nconst plugins = [tailwindcss()];\nexport default { plugins, ${option} };\n`;
      const { code, after } = await initVite(source);
      expect(code).toBe(2);
      expect(after).toBe(source);
    });

    it("ignores a plugins list that is only mentioned in a comment", async () => {
      const { code, after } = await initVite(
        `import { defineConfig } from "vite";\n// plugins: [react()],\nexport default defineConfig({\n  plugins: [],\n});\n`,
      );
      expect(code).toBe(0);
      expect(after).toContain("// plugins: [react()],");
      expect(wired(after)).toBe(true);
    });

    it("keeps a CRLF config on CRLF", async () => {
      const { after } = await initVite(
        `import { defineConfig } from "vite";\r\n\r\nexport default defineConfig({\r\n  plugins: [],\r\n});\r\n`,
      );
      expect(after).toContain('\r\nimport tailess from "tailess/vite";');
      expect(
        after.split("\n").every((line, i, all) => i === all.length - 1 || line.endsWith("\r")),
      ).toBe(true);
    });

    it("adds no dangling separator to an empty list", async () => {
      const { after } = await initVite(`export default { plugins: [] };\n`);
      expect(after).toContain("plugins: [tailess()]");
    });
  });

  /**
   * Four shapes the release audit found `init --write` turning into a config Vite could not
   * load — after exiting 0, with `doctor` calling the result wired. Each output is parsed
   * with the Vite this repository tests against, because reading the edit's text is what
   * let all four through.
   */
  describe("never writes a config that does not parse", () => {
    /** Write `source` as `file`, run `init --write`, read it back. */
    async function init(file: string, source: string) {
      await writeFile(join(dir, file), source);
      const { code, output } = await capture(() => runInit(dir, true));
      return { code, output, after: await readFile(join(dir, file), "utf8") };
    }

    /** True when Vite parses `text` as `file`: with oxc since 8, with esbuild before. */
    async function parses(file: string, text: string): Promise<boolean> {
      const { parseSync, transformWithEsbuild } = (await loadVite()) as unknown as {
        parseSync?: (file: string, text: string) => { errors: unknown[] };
        transformWithEsbuild: (text: string, file: string) => Promise<unknown>;
      };
      if (parseSync) return parseSync(file, text).errors.length === 0;
      return transformWithEsbuild(text, file).then(
        () => true,
        () => false,
      );
    }

    /** How many times `text` imports or requires the Vite plugin. */
    const imports = (text: string) => text.split('"tailess/vite"').length - 1;

    it("reuses the import a deleted call left behind instead of declaring it again", async () => {
      // The commonest unwired shape there is, and the one `doctor` sends people to `init`
      // for. The second `import tailess` was "Identifier `tailess` has already been declared".
      const { code, after } = await init(
        "vite.config.ts",
        `import tailwindcss from "@tailwindcss/vite";\nimport tailess from "tailess/vite";\nimport { defineConfig } from "vite";\n\nexport default defineConfig({\n  plugins: [tailwindcss()],\n});\n`,
      );
      expect(code).toBe(0);
      expect(imports(after)).toBe(1);
      expect(after).toContain("plugins: [tailess(), tailwindcss()]");
      expect(await parses("vite.config.ts", after)).toBe(true);
    });

    it("reuses it when the call was commented out rather than deleted", async () => {
      const { after } = await init(
        "vite.config.ts",
        `import tailess from "tailess/vite";\nexport default {\n  plugins: [\n    // tailess(),\n  ],\n};\n`,
      );
      expect(imports(after)).toBe(1);
      expect(wired(after)).toBe(true);
      expect(await parses("vite.config.ts", after)).toBe(true);
    });

    it("calls the plugin by the name it was imported as", async () => {
      const { after } = await init(
        "vite.config.ts",
        `import { default as tw } from "tailess/vite";\nexport default { plugins: [react()] };\n`,
      );
      expect(imports(after)).toBe(1);
      expect(after).toContain("plugins: [tw(), react()]");
      expect(wired(`import { default as tw } from "tailess/vite";\nplugins: [tw()]`)).toBe(true);
    });

    it("gives up rather than declare a name the file already uses", async () => {
      const source = `import * as tailess from "tailess/vite";\nexport default { plugins: [] };\n`;
      const { code, after } = await init("vite.config.ts", source);
      expect(code).toBe(2);
      expect(after).toBe(source);
    });

    it("requires the plugin in a CommonJS config", async () => {
      // The README documents this shape; an `import` on line 1 of it is "Cannot use
      // import statement outside a module", and the whole dev server is gone.
      const { code, after } = await init(
        "vite.config.cjs",
        `const { defineConfig } = require("vite");\nconst tailwindcss = require("@tailwindcss/vite");\n\nmodule.exports = defineConfig({\n  plugins: [tailwindcss()],\n});\n`,
      );
      expect(code).toBe(0);
      expect(after).not.toMatch(/^import /m);
      expect(after).toContain(
        `const tailwindcss = require("@tailwindcss/vite");\nconst tailess = require("tailess/vite");`,
      );
      expect(after).toContain("plugins: [tailess(), tailwindcss()]");
      expect(wired(after)).toBe(true);
    });

    it("keeps a `use strict` directive first in a CommonJS config with no requires", async () => {
      const { after } = await init(
        "vite.config.cjs",
        `"use strict";\nmodule.exports = { plugins: [] };\n`,
      );
      expect(after).toBe(
        `"use strict";\nconst tailess = require("tailess/vite");\nmodule.exports = { plugins: [tailess()] };\n`,
      );
    });

    it("reuses a require that is already there", async () => {
      const { after } = await init(
        "vite.config.cjs",
        `const tailess = require("tailess/vite");\nmodule.exports = { plugins: [] };\n`,
      );
      expect(imports(after)).toBe(1);
      expect(after).toContain("plugins: [tailess()]");
    });

    it("reads a `.js` config written in CommonJS as CommonJS", async () => {
      const { after } = await init(
        "vite.config.js",
        `const react = require("@vitejs/plugin-react");\nmodule.exports = { plugins: [react()] };\n`,
      );
      expect(after).not.toMatch(/^import /m);
      expect(after).toContain('const tailess = require("tailess/vite");');
    });

    it.each([
      ["with", 'import pkg from "./package.json" with { type: "json" };'],
      ["assert", 'import pkg from "./package.json" assert { type: "json" };'],
    ])("puts the import after one carrying a `%s` clause, not inside it", async (_, statement) => {
      // Reading the app's version from package.json is how an ESM config does it, and Node
      // requires the attribute; the splice landed between the specifier and the clause.
      const { code, after } = await init(
        "vite.config.ts",
        `import tailwindcss from "@tailwindcss/vite";\n${statement}\n\nexport default {\n  define: { version: JSON.stringify(pkg.version) },\n  plugins: [tailwindcss()],\n};\n`,
      );
      expect(code).toBe(0);
      expect(after).toContain(`${statement}\nimport tailess from "tailess/vite";`);
      expect(await parses("vite.config.ts", after)).toBe(true);
    });

    it("puts the import after a TypeScript `import x = require()`, not inside it", async () => {
      const { after } = await init(
        "vite.config.ts",
        `import path = require("node:path");\nexport default { root: path.resolve("."), plugins: [] };\n`,
      );
      expect(after).toContain(
        `import path = require("node:path");\nimport tailess from "tailess/vite";`,
      );
      expect(await parses("vite.config.ts", after)).toBe(true);
    });
  });

  describe("a PostCSS list, in the form its loader reads", () => {
    /** Write `source` as `file`, run `init --write`, read it back. */
    async function init(file: string, source: string) {
      await writeFile(join(dir, file), source);
      const { code } = await capture(() => runInit(dir, true));
      return { code, after: await readFile(join(dir, file), "utf8") };
    }

    it("adds a call to a CommonJS list of plugin instances, never a string", async () => {
      // The README's "Other PostCSS setups" form. A string in front of an instance is
      // "Invalid PostCSS Plugin found at: plugins[0]" in postcss-load-config.
      const { code, after } = await init(
        "postcss.config.cjs",
        `module.exports = { plugins: [require("@tailwindcss/postcss")()] };\n`,
      );
      expect(code).toBe(0);
      expect(after).toBe(
        `module.exports = { plugins: [require("tailess/postcss")(), require("@tailwindcss/postcss")()] };\n`,
      );
      expect(wiring(after, "postcss")).toBe("wired");
    });

    it("imports and calls it in an ES module list of plugin instances", async () => {
      const { code, after } = await init(
        "postcss.config.mjs",
        `import tailwindcss from "@tailwindcss/postcss";\nexport default { plugins: [tailwindcss()] };\n`,
      );
      expect(code).toBe(0);
      expect(after).toBe(
        `import tailwindcss from "@tailwindcss/postcss";\nimport tailess from "tailess/postcss";\nexport default { plugins: [tailess(), tailwindcss()] };\n`,
      );
    });

    it("reuses an import of it that is already there", async () => {
      const { after } = await init(
        "postcss.config.mjs",
        `import tw from "tailess/postcss";\nimport tailwindcss from "@tailwindcss/postcss";\nexport default { plugins: [tailwindcss()] };\n`,
      );
      expect(after.split('"tailess/postcss"').length - 1).toBe(1);
      expect(after).toContain("plugins: [tw(), tailwindcss()]");
    });

    it("keeps a list of strings — the Next.js form — a list of strings", async () => {
      const { after } = await init(
        "postcss.config.js",
        `module.exports = { plugins: ["@tailwindcss/postcss"] };\n`,
      );
      expect(after).toContain(`plugins: ["tailess/postcss", "@tailwindcss/postcss"]`);
    });

    it("does not add a key in front of one that switches it off", async () => {
      // The later duplicate key is the one an object literal keeps, so the plugin stayed
      // off after an edit that read as wiring it.
      const source = `export default { plugins: { "tailess/postcss": false, "@tailwindcss/postcss": {} } };\n`;
      const { code, after } = await init("postcss.config.mjs", source);
      expect(code).toBe(2);
      expect(after).toBe(source);
    });

    it("leaves an empty list alone, which says nothing about its loader", async () => {
      const source = `module.exports = { plugins: [] };\n`;
      const { code, after } = await init("postcss.config.cjs", source);
      expect(code).toBe(2);
      expect(after).toBe(source);
    });

    it("does not add a second entry to a list that has it after Tailwind's", async () => {
      const source = `export default { plugins: { "@tailwindcss/postcss": {}, "tailess/postcss": {} } };\n`;
      await writeFile(join(dir, "postcss.config.mjs"), source);
      const { code, output } = await capture(() => runInit(dir, true));
      expect(code).toBe(2);
      expect(output).toContain("move it first");
      expect(await readFile(join(dir, "postcss.config.mjs"), "utf8")).toBe(source);
    });
  });

  describe("parsing an edit before writing it", () => {
    const edit = (before: string, after: string): Edit => ({
      file: join(dir, "vite.config.ts"),
      before,
      after,
    });

    it("refuses an edit that breaks a config which parsed", async () => {
      const reason = await checkEdit(
        edit(`export default { plugins: [] };`, `export default { plugins: [tailess() };`),
        dir,
      );
      expect(reason).toEqual(expect.any(String));
    });

    it("says nothing when the edit parses, or when the original did not either", async () => {
      expect(
        await checkEdit(edit(`export default {};`, `export default { a: 1 };`), dir),
      ).toBeUndefined();
      expect(await checkEdit(edit(`export default {`, `export default { a`), dir)).toBeUndefined();
    });
  });
});

describe("the diff shown before writing", () => {
  it("reports only the lines that change, even after a modified one", async () => {
    // A modified line throws a running index out of step, and a naive comparison then
    // calls every line after it new. Editing someone's build config on the strength of
    // a wrong diff is worse than not offering the command at all.
    await writeFile(
      join(dir, "vite.config.ts"),
      `import tailwindcss from "@tailwindcss/vite";\nimport { defineConfig } from "vite";\n\nexport default defineConfig({\n  plugins: [tailwindcss()],\n});\n`,
    );
    const plan = planEdit(await findHost(dir));
    expect(plan).not.toBeNull();
    const lines = diffOf(plan as Edit).split("\n");
    expect(lines).toEqual([
      '+ import tailess from "tailess/vite";',
      "-   plugins: [tailwindcss()],",
      "+   plugins: [tailess(), tailwindcss()],",
    ]);
  });

  it("costs the size of the change, not the square of the file", () => {
    // A full table of (lines + 1)² numbers: 6.7 s at 10,000 lines, and out of memory at
    // 30,000, where `--json` printed nothing at all.
    const define = Array.from({ length: 30_000 }, (_, i) => `    K${i}: ${i},`).join("\n");
    const before = `import tailwindcss from "@tailwindcss/vite";\nexport default {\n  define: {\n${define}\n  },\n  plugins: [tailwindcss()],\n};\n`;
    const plan = planEdit({ kind: "vite", file: join(dir, "vite.config.ts"), source: before });
    const started = performance.now();
    const lines = diffOf(plan as Edit).split("\n");
    expect(performance.now() - started).toBeLessThan(2000);
    expect(lines).toEqual([
      '+ import tailess from "tailess/vite";',
      "-   plugins: [tailwindcss()],",
      "+   plugins: [tailess(), tailwindcss()],",
    ]);
  });

  it("stays correct for changes it did not write", () => {
    const edit = (before: string, after: string): Edit => ({ file: "x", before, after });
    expect(diffOf(edit("a\nb\nc", "a\nc"))).toBe("- b");
    expect(diffOf(edit("a\nc", "a\nb\nc"))).toBe("+ b");
    expect(diffOf(edit("a\nb\nc", "x\nb\ny"))).toBe("- a\n+ x\n- c\n+ y");
    expect(diffOf(edit("same", "same"))).toBe("");
  });
});

describe("an edit laid out like the file it goes in", () => {
  /** Plan an edit for `source` as `file`. */
  const plan = (file: string, source: string) =>
    planEdit(
      file.startsWith("vite")
        ? { kind: "vite", file: join(dir, file), source }
        : { kind: "postcss", file: join(dir, file), source },
    )?.after;

  it("puts the entry on its own line, at the others' indent, in a list of one per line", () => {
    expect(
      plan(
        "vite.config.ts",
        `export default {\n  plugins: [\n    react(),\n    tailwindcss(),\n  ],\n};\n`,
      ),
    ).toContain("plugins: [\n    tailess(),\n    react(),\n");
    expect(
      plan(
        "postcss.config.mjs",
        `export default {\n\tplugins: {\n\t\t"@tailwindcss/postcss": {},\n\t},\n};\n`,
      ),
    ).toContain(`plugins: {\n\t\t"tailess/postcss": {},\n\t\t"@tailwindcss/postcss": {},`);
  });

  it("keeps a one-line list on one line, and fills an empty one tidily", () => {
    expect(
      plan("postcss.config.mjs", `export default { plugins: { "@tailwindcss/postcss": {} } };\n`),
    ).toBe(`export default { plugins: { "tailess/postcss": {}, "@tailwindcss/postcss": {} } };\n`);
    expect(plan("postcss.config.mjs", `export default { plugins: {} };\n`)).toBe(
      `export default { plugins: { "tailess/postcss": {} } };\n`,
    );
  });

  it("writes the import in the file's own quotes, and without a semicolon where it has none", () => {
    expect(
      plan(
        "vite.config.ts",
        `import { defineConfig } from 'vite'\nimport react from '@vitejs/plugin-react'\n\nexport default defineConfig({\n  plugins: [react()],\n})\n`,
      ),
    ).toContain(`import react from '@vitejs/plugin-react'\nimport tailess from 'tailess/vite'\n`);
    expect(
      plan("postcss.config.mjs", `export default { plugins: { '@tailwindcss/postcss': {} } };\n`),
    ).toContain(`{ 'tailess/postcss': {}, '@tailwindcss/postcss': {} }`);
  });
});

describe("a bundler plugin that compiles Tailwind before PostCSS", () => {
  // `create-rsbuild --tools tailwindcss` writes this config. Its plugin adds the
  // @tailwindcss/webpack loader, which compiles the stylesheet before Rsbuild's
  // postcss-loader runs: measured, the build had none of 11 variant rules while doctor read
  // the PostCSS config as wired and said "Nothing to do".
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
  const postcssConfig = `export default {\n  plugins: {\n    "tailess/postcss": {},\n    "@tailwindcss/postcss": {},\n  },\n};\n`;

  it("fails doctor on a PostCSS config that is right and never runs first", async () => {
    await writeFile(join(dir, "rsbuild.config.ts"), rsbuild);
    await writeFile(join(dir, "postcss.config.mjs"), postcssConfig);
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(1);
    expect(output).toContain(
      "rsbuild.config.ts compiles Tailwind with @rsbuild/plugin-tailwindcss, which runs before PostCSS",
    );
    expect(output).toContain("remove pluginTailwindcss() from rsbuild.config.ts");
    expect(output).toContain(
      "Or keep the plugin and @import the stylesheet `tailess emit` writes.",
    );
    expect(output).not.toContain("Nothing to do");
  });

  it("names what compiles Tailwind under --json", async () => {
    await writeFile(join(dir, "rsbuild.config.ts"), rsbuild);
    await writeFile(join(dir, "postcss.config.mjs"), postcssConfig);
    const { code, output } = await capture(() => runDoctor(dir, true));
    expect(code).toBe(1);
    expect(JSON.parse(output)).toMatchObject({
      command: "doctor",
      ok: false,
      code: 1,
      host: "rsbuild",
      file: "rsbuild.config.ts",
      wired: false,
      compiles: "@rsbuild/plugin-tailwindcss",
      through: "postcss.config.mjs",
    });
  });

  it("fails doctor with no PostCSS config too, rather than say there is no config", async () => {
    await writeFile(join(dir, "rsbuild.config.mjs"), rsbuild);
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(1);
    expect(output).toContain("add a postcss.config.mjs, which Rsbuild reads on its own");
    expect(output).toContain("`npm install -D @tailwindcss/postcss` first");
    expect(output).toContain('"tailess/postcss": {},');
    expect(output).not.toContain("no vite.config or postcss.config");
  });

  it("does not tell a project that has @tailwindcss/postcss to install it", async () => {
    await writeFile(join(dir, "rsbuild.config.ts"), rsbuild);
    await writeFile(
      join(dir, "package.json"),
      `{ "devDependencies": { "@rsbuild/plugin-tailwindcss": "^2.0.0", "@tailwindcss/postcss": "^4.3.0" } }\n`,
    );
    const { output } = await capture(() => runDoctor(dir));
    expect(output).not.toContain("npm install");
  });

  it("writes nothing in init, and says the same", async () => {
    // The fix removes a plugin from the bundler's config: an edit for a person to make.
    await writeFile(join(dir, "rsbuild.config.ts"), rsbuild);
    await writeFile(join(dir, "postcss.config.mjs"), postcssConfig);
    const { code, output } = await capture(() => runInit(dir, true));
    expect(code).toBe(1);
    expect(output).toContain("remove pluginTailwindcss() from rsbuild.config.ts");
    expect(await readFile(join(dir, "rsbuild.config.ts"), "utf8")).toBe(rsbuild);
    expect(await readFile(join(dir, "postcss.config.mjs"), "utf8")).toBe(postcssConfig);

    const json = await capture(() => runInit(dir, true, true));
    expect(JSON.parse(json.output)).toMatchObject({
      command: "init",
      code: 1,
      compiles: "@rsbuild/plugin-tailwindcss",
      written: false,
    });
  });

  it("follows the name the plugin was imported as", async () => {
    const cases: Array<[file: string, config: string, call: string]> = [
      [
        "rsbuild.config.ts",
        `import { pluginTailwindcss as tailwind } from "@rsbuild/plugin-tailwindcss";\nexport default { plugins: [tailwind()] };\n`,
        "tailwind()",
      ],
      [
        "rsbuild.config.cjs",
        `const { pluginTailwindcss: tw } = require("@rsbuild/plugin-tailwindcss");\nmodule.exports = { plugins: [tw()] };\n`,
        "tw()",
      ],
      [
        "rsbuild.config.mts",
        `import * as tw from "@rsbuild/plugin-tailwindcss";\nexport default { plugins: [tw.pluginTailwindcss({})] };\n`,
        "tw.pluginTailwindcss()",
      ],
    ];
    for (const [file, config, call] of cases) {
      await rm(join(dir, "rsbuild.config.ts"), { force: true });
      await rm(join(dir, "rsbuild.config.cjs"), { force: true });
      await writeFile(join(dir, file), config);
      const { code, output } = await capture(() => runDoctor(dir));
      expect(code, file).toBe(1);
      expect(output, file).toContain(`remove ${call} from ${file}`);
      vi.restoreAllMocks();
    }
  });

  it("does not read an import nothing calls, or a call in a comment or string, as the plugin", async () => {
    await writeFile(
      join(dir, "rsbuild.config.ts"),
      `import { pluginTailwindcss } from "@rsbuild/plugin-tailwindcss";\n// plugins: [pluginTailwindcss()],\nconst note = "pluginTailwindcss()";\nexport default { plugins: [] };\n`,
    );
    await writeFile(join(dir, "postcss.config.mjs"), postcssConfig);
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(0);
    expect(output).toContain("Nothing to do");
  });

  it("stays quiet when a stylesheet imports the list tailess emit writes", async () => {
    // That list is in the CSS before anything compiles it: the route that keeps the plugin.
    await writeFile(join(dir, "rsbuild.config.ts"), rsbuild);
    await writeFile(join(dir, "postcss.config.mjs"), postcssConfig);
    await mkdir(join(dir, "src"));
    await writeFile(
      join(dir, "src", "index.css"),
      `@import "tailwindcss";\n@import "./tailess.css";\n`,
    );
    await writeFile(
      join(dir, "src", "tailess.css"),
      `:root{--tailess:1}\n@source inline("md:p-4");\n`,
    );
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(0);
    expect(output).not.toContain("compiles Tailwind with");
  });

  it("stays quiet when the config names a tailess module itself", async () => {
    // It may hand Tailwind the list some other way; a verdict here would be a guess.
    await writeFile(
      join(dir, "rsbuild.config.ts"),
      `import { buildPrelude } from "tailess/build";\n${rsbuild}`,
    );
    await writeFile(join(dir, "postcss.config.mjs"), postcssConfig);
    const { code } = await capture(() => runDoctor(dir));
    expect(code).toBe(0);
  });
});

describe("a build that lists its PostCSS plugins in its own config", () => {
  // webpack's postcss-loader, Rspack's and Rsbuild's `tools.postcss` can take the plugins
  // inline, with no postcss.config anywhere. doctor read none of those configs, and told
  // every such project — wired or not — that there was no config here and to run doctor
  // from the directory that holds it, exiting 2. That was the directory.
  const webpack = (plugins: string) =>
    [
      `const MiniCssExtractPlugin = require("mini-css-extract-plugin");`,
      `module.exports = {`,
      `  module: {`,
      `    rules: [`,
      `      {`,
      `        test: /\\.css$/,`,
      `        use: [MiniCssExtractPlugin.loader, "css-loader", { loader: "postcss-loader", options: { postcssOptions: { plugins: ${plugins} } } }],`,
      `      },`,
      `    ],`,
      `  },`,
      `};`,
      ``,
    ].join("\n");

  it("passes a webpack config that lists tailess/postcss ahead of Tailwind", async () => {
    // The config of a real webpack 5 app, which built every variant rule.
    await writeFile(
      join(dir, "webpack.config.js"),
      webpack(`[require("tailess/postcss")(), require("@tailwindcss/postcss")()]`),
    );
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(0);
    expect(output).toContain('webpack.config.js lists "tailess/postcss"');
    expect(output).toContain("Nothing to do");
    expect(output).not.toContain("Run this from");
  });

  it("fails one that does not, and says where the plugin goes", async () => {
    // The same app with Tailwind's plugin alone built no variant rule.
    await writeFile(join(dir, "webpack.config.js"), webpack(`["@tailwindcss/postcss"]`));
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(1);
    expect(output).toContain('does not list "tailess/postcss"');
    expect(output).toContain("postcssOptions.plugins of its postcss-loader");
    // The object form, which postcss-loader takes inline: it built every variant rule.
    expect(output).toContain('plugins: { "tailess/postcss": {}, "@tailwindcss/postcss": {} }');
    expect(output).not.toContain("tailess init");
  });

  it("fails one that lists it after Tailwind", async () => {
    await writeFile(
      join(dir, "webpack.config.js"),
      webpack(`[require("@tailwindcss/postcss")(), require("tailess/postcss")()]`),
    );
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(1);
    expect(output).toContain('after "@tailwindcss/postcss"');
  });

  it("follows the plugin list into a local module", async () => {
    await writeFile(
      join(dir, "postcss.plugins.js"),
      `module.exports = [require("tailess/postcss")(), require("@tailwindcss/postcss")()];\n`,
    );
    await writeFile(
      join(dir, "webpack.config.js"),
      `const plugins = require("./postcss.plugins.js");\n${webpack("plugins")}`,
    );
    const { code, output } = await capture(() => runDoctor(dir, true));
    expect(code).toBe(0);
    expect(JSON.parse(output)).toMatchObject({
      host: "webpack",
      wired: true,
      via: "postcss.plugins.js",
    });
  });

  it("says what it could not read rather than guessing", async () => {
    await writeFile(
      join(dir, "webpack.config.js"),
      `const plugins = require("./missing.js");\n${webpack("plugins")}`,
    );
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(0);
    expect(output).toContain("loads ./missing.js, which doctor could not follow");
  });

  it("points a loader that compiles Tailwind itself at what the build wrote", async () => {
    // Where @tailwindcss/webpack runs depends on the order of the loaders, which only the
    // build settles: a pass here is hedged, and an unwired one gets the route that works
    // in either order.
    await writeFile(
      join(dir, "webpack.config.js"),
      `// uses @tailwindcss/webpack\nconst tw = "@tailwindcss/webpack";\n${webpack(`["tailess/postcss"]`)}`,
    );
    const wiredRun = await capture(() => runDoctor(dir));
    expect(wiredRun.code).toBe(0);
    expect(wiredRun.output).toContain("also loads @tailwindcss/webpack");
    expect(wiredRun.output).toContain("check --dist");

    await writeFile(
      join(dir, "webpack.config.js"),
      `const tw = "@tailwindcss/webpack";\n${webpack("[]")}`,
    );
    const unwired = await capture(() => runDoctor(dir, true));
    expect(unwired.code).toBe(1);
    expect(JSON.parse(unwired.output)).toMatchObject({
      host: "webpack",
      wired: false,
      compiles: "@tailwindcss/webpack",
    });
    const prose = await capture(() => runDoctor(dir));
    expect(prose.output).toContain("@import the stylesheet `tailess emit` writes");
  });

  it("reads Rspack's and Rsbuild's configs the same way", async () => {
    await writeFile(join(dir, "rspack.config.js"), webpack(`["@tailwindcss/postcss"]`));
    const rspack = await capture(() => runDoctor(dir, true));
    expect(rspack.code).toBe(1);
    expect(JSON.parse(rspack.output)).toMatchObject({ host: "rspack", wired: false });
    await rm(join(dir, "rspack.config.js"));

    const rsbuild = (plugins: string) =>
      `import { defineConfig } from "@rsbuild/core";\nexport default defineConfig({\n  tools: { postcss: { postcssOptions: { plugins: ${plugins} } } },\n});\n`;
    await writeFile(
      join(dir, "rsbuild.config.ts"),
      rsbuild(`[require("tailess/postcss")(), require("@tailwindcss/postcss")()]`),
    );
    expect((await capture(() => runDoctor(dir))).code).toBe(0);
    await writeFile(join(dir, "rsbuild.config.ts"), rsbuild(`[require("@tailwindcss/postcss")()]`));
    const unwired = await capture(() => runDoctor(dir));
    expect(unwired.code).toBe(1);
    expect(unwired.output).toContain("tools.postcss");
  });

  it("fails a Next.js app with no postcss.config, which runs no PostCSS plugin of ours", async () => {
    await writeFile(join(dir, "next.config.mjs"), `export default {};\n`);
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(1);
    expect(output).toContain("no postcss.config");
    expect(output).toContain(
      "Create postcss.config.mjs (`npm install -D @tailwindcss/postcss` first)",
    );
    expect(output).toContain('"tailess/postcss": {},');

    await writeFile(
      join(dir, "package.json"),
      `{ "devDependencies": { "@tailwindcss/postcss": "^4.0.0" } }\n`,
    );
    expect((await capture(() => runDoctor(dir))).output).toContain("Create postcss.config.mjs:");
  });

  it("leaves the config to the person: init writes nothing to it", async () => {
    await writeFile(join(dir, "webpack.config.js"), webpack(`["@tailwindcss/postcss"]`));
    const before = await readFile(join(dir, "webpack.config.js"), "utf8");
    const unwired = await capture(() => runInit(dir, true, true));
    expect(unwired.code).toBe(2);
    expect(JSON.parse(unwired.output)).toMatchObject({
      error: "not-editable",
      host: "webpack",
      file: "webpack.config.js",
    });
    expect(await readFile(join(dir, "webpack.config.js"), "utf8")).toBe(before);

    await writeFile(
      join(dir, "webpack.config.js"),
      webpack(`["tailess/postcss", "@tailwindcss/postcss"]`),
    );
    const wiredRun = await capture(() => runInit(dir, true));
    expect(wiredRun.code).toBe(0);
    expect(wiredRun.output).toContain("Nothing to do");
  });

  describe("beside a postcss.config that names no Tailwind", () => {
    // postcss-loader runs the plugins of that file and then the config's own list, so with
    // autoprefixer alone in it, it decides nothing. doctor read no further, and failed an
    // app whose every class had its CSS. Each of these was built with a real webpack.
    const answers = async (inline: string) => {
      await writeFile(
        join(dir, "postcss.config.js"),
        `module.exports = { plugins: ["autoprefixer"] };\n`,
      );
      await writeFile(join(dir, "webpack.config.js"), webpack(inline));
      const doctor = await capture(() => runDoctor(dir, true));
      const init = await capture(() => runInit(dir, false, true));
      return {
        doctor: { code: doctor.code, ...JSON.parse(doctor.output) },
        init: { code: init.code, ...JSON.parse(init.output) },
      };
    };

    it("passes the config that lists tailess and then Tailwind", async () => {
      const { doctor, init } = await answers(`["tailess/postcss", "@tailwindcss/postcss"]`);
      expect(doctor).toMatchObject({ code: 0, file: "webpack.config.js", wired: true });
      expect(init).toMatchObject({ code: 0, file: "webpack.config.js", written: false });
    });

    it("names the config that lists them the other way round", async () => {
      const { doctor, init } = await answers(`["@tailwindcss/postcss", "tailess/postcss"]`);
      expect(doctor).toMatchObject({
        code: 1,
        file: "webpack.config.js",
        order: "tailwind-first",
      });
      expect(init).toMatchObject({ code: 2, file: "webpack.config.js" });
    });

    it("has init add tailess to the postcss.config where neither lists it", async () => {
      // It runs ahead of the Tailwind in webpack's own list from there.
      const { doctor, init } = await answers(`["@tailwindcss/postcss"]`);
      expect(doctor).toMatchObject({ code: 1, file: "postcss.config.js", fixable: true });
      expect(init).toMatchObject({ code: 0, file: "postcss.config.js" });
      expect(init.diff).toContain("tailess/postcss");
    });
  });

  it("goes by the postcss.config that does name Tailwind, which runs first", async () => {
    await writeFile(
      join(dir, "postcss.config.js"),
      `module.exports = { plugins: ["@tailwindcss/postcss"] };\n`,
    );
    await writeFile(join(dir, "webpack.config.js"), webpack(`["tailess/postcss"]`));
    const { code, output } = await capture(() => runDoctor(dir, true));
    expect(code).toBe(1);
    expect(JSON.parse(output)).toMatchObject({ file: "postcss.config.js", wired: false });
  });

  it("still exits 2 with no config at all, and names what it looked for", async () => {
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(2);
    expect(output).toContain("webpack, Rspack, Rsbuild or Next.js config");
    expect(output).toContain("tailess emit");
  });
});

describe("a Vite config that runs the plugin in dev alone", () => {
  it("is told so, and not that it calls no plugin", async () => {
    const config = (apply: string) =>
      `import tailwindcss from "@tailwindcss/vite";\nimport tailess from "tailess/vite";\nexport default { plugins: [{ ...tailess(), apply: "${apply}" }, tailwindcss()] };\n`;
    await writeFile(join(dir, "vite.config.ts"), config("serve"));
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(1);
    expect(output).toContain(
      'vite.config.ts calls the plugin with `apply: "serve"`, which leaves it out of a build',
    );
    expect(output).not.toContain("does not call the plugin");
    // A second call for the build does no harm beside it: dev writes the same stylesheet.
    const init = await capture(() => runInit(dir, true));
    expect(init.code).toBe(0);
    expect((await capture(() => runDoctor(dir))).code).toBe(0);

    await writeFile(join(dir, "vite.config.ts"), config("build"));
    expect((await capture(() => runDoctor(dir))).output).toContain("Nothing to do.");
    await writeFile(join(dir, "vite.config.ts"), "export default { plugins: [] };\n");
    expect((await capture(() => runDoctor(dir))).output).toContain("does not call the plugin, so");
  });
});

describe("a project on the emit route", () => {
  // `tailess emit` writes the class list into a stylesheet the entry imports, which works
  // whatever compiles Tailwind and needs no plugin. doctor read no such project: with no
  // config it exited 2, and beside one that does not call the plugin it exited 1. So did
  // `check --strict`. No project on the route could pass either.
  const list = `:root{--tailess:1}\n@source inline("md:p-4");\n`;
  const entry = async (at = dir) => {
    await mkdir(join(at, "src"), { recursive: true });
    await writeFile(
      join(at, "src", "app.css"),
      `@import "tailwindcss";\n@import "./tailess.css";\n`,
    );
    await writeFile(join(at, "src", "tailess.css"), list);
  };

  it("passes Tailwind's CLI, which has no config to read", async () => {
    await entry();
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(0);
    expect(output).toContain("src/app.css imports src/tailess.css, which `tailess emit` wrote");
    const json = await capture(() => runDoctor(dir, true));
    expect(JSON.parse(json.output)).toMatchObject({
      ok: true,
      wired: false,
      emitted: { stylesheet: "src/app.css", list: "src/tailess.css" },
    });
  });

  it("finds the list, and the entry that imports it, behind an alias", async () => {
    await entry();
    await mkdir(join(dir, ".git"));
    await writeFile(join(dir, "package.json"), "{}");
    await writeFile(join(dir, "src", "app.css"), `@import "@/tw.css";\n@import "@/tailess.css";\n`);
    await writeFile(join(dir, "src", "tw.css"), `@import "tailwindcss";\n`);
    const { code, output } = await capture(() => runDoctor(dir));
    expect(output).toContain("src/app.css imports src/tailess.css, which `tailess emit` wrote");
    expect(code).toBe(0);
  });

  it("knows the list by the script that writes it, before the first build has", async () => {
    // The README's setup leaves the file out of git, so a fresh clone has none: `doctor`
    // and `init` both exited 2 there, on a project with nothing left to do.
    await mkdir(join(dir, "src"));
    await writeFile(
      join(dir, "package.json"),
      `{ "scripts": { "css": "tailess emit --content src --out src/tailess.css && tailwindcss -i src/app.css -o dist/app.css" } }\n`,
    );
    await writeFile(
      join(dir, "src", "app.css"),
      `@import "tailwindcss";\n@import "./tailess.css";\n`,
    );
    const doctor = await capture(() => runDoctor(dir));
    expect(doctor.code).toBe(0);
    expect(doctor.output).toContain(
      'src/app.css imports src/tailess.css, which `tailess emit` writes in the "css" script',
    );
    expect(doctor.output).toContain("Nothing to do.");
    expect(doctor.output).not.toContain("run it in the script");
    const init = await capture(() => runInit(dir, false));
    expect(init.code).toBe(0);
    expect(init.output).toContain("there is no plugin to add");
    expect(JSON.parse((await capture(() => runDoctor(dir, true))).output)).toMatchObject({
      emitted: { stylesheet: "src/app.css", list: "src/tailess.css", script: "css" },
    });
  });

  it("says what is left to do where only --watch writes the list", async () => {
    await entry();
    await writeFile(
      join(dir, "package.json"),
      `{ "scripts": { "dev": "tailess emit --content src --out src/tailess.css --watch" } }\n`,
    );
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(0);
    expect(output).toContain("run it in the script that builds your CSS");
    expect(output).not.toContain("Nothing to do.");
  });

  it("finds the list through a stylesheet the entry imports", async () => {
    await entry();
    await writeFile(join(dir, "src", "app.css"), `@import "tailwindcss";\n@import "./more.css";\n`);
    await writeFile(join(dir, "src", "more.css"), `/* ours */\n@import "./tailess.css";\n`);
    const { code, output } = await capture(() => runDoctor(dir));
    expect(code).toBe(0);
    expect(output).toContain("src/app.css imports src/tailess.css");
    // Not one a comment imports, nor one that goes round in a circle.
    await writeFile(
      join(dir, "src", "more.css"),
      `/* @import "./tailess.css"; */\n@import "./app.css";\n`,
    );
    expect((await capture(() => runDoctor(dir))).code).toBe(2);
  });

  it("passes a config that does not call the plugin, and init adds none", async () => {
    await entry();
    const config = `import tailwindcss from "@tailwindcss/vite";\nexport default { plugins: [tailwindcss()] };\n`;
    await writeFile(join(dir, "vite.config.ts"), config);
    const doctor = await capture(() => runDoctor(dir));
    expect(doctor.code).toBe(0);
    expect(doctor.output).not.toContain("does not call the plugin");

    const init = await capture(() => runInit(dir, true, true));
    expect(init.code).toBe(0);
    expect(JSON.parse(init.output)).toMatchObject({
      written: false,
      emitted: { list: "src/tailess.css" },
    });
    expect(await readFile(join(dir, "vite.config.ts"), "utf8")).toBe(config);
  });

  it("passes a webpack config with no tailess/postcss", async () => {
    await entry();
    await writeFile(
      join(dir, "webpack.config.js"),
      `module.exports = { module: { rules: [] } };\n`,
    );
    expect((await capture(() => runDoctor(dir))).code).toBe(0);
  });

  it("does not count a list nothing imports, or one only a non-entry imports", async () => {
    await writeFile(
      join(dir, "postcss.config.mjs"),
      `export default { plugins: { "@tailwindcss/postcss": {} } };\n`,
    );
    await mkdir(join(dir, "src"));
    await writeFile(join(dir, "src", "app.css"), `@import "tailwindcss";\n`);
    await writeFile(join(dir, "src", "tailess.css"), list);
    expect((await capture(() => runDoctor(dir))).code).toBe(1);
    // A component library's stylesheet imports its own list for an app's entry to import.
    await writeFile(join(dir, "src", "library.css"), `@import "./tailess.css";\n`);
    expect((await capture(() => runDoctor(dir))).code).toBe(1);
  });

  it("does not answer for another package's entry at a monorepo root", async () => {
    // One app on the route says nothing about the others doctor would be passing.
    const app = join(dir, "apps", "web");
    await mkdir(app, { recursive: true });
    await writeFile(join(app, "package.json"), `{ "name": "web" }\n`);
    await entry(app);
    const { code } = await capture(() => runDoctor(dir));
    expect(code).toBe(2);
    expect((await capture(() => runDoctor(app))).code).toBe(0);
  });
});

describe("a PostCSS config above the app, which its build finds", () => {
  // postcss-loader searches up from the stylesheet, Rsbuild up to the workspace root and
  // Next.js to the file system's, so a monorepo wires every app from one config at its
  // root. Read from the app alone, each would be told nothing there runs the plugin.
  const wiredConfig = `export default { plugins: { "tailess/postcss": {}, "@tailwindcss/postcss": {} } };\n`;
  const tailwindOnly = `export default { plugins: { "@tailwindcss/postcss": {} } };\n`;
  const loaderOnly = `module.exports = { module: { rules: [{ test: /\\.css$/, use: ["css-loader", "postcss-loader"] }] } };\n`;
  let app = "";
  beforeEach(async () => {
    app = join(dir, "apps", "web");
    await mkdir(app, { recursive: true });
    await writeFile(join(app, "package.json"), `{ "name": "web" }\n`);
  });

  it("passes an app whose build runs a wired config at the root", async () => {
    await writeFile(join(dir, "postcss.config.mjs"), wiredConfig);
    await writeFile(join(app, "webpack.config.js"), loaderOnly);
    const { code, output } = await capture(() => runDoctor(app));
    expect(code).toBe(0);
    expect(output).toContain("../../postcss.config.mjs, the PostCSS config webpack finds above");
    await writeFile(join(app, "next.config.mjs"), `export default {};\n`);
    await rm(join(app, "webpack.config.js"));
    const next = await capture(() => runDoctor(app, true));
    expect(next.code).toBe(0);
    expect(JSON.parse(next.output)).toMatchObject({
      host: "next",
      wired: true,
      through: "../../postcss.config.mjs",
    });
    const init = await capture(() => runInit(app, true));
    expect(init.code).toBe(0);
    expect(await readFile(join(dir, "postcss.config.mjs"), "utf8")).toBe(wiredConfig);
  });

  it("fails one whose root config compiles Tailwind without tailess, and names that file", async () => {
    // Its plugins run first, so "tailess/postcss" listed in the app's own config comes too late.
    await writeFile(join(dir, "postcss.config.mjs"), tailwindOnly);
    await writeFile(
      join(app, "webpack.config.js"),
      `module.exports = { module: { rules: [{ use: [{ loader: "postcss-loader", options: { postcssOptions: { plugins: ["tailess/postcss"] } } }] }] } };\n`,
    );
    const { code, output } = await capture(() => runDoctor(app));
    expect(code).toBe(1);
    expect(output).toContain('Add it to ../../postcss.config.mjs, ahead of "@tailwindcss/postcss"');
    const init = await capture(() => runInit(app, true, true));
    expect(init.code).toBe(2);
    expect(await readFile(join(dir, "postcss.config.mjs"), "utf8")).toBe(tailwindOnly);
  });

  it("lets the app's own list decide when the root config compiles no Tailwind", async () => {
    await writeFile(
      join(dir, "postcss.config.mjs"),
      `export default { plugins: { autoprefixer: {} } };\n`,
    );
    await writeFile(
      join(app, "webpack.config.js"),
      `module.exports = { module: { rules: [{ use: [{ loader: "postcss-loader", options: { postcssOptions: { plugins: ["tailess/postcss", "@tailwindcss/postcss"] } } }] }] } };\n`,
    );
    expect((await capture(() => runDoctor(app))).code).toBe(0);
    await writeFile(
      join(app, "webpack.config.js"),
      `module.exports = { module: { rules: [{ use: [{ loader: "postcss-loader", options: { postcssOptions: { plugins: ["@tailwindcss/postcss"] } } }] }] } };\n`,
    );
    expect((await capture(() => runDoctor(app))).code).toBe(1);
  });
});

describe("a PostCSS config that the build never reads", () => {
  // Each of these is a real build with "tailess/postcss" listed, ahead of Tailwind, in a file
  // that nothing loads. No variant class had a rule, and doctor said "Nothing to do".
  const wiredConfig = `export default { plugins: { "tailess/postcss": {}, "@tailwindcss/postcss": {} } };\n`;
  const tailwindOnly = `export default { plugins: { "@tailwindcss/postcss": {} } };\n`;
  const wiredJson = `{ "plugins": { "tailess/postcss": {}, "@tailwindcss/postcss": {} } }\n`;
  const tailwindJson = `{ "plugins": { "@tailwindcss/postcss": {} } }\n`;
  const project = async (files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) {
      await mkdir(join(dir, name, ".."), { recursive: true });
      await writeFile(join(dir, name), text);
    }
  };
  /** What doctor says, and answers under --json, which exit the same. */
  const doctor = async (cwd = dir) => {
    const { code, output } = await capture(() => runDoctor(cwd));
    const json = await capture(() => runDoctor(cwd, true));
    expect(json.code).toBe(code);
    return { code, output, body: JSON.parse(json.output) as Record<string, unknown> };
  };
  beforeEach(async () => {
    // A repository of its own, so that nothing of this one's is read.
    await mkdir(join(dir, ".git"));
  });

  describe("beside Tailwind's CLI", () => {
    const css = "tailwindcss -i src/app.css -o dist/app.css";
    const app = {
      "package.json": `{ "scripts": { "css": "${css}" } }\n`,
      "src/app.css": `@import "tailwindcss";\n`,
      "src/page.js": `import { ss } from "tailess";\nss({ md: "p-4" });\n`,
    };
    const configs: Array<[name: string, files: Record<string, string>]> = [
      ["postcss.config.mjs", { "postcss.config.mjs": wiredConfig }],
      [".postcssrc.json", { ".postcssrc.json": wiredJson }],
      [
        "package.json",
        {
          "package.json": `{ "scripts": { "css": "${css}" }, "postcss": ${wiredJson} }\n`,
        },
      ],
    ];

    it.each(configs)("fails a project that is wired in %s", async (name, files) => {
      await project({ ...app, ...files });
      const { code, output, body } = await doctor();
      expect(code).toBe(1);
      expect(output).toContain(
        'the "css" script compiles src/app.css with Tailwind\'s CLI, which runs no plugin and ' +
          `reads no PostCSS config: "tailess/postcss" in ${name} never sees it`,
      );
      expect(output).toContain("  tailess emit --out src/tailess.css\n");
      expect(output).toContain('  @import "tailwindcss";\n  @import "./tailess.css";');
      expect(output).not.toContain("Nothing to do");
      expect(body).toMatchObject({
        host: "postcss",
        file: name,
        wired: false,
        compiles: "@tailwindcss/cli",
        script: "css",
        stylesheet: "src/app.css",
      });
    });

    it("says the same with no config, and does not blame the folder", async () => {
      await project(app);
      const { code, output, body } = await doctor();
      expect(code).toBe(1);
      expect(output).toContain("reads no PostCSS config, so no variant class on the page has CSS");
      expect(output).not.toContain("Run this from");
      expect(body).not.toHaveProperty("host");
    });

    it("has init write nothing, where it would have added a plugin that never runs", async () => {
      await project({ ...app, "postcss.config.mjs": tailwindOnly });
      const init = await capture(() => runInit(dir, true));
      expect(init.code).toBe(1);
      expect(init.output).toContain("with Tailwind's CLI, which runs no plugin");
      expect(await readFile(join(dir, "postcss.config.mjs"), "utf8")).toBe(tailwindOnly);
      const json = await capture(() => runInit(dir, true, true));
      expect(JSON.parse(json.output)).toMatchObject({ code: 1, written: false, script: "css" });
    });

    it("names the call in a Vite config that is given the CLI's CSS", async () => {
      await project({
        ...app,
        "vite.config.ts": `import tailess from "tailess/vite";\nexport default { plugins: [tailess()] };\n`,
        "src/page.js": `import "../dist/app.css";\n`,
      });
      const { code, output } = await doctor();
      expect(code).toBe(1);
      expect(output).toContain(": tailess() in vite.config.ts never sees it");
    });

    it("passes the project once its stylesheet imports the list", async () => {
      await project({
        ...app,
        "postcss.config.mjs": wiredConfig,
        "src/app.css": `@import "tailwindcss";\n@import "./tailess.css";\n`,
        "src/tailess.css": `:root{--tailess:1}\n@source inline("md:p-4");\n`,
      });
      const { code, output, body } = await doctor();
      expect(code).toBe(0);
      // The config is not what makes it work, and is not said to.
      expect(output).toContain("src/app.css imports src/tailess.css");
      expect(output).not.toContain("calls the plugin");
      expect(body).toMatchObject({ wired: false, emitted: { list: "src/tailess.css" } });
      expect((await capture(() => runInit(dir, true))).code).toBe(0);
    });

    it("passes one whose page loads the stylesheet too, which has the config read", async () => {
      await project({
        ...app,
        "postcss.config.mjs": wiredConfig,
        "index.html": `<link rel="stylesheet" href="/src/app.css">\n`,
      });
      const { code, output } = await doctor();
      expect(code).toBe(0);
      expect(output).toContain("postcss.config.mjs calls the plugin");
    });

    it("goes by the config where something else compiles one of the stylesheets", async () => {
      await project({
        ...app,
        "postcss.config.mjs": wiredConfig,
        "src/admin.css": `@import "tailwindcss";\n`,
      });
      expect((await doctor()).code).toBe(0);
    });

    it("spells the command for the folder the script runs in", async () => {
      const web = join(dir, "apps", "my web");
      await project({
        "package.json": `{ "scripts": { "css": "tailwindcss -i 'apps/my web/src/app.css' -o out.css" } }\n`,
        "apps/my web/package.json": `{ "name": "web" }\n`,
        "apps/my web/postcss.config.mjs": wiredConfig,
        "apps/my web/src/app.css": app["src/app.css"],
      });
      const { code, output } = await doctor(web);
      expect(code).toBe(1);
      expect(output).toContain(
        '  tailess emit --content "apps/my web" --out "apps/my web/src/tailess.css"\n',
      );
    });
  });

  describe("beside a tool that takes its plugins from elsewhere", () => {
    const angular = (builder = "@angular/build:application", root = "") =>
      `${JSON.stringify({ projects: { app: { root, architect: { build: { builder } } } } })}\n`;

    it("fails an Angular app wired in a postcss.config.mjs", async () => {
      await project({ "angular.json": angular(), "postcss.config.mjs": wiredConfig });
      const { code, output, body } = await doctor();
      expect(code).toBe(1);
      expect(output).toContain("no .postcssrc.json or postcss.config.json, and those are the only");
      expect(output).toContain(
        "postcss.config.mjs is never read: Angular takes PostCSS plugins from a " +
          "postcss.config.json or a .postcssrc.json alone.",
      );
      expect(output).toContain("Create .postcssrc.json");
      expect(body).toMatchObject({ host: "angular", file: "angular.json", wired: false });
      // Nothing for init to edit, and it left the file nothing reads alone.
      expect((await capture(() => runInit(dir, true))).code).toBe(2);
      expect(await readFile(join(dir, "postcss.config.mjs"), "utf8")).toBe(wiredConfig);
    });

    it("reads the two files Angular does, in its order and then at the workspace's root", async () => {
      await project({ "angular.json": angular(), ".postcssrc.json": wiredJson });
      expect((await doctor()).code).toBe(0);
      await project({ "postcss.config.json": tailwindJson });
      expect((await doctor()).code).toBe(1);

      const app = join(dir, "projects", "site");
      await rm(join(dir, "postcss.config.json"));
      await project({
        "angular.json": angular(undefined, "projects/site"),
        "projects/site/postcss.config.mjs": tailwindOnly,
      });
      const { code, output } = await doctor(app);
      expect(code).toBe(0);
      expect(output).toContain("../../.postcssrc.json, the PostCSS config Angular finds above");
      // Read, though it lists nothing of either: that is no file to say nothing reads.
      await project({ ".postcssrc.json": `{ "plugins": { "autoprefixer": {} } }\n` });
      const bare = await doctor(app);
      expect(bare.code).toBe(1);
      expect(bare.output).toContain(" postcss.config.mjs is never read");
      await rm(join(app, "postcss.config.mjs"));
      expect((await doctor(app)).output).not.toContain("never read");
    });

    it("asks about the projects of an Angular workspace at its root", async () => {
      const build = (builder = "@angular/build:application") => ({
        architect: { build: { builder } },
      });
      const projects = (more: Record<string, unknown> = {}) =>
        `${JSON.stringify({ projects: { a: { root: "projects/a", ...build() }, "a-e2e": { root: "e2e" }, ...more } })}\n`;
      await project({ "angular.json": projects(), "postcss.config.mjs": wiredConfig });
      expect((await doctor()).code).toBe(1);
      // Asked from the project's own folder, which has no config, it names the one above.
      await mkdir(join(dir, "projects", "a"), { recursive: true });
      const { code, output } = await doctor(join(dir, "projects", "a"));
      expect(code).toBe(1);
      expect(output).toContain("../../postcss.config.mjs is never read: Angular takes");

      // One that Vite builds reads it, and so may any package beside them.
      const b = { b: { root: "projects/b", ...build("@analogjs/platform:vite") } };
      await project({ "angular.json": projects(b) });
      expect((await doctor()).code).toBe(0);
      await project({
        "angular.json": projects(),
        "package.json": `{ "workspaces": ["apps/*"] }\n`,
      });
      expect((await doctor()).code).toBe(0);
      await rm(join(dir, "package.json"));
      // Nor is a project asked about by the root's that has one of its own.
      await project({ "projects/a/.postcssrc.json": wiredJson });
      expect((await doctor()).code).toBe(0);
      await rm(join(dir, "projects", "a", ".postcssrc.json"));
      await project({ ".postcssrc.json": wiredJson });
      expect((await doctor()).code).toBe(0);
    });

    it.each([
      ["@angular-builders/custom-webpack:browser", {}],
      ["@nx/angular:webpack-browser", { customWebpackConfig: { path: "webpack.config.js" } }],
      ["@nx/angular:application", { plugins: ["tools/css-plugin.js"] }],
    ])(
      "leaves it to the loaders that a project adds to Angular's build: %s",
      async (builder, options) => {
        const app = { root: "", architect: { build: { builder, options } } };
        await project({
          "angular.json": `${JSON.stringify({ projects: { app } })}\n`,
          "postcss.config.mjs": wiredConfig,
        });
        expect((await doctor()).code).toBe(0);
        // Angular's own two names count all the same.
        await rm(join(dir, "postcss.config.mjs"));
        await project({ "postcss.config.json": wiredJson });
        expect((await doctor()).code).toBe(0);
      },
    );

    it("knows an Nx project that Angular builds, and one of Analog's, which Vite does", async () => {
      const app = join(dir, "apps", "web");
      await project({
        "nx.json": "{}\n",
        "apps/web/project.json": `{ "targets": { "build": { "executor": "@nx/angular:application" } } }\n`,
        "apps/web/postcss.config.mjs": wiredConfig,
      });
      const nx = await doctor(app);
      expect(nx.code).toBe(1);
      expect(nx.body).toMatchObject({ host: "angular", file: "project.json" });

      await project({
        "angular.json": angular("@analogjs/platform:vite"),
        "vite.config.ts": "export default { plugins: [] };\n",
        "postcss.config.mjs": wiredConfig,
      });
      expect((await doctor()).code).toBe(0);
    });

    it("fails a Nuxt app wired in a postcss.config, which Nuxt does not look for", async () => {
      const nuxt = "export default defineNuxtConfig({});\n";
      await project({ "nuxt.config.ts": nuxt, "postcss.config.mjs": wiredConfig });
      const { code, output } = await doctor();
      expect(code).toBe(1);
      expect(output).toContain(
        "postcss.config.mjs is never read: Nuxt takes PostCSS plugins from the `postcss` key",
      );
      // Its webpack builder has postcss-loader, which does. So does Vite where it is told of one.
      for (const option of ['builder: "webpack"', 'vite: { css: { postcss: "./" } }']) {
        await project({ "nuxt.config.ts": `export default defineNuxtConfig({ ${option} });\n` });
        expect((await doctor()).code, option).toBe(0);
      }
    });

    it("fails a Vite app that lists its plugins in css.postcss", async () => {
      await project({
        "vite.config.ts": "export default { css: { postcss: { plugins: [] } } };\n",
        "postcss.config.mjs": wiredConfig,
        "package.json": viteScripts,
      });
      const { code, output } = await doctor();
      expect(code).toBe(1);
      expect(output).toContain(
        "postcss.config.mjs is never read: `css.postcss` lists Vite's PostCSS plugins itself.",
      );
    });

    it("looks where css.postcss says, and does not edit what it finds there", async () => {
      const config = (at: string) => `export default { css: { postcss: ${at} } };\n`;
      await project({
        "vite.config.ts": config('"./config"'),
        "config/postcss.config.mjs": tailwindOnly,
        "postcss.config.mjs": wiredConfig,
        "package.json": viteScripts,
      });
      const { code, output } = await doctor();
      expect(code).toBe(1);
      expect(output).toContain(
        "postcss.config.mjs is never read: `css.postcss` has Vite look in another place.",
      );
      const init = await capture(() => runInit(dir, true));
      expect(init.code).toBe(2);
      expect(await readFile(join(dir, "config", "postcss.config.mjs"), "utf8")).toBe(tailwindOnly);

      await project({
        "config/postcss.config.mjs": wiredConfig,
        "postcss.config.mjs": tailwindOnly,
      });
      for (const at of ['"./config"', 'path.resolve(__dirname, "config/postcss.config.mjs")']) {
        await project({ "vite.config.ts": config(at) });
        expect((await doctor()).code, at).toBe(0);
      }
      // A name says nothing of where, so the config beside it is the one to go by.
      await project({ "vite.config.ts": config("where") });
      expect((await doctor()).code).toBe(1);
    });

    it("finds the config Vite does at the root of a workspace, and none above that", async () => {
      const app = join(dir, "apps", "web");
      await project({
        "package.json": `{ "workspaces": ["apps/*"] }\n`,
        "postcss.config.mjs": wiredConfig,
        "apps/web/package.json": viteScripts,
        "apps/web/vite.config.ts": "export default { plugins: [] };\n",
      });
      const { code, output } = await doctor(app);
      expect(code).toBe(0);
      expect(output).toContain('../../postcss.config.mjs runs "tailess/postcss"');
      await project({ "package.json": "{}\n" });
      expect((await doctor(app)).code).toBe(1);
    });

    it("counts a postcss.config.json for Next.js alone", async () => {
      await project({ "postcss.config.json": wiredJson });
      const { code, output } = await doctor();
      expect(code).toBe(2);
      expect(output).toContain(
        "postcss.config.json is never read: only Next.js and Angular look for a file of that name.",
      );
      await project({ "next.config.mjs": "export default {};\n" });
      expect((await doctor()).code).toBe(0);
    });

    const run = `import postcss from "postcss";\nimport load from "postcss-load-config";\n`;
    it.each([
      ["a package", { "package.json": `{ "devDependencies": { "postcss-cli": "^11.0.0" } }\n` }],
      ["a script", { "package.json": `{ "scripts": { "css": "postcss a.css -o b.css" } }\n` }],
      ["the code in scripts/", { "scripts/css.mjs": run }],
      [
        "the code a script runs",
        {
          "package.json": `{ "scripts": { "css": "node css/build.mjs" } }\n`,
          "css/build.mjs": `import config from "../postcss.config.mjs";\n`,
        },
      ],
      ["a Makefile", { Makefile: "css:\n\tnpx postcss a.css -o b.css\n" }],
    ] satisfies Array<[string, Record<string, string>]>)(
      "reads it all the same where %s runs PostCSS by itself",
      async (_, files) => {
        await project({ "postcss.config.mjs": wiredConfig, ...files });
        await project({ "nuxt.config.ts": "export default defineNuxtConfig({});\n" });
        expect((await doctor()).code).toBe(0);
        await rm(join(dir, "nuxt.config.ts"));
        await project({ "angular.json": angular() });
        expect((await doctor()).code).toBe(0);
      },
    );

    it.each([
      ["a Dockerfile that copies it", { Dockerfile: "COPY package.json postcss.config.mjs ./\n" }],
      [
        "a linter that skips it",
        { "eslint.config.js": `export default ["postcss.config.mjs"];\n` },
      ],
      [
        "a test runner that turns PostCSS off",
        { "vitest.config.ts": "export default { css: { postcss: { plugins: [] } } };\n" },
      ],
      ["a test", { "scripts/css.test.mjs": run }],
      ["a comment", { "scripts/css.mjs": `// import postcss from "postcss";\n` }],
      [
        "an install of it",
        { Makefile: "setup:\n\tnpm i -D @tailwindcss/postcss postcss cssnano\n" },
      ],
    ] satisfies Array<[string, Record<string, string>]>)(
      "takes no word for that from %s",
      async (_, files) => {
        await project({ "angular.json": angular(), "postcss.config.mjs": wiredConfig, ...files });
        expect((await doctor()).code).toBe(1);
      },
    );
  });

  describe("beside webpack or Rspack", () => {
    const rule = (...loaders: string[]) =>
      `module.exports = { module: { rules: [{ test: /\\.css$/, use: ["css-loader", ${loaders.join(", ")}] }] } };\n`;
    const tailwind = '"@tailwindcss/webpack"';
    const postcss = '"postcss-loader"';
    const told = (config: string) =>
      `{ loader: "postcss-loader", options: { postcssOptions: { config: ${config} } } }`;

    it("fails one that compiles Tailwind in a loader and has no postcss-loader", async () => {
      await project({ "webpack.config.js": rule(tailwind), "postcss.config.js": wiredConfig });
      const { code, output, body } = await doctor();
      expect(code).toBe(1);
      expect(output).toContain(
        'webpack.config.js compiles Tailwind with @tailwindcss/webpack and runs no "tailess/postcss"',
      );
      expect(output).toContain("postcss.config.js is never read: no postcss-loader runs here.");
      expect(body).toMatchObject({ host: "webpack", compiles: "@tailwindcss/webpack" });
      expect((await capture(() => runInit(dir, true))).code).toBe(2);
      expect(await readFile(join(dir, "postcss.config.js"), "utf8")).toBe(wiredConfig);
    });

    it.each([
      [
        "a package here has it",
        { "package.json": `{ "dependencies": { "postcss-loader": "8" } }\n` },
      ],
      ["one of its packages brings it", { "yarn.lock": "postcss-loader@^8.0.0:\n" }],
      [
        "a script runs PostCSS",
        { "package.json": `{ "scripts": { "css": "postcss src -d out" } }\n` },
      ],
      [
        "a module of the config's isn't here",
        { "webpack.config.js": `require("./missing");\n${rule(tailwind)}` },
      ],
    ] satisfies Array<[string, Record<string, string>]>)(
      "goes by the postcss.config where %s",
      async (_, files) => {
        await project({
          "webpack.config.js": rule(tailwind),
          "postcss.config.js": wiredConfig,
          ...files,
        });
        const { code, output } = await doctor();
        expect(code).toBe(0);
        expect(output).toContain("check --dist");
      },
    );

    it("reads the config postcss-loader is told to, and none where it is told so", async () => {
      await project({
        "webpack.config.js": rule(told('path.join(__dirname, "etc/postcss.config.js")')),
        "etc/postcss.config.js": wiredConfig,
        "postcss.config.js": tailwindOnly,
      });
      const named = await doctor();
      expect(named.code).toBe(0);
      expect(named.output).toContain(
        "etc/postcss.config.js, the PostCSS config webpack.config.js names, lists",
      );
      await project({ "etc/postcss.config.js": tailwindOnly, "postcss.config.js": wiredConfig });
      expect((await doctor()).code).toBe(1);

      await project({ "webpack.config.js": rule(told("false")) });
      const none = await doctor();
      expect(none.code).toBe(1);
      expect(none.output).toContain("and no postcss.config is read, so");
      expect(none.output).toContain(
        "postcss.config.js is never read: `postcssOptions.config` is false.",
      );
    });

    it("fails a rule that has Tailwind's loader run ahead of postcss-loader", async () => {
      for (const name of ["webpack.config.js", "rspack.config.mjs"]) {
        await project({ [name]: rule(postcss, tailwind), "postcss.config.js": wiredConfig });
        const { code, output, body } = await doctor();
        expect(code, name).toBe(1);
        expect(output).toContain(
          `${name} lists @tailwindcss/webpack after postcss-loader, and loaders run from the last`,
        );
        expect(output).toContain('use: [..., "@tailwindcss/webpack", "postcss-loader"]');
        expect(body).toMatchObject({ host: name.split(".")[0], compiles: "@tailwindcss/webpack" });
        expect((await capture(() => runInit(dir, true))).code).toBe(1);
        await rm(join(dir, name));
      }
    });

    it("passes the other order, and says no more about it", async () => {
      await project({
        "webpack.config.js": rule(tailwind, postcss),
        "postcss.config.js": `module.exports = { plugins: ["tailess/postcss"] };\n`,
      });
      const { code, output } = await doctor();
      expect(code).toBe(0);
      expect(output).toBe("[tailess] postcss.config.js calls the plugin. Nothing to do.");
    });

    it.each([
      ["a condition puts the list together", rule(`dev ? ${postcss} : ${tailwind}`)],
      [
        "they are in rules of their own",
        `module.exports = { module: { rules: [{ use: [${tailwind}] }, { use: [${postcss}] }] } };\n`,
      ],
    ])("leaves the order to the build where %s", async (_, config) => {
      await project({ "webpack.config.js": config, "postcss.config.js": wiredConfig });
      const { code, output } = await doctor();
      expect(code).toBe(0);
      expect(output).toContain("webpack.config.js also loads @tailwindcss/webpack");
      expect(output).toContain("check --dist");
    });
  });
});
