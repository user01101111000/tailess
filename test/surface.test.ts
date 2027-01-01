import { readFile } from "node:fs/promises";
import { describe, expect, expectTypeOf, it } from "vitest";
import * as build from "../src/build.js";
import { commands } from "../src/check/result.js";
import { help, parse } from "../src/check/run.js";
import type {
  ConfigureOptions,
  SlotDefaults,
  SlottedConfig,
  SlottedGroups,
  VariantGroups,
  VariantsConfig,
} from "../src/index.js";
import * as tailess from "../src/index.js";
import type { TailessPostcssOptions } from "../src/postcss/index.js";
import * as postcss from "../src/postcss/index.js";
import type { TailessViteOptions } from "../src/vite/index.js";
import * as vite from "../src/vite/index.js";

/**
 * The names tailess keeps, written down. The README's Versioning says that one of them goes in
 * a major alone, and "What counts as stable" in CONTRIBUTING.md which bump a change takes.
 *
 * Every list is compared whole, so a new name fails too: whoever adds one sees here that it is
 * to stay. Put it on its list. If one has to come *off* for a test to pass, the change is a
 * major. Somebody's component, config or script goes by that name.
 */

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), "utf8");

/** The types a module exports, off its source: at run time there is nothing left of them. */
async function typesOf(path: string): Promise<string[]> {
  const source = await read(path);
  const listed = [...source.matchAll(/^export type \{([^}]*)\}/gm)].flatMap(([, names = ""]) =>
    names.split(",").map((name) => name.trim()),
  );
  const declared = [...source.matchAll(/^export (?:interface|type) (\w+)/gm)].map(
    ([, name]) => name,
  );
  return [...listed, ...declared].filter((name): name is string => Boolean(name)).sort();
}

describe("what can be imported", () => {
  it("is these four entries, and the binary", async () => {
    const manifest = JSON.parse(await read("package.json"));
    expect(Object.keys(manifest.exports)).toEqual([
      ".",
      "./build",
      "./postcss",
      "./vite",
      // Some tools read a package's own manifest this way.
      "./package.json",
    ]);
    // `require("tailess/…")` has to go on working beside `import`.
    for (const entry of ["./build", "./postcss", "./vite", "."]) {
      expect(Object.keys(manifest.exports[entry]), entry).toEqual(["import", "require"]);
    }
    expect(Object.keys(manifest.bin)).toEqual(["tailess"]);
  });

  it("from tailess, is these helpers and lists", () => {
    expect(Object.keys(tailess).sort()).toEqual([
      "aria",
      "between",
      "checkStyles",
      "cn",
      "configure",
      "container",
      "containerKeys",
      "data",
      "group",
      "has",
      "inside",
      "match",
      "maxContainerKeys",
      "maxScreenKeys",
      "notHas",
      "notSupports",
      "nth",
      "nthLast",
      "nthLastOfType",
      "nthOfType",
      "on",
      "peer",
      "resetWarnings",
      "responsive",
      "screenKeys",
      "screens",
      "ss",
      "stateKeys",
      "supports",
      "until",
      "variants",
      "vars",
      "withPrefix",
    ]);
  });

  it("from tailess, is these types", async () => {
    expect(await typesOf("src/index.ts")).toEqual([
      "AnyContainerKey",
      "ClassArg",
      "ClassValue",
      "CompoundRule",
      "ConfigureOptions",
      "ContainerKey",
      "CssVarInput",
      "CssVarName",
      "CssVars",
      "CustomKeys",
      "ElementStateKey",
      "GroupStateKey",
      "HasStateKey",
      "InStateKey",
      "MaxContainerKey",
      "MaxScreenKey",
      "NegatableStateKey",
      "NotStateKey",
      "NthValue",
      "PeerStateKey",
      "ResponsiveMap",
      "ScreenKey",
      "SlotDefaults",
      "SlotValue",
      "SlottedComponent",
      "SlottedConfig",
      "SlottedGroups",
      "SsArg",
      "SsInput",
      "SsKey",
      "SsValue",
      "StandaloneStateKey",
      "StateKey",
      "TailessSettings",
      "VariantComponent",
      "VariantGroups",
      "VariantOptions",
      "VariantProps",
      "VariantsConfig",
    ]);
  });

  it("from tailess/build, is this", async () => {
    // Before one goes on, think of the caller it is for: the entry had 29, and most were parts
    // that tailess itself is made of.
    expect(Object.keys(build).sort()).toEqual([
      "buildPrelude",
      "clearCache",
      "collect",
      "defaultExtensions",
      "diagnose",
      "diagnoseStylesheet",
      "extractClasses",
      "hasRule",
      "isTailwindEntry",
      "reportDiagnostics",
    ]);
    expect(await typesOf("src/build.ts")).toEqual([
      "CollectOptions",
      "CollectResult",
      "Diagnostic",
      "DiagnosticMode",
      "EntryOptions",
      "FileDiagnostic",
      "PreludeOptions",
    ]);
  });

  it("from each plugin's entry, is the plugin and its two types", async () => {
    // Nothing but a default: a second name turns `module.exports` into a namespace, and a
    // PostCSS config that names the plugin as a string is given that.
    expect(Object.keys(vite)).toEqual(["default"]);
    expect(Object.keys(postcss)).toEqual(["default"]);
    expect(await typesOf("src/vite/index.ts")).toEqual(["TailessViteOptions", "TailessVitePlugin"]);
    expect(await typesOf("src/postcss/index.ts")).toEqual([
      "TailessPostcssOptions",
      "TailessPostcssPlugin",
    ]);
  });
});

