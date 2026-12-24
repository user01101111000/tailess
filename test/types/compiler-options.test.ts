import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { diagnose } from "../helpers/compiler.js";

/**
 * The published declarations under the compiler settings a consumer may have, not only the
 * strict ones this repository uses.
 *
 * `strictNullChecks` off is TypeScript's own default and where most migrated JavaScript
 * lives. There, `undefined` is assignable to every object type, so a conditional type that
 * asks "was a parent recipe passed?" of a parameter defaulting to `undefined` answers yes —
 * and every `variants()` recipe inherited `Record<string, …>` as its variants. Boolean and
 * numeric props stopped type-checking, a misspelt variant compiled, and the README's
 * `ComponentProps<"button"> & VariantProps<typeof button>` rejected `onClick`.
 */

const dist = (file: string) => fileURLToPath(new URL(`../../dist/${file}`, import.meta.url));
const declarations = dist("index.d.ts");

const fixture = `import { variants, type VariantProps } from "tailess";

export const button = variants({
  base: "rounded",
  variants: {
    tone: { primary: "bg-blue-600", danger: "bg-red-600" },
    disabled: { true: "opacity-50", false: "" },
    cols: { 1: "grid-cols-1", 2: "grid-cols-2" },
  },
  compound: [{ tone: "danger", disabled: true, class: "ring-2" }],
  defaults: { tone: "primary", disabled: false },
});

type NativeButton = { onClick?: () => void; tabIndex?: number; children?: string };
type ButtonProps = NativeButton & VariantProps<typeof button>;

export const props: ButtonProps = { onClick() {}, tabIndex: 0, disabled: true, cols: 2 };
export const cls: string = button({ tone: "danger", disabled: true, cols: 2 });
// @ts-expect-error "tones" is not a variant.
button({ tones: "danger" });
// @ts-expect-error "huge" is not one of tone's options.
button({ tone: "huge" });

declare const radixChecked: boolean | "indeterminate";
export const check = variants({ variants: { checked: { true: "a", false: "b", indeterminate: "c" } } });
export const checked: string = check({ checked: radixChecked });

export function child(parent?: typeof button) {
  return variants({ extend: parent, variants: { size: { sm: "p-1" } }, defaults: parent ? { tone: "primary" } : undefined });
}
export const childClass: string = child(button)({ tone: "danger", size: "sm" });

export const off: string = button({ tone: null, cols: null });
export const plain = variants({ extend: button, defaults: { tone: null } });
export const forOff = variants({ variants: { tone: { a: "p-1" } }, compound: [{ tone: null, class: "p-0" }] });

// @ts-expect-error a recipe without variants takes no props.
variants("flex")({ tone: "danger" });
// @ts-expect-error "hovr" is not a key ss takes.
variants({ variants: { size: { lg: { base: "text-lg", hovr: "underline" } } } });
`;

/** `options` as a tsconfig.json spells them, over the ones every case shares. */
async function compile(options: Record<string, unknown>, source = fixture): Promise<string[]> {
  const dir = await mkdtemp(join(process.cwd(), "node_modules", ".tailess-types-"));
  try {
    await writeFile(join(dir, "button.ts"), source);
    return await diagnose(dir, ["button.ts"], {
      noEmit: true,
      skipLibCheck: true,
      module: "esnext",
      moduleResolution: "bundler",
      target: "es2022",
      paths: {
        tailess: [declarations],
        "tailess/build": [dist("build.d.ts")],
        "tailess/postcss": [dist("postcss/index.d.ts")],
        "tailess/vite": [dist("vite/index.d.ts")],
      },
      ...options,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("variants() under a consumer's compiler options", () => {
  it("has declarations to compile against", () => {
    expect(existsSync(declarations), "build first: this compiles against dist/").toBe(true);
  });

  it("types a recipe the same with strictNullChecks on", async () => {
    expect(await compile({ strict: true })).toEqual([]);
  }, 30_000);

  it("types a recipe the same with strictNullChecks off", async () => {
    expect(await compile({ strict: true, strictNullChecks: false })).toEqual([]);
  }, 30_000);

  it("types a recipe the same with no strictness flags at all", async () => {
    expect(await compile({})).toEqual([]);
  }, 30_000);

  // Where a bare optional key refuses a value that may be explicitly undefined: a parent
  // that may not be passed, `defaults` built from a condition. Each was refused.
  it("types a recipe the same with exactOptionalPropertyTypes on", async () => {
    expect(await compile({ strict: true, exactOptionalPropertyTypes: true })).toEqual([]);
  }, 30_000);

  // Every declaration of every entry, not only what a recipe reaches. A type the compiler
  // does not know is `any` without a word under `skipLibCheck`; with it off, it is named.
  it("has no declaration the compiler cannot read", async () => {
    const entries = `export * from "tailess";
export * as build from "tailess/build";
export { default as postcss } from "tailess/postcss";
export { default as vite } from "tailess/vite";
`;
    const options = { strict: true, skipLibCheck: false, types: [] };
    expect(await compile(options, entries)).toEqual([]);
  }, 30_000);
});
