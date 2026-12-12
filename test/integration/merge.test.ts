import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { extendTailwindMerge, getDefaultConfig, twMerge } from "tailwind-merge";
import { compile } from "tailwindcss";
import { describe, expect, it } from "vitest";
import type { Diagnostic } from "../../src/extract/diagnose.js";
import {
  bare,
  configureLine,
  explainMisreads,
  type Misread,
  mergeDiagnostics,
  mergeExtension,
  misreadClasses,
  tables,
} from "../../src/integration/merge.js";
import { themeDeclsIn, utilitiesIn } from "../../src/integration/theme.js";
import { selectorFor } from "../helpers/css.js";

/**
 * The default merge — `tailwind-merge` as it ships — knows Tailwind's utilities and
 * nothing else, so a class the project's CSS adds is read by the shape of its name:
 * `text-hero` as a text color, `font-heavy` as a font family. Two classes it reads as one
 * group are two it keeps one of, and `cn("text-hero", "text-red-500")` loses the size.
 *
 * Everything the build says about it rests on three tables, and each is checked here
 * against the two things it describes: Tailwind's compiler, for what a class sets, and
 * `tailwind-merge`, for where it files one. A Tailwind or `tailwind-merge` release that
 * moves either fails here rather than in a user's build.
 *
 * The silent half matters more, as it does for every check: a note about a class the
 * merge reads right is a note people learn to scroll past.
 */

const require = createRequire(import.meta.url);
const tailwindIndex = await readFile(
  join(dirname(require.resolve("tailwindcss/package.json")), "index.css"),
  "utf8",
);
const loadStylesheet = async (_id: string, base: string) => ({
  base,
  path: "index.css",
  content: tailwindIndex,
});