describe("the versions tailess works with", () => {
  it("start at these, and the README says so", async () => {
    const { engines, peerDependencies } = JSON.parse(await read("package.json"));
    expect(engines).toEqual({ node: ">=22.12" });
    expect(peerDependencies).toEqual({ tailwindcss: "^4.1.0" });
    const readme = await read("README.md");
    expect(readme).toContain("| **Tailwind CSS** | v4.1 or later ");
    // `readme.test.ts` holds these three to the versions CI has, and `browsers.test.ts` the
    // last one to what the runtime needs.
    expect(readme).toContain("| **Node** | 22.12+ ");
    expect(readme).toContain("| **TypeScript** | 5.0+ ");
    expect(readme).toContain("| **Vite** | 5.2 or later");
    expect(readme).toContain(": Chrome 111, Safari 16.4, Firefox 128 and later.");
  });
});

describe("the names inside an object", () => {
  // Nothing of these is left at run time: `npm run typecheck` is what holds them.
  it("that a helper takes are these", () => {
    expectTypeOf<keyof ConfigureOptions>().toEqualTypeOf<"keys" | "merge" | "onWarn" | "prefix">();
    type InBoth =
      | "compound"
      | "compoundVariants"
      | "defaults"
      | "defaultVariants"
      | "extend"
      | "variants";
    expectTypeOf<keyof VariantsConfig<VariantGroups>>().toEqualTypeOf<"base" | InBoth>();
    type Slotted = SlottedConfig<SlotDefaults, SlottedGroups<SlotDefaults>>;
    expectTypeOf<keyof Slotted>().toEqualTypeOf<"slots" | InBoth>();
  });

  it("that tailess/build takes and gives are these", () => {
    expectTypeOf<keyof build.CollectOptions>().toEqualTypeOf<
      "extensions" | "ignore" | "provenance" | "roots"
    >();
    expectTypeOf<keyof build.CollectResult>().toEqualTypeOf<
      | "classes"
      | "configures"
      | "diagnostics"
      | "extensions"
      | "files"
      | "folders"
      | "keys"
      | "ownMerge"
      | "prefixes"
      | "roots"
      | "sources"
      // Internal, and left out of what is published.
      | "linked"
    >();
    expectTypeOf<keyof build.EntryOptions>().toEqualTypeOf<"resolve">();
    expectTypeOf<keyof build.PreludeOptions>().toEqualTypeOf<"configures">();
    expectTypeOf<build.DiagnosticMode>().toEqualTypeOf<"error" | "off" | "warn">();
  });

  it("that say what a diagnostic is are these", () => {
    expectTypeOf<keyof build.FileDiagnostic>().toEqualTypeOf<
      // The last one is internal too.
      "file" | "informational" | "kind" | "message" | "classes"
    >();
    // `check --json` answers with these as well, and a script may leave one kind out.
    expectTypeOf<build.Diagnostic["kind"]>().toEqualTypeOf<
      | "blank-prefix"
      | "bucket-as-dictionary"
      | "dead-class"
      | "dynamic-value"
      | "empty-range"
      | "merge-misread"
      | "renamed-import"
      | "spaced-prefix"
      | "theme-drift"
      | "uncarried-class"
      | "unconfigured-prefix"
      | "unusable-query"
    >();
  });
});

