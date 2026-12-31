import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import tailwindcss from "@tailwindcss/postcss";
import postcss from "postcss";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../../src/check/run.js";
import { clearCache } from "../../src/extract/collect.js";
import { clearReported } from "../../src/integration/report.js";
import tailess from "../../src/postcss/index.js";
import tailessVite from "../../src/vite/index.js";
import { hasRule } from "../helpers/css.js";
import { loadVite } from "../helpers/vite.js";

/**
 * A project with a stylesheet for its site and one for its admin area, through both plugins,
 * the real Tailwind compiler and `tailess check`. `share.test.ts` has what decides which class
 * goes where, and most of all where none is left out.
 */

const reads = (...folders: string[]): string =>
  `@import "tailwindcss" source(none);\n${folders.map((one) => `@source "${one}";\n`).join("")}`;
const html = (script: string) => `<!doctype html><script type="module" src="${script}"></script>`;
const component = (classes: string, code = ""): string =>
  `import { ss } from "tailess";\n${code}\nexport const cls = ss({ md: "${classes}" });\n`;

const project: Record<string, string> = {
  "package.json": "{}",
  "site.html": html("/src/site/main.tsx"),
  "admin.html": html("/src/admin/main.tsx"),
  "src/site/main.tsx": `import "./site.css"; import "./Hero"; import "../shared/Button";`,
  "src/site/Hero.tsx": component("p-1"),
  "src/site/site.css": reads("./", "../shared"),
  "src/admin/main.tsx": `import "./admin.css"; import "./Table"; import "../shared/Button";`,
  "src/admin/Table.tsx": component("p-2"),
  "src/admin/Users.tsx": component("p-3"),
  "src/admin/admin.css": reads("./", "../shared"),
  "src/shared/Button.tsx": component("p-4"),
};
const site = "src/site/site.css";
const admin = "src/admin/admin.css";

let dir = "";

const write = async (files: Record<string, string>): Promise<void> => {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), text);
  }
};
const posix = (path: string): string => relative(dir, path).split(sep).join("/");

