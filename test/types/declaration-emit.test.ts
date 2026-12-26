import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { atLeast, diagnose } from "../helpers/compiler.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
const built = existsSync(join(root, "dist", "postcss", "index.d.cts"));

/** A project that has the package installed, for as long as `work` takes. */
async function inProject<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(root, "node_modules", ".tailess-emit-"));
  try {
    await mkdir(join(dir, "node_modules"));
    await symlink(root, join(dir, "node_modules", "tailess"), "junction");
    return await work(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Compile `source` as `file`, writing its declarations to `out/`; what the compiler reports. */
async function emit(
  dir: string,
  file: string,
  source: string,
  options: Record<string, unknown> = {},
): Promise<string[]> {
  await writeFile(join(dir, file), source);
  return await diagnose(dir, [file], {
    declaration: true,
    emitDeclarationOnly: true,
    outDir: join(dir, "out"),
    rootDir: dir,
    strict: true,
    skipLibCheck: true,
    module: "nodenext",
    moduleResolution: "nodenext",
    target: "es2022",
    types: [],
    ...options,
  });
}

/**
 * A consumer's declaration emit over values that hold a tailess plugin.
 *
 * A typed `postcss.config.ts` in a `composite` project, or a shared config package that
 * exports the plugin, failed to build its declarations: the PostCSS plugin's return type
 * was a private `Plugin` interface, which the consumer's `.d.ts` cannot name — "Default
 * export of the module has or is using private name 'Plugin'". The Vite one was fine,
 * because `TailessVitePlugin` is exported.
 */
describe.runIf(built)("declaration emit over a tailess plugin", () => {
  const esm = `import tailessPostcss from "tailess/postcss";
import tailessVite from "tailess/vite";
export default { plugins: [tailessPostcss()] };
export const postcss = tailessPostcss();
export const vite = tailessVite();
`;
  const cjs = `import tailessPostcss = require("tailess/postcss");
import tailessVite = require("tailess/vite");
export const config = { plugins: [tailessPostcss()] };
export const vite = tailessVite();
`;

  it("names the plugins' types from an ES module config", async () => {
    expect(await inProject((dir) => emit(dir, "config.mts", esm))).toEqual([]);
  });

  it("names them from a CommonJS one, through the export = declarations", async () => {
    expect(await inProject((dir) => emit(dir, "config.cts", cjs))).toEqual([]);
  });
});

/**
 * The same over recipes, which is what a design system publishes: its apps read the
 * emitted `.d.ts`, never the source. A recipe's type is built from ones the package does
 * not export, and the compiler has to spell each of those out for the app to have it.
 */
describe.runIf(built)("declaration emit over exported recipes", () => {
  const recipes = `import { variants } from "tailess";
export const button = variants({
  base: { base: "rounded", hover: "shadow-md" },
  variants: { tone: { primary: "bg-blue-600", danger: "bg-red-600" }, loading: { true: "opacity-70" } },
  defaults: { tone: "primary" },
});
export const brand = variants({ extend: button, variants: { tone: { brand: "bg-violet-600" } } });
export const card = variants({
  slots: { root: { base: "rounded-lg", md: "p-8" }, title: "font-semibold" },
  variants: { size: { sm: { root: "p-3" }, lg: { root: "p-5", title: "text-xl" } } },
});
export const dialog = variants({ extend: card, slots: { close: "size-4" } });
export const plain = variants("flex");
`;
  const app = `import type { VariantProps } from "tailess";
import { brand, button, card, dialog, plain } from "./out/recipes.mjs";
export const props: VariantProps<typeof brand> = { tone: "brand", loading: true };
export const cls: string = brand(props, "mt-2") + brand({ tone: "danger" }) + plain();
export const parts: Record<"root" | "title" | "close", string> = dialog({ size: "lg" }, { close: "mt-2" });
// @ts-expect-error the tone is the child's, not its parent's.
button({ tone: "brand" });
// @ts-expect-error the same for a part.
card().close;
// @ts-expect-error the parent has no such size.
dialog({ size: "xl" });
// @ts-expect-error a recipe without variants takes no props.
plain({ tone: "danger" });
`;

  it("gives an app every option and part back", async () => {
    await inProject(async (dir) => {
      expect(await emit(dir, "recipes.mts", recipes)).toEqual([]);
      expect(await emit(dir, "app.mts", app, { skipLibCheck: false })).toEqual([]);
    });
  });

  // The example itself, since its reader has the option on and nothing else to go by. The
  // option is 5.5's; before it, the written types are only types.
  it("takes the types the README writes out for isolatedDeclarations", async () => {
    const readme = await readFile(join(root, "README.md"), "utf8");
    const from = readme.indexOf("#### With `isolatedDeclarations`");
    const section = readme.slice(from, readme.indexOf("\n#### ", from + 1));
    const example = [...section.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]).join("\n");
    expect(example).toContain("SlottedComponent<");
    expect(example).toContain("VariantComponent<{");
    expect(example).toContain("VariantComponent<typeof ");
    const options = atLeast(5, 5) ? { isolatedDeclarations: true } : {};
    expect(await inProject((dir) => emit(dir, "recipes.mts", example, options))).toEqual([]);
  });
});