describe("the options of the plugins", () => {
  // `npm run typecheck` is what holds these two to the types.
  const shared = ["content", "diagnostics", "extensions", "ignore"] as const;
  const postcssOnly = ["cacheDir"] as const;

  it("are these, and the README's table has each of them", async () => {
    expectTypeOf<keyof TailessViteOptions>().toEqualTypeOf<(typeof shared)[number]>();
    expectTypeOf<keyof TailessPostcssOptions>().toEqualTypeOf<
      (typeof shared)[number] | (typeof postcssOnly)[number]
    >();
    const readme = await read("README.md");
    const table = readme.slice(readme.indexOf("| Option | Default |")).split("\n\n")[0] as string;
    const rows = [...table.matchAll(/^\| `(\w+)`/gm)].map(([, name]) => name);
    expect(rows.sort()).toEqual([...shared, ...postcssOnly].sort());
  });
});

describe("the commands", () => {
  const forAll = ["--help", "--json", "--version"];
  const flags = {
    check: ["--content", "--css", "--dist", "--extensions", "--ignore", "--max", "--strict"],
    doctor: [],
    emit: ["--content", "--extensions", "--ignore", "--out", "--watch"],
    init: ["--write"],
  } as const;

  it("are these four, and `check` is the one a bare `tailess` runs", () => {
    expect([...commands].sort()).toEqual(Object.keys(flags));
    expect(parse([])).toMatchObject({ command: "check", max: 20, strict: false, json: false });
    expect([parse(["-h"]), parse(["-v"])]).toEqual(["help", "version"]);
  });

  it("each take these flags, and no other", async () => {
    const every = [...new Set([...forAll, ...Object.values(flags).flat()])];
    const value: Record<string, string> = { "--max": "3" };
    const bare = ["--help", "--json", "--strict", "--version", "--watch", "--write"];
    for (const [command, own] of Object.entries(flags)) {
      const taken = every.filter((flag) => {
        const args = [command, flag, ...(bare.includes(flag) ? [] : [value[flag] ?? "src"])];
        // `--watch` keeps the file of `--out` up to date, so it is nothing without one.
        if (flag === "--watch") args.push("--out", "a.css");
        try {
          parse(args);
          return true;
        } catch {
          return false;
        }
      });
      expect(taken.sort(), command).toEqual([...forAll, ...own].sort());
    }
    // The help knows of all of them and of none beside, and so does the README of `check`'s.
    const inHelp = [...help.matchAll(/^ {2}(--[a-z]+)/gm)].map(([, flag]) => flag);
    expect(inHelp.sort()).toEqual(every.sort());
    const inReadme = [...(await read("README.md")).matchAll(/^\| `(--[a-z]+)/gm)];
    expect(inReadme.map(([, flag]) => flag).sort()).toEqual(
      [...flags.check, "--json", "--version"].sort(),
    );
  });
});