/** The properties each class's rules set, as Tailwind compiles them under `css`. */
async function propertiesOf(classes: readonly string[], css = ""): Promise<Map<string, string[]>> {
  const compiler = await compile(`@import "tailwindcss";\n${css}\n`, {
    base: process.cwd(),
    loadStylesheet,
  });
  const out = compiler.build([...classes]);
  const found = new Map<string, string[]>();
  for (const cls of classes) {
    const selector = selectorFor(cls);
    const properties = new Set<string>();
    for (let at = out.indexOf(selector); at !== -1; at = out.indexOf(selector, at + 1)) {
      const open = out.indexOf("{", at);
      let depth = 0;
      let end = open;
      for (; end < out.length; end += 1) {
        if (out[end] === "{") depth += 1;
        else if (out[end] === "}" && --depth === 0) break;
      }
      for (const m of out.slice(open, end).matchAll(/(?:^|[;{])\s*(--?[\w-]+|[a-z][\w-]*)\s*:/g)) {
        properties.add(m[1] as string);
      }
      at = end;
    }
    found.set(cls, [...properties].sort());
  }
  return found;
}

/** A merge that files `probe` in `group`, to ask whether `cls` is in that group too. */
const inGroup = (cls: string, group: string): boolean => {
  const probe = "zz-probe";
  const merge = extendTailwindMerge<string>({ extend: { classGroups: { [group]: [probe] } } });
  return merge(`${cls} ${probe}`) === probe;
};

/** One token in each namespace the build reads, and the class Tailwind makes of it. */
const tokenTheme = `@theme {
  --text-hero: 4rem;
  --shadow-card: 0 1px 2px black;
  --inset-shadow-soft: inset 0 1px 1px black;
  --drop-shadow-glow: 0 0 4px white;
  --text-shadow-glow: 0 0 2px white;
  --font-weight-heavy: 850;
}`;

const misread = (css: string): Misread[] => misreadClasses(themeDeclsIn(css), utilitiesIn(css));
const names = (css: string): string[] => misread(css).map((m) => m.cls);

describe("the tables, against Tailwind and tailwind-merge", () => {
  it("lists what every rival really sets", async () => {
    const compiled = await propertiesOf(tables.rivals.map((r) => r.cls));
    for (const rival of tables.rivals) {
      expect([rival.cls, compiled.get(rival.cls)]).toEqual([rival.cls, [...rival.sets].sort()]);
    }
  });

  it("files an unknown name of each rival's shape with that rival — the misreading itself", () => {
    // The catch-alls: a color takes any value, a font family any name. If a release made
    // the merge leave unknown names alone, every note here would be wrong, so this fails.
    for (const rival of tables.rivals) {
      const shape = rival.cls.replace(/-(?:red-500|sans)$/, "-zzunknown");
      expect([shape, twMerge(`${shape} ${rival.cls}`)]).toEqual([shape, rival.cls]);
    }
  });

  it("lists what each namespace's tokens really set", async () => {
    // The class `tokenTheme` declares in each namespace, by the namespace's variable.
    const samples: Record<string, string> = {
      "text-shadow-": "text-shadow-glow",
      "inset-shadow-": "inset-shadow-soft",
      "drop-shadow-": "drop-shadow-glow",
      "font-weight-": "font-heavy",
      "shadow-": "shadow-card",
      "text-": "text-hero",
    };
    expect(Object.keys(samples).sort()).toEqual(tables.namespaces.map((s) => s.variable).sort());
    const compiled = await propertiesOf(Object.values(samples), tokenTheme);
    for (const space of tables.namespaces) {
      const sample = samples[space.variable] as string;
      expect(sample.startsWith(space.utility)).toBe(true);
      // A text token sets a line height only when the theme gives it one.
      const sets = (compiled.get(sample) ?? []).filter((p) => p !== "line-height");
      expect([sample, sets]).toEqual([sample, [...space.sets].sort()]);
    }
  });

  it("names groups tailwind-merge has, each with a member of its own and the property it files by", async () => {
    const config = getDefaultConfig().classGroups as Record<string, unknown>;
    const compiled = await propertiesOf(tables.groups.map((g) => g.member));
    for (const { group, sets, member } of tables.groups) {
      expect([group, group in config]).toEqual([group, true]);
      expect([member, inGroup(member, group)]).toEqual([member, true]);
      expect([member, compiled.get(member)]).toEqual([member, expect.arrayContaining([sets])]);
    }
    for (const space of tables.namespaces) {
      expect([space.group, space.group in config]).toEqual([space.group, true]);
    }
  });
});

describe("reading what the CSS adds", () => {
  it("reads every @theme custom property in order, resets included", () => {
    expect(themeDeclsIn(`@theme { --text-hero: 4rem; --text-*: initial; --*: initial; }`)).toEqual([
      { name: "text-hero", value: "4rem" },
      { name: "text-*", value: "initial" },
      { name: "*", value: "initial" },
    ]);
  });

  it("reads a static @utility's properties, nested rules included", () => {
    expect(
      utilitiesIn(
        `@utility bg-grid {\n  background-image: url(/grid.svg);\n  &:hover { Background-Size: 2rem }\n  @media (hover: hover) { --tw-x: 1 }\n}`,
      ),
    ).toEqual([
      {
        name: "bg-grid",
        properties: ["background-image", "background-size", "--tw-x"],
        applies: [],
      },
    ]);
  });

  it("reads what a @utility applies", () => {
    expect(utilitiesIn(`@utility text-display { @apply text-5xl font-bold; }`)).toEqual([
      { name: "text-display", properties: [], applies: ["text-5xl", "font-bold"] },
    ]);
  });

  it("leaves out a functional @utility, a commented one and one in a string", () => {
    expect(
      utilitiesIn(
        `@utility tab-* { tab-size: --value(integer); }\n/* @utility bg-x { color: red } */\n.a { content: "@utility bg-y { color: red }" }`,
      ),
    ).toEqual([]);
  });

  it("reads nothing past a @config, as the rest of the theme check does", () => {
    expect(themeDeclsIn(`@config "./tailwind.config.js";\n@theme { --text-hero: 4rem; }`)).toEqual(
      [],
    );
    expect(utilitiesIn(`@config "./t.js";\n@utility bg-grid { background-image: none; }`)).toEqual(
      [],
    );
  });
});

describe("which classes the default merge misreads", () => {
  it("finds a token in every namespace whose names it reads as another group's", () => {
    expect(misread(tokenTheme)).toEqual([
      expect.objectContaining({ cls: "text-hero", group: "font-size", rival: "text-red-500" }),
      expect.objectContaining({ cls: "shadow-card", group: "shadow", rival: "shadow-red-500" }),
      expect.objectContaining({ cls: "inset-shadow-soft", group: "inset-shadow" }),
      expect.objectContaining({ cls: "drop-shadow-glow", group: "drop-shadow" }),
      expect.objectContaining({ cls: "text-shadow-glow", group: "text-shadow" }),
      expect.objectContaining({ cls: "font-heavy", group: "font-weight", rival: "font-sans" }),
    ]);
  });

  it("says what it is taken for and what it really sets", () => {
    expect(misread(`@theme { --text-hero: 4rem; --font-weight-heavy: 850; }`)).toEqual([
      expect.objectContaining({ readsAs: "a text color", sets: ["font-size"] }),
      expect.objectContaining({ readsAs: "a font family", sets: ["font-weight"] }),
    ]);
  });

  it("says nothing about a token whose name it reads right", () => {
    // T-shirt sizes and Tailwind's own names are font sizes, shadows and weights to it; a
    // color is a color, a font family a font family.
    const css = `@theme {
      --text-2xs: 0.625rem; --text-base: 1rem; --text-3xl: 2rem;
      --shadow-3xl: 0 0 9px black; --drop-shadow-2xs: 0 0 1px black;
      --font-weight-bold: 700; --font-weight-black: 900;
      --color-hero: red; --font-display: "Inter"; --radius-card: 1rem; --spacing-gutter: 2rem;
    }`;
    expect(names(css)).toEqual([]);
  });

  it("does not read a token's sub-key as a token", () => {
    expect(names(`@theme { --text-2xs: 1px; --text-2xs--line-height: 1.2; }`)).toEqual([]);
  });

  it("forgets a token the theme removes, and keeps one it re-declares after", () => {
    expect(names(`@theme { --text-hero: 4rem; --text-hero: initial; }`)).toEqual([]);
    expect(names(`@theme { --text-hero: 4rem; --text-*: initial; }`)).toEqual([]);
    expect(names(`@theme { --text-hero: 4rem; --*: initial; }`)).toEqual([]);
    expect(names(`@theme { --text-hero: 4rem; --text-h-*: initial; }`)).toEqual([]);
    expect(names(`@theme { --text-*: initial; --text-hero: 4rem; }`)).toEqual(["text-hero"]);
  });

  it("leaves the text shadows alone when the font sizes are reset, as Tailwind does", () => {
    expect(names(`@theme { --text-shadow-glow: 0 0 2px; --text-*: initial; }`)).toEqual([
      "text-shadow-glow",
    ]);
    expect(names(`@theme { --font-weight-heavy: 850; --font-*: initial; }`)).toEqual([
      "font-heavy",
    ]);
  });

  it("finds a @utility filed under a color it does not set", () => {
    const css = [
      "@utility bg-grid { background-image: url(/grid.svg); background-size: 2rem; }",
      "@utility border-hairline { border-width: 0.5px; }",
    ].join("\n");
    expect(misread(css)).toEqual([
      expect.objectContaining({ cls: "bg-grid", group: "bg-image", readsAs: "a background color" }),
      expect.objectContaining({ cls: "border-hairline", group: "border-w" }),
    ]);
  });

  it("files a typography preset by its font size, however its properties are ordered", () => {
    expect(
      misread(
        `@utility text-display { line-height: 1; letter-spacing: -0.02em; font-size: 3rem; }`,
      ),
    ).toEqual([expect.objectContaining({ cls: "text-display", group: "font-size" })]);
  });

  it("files an @apply-only @utility by what it applies", () => {
    expect(misread(`@utility text-display { @apply text-5xl font-bold tracking-tight; }`)).toEqual([
      expect.objectContaining({
        cls: "text-display",
        group: "font-size",
        sets: [],
        applies: ["text-5xl", "font-bold", "tracking-tight"],
      }),
    ]);
  });

  it("counts a misread token a @utility applies as what it really is", () => {
    expect(
      misread(`@theme { --text-hero: 4rem; }\n@utility text-title { @apply text-hero font-bold; }`),
    ).toEqual([
      expect.objectContaining({ cls: "text-hero" }),
      expect.objectContaining({ cls: "text-title", group: "font-size", sets: ["font-size"] }),
    ]);
  });

  it("gives a @utility that sets nothing a group covers no group, for one of its own", () => {
    expect(misread(`@utility font-tabular { font-variant-numeric: tabular-nums; }`)).toEqual([
      expect.objectContaining({ cls: "font-tabular", group: undefined, readsAs: "a font family" }),
    ]);
  });

  it("says nothing about a @utility that sets the group's own property too", () => {
    // A gradient text sets `color: transparent`: a color after it replacing it is what a
    // color does, and the merge reads it right enough.
    const css = [
      "@utility text-gradient { color: transparent; background-clip: text; background-image: linear-gradient(red, blue); }",
      "@utility bg-glass { background: rgb(255 255 255 / 0.1); backdrop-filter: blur(8px); }",
      "@utility border-soft { border: 1px solid; }",
      "@utility border-t-accent { border-top-color: red; }",
      "@utility border-t-soft { border-top: 1px solid; }",
      "@utility text-strong { @apply text-red-600 font-bold; }",
      "@utility font-brand { font-family: Inter; }",
      "@utility text-reset { all: unset; }",
    ].join("\n");
    expect(names(css)).toEqual([]);
  });

  it("says nothing about a @utility whose name it does not file with a color at all", () => {
    const css = [
      "@utility scrollbar-none { scrollbar-width: none; }",
      "@utility rounded-card { border-radius: 1rem; }",
      "@utility content-auto { content-visibility: auto; }",
      "@utility tab-4 { tab-size: 4; }",
      "@utility bg-empty { }",
    ].join("\n");
    expect(names(css)).toEqual([]);
  });

  it("reads a @utility written twice as one class", () => {
    expect(
      misread(`@utility text-x { color: red; }\n@utility text-x { font-size: 2rem; }`),
    ).toEqual([]);
  });
});

describe("the line that fixes it", () => {
  const all = [
    tokenTheme,
    "@utility bg-grid { background-image: url(/grid.svg); }",
    "@utility border-hairline { border-width: 0.5px; }",
    "@utility text-display { @apply text-5xl font-bold; }",
    "@utility font-tabular { font-variant-numeric: tabular-nums; }",
  ].join("\n");

  it("keeps both of every pair the default merge cut down to one", () => {
    const found = misread(all);
    expect(found).toHaveLength(10);
    const { extend } = mergeExtension(found);
    const merge = extendTailwindMerge<string>({ extend });
    for (const { cls, rival } of found) {
      expect(twMerge(`${cls} ${rival}`)).toBe(rival);
      expect(merge(`${cls} ${rival}`)).toBe(`${cls} ${rival}`);
    }
  });

  it("files each class with its real group, where a later one of that group replaces it", () => {
    const merge = extendTailwindMerge<string>({ extend: mergeExtension(misread(all)).extend });
    expect(merge("text-hero text-sm")).toBe("text-sm");
    expect(merge("text-sm text-hero")).toBe("text-hero");
    expect(merge("shadow-card shadow-md")).toBe("shadow-md");
    expect(merge("font-heavy font-bold")).toBe("font-bold");
    expect(merge("bg-grid bg-none")).toBe("bg-none");
    expect(merge("border-hairline border-2")).toBe("border-2");
    expect(merge("text-display text-sm")).toBe("text-sm");
  });

  it("writes the configure() call out, quoting only the keys that need it", () => {
    expect(configureLine(misread(`@theme { --text-hero: 4rem; --shadow-card: 0 0 1px; }`))).toBe(
      'configure({ merge: extendTailwindMerge({ extend: { classGroups: { "font-size": ["text-hero"], shadow: ["shadow-card"] } } }) })',
    );
  });

  it("passes a group of a class's own as the type parameter TypeScript needs", () => {
    const found = misread(
      `@theme { --text-hero: 4rem; }\n@utility font-tabular { font-variant-numeric: tabular-nums; }`,
    );
    expect(mergeExtension(found).own).toEqual(["font-tabular"]);
    expect(configureLine(found)).toBe(
      'configure({ merge: extendTailwindMerge<"font-tabular">({ extend: { classGroups: { "font-size": ["text-hero"], "font-tabular": ["font-tabular"] } } }) })',
    );
  });
});

describe("the note", () => {
  it("names each class with its reading, and the line to paste — as a note", () => {
    const [note, ...rest] = mergeDiagnostics(
      misread(`@theme { --text-hero: 4rem; --text-display: 6rem; --font-weight-heavy: 850; }`),
    );
    expect(rest).toEqual([]);
    expect(note).toMatchObject({ kind: "merge-misread", informational: true });
    expect(note?.message).toContain(
      'misreads classes your CSS adds: "text-hero" and "text-display" as a text color, "font-heavy" as a font family.',
    );
    expect(note?.message).toContain('So cn("text-hero", "text-red-500") keeps only "text-red-500"');
    expect(note?.message).toContain(
      'configure({ merge: extendTailwindMerge({ extend: { classGroups: { "font-size": ["text-hero", "text-display"], "font-weight": ["font-heavy"] } } }) })',
    );
    expect(note?.message).not.toContain("plain JavaScript");
  });

  it("says how to write a type parameter in JavaScript, only when it has one", () => {
    const [note] = mergeDiagnostics(misread(`@utility font-tabular { font-variant-numeric: x; }`));
    expect(note?.message).toContain('extendTailwindMerge<"font-tabular">');
    expect(note?.message).toContain("In plain JavaScript, leave out the <…>");
  });

  it("says nothing when the project hands configure() a merge of its own", () => {
    expect(mergeDiagnostics(misread(tokenTheme), true)).toEqual([]);
  });

  it("says nothing when nothing is misread", () => {
    expect(mergeDiagnostics([])).toEqual([]);
  });
});

describe("a class dropped in the same string", () => {
  const found = misread(
    `@theme { --text-hero: 4rem; --text-display: 6rem; }\n@utility text-balanced { text-wrap: balance; }`,
  );
  const dead = (dropped: string, winner?: string): Diagnostic => ({
    kind: "dead-class",
    message: `"${dropped}" never reaches the element. Drop the unused one.`,
    classes: { dropped, winner },
  });

  it("says the merge misread the dropped class, rather than call it unused", () => {
    const [d] = explainMisreads([dead("text-hero", "text-red-500")], found);
    expect(d?.kind).toBe("dead-class");
    expect(d?.message).toBe(
      '"text-hero" never reaches the element — the default merge reads it as a text color, so ' +
        '"text-red-500" replaces it in the same string, though in your CSS it sets font-size. ' +
        "Hand configure() a merge that knows it — the build's note about your CSS lists every " +
        "class like it, with the line to paste.",
    );
  });

  it("says the merge misread the class that won, when that is the one", () => {
    const [d] = explainMisreads([dead("md:text-red-500", "md:text-hero")], found);
    expect(d?.message).toContain(
      '"md:text-red-500" never reaches the element — the default merge reads "md:text-hero" as a text color',
    );
    expect(d?.message).toContain('though in your CSS "md:text-hero" sets font-size');
  });

  it("explains two misread classes of different groups", () => {
    const [d] = explainMisreads([dead("text-hero", "text-balanced")], found);
    expect(d?.message).toContain("reads it as a text color");
  });

  it("leaves a real conflict as it is: two font sizes, or two Tailwind colors", () => {
    const real = [dead("text-hero", "text-display"), dead("text-red-500", "text-blue-500")];
    expect(explainMisreads(real, found)).toEqual(real);
  });

  it("leaves every other finding as it is", () => {
    const others: Diagnostic[] = [
      { kind: "dead-class", message: "and 3 more problems in this file, not listed." },
      { kind: "empty-range", message: "…" },
      dead("text-hero"),
    ];
    expect(explainMisreads(others, found)).toEqual(others);
  });
});

describe("taking the variants off a class", () => {
  it("keeps what is inside brackets and parentheses", () => {
    expect(bare("md:hover:text-hero")).toBe("text-hero");
    expect(bare("text-hero!")).toBe("text-hero");
    expect(bare("!text-hero")).toBe("text-hero");
    expect(bare("tw:md:text-hero")).toBe("text-hero");
    expect(bare("[&:hover]:bg-[url(a:b)]")).toBe("bg-[url(a:b)]");
    expect(bare("supports-(display:grid):grid")).toBe("grid");
  });
});

describe("tailess/build", () => {
  it("gives an integration of its own the note the plugins print, in three calls", async () => {
    const build = await import("../../src/build.js");
    const css = `@import "tailwindcss";\n@theme { --text-hero: 4rem; }\n@utility bg-grid { background-size: 1rem; }`;
    const theme = await build.collectTheme(css, join(process.cwd(), "app.css"));
    const misread = build.misreadClasses(theme.tokens, theme.utilities);
    expect(build.mergeDiagnostics(misread, false)).toEqual(
      mergeDiagnostics(misreadClasses(themeDeclsIn(css), utilitiesIn(css))),
    );
    expect(build.mergeDiagnostics(misread, true)).toEqual([]);
    const [explained] = build.explainMisreads(
      [
        {
          kind: "dead-class",
          message: "…",
          classes: { dropped: "text-hero", winner: "text-red-500" },
        },
      ],
      misread,
    );
    expect(explained?.message).toContain("reads it as a text color");
  });
});
