import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import tailwindcss from "@tailwindcss/postcss";
import { build } from "esbuild";
import postcss from "postcss";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "../../src/check/run.js";
import { clearCache } from "../../src/extract/collect.js";
import { clearReported } from "../../src/integration/report.js";
import { hasRule } from "../helpers/css.js";
import { loadVite } from "../helpers/vite.js";

/**
 * The README's recipe for publishing a component library, built for real: a package
 * whose build bundles its source and runs `tailess emit`, and a consumer with no tailess
 * plugin that imports the package's stylesheet.
 *
 * `emit` writes only the classes tailess *builds* — the prefixed ones. The unprefixed
 * literals are left to Tailwind's own scan, which is right in an app and wrong here: a
 * consumer's scan does not read `node_modules`, so every `base` class, every flat variant
 * option and every plain `className` of the library went unstyled in the consumer, with
 * nothing warning either side.
 *
 * The consumer is compiled two ways, because the order of the library's stylesheet matters
 * to only one of them. Tailwind's own `@import` reads one anywhere. Vite inlines `@import`s
 * itself before a `postcss.config` runs, by CSS's rule, and drops one that follows another
 * statement. The README's stylesheet had its `@source` first, and this suite compiled it
 * only Tailwind's way, so the recipe passed here while a Vite consumer with a
 * `postcss.config` got none of the classes tailess builds.
 */

let dir = "";
let ui = "";

/** The library's own build step: `tailess emit` over its source, into its `dist`. */
function emitOptions(): Parameters<typeof run>[0] {
  return {
    command: "emit",
    content: [join(ui, "src")],
    css: undefined,
    dist: undefined,
    cwd: ui,
    strict: false,
    extensions: [],
    ignore: [],
    json: false,
    max: 20,
    out: join(ui, "dist", "tailess.css"),
    watch: false,
    write: false,
  };
}