beforeEach(async () => {
  clearCache();
  clearReported();
  // Inside the repository, so that `@import "tailwindcss"` resolves.
  dir = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-e2e-"));
  vi.spyOn(process, "cwd").mockReturnValue(dir);
  await write(project);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

/** Which of `md:p-1` to `md:p-4` have a rule in `css`. */
const styled = (css: string): string[] =>
  ["md:p-1", "md:p-2", "md:p-3", "md:p-4"].filter((cls) => hasRule(css, cls));

describe("tailess/postcss", () => {
  async function build(
    path: string,
    options: Parameters<typeof tailess>[0] = {},
    from = join(dir, path),
  ) {
    const plugins = [tailess(options), tailwindcss({ base: dir })];
    const code = await readFile(join(dir, path), "utf8");
    const { css, messages } = await postcss(plugins).process(code, { from });
    const watched = messages.flatMap(({ type, plugin, file }) =>
      type === "dependency" && plugin === "tailess" ? posix(file as string) : [],
    );
    return { css, watched };
  }

  it("gives each stylesheet the classes of its own pages", async () => {
    expect(styled((await build(site)).css)).toEqual(["md:p-1", "md:p-4"]);
    expect(styled((await build(admin)).css)).toEqual(["md:p-2", "md:p-3", "md:p-4"]);
  });

  it("does the same for a path from the working directory, as Turbopack gives it", async () => {
    expect(styled((await build(site, {}, site)).css)).toEqual(["md:p-1", "md:p-4"]);
  });

  it("knows the <style> of a component by the component, whose name Vite adds to", async () => {
    const style = project[site] as string;
    await write({
      [site]: "",
      "src/site/main.tsx": `import "./App.vue"; import "./Hero"; import "../shared/Button";`,
      "src/site/App.vue": `<style>\n${style}</style>`,
    });
    const from = `${join(dir, "src/site/App.vue")}?vue&type=style&index=0&lang.css`;
    const { css } = await postcss([tailess(), tailwindcss({ base: dir })]).process(style, { from });
    expect(styled(css)).toEqual(["md:p-1", "md:p-4"]);
  });

  it("follows what a page imports from another folder, once that is there", async () => {
    await build(site);
    const imports = `import { cls as table } from "../admin/Table";`;
    await write({ "src/site/Hero.tsx": component("p-1", imports) });
    expect(styled((await build(site)).css)).toEqual(["md:p-1", "md:p-2", "md:p-4"]);
  });

  it("has the bundler watch the files that had a say", async () => {
    expect((await build(site)).watched).toContain(admin);
    // The HTML files as well, when they are not among the scanned ones.
    const { css, watched } = await build(site, { content: [join(dir, "src")] });
    expect(styled(css)).toEqual(["md:p-1", "md:p-4"]);
    expect(watched).toEqual(expect.arrayContaining([admin, "admin.html", "site.html"]));
  });

  it("gives each every class when one page has both", async () => {
    await write({
      "src/site/main.tsx": `${project["src/site/main.tsx"]} import("../admin/main");`,
    });
    for (const path of [site, admin]) {
      const { css, watched } = await build(path);
      expect(styled(css)).toEqual(["md:p-1", "md:p-2", "md:p-3", "md:p-4"]);
      expect(watched).not.toContain(path === site ? admin : site);
    }
  });
});

/** The slice of Vite's dev server the plugin touches. */
function fakeServer() {
  const listeners = new Map<string, (file: string) => void>();
  const emitted: string[] = [];
  return {
    emitted,
    fire: (event: string, path: string) => listeners.get(event)?.(join(dir, path)),
    watcher: {
      on: (event: string, listener: (file: string) => void) => listeners.set(event, listener),
      emit: (_event: string, file: string) => emitted.push(posix(file)),
    },
  };
}

describe("tailess/vite", () => {
  function start(config: Parameters<ReturnType<typeof tailessVite>["configResolved"]>[0] = {}) {
    const plugin = tailessVite();
    plugin.configResolved({ root: dir, cacheDir: join(dir, ".vite"), ...config });
    /** Transform a stylesheet the way Vite does, and read the list it is told to import. */
    const list = async (path: string) => {
      const from = join(dir, path);
      const watched: string[] = [];
      const context = { addWatchFile: (file: string) => void watched.push(posix(file)) };
      const result = await plugin.transform.handler.call(
        context,
        await readFile(from, "utf8"),
        from.split(sep).join("/"),
      );
      const [, sidecar = ""] = /@import "([^"]*tailess\.css)"/.exec(result?.code ?? "") ?? [];
      const file = resolve(dirname(from), sidecar);
      const text = await readFile(file, "utf8");
      const classes = ["md:p-1", "md:p-2", "md:p-3", "md:p-4"].filter((cls) => text.includes(cls));
      return { file, classes, watched };
    };
    return { plugin, list };
  }

  it("gives each stylesheet a list of its own", async () => {
    const { list } = start();
    const [one, other] = [await list(site), await list(admin)];
    expect(one.classes).toEqual(["md:p-1", "md:p-4"]);
    expect(other.classes).toEqual(["md:p-2", "md:p-3", "md:p-4"]);
    expect(one.file).not.toBe(other.file);
    expect(one.watched).toContain(admin);
  });

  it("gives each every class when the build writes one CSS file", async () => {
    const { list } = start({ build: { cssCodeSplit: false } });
    expect((await list(site)).classes).toEqual(["md:p-1", "md:p-2", "md:p-3", "md:p-4"]);
    expect((await start({ build: { cssCodeSplit: true } }).list(site)).classes).toHaveLength(2);
  });

  it("tells the dev server of the stylesheets that need another list, and no others", async () => {
    const { plugin, list } = start();
    const before = await list(site);
    await list(admin);
    const server = fakeServer();
    plugin.configureServer(server);
    const settled = async (count: number) => {
      const deadline = Date.now() + 10_000;
      while (server.emitted.length < count && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return server.emitted.splice(0).sort();
    };
    // The first change is always passed on: what this server has been told is not known yet.
    server.fire("change", "src/shared/Button.tsx");
    expect(await settled(2)).toEqual([admin, site]);

    await write({ "src/admin/Table.tsx": component("p-2 m-2") });
    server.fire("change", "src/admin/Table.tsx");
    expect(await settled(1)).toEqual([admin]);

    // An import across the two is all it takes, and the file stays where Tailwind reads it.
    await write({ "src/site/Hero.tsx": component("p-1", `import "../admin/Table";`) });
    server.fire("change", "src/site/Hero.tsx");
    expect(await settled(1)).toEqual([site]);
    expect(await list(site)).toMatchObject({
      file: before.file,
      classes: ["md:p-1", "md:p-2", "md:p-4"],
    });

    // So is what the other stylesheet says: with nothing named there, each has every class.
    await write({ [admin]: `${reads("./")}@config "./tailwind.config.js";\n` });
    server.fire("change", admin);
    expect(await settled(1)).toEqual([site]);
    expect((await list(site)).classes).toEqual(["md:p-1", "md:p-2", "md:p-3", "md:p-4"]);
  });
});

describe("a Vite build with an HTML file for each area", () => {
  /** The classes in each CSS file it writes. */
  async function built(cssCodeSplit: boolean): Promise<string[][]> {
    // From the real working directory. Before 8, Vite calls esbuild, which leaves a process
    // running in the folder it was called from, and Windows deletes no folder like that. The
    // pages have their full paths for it: Rollup looks for them from there, not from `root`.
    vi.mocked(process.cwd).mockRestore();
    const { build } = await loadVite();
    const output = await build({
      root: dir,
      configFile: false,
      logLevel: "silent",
      css: { postcss: { plugins: [tailwindcss({ base: dir, optimize: false })] as never[] } },
      plugins: [tailessVite()] as never[],
      build: {
        write: false,
        cssCodeSplit,
        rollupOptions: {
          input: ["site.html", "admin.html"].map((page) => join(dir, page)),
          external: ["tailess"],
        },
      },
    });
    const bundle = (Array.isArray(output) ? output : [output]) as Array<{
      output: Array<{ fileName: string; source?: string | Uint8Array }>;
    }>;
    return bundle
      .flatMap(({ output }) => output.filter(({ fileName }) => fileName.endsWith(".css")))
      .map(({ source }) => styled(String(source)))
      .sort();
  }

  it("writes each the classes of its own pages", async () => {
    expect(await built(true)).toEqual([
      ["md:p-1", "md:p-4"],
      ["md:p-2", "md:p-3", "md:p-4"],
    ]);
  });

  it("writes them all when there is one CSS file for both", async () => {
    expect(await built(false)).toEqual([["md:p-1", "md:p-2", "md:p-3", "md:p-4"]]);
  });
});

describe("tailess/vite with a stylesheet that names no files", () => {
  it("leaves the dev server alone when another one changes", async () => {
    await write({ "src/app.css": `@import "tailwindcss";\n`, "src/other.css": ".a {}\n" });
    const plugin = tailessVite();
    plugin.configResolved({ root: dir, cacheDir: join(dir, ".vite") });
    const file = join(dir, "src/app.css").split(sep).join("/");
    const css = await readFile(file, "utf8");
    await plugin.transform.handler.call({ addWatchFile: () => {} }, css, file);
    const server = fakeServer();
    plugin.configureServer(server);
    server.fire("change", "src/other.css");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(server.emitted).toEqual([]);
  });
});

describe("tailess check", () => {
  async function check(extra: Partial<Parameters<typeof run>[0]> = {}) {
    const out: string[] = [];
    for (const method of ["log", "error", "warn"] as const) {
      vi.spyOn(console, method).mockImplementation((text) => void out.push(String(text)));
    }
    const code = await run({
      command: "check",
      content: [],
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

  /** The admin area's Tailwind has no `md`, and the site's has. */
  const noMd = `${project[admin]}@theme { --breakpoint-md: initial; }\n`;

  it("passes when each class has a rule where it is needed", async () => {
    const { code, output } = await check();
    expect([code, output]).toEqual([0, expect.stringContaining("4 runtime-built classes")]);
    expect(output).toContain("2 stylesheets");
  });

  it("fails for a class that only the stylesheet of other pages has a rule for", async () => {
    await write({ [admin]: noMd, "src/shared/Button.tsx": "" });
    const { code, output } = await check();
    expect(code).toBe(1);
    expect(output).toContain("2 of 3 runtime-built classes");
    expect(output).toMatch(/md:p-2\n {4}src\/admin\/Table\.tsx\n {4}"p-2" resolves in src\/admin/);
    expect(output).not.toContain("md:p-1");
    const json = JSON.parse((await check({ json: true })).output.split("\n").at(-1) ?? "");
    expect(json.broken).toEqual([
      { class: "md:p-2", utility: "p-2", files: ["src/admin/Table.tsx"], stylesheet: admin },
      { class: "md:p-3", utility: "p-3", files: ["src/admin/Users.tsx"], stylesheet: admin },
    ]);
  });

  it("says nothing of that when a page may have both", async () => {
    await write({
      [admin]: noMd,
      "src/shared/Button.tsx": "",
      "src/site/main.tsx": `${project["src/site/main.tsx"]} import("../admin/main");`,
    });
    expect((await check()).code).toBe(0);
  });

  it("says nothing of a word that only the other stylesheet takes for a class", async () => {
    // `row` is a class to the site alone, and no more than a name in the admin area.
    await write({
      [site]: `${project[site]}@utility row { display: flex; }\n`,
      "src/admin/Users.tsx": `import { ss } from "tailess";\nss({ md: "row p-3" });\n`,
    });
    expect((await check()).code).toBe(0);
  });

  it("checks the classes of one stylesheet with --css", async () => {
    const { code, output } = await check({ css: site });
    expect([code, output]).toEqual([0, expect.stringContaining("2 runtime-built classes")]);
  });
});