beforeEach(async () => {
  clearCache();
  clearReported();
  // Inside node_modules so `@import "tailwindcss"` resolves as it would in a project.
  dir = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-lib-"));
  ui = join(dir, "node_modules", "@acme", "ui");
  await mkdir(join(ui, "src"), { recursive: true });
  await writeFile(
    join(ui, "src", "index.ts"),
    `import { match, ss, variants } from "tailess";
export const card = ss({ base: "rounded-xl shadow-lg", md: "p-4", dark: { hover: "bg-black" } });
export const button = variants({
  base: "inline-flex tracking-wide",
  variants: { tone: { brand: "bg-violet-700", danger: { base: "bg-rose-700", md: "px-9" } } },
});
export const label = (size: "sm" | "lg") => match(size, { sm: "text-amber-700", lg: "border-dashed" });
export const plain = "underline decoration-wavy";
`,
  );
  await writeFile(
    join(ui, "package.json"),
    JSON.stringify({
      name: "@acme/ui",
      type: "module",
      exports: { ".": "./dist/index.js", "./styles.css": "./styles.css" },
    }),
  );
  // The library's own build: bundle the source, then emit what tailess builds at runtime.
  await build({
    entryPoints: [join(ui, "src", "index.ts")],
    bundle: true,
    format: "esm",
    external: ["tailess"],
    outfile: join(ui, "dist", "index.js"),
    logLevel: "silent",
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const code = await run(emitOptions());
  expect(code).toBe(0);
  vi.restoreAllMocks();
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/**
 * The consumer's stylesheet. `source(none)` stands in for what a real consumer's scan does
 * with a dependency — it never reads `node_modules`. This fixture lives inside the
 * repository's own `node_modules`, so leaving detection on lets it read the package anyway
 * and proves nothing.
 */
const consumerStylesheet = `@import "tailwindcss" source(none);\n@import "@acme/ui/styles.css";\n`;

/**
 * Compile the consumer's stylesheet with Tailwind reading every `@import` itself, the way
 * `@tailwindcss/vite` does.
 */
async function tailwindReads(): Promise<string> {
  const entry = join(dir, "app.css");
  await writeFile(entry, consumerStylesheet);
  const result = await postcss([tailwindcss({ base: dir, optimize: false })]).process(
    consumerStylesheet,
    { from: entry },
  );
  return result.css;
}

/**
 * Compile it the way Vite does with a `postcss.config`: Vite inlines the `@import`s first,
 * and only then runs Tailwind through PostCSS.
 */
async function viteReads(): Promise<string> {
  const entry = join(dir, "app.css");
  await writeFile(entry, consumerStylesheet);
  const { build } = await loadVite();
  const output = await build({
    root: dir,
    configFile: false,
    logLevel: "silent",
    css: { postcss: { plugins: [tailwindcss({ base: dir, optimize: false })] } },
    build: { write: false, rollupOptions: { input: entry } },
  });
  const bundle = (Array.isArray(output) ? output : [output]) as Array<{
    output: Array<{ fileName: string; source?: string | Uint8Array }>;
  }>;
  const asset = bundle[0]?.output.find((file) => file.fileName.endsWith(".css"));
  return String(asset?.source ?? "");
}

/**
 * The stylesheet the README tells a library to ship at its package root, byte for byte:
 * a test below holds the README to it.
 */
const libraryStylesheet = `@import "./dist/tailess.css"; /* the classes tailess builds at runtime */
@source "./dist";             /* your bundle: every literal class in it */
`;

/** The order the README gave before, with the `@source` first. */
const sourceFirst = `@source "./dist";\n@import "./dist/tailess.css";\n`;

const prefixed = ["md:p-4", "dark:hover:bg-black", "md:px-9"];
const literal = [
  "rounded-xl",
  "shadow-lg",
  "inline-flex",
  "tracking-wide",
  "bg-violet-700",
  "bg-rose-700",
  "text-amber-700",
  "border-dashed",
  "underline",
  "decoration-wavy",
];

describe.each([
  ["Tailwind reads its @imports itself", tailwindReads],
  ["Vite inlines its @imports before a postcss.config runs", viteReads],
])("publishing a component library, when %s", (_, consumerCss) => {
  it("left every unprefixed class unstyled when the stylesheet shipped only the emit", async () => {
    // The old recipe, kept to show what the new one fixes.
    await writeFile(join(ui, "styles.css"), `@import "./dist/tailess.css";\n`);
    const css = await consumerCss();
    for (const cls of prefixed) expect(hasRule(css, cls), cls).toBe(true);
    expect(literal.filter((cls) => hasRule(css, cls))).toEqual([]);
  });

  it("styles every class when the shipped stylesheet also points Tailwind at the bundle", async () => {
    // The documented recipe: the package's stylesheet names its own `dist` as a source,
    // relative to itself, so the consumer's one @import reads the literals as well.
    await writeFile(join(ui, "styles.css"), libraryStylesheet);
    const css = await consumerCss();
    const missing = [...prefixed, ...literal].filter((cls) => !hasRule(css, cls));
    expect(missing).toEqual([]);
  });
});

describe("the order of the library's stylesheet", () => {
  it("is the README's, byte for byte", async () => {
    const readme = await readFile(new URL("../../README.md", import.meta.url), "utf8");
    expect(readme).toContain(libraryStylesheet);
  });

  it("lost every class tailess builds under Vite's @import with the @source first", async () => {
    // The order the README gave. Tailwind's own @import reads the list anyway, which is
    // what hid it: under @tailwindcss/vite every class has its rule.
    await writeFile(join(ui, "styles.css"), sourceFirst);
    const own = await tailwindReads();
    expect([...prefixed, ...literal].filter((cls) => !hasRule(own, cls))).toEqual([]);
    // Vite drops the @import, so the literals arrive through @source and nothing else.
    const vite = await viteReads();
    expect(prefixed.filter((cls) => hasRule(vite, cls))).toEqual([]);
    expect(literal.filter((cls) => !hasRule(vite, cls))).toEqual([]);
  });

  it("is what emit says, at the library's build, when it is the old one", async () => {
    const emit = async (styles: string): Promise<string> => {
      await writeFile(join(ui, "styles.css"), styles);
      const out: string[] = [];
      vi.spyOn(console, "log").mockImplementation(() => {});
      vi.spyOn(console, "error").mockImplementation((message) => void out.push(String(message)));
      expect(await run(emitOptions())).toBe(0);
      vi.restoreAllMocks();
      return out.join("\n");
    };
    expect(await emit(sourceFirst)).toContain(
      "styles.css:2 imports ./dist/tailess.css after @source, and CSS ignores an @import",
    );
    expect(await emit(libraryStylesheet)).toBe("");
  });
});
