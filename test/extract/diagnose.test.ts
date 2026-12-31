import { describe, expect, it } from "vitest";
import {
  callsConfigureMerge,
  configuredPrefixes,
  configuresMerge,
  configuresRender,
  declaredKeys,
  diagnose,
  diagnosticsIn,
  linksOf,
} from "../../src/extract/diagnose.js";
import { sourceOf } from "../../src/extract/names.js";

/**
 * These run on every file in a consumer's project, on every build. A false positive
 * is therefore worse than a missed one: a warning that fires on working code teaches
 * people to stop reading warnings, and the runtime's own warnings — the ones that
 * catch a genuinely broken class — go with it.
 *
 * So the silent half of this suite matters more than the loud half.
 */

/**
 * The import line each of these snippets stands in for.
 *
 * The checks only speak about a file that imports the helpers: `on`, `data`, `group`,
 * `has`, `inside` and `between` are ordinary identifiers, so without this a file that has
 * never heard of the package would be told one of its classes is unstyled.
 */
const importsThem = `import { ss, cn, on, until, between, data, aria, withPrefix, supports, notSupports, group, peer, container, has, notHas, inside, nth, nthLast, nthOfType, nthLastOfType, responsive, match, variants } from "tailess";\n`;

/** Diagnose `code` as the body of a file that imports the helpers. */
const diag = (code: string, file?: string) => diagnose(importsThem + code, file);

const kinds = (code: string): string[] => diag(code).map((d) => d.kind);

describe("a class the merge always discards", () => {
  it("reports two conflicting utilities in one string", () => {
    expect(kinds(`ss({ base: "p-4 p-2" })`)).toEqual(["dead-class"]);
    expect(kinds(`ss({ md: "text-sm text-lg" })`)).toEqual(["dead-class"]);
    expect(kinds(`until("md", "flex block")`)).toEqual(["dead-class"]);
  });

  it("names the class that never arrives", () => {
    const [first] = diag(`ss({ base: "p-4 p-2" })`);
    expect(first?.message).toContain('"p-4" never reaches the element');
    expect(first?.message).toContain('"p-2" replaces it');
  });

  it("hands over the two classes, for a build that has read the CSS to explain", () => {
    // `text-hero` is a font size the project's theme adds, which the default merge reads
    // as a color: the build that knows the theme rewrites the advice, and needs the pair.
    expect(diag(`ss({ md: "text-hero text-red-500" })`)).toEqual([
      expect.objectContaining({
        kind: "dead-class",
        classes: { dropped: "text-hero", winner: "text-red-500" },
      }),
    ]);
  });

  it("finds a conflict that is not adjacent", () => {
    // `flex` and `block` conflict with `p-4` sitting between them, which is exactly
    // the shape a reader skims past.
    expect(kinds(`ss({ base: "flex p-4 block" })`)).toEqual(["dead-class"]);
  });

  it("says nothing when a later argument overrides — that is the documented way", () => {
    expect(kinds(`ss({ base: "p-4" }, className)`)).toEqual([]);
    expect(kinds(`ss({ base: "p-4" }, { base: "p-2" })`)).toEqual([]);
    expect(kinds(`ss({ base: "p-4" }, "p-2")`)).toEqual([]);
  });

  it("says nothing when a condition makes both reachable", () => {
    // With `cond` false the first one applies, so neither is dead.
    expect(kinds(`ss({ md: ["p-4", cond && "p-2"] })`)).toEqual([]);
    expect(kinds(`ss({ md: cond ? "p-4" : "p-2" })`)).toEqual([]);
  });

  it("says nothing when the value is not statically known", () => {
    // Deliberately a plain string: the point is that the scanner sees an
    // interpolated template in the source and declines to guess at it.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
    expect(kinds("ss({ base: `p-4 ${extra}` })")).toEqual([]);
    expect(kinds(`ss({ base: spacing })`)).toEqual([]);
  });

  it("says nothing about withPrefix(), which merges nothing", () => {
    // Both classes reach the element and the stylesheet decides between them, in
    // Tailwind's order: `p-4` is the one that applies here, the class this called dead.
    expect(kinds(`withPrefix("[&>svg]", "p-4 p-2")`)).toEqual([]);
    // And the merge's idea of a conflict is not the cascade's: it drops `px-2` before
    // `p-4`, while the stylesheet applies both, one to each axis.
    expect(kinds(`withPrefix("md", "px-2 p-4")`)).toEqual([]);
  });

  it("still reports withPrefix()'s classes inside a helper that does merge", () => {
    expect(kinds(`on("hover", withPrefix("[&>svg]", "p-4 p-2"))`)).toEqual(["dead-class"]);
    expect(kinds(`ss({ md: withPrefix("[&>svg]", "p-4 p-2") })`)).toEqual(["dead-class"]);
  });

  it("says nothing about utilities that do not conflict", () => {
    expect(kinds(`ss({ base: "flex items-center p-4 text-sm" })`)).toEqual([]);
    expect(kinds(`ss({ base: "p-4", md: "p-2" })`)).toEqual([]);
    expect(kinds(`ss({ base: "px-4 py-2" })`)).toEqual([]);
  });
});

describe("a range no viewport can satisfy", () => {
  it("reports a reversed or empty range", () => {
    expect(kinds(`between("lg", "sm", "block")`)).toEqual(["empty-range"]);
    expect(kinds(`between("md", "md", "block")`)).toEqual(["empty-range"]);
    expect(kinds(`between("2xl", "xl", "block")`)).toEqual(["empty-range"]);
  });

  it("suggests the order that would have worked", () => {
    expect(diag(`between("lg", "sm", "block")`)[0]?.message).toContain('between("sm", "lg", …)');
  });

  it("says nothing about a range that works", () => {
    expect(kinds(`between("sm", "lg", "block")`)).toEqual([]);
    expect(kinds(`between("sm", "2xl", "block")`)).toEqual([]);
  });

  it("says nothing about the range when the breakpoints are not literals", () => {
    // Whether the range is empty cannot be told. That the scanner cannot read the
    // breakpoints can, and is reported on its own: `<from>:max-<to>:block` is enumerated
    // by nothing.
    expect(kinds(`between(from, to, "block")`)).toEqual(["dynamic-value"]);
    expect(kinds(`between(wide ? "md" : "sm", "lg", "block")`)).toEqual([]);
  });

  it("reads only the breakpoints an argument can be, not what it is compared with", () => {
    // `bp === "lg"` chooses between "sm" and "md"; "lg" is no lower breakpoint here.
    expect(kinds(`between(bp === "lg" ? "sm" : "md", "lg", "block")`)).toEqual([]);
  });

  it("does not pair branches that may move together", () => {
    // `wide` picks both ends at once, so "lg" never meets "md".
    expect(kinds(`between(wide ? "lg" : "sm", wide ? "2xl" : "md", "block")`)).toEqual([]);
  });

  it("reports a branch that is empty whatever the other argument is", () => {
    // One argument with one value: every branch of the other meets it.
    expect(kinds(`between(c ? "lg" : "sm", "md", "block")`)).toEqual(["empty-range"]);
    // Both branching: "2xl" is narrower than nothing the other side can be.
    expect(kinds(`between(c ? "2xl" : "sm", d ? "md" : "lg", "block")`)).toEqual([
      "empty-range",
      "empty-range",
    ]);
  });

  it("suggests no swap when both ends are the same breakpoint", () => {
    const [found] = diag(`between("md", "md", "block")`);
    expect(found?.kind).toBe("empty-range");
    expect(found?.message).not.toContain("Did you mean");
  });
});

describe("a prefix that cannot form a class name", () => {
  it("reports an empty prefix", () => {
    expect(kinds(`withPrefix("", "p-4")`)).toEqual(["blank-prefix"]);
  });

  it("reports whitespace in a prefix", () => {
    expect(kinds(`withPrefix("has-[data-x=a b]", "p-4")`)).toEqual(["spaced-prefix"]);
    expect(diag(`withPrefix("has-[data-x=a b]", "p-4")`)[0]?.message).toContain("has-[data-x=a_b]");
  });

  it("reports whitespace inside a data() variant", () => {
    expect(kinds(`data("state", "half open", "p-2")`)).toEqual(["spaced-prefix"]);
    expect(diag(`data("state", "half open", "p-2")`)[0]?.message).toContain("half_open");
  });

  it("reports an empty entry in an on() array", () => {
    expect(kinds(`on(["dark", ""], "p-2")`)).toEqual(["blank-prefix"]);
  });

  it("says nothing about the spellings that work", () => {
    expect(kinds(`data("state", "half_open", "p-2")`)).toEqual([]);
    expect(kinds(`withPrefix("has-[:checked]", "p-4")`)).toEqual([]);
    expect(kinds(`withPrefix("supports-[display:grid]", "grid")`)).toEqual([]);
    expect(kinds(`on(["dark", "hover"], "p-2")`)).toEqual([]);
  });

  it("says nothing about a literal the argument is only compared with", () => {
    // Each of these builds one of its branches; the `" "` or `""` in the condition is
    // what a value is tested against, never a value.
    expect(
      kinds(`data("words", name.trim().includes(" ") ? "many" : "one", "tracking-tight")`),
    ).toEqual([]);
    expect(kinds(`aria("label", label.includes(" ") ? "long" : "short", "p-2")`)).toEqual([]);
    expect(kinds(`withPrefix(v === "" ? "[&>li]" : "[&>p]", "border-b")`)).toEqual([]);
    expect(kinds(`on(["dark", s === "" ? "hover" : "focus"], "underline")`)).toEqual([]);
  });

  it("says nothing about the literal an attribute's yes-or-no value looks for", () => {
    // The value is `true` or `false`; the space is what `includes` looks for.
    expect(kinds(`data("multiword", text.includes(" "), "tracking-tight")`)).toEqual([]);
    expect(kinds(`aria("label", label?.includes(" "), "p-2")`)).toEqual([]);
  });

  it("still reports a branch that is spaced or empty", () => {
    expect(kinds(`data("words", many ? "two words" : "one", "p-2")`)).toEqual(["spaced-prefix"]);
    expect(kinds(`withPrefix(c ? "" : "[&>li]", "border-b")`)).toEqual(["blank-prefix"]);
    expect(kinds(`on(["dark", c ? "" : "hover"], "underline")`)).toEqual(["blank-prefix"]);
    expect(kinds(`data("state", open && "half open", "p-2")`)).toEqual(["spaced-prefix"]);
  });
});

describe("reporting", () => {
  it("reports one problem once, however often the file repeats it", () => {
    const twice = `ss({ base: "p-4 p-2" });\nss({ base: "p-4 p-2" });`;
    expect(kinds(twice)).toEqual(["dead-class"]);
  });

  it("reports each distinct problem in a file", () => {
    const code = `between("lg", "sm", "a");\nss({ base: "p-4 p-2" });\nwithPrefix("", "b");`;
    expect(kinds(code).sort()).toEqual(["blank-prefix", "dead-class", "empty-range"]);
  });

  it("says nothing about a file with no tailess in it", () => {
    expect(kinds(`const a = "p-4 p-2";\nexport default a;`)).toEqual([]);
  });

  it("survives whatever bytes a scanned file happens to hold", () => {
    for (const code of ["", "```", `ss({ base: "p-4`, "\0�", "ss(".repeat(500)]) {
      expect(() => diagnose(code)).not.toThrow();
    }
  });
});

/**
 * Every one of these was a build failing on code that works. `on`, `data`, `group`,
 * `has`, `inside`, `between` and `responsive` are among the most common identifiers in
 * a JavaScript codebase, and enumeration deliberately matches them on any receiver and
 * inside any string — which is right for candidates and wrong for warnings.
 */
describe("code that has nothing to do with tailess", () => {
  it("says nothing about a file that never imports it", () => {
    const presence = `import { useEffect, useState } from "react";
import { socket } from "./socket";
export function Presence() {
  const [ui, setUi] = useState({ open: false, dark: false });
  useEffect(() => {
    socket.on("presence", ({ open, dark }) => setUi({ open, dark }));
  }, []);
  return <span>{ui.open ? "y" : "n"}</span>;
}`;
    expect(diagnose(presence, "src/Presence.tsx")).toEqual([]);

    for (const code of [
      `emitter.on("change", { first: true, last: false })`,
      `form.on("submit", { disabled: isSubmitting })`,
      `sel.data(rows, "key", { active: true })`,
      `group(source, "key", { first: true })`,
      `inside(point, { first: a, last: b })`,
      `between(lo, hi, { base: 1 })`,
    ]) {
      expect(diagnose(code, "src/app.ts")).toEqual([]);
    }
  });

  it("says nothing about a method call on something that is not tailess", () => {
    // The file does import the package, which is the harder case: enumeration still
    // reads `socket.on` as a call, and only the reporting has to know better.
    expect(kinds(`socket.on("presence", { base: "x", md: "y" })`)).toEqual([]);
    expect(kinds(`emitter.on("change", { first: true, last: false })`)).toEqual([]);
  });

  it("says nothing about a call through an expression, which reads as bare otherwise", () => {
    // `$(x).on(…)` has no identifier before its dot, so it was taken for a bare `on`: a
    // jQuery toggle in a file importing `ss` was told "hidden" never reaches the element.
    expect(kinds(`$("#menu").on("click", () => $("#nav").toggleClass("hidden flex"))`)).toEqual([]);
    expect(kinds(`getSocket().on("presence", { base: "x", md: "y" })`)).toEqual([]);
    expect(kinds(`items[0].on("hover", { base: "underline" })`)).toEqual([]);
  });

  it("says nothing about a bare call to a helper the file imported from elsewhere", () => {
    // Solid's `on` beside tailess's `ss`: the file imports the package, so every bare
    // `on(…)` was checked as ours, and the accessor's `{ open, active }` became a bucket
    // map given class names.
    const solid = `import { createMemo, on } from "solid-js";
import { ss } from "tailess";
const state = createMemo(on(() => props.count, (c) => ({ open: c > 0, active: c > 5 })));
export const cls = ss({ md: "p-4" });`;
    expect(diagnose(solid, "src/Counter.tsx")).toEqual([]);
    // Named in the import, it is ours again.
    const ours = `import { ss, on } from "tailess";\non("hover", { base: "underline" });`;
    expect(diagnose(ours, "src/a.ts").map((d) => d.kind)).toEqual(["bucket-as-dictionary"]);
    const required = `const { on } = require("tailess");\non("hover", { base: "underline" });`;
    expect(diagnose(required, "src/a.cjs").map((d) => d.kind)).toEqual(["bucket-as-dictionary"]);
  });

  it("reads an inline lookup as its values, not as a bucket map", () => {
    // `{ … }[tone]` picks one value at runtime. Taking it for a map named its keys as
    // variants — `primary:bg-blue-600` — and warned that on() was given a dictionary.
    expect(kinds(`on("hover", { sm: "underline", lg: "font-bold" }[size])`)).toEqual([]);
  });

  it("still reports a call through a namespace import, which really is ours", () => {
    const code = `import * as tl from "tailess";\ntl.on("hover", { base: "underline" });`;
    expect(diagnose(code, "src/app.ts").map((d) => d.kind)).toEqual(["bucket-as-dictionary"]);
  });

  it("does not read a destructuring parameter as a clsx dictionary", () => {
    // `({ base, md }) => …` is a pattern, not an object handed to a helper.
    expect(kinds(`on("hover", ({ base, md }) => render(base, md))`)).toEqual([]);
    expect(kinds(`until("md", (({ base }) => base))`)).toEqual([]);
  });
});

describe("a feature query the build cannot enumerate", () => {
  it("reports a query holding a character no class name can carry", () => {
    // The candidate list is written into a stylesheet, so these are dropped there
    // while the runtime still puts the class on the element.
    expect(kinds(`supports("display: grid;", "grid")`)).toEqual(["unusable-query"]);
    expect(kinds(`supports('(content: "it\\'s")', "italic")`)).toEqual(["unusable-query"]);
    expect(kinds(`notSupports("display: grid;", "flex")`)).toEqual(["unusable-query"]);
  });

  it("says nothing about a double-quoted string, which the build carries", () => {
    // Reported, this failed `--strict` over working code: the class goes into a
    // single-quoted `@source inline`, and Tailwind generates its rule.
    expect(kinds(`supports('(font-family: "My Font")', "italic")`)).toEqual([]);
    expect(kinds(`has('input[type="text"]', "p-4")`)).toEqual([]);
  });

  it("reports an empty query", () => {
    expect(kinds(`supports("", "grid")`)).toEqual(["unusable-query"]);
    expect(kinds(`supports("   ", "grid")`)).toEqual(["unusable-query"]);
  });

  it("names the helper and the query", () => {
    const [first] = diag(`notSupports("display: grid;", "flex")`);
    expect(first?.message).toContain("notSupports(");
    expect(first?.message).toContain("display: grid;");
  });

  it("still reports a dead class in the same call", () => {
    expect(kinds(`supports("display:grid", "flex grid")`)).toEqual(["dead-class"]);
  });

  it("reports an unclosed quote, which would be dropped from the candidate list", () => {
    expect(kinds(`supports("content: 'x", "italic")`)).toEqual(["unusable-query"]);
  });

  it("says nothing about a query whose quotes do close", () => {
    expect(kinds(`supports("content: 'x'", "italic")`)).toEqual([]);
  });

  it("says nothing about an ordinary query", () => {
    expect(kinds(`supports("display: grid", "grid")`)).toEqual([]);
    expect(kinds(`supports("(display:grid) and (gap:1rem)", "grid")`)).toEqual([]);
    expect(kinds(`notSupports("backdrop-filter: blur(1px)", "bg-white")`)).toEqual([]);
    expect(kinds(`supports("selector(&>*)", "p-5")`)).toEqual([]);
  });

  it("runs the same check for every helper that writes an arbitrary value", () => {
    // The one failure `tailess check` cannot catch either: the candidate is dropped
    // before it ever reaches the compiler, so nothing downstream can find it missing.
    // Only `supports` used to say so, which left seven helpers with no build check.
    expect(kinds(`has('input[type="text]', "p-4")`)).toEqual(["unusable-query"]);
    expect(kinds(`notHas("[title='x]", "p-4")`)).toEqual(["unusable-query"]);
    expect(kinds(`inside("", "p-4")`)).toEqual(["unusable-query"]);
    expect(kinds(`nth("3n{1}", "p-4")`)).toEqual(["unusable-query"]);
    expect(kinds(`nthLast("", "p-4")`)).toEqual(["unusable-query"]);
    expect(kinds(`nthOfType('"2n"', "p-4")`)).toEqual(["unusable-query"]);
    expect(kinds(`nthLastOfType("2n;", "p-4")`)).toEqual(["unusable-query"]);
  });

  it("names what each helper calls its value", () => {
    expect(diag(`has("", "p-4")`)[0]?.message).toContain("empty selector");
    expect(diag(`nth("", "p-4")`)[0]?.message).toContain("empty position");
  });

  it("says nothing about ordinary selectors and positions", () => {
    expect(kinds(`has("> img", "p-0")`)).toEqual([]);
    expect(kinds(`has("[title='x']", "p-4")`)).toEqual([]);
    expect(kinds(`inside(".prose", "text-balance")`)).toEqual([]);
    expect(kinds(`nth(3, "p-4")`)).toEqual([]);
    expect(kinds(`nth("3n+1", "p-4")`)).toEqual([]);
  });

  it("reads the class argument of the named variants too", () => {
    expect(kinds(`group("row", "hover", "flex grid")`)).toEqual(["dead-class"]);
    expect(kinds(`peer("email", "invalid", "p-2 p-4")`)).toEqual(["dead-class"]);
    expect(kinds(`container("main", "@md", "hidden block")`)).toEqual(["dead-class"]);
    expect(kinds(`has("> img", "p-2 p-4")`)).toEqual(["dead-class"]);
  });
});

describe("output stays readable", () => {
  it("caps a file that is nothing but conflicts, and says how many were left out", () => {
    // A generated file can hold one string with thousands of conflicting utilities.
    // Naming each would bury the build output and every other file's findings with it.
    const many = Array.from({ length: 5000 }, (_, i) => `p-${i}`).join(" ");
    const found = diag(`ss({ base: "${many}" })`);
    expect(found.length).toBe(21);
    expect(found.at(-1)?.message).toMatch(/^and \d+ more problems in this file/);
  });

  it("does not cap a file with an ordinary number of problems", () => {
    const code = `between("lg", "sm", "a");\nss({ base: "p-4 p-2" });`;
    const found = diag(code);
    expect(found).toHaveLength(2);
    expect(found.some((d) => d.message.startsWith("and "))).toBe(false);
  });
});

describe("a helper imported under another name", () => {
  it("reports it, because the scanner finds calls by identifier", () => {
    // One line that removes every class in the file from the candidate list, while the
    // file compiles, type-checks and renders the right class attribute.
    const [first, ...rest] = diag(`import { ss as tw } from "tailess";\ntw({ md: "p-4" });`);
    expect(rest).toEqual([]);
    expect(first?.kind).toBe("renamed-import");
    expect(first?.message).toContain("ss()");
    expect(first?.message).toContain('"tw"');
  });

  it("reports each renamed helper in a multi-specifier import", () => {
    const kinds = diag(`import { cn, ss as tw, on as when, has } from "tailess";`).map(
      (d) => d.kind,
    );
    expect(kinds).toEqual(["renamed-import", "renamed-import"]);
  });

  it("says nothing about an import that keeps the names", () => {
    expect(kinds(`import { ss, cn, variants } from "tailess";\nss({ md: "p-4" });`)).toEqual([]);
    expect(kinds(`import ss from "tailess";`)).toEqual([]);
    expect(kinds(`import * as tailess from "tailess";`)).toEqual([]);
  });

  it("says nothing about a rename that is not a scanned helper", () => {
    // `cn` and `match` build no variant prefix, so the scanner never looks for them
    // and renaming one costs nothing.
    expect(kinds(`import { cn as clsx, match as pick } from "tailess";`)).toEqual([]);
    expect(kinds(`import { screens as bp, vars as style } from "tailess";`)).toEqual([]);
  });

  it("says nothing about a rename from some other package", () => {
    expect(kinds(`import { ss as tw } from "other-lib";`)).toEqual([]);
    expect(kinds(`import { ss as tw } from "tailess/vite";`)).toEqual([]);
  });

  it("reports the spellings a line-start import pattern missed", () => {
    // Each of these renames a helper and unstyles every class it builds; none was seen.
    const cases: [string, string][] = [
      [`export { ss as tw } from "tailess";`, "re-exported"],
      [`const { ss: tw } = require("tailess");`, "required"],
      [`"use client"; import { ss as tw } from "tailess";`, "imported"],
      [`import{ss as t}from"tailess";`, "imported"],
    ];
    for (const [code, verb] of cases) {
      const found = diagnose(code, "src/a.ts");
      expect(
        found.map((d) => d.kind),
        code,
      ).toEqual(["renamed-import"]);
      expect(found[0]?.message).toContain(`is ${verb} as`);
    }
    // A re-export takes its classes from every file that imports it, not this one.
    expect(diagnose(`export { on as when } from "tailess";`)[0]?.message).toContain(
      "in every file that imports it from here",
    );
  });

  it("says nothing about a type-only rename, which binds nothing callable", () => {
    expect(diagnose(`import type { ss as tw } from "tailess";`)).toEqual([]);
    expect(diagnose(`import { type ss as tw, cn } from "tailess";`)).toEqual([]);
    expect(diagnose(`const s = 'x; import { ss as tw } from "tailess"';`)).toEqual([]);
  });

  it("reports a helper imported under its own name and exported under another", () => {
    // `export { ss as tw } from "tailess"` in two statements: every file that imports `tw`
    // from this barrel loses its classes, and none of them has a rename in it to report.
    const found = diagnose(
      `import { cn, ss } from "tailess";\nexport { cn, ss as tw };\n`,
      "src/lib/utils.ts",
    );
    expect(found.map((d) => d.kind)).toEqual(["renamed-import"]);
    expect(found[0]?.message).toContain(`ss() is re-exported as "tw"`);
    expect(found[0]?.message).toContain("in every file that imports it from here");
  });

  it("says nothing about an export that keeps the name, or renames what tailess did not give", () => {
    const said = (code: string) => diagnose(code, "src/lib/utils.ts").map((d) => d.kind);
    expect(said(`import { ss } from "tailess";\nexport { ss };`)).toEqual([]);
    expect(said(`import { cn } from "tailess";\nexport { cn as classNames };`)).toEqual([]);
    expect(
      said(
        `import { ss } from "tailess";\nimport { on } from "./events";\nexport { ss, on as when };`,
      ),
    ).toEqual([]);
    expect(said(`import type { ss } from "tailess";\nexport { ss as tw };`)).toEqual([]);
    expect(said(`import { type ss } from "tailess";\nexport { ss as tw };`)).toEqual([]);
    // Text about code, not code — in a template, and in a plain string beside a real import.
    expect(said('const doc = `\nimport { ss } from "tailess";\nexport { ss as tw };\n`;')).toEqual(
      [],
    );
    expect(said(`import { ss } from "tailess";\nconst doc = "x; export { ss as tw };";`)).toEqual(
      [],
    );
    // Renamed on the way in is reported there, once: handing it back under the helper's own
    // name undoes the rename for every file that imports it.
    expect(said(`import { ss as s } from "tailess";\nexport { s as ss };`)).toEqual([
      "renamed-import",
    ]);
  });
});

describe("files that reach tailess other than through a named import", () => {
  it("checks a CommonJS namespace and a dynamic import like any other", () => {
    // The checks were silently off in each: only `import * as` counted as a receiver,
    // and `import("tailess")` did not count as importing the package at all.
    for (const code of [
      `const t = require("tailess");\nt.ss({ md: size });`,
      `const t = await import("tailess");\nt.ss({ md: size });`,
      `const { ss } = await import("tailess");\nss({ md: size });`,
    ]) {
      expect(
        diagnose(code, "src/a.ts").map((d) => d.kind),
        code,
      ).toEqual(["dynamic-value"]);
    }
  });
});

describe("a regular expression in the file", () => {
  it("does not hide the call after it", () => {
    // `//` in one read as a comment to the end of the line, and `/*` as one to the next
    // `*/`: the call behind it was never checked, and `check --strict` passed.
    for (const code of [
      `const url = /^https?:\\/\\//; ss({ md: size });`,
      `const glob = /\\/*/;\n\nss({ md: size });\n/* later */`,
      `const quote = /"/; ss({ md: size }); const s = "";`,
    ]) {
      expect(kinds(code), code).toEqual(["dynamic-value"]);
    }
  });

  it("says nothing more about a call that holds one", () => {
    for (const code of [
      `ss({ md: /"/.test(s) ? "p-1" : "p-2", lg: "p-8" });`,
      `ss({ md: /\\/\\//.test(s) ? "p-1" : "p-2" });`,
      `ss({ md: [/"/, /'/].some((r) => r.test(s)) ? "p-1" : "p-2" });`,
      `data("pdf", /\\.pdf$/i.test(name), "p-2");`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });
});

describe("text of a page that looks like a comment", () => {
  // `//` is most of a URL there and `src/*` a glob. Read as comments, they hid the call after
  // them, and `check --strict` passed over a class nobody had read.
  const at = (file: string | undefined, code: string) => diagnose(code, file).map((d) => d.kind);
  const own = `import { ss } from "tailess";\n`;
  const script = `<script setup>\n${own}</script>\n`;

  it("does not hide the call after it", () => {
    for (const [file, code] of [
      ["a.tsx", `${own}<p>http://x.io <b className={ss({ md: size })} /></p>`],
      ["a.tsx", `${own}<p>src/*.ts <b className={ss({ md: size })} /> dist/*/x</p>`],
      ["a.js", `${own}const a = <p>src/*</p>;\n\nss({ md: size });\n`],
      ["a.tsx", `${own}const a = <p>a \` b</p>;\nss({ md: size });\nconst c = \`d\`;\n`],
      ["a.vue", `${script}<template>http://x.io <b :class="ss({ md: size })" /></template>`],
      ["a.vue", `${script}<template><a href=http://x.io :class="ss({ md: size })" /></template>`],
      ["a.svelte", `${script}<p>http://x.io <b class={ss({ md: size })} /></p>`],
      ["a.astro", `---\n${own}---\n<p>http://x.io <b class={ss({ md: size })} /></p>`],
      ["a.mdx", `${own}\nhttp://x.io <b className={ss({ md: size })} />\n`],
      ["a.md", `${script}\nhttp://x.io <b :class="ss({ md: size })" />\n`],
      ["a.html.erb", `<% it's %>http://x.io <b x-bind:class="ss({ md: size })" />\n${script}`],
    ] as const) {
      expect(at(file, code), code).toEqual(["dynamic-value"]);
    }
  });

  it("needs no file to tell a page from a script", () => {
    // A loader of somebody's own may have no path to hand over.
    const call = `<p>http://x.io <b :class="ss({ md: size })" /></p>\n`;
    const jsx = "<p>http://x.io <b className={ss({ md: size })} /></p>";
    const was = `<script setup>\n${own}// was: ss({ md: size })\n</script>\n`;
    expect(at(undefined, call + script)).toEqual(["dynamic-value"]);
    expect(at(undefined, own + jsx)).toEqual(["dynamic-value"]);
    expect(at(undefined, `${was}<template>http://x.io</template>\n`)).toEqual([]);
  });

  it("does not hide the import in a script below it", () => {
    for (const text of ["src/*", "a ` b", "http://x.io"]) {
      const vue = `<template><p>${text}</p><b :class="ss({ md: size })" /></template>\n${script}`;
      expect(at("a.vue", vue), text).toEqual(["dynamic-value"]);
      const renamed = `<p>${text}</p>\n<script>\nimport { ss as tw } from "tailess";\n</script>\n`;
      expect(at("a.svelte", renamed), text).toEqual(["renamed-import"]);
    }
  });

  it("does not hide a configure() below it", () => {
    const code =
      `<template><p>src/*</p></template>\n<script setup>\nimport { configure } from "tailess";\n` +
      `configure({ prefix: "tw", keys: ["sidebar"] });\n</script>\n`;
    expect(configuredPrefixes(code, "a.vue").own).toEqual(["tw"]);
    expect(declaredKeys(code, "a.vue")).toEqual(["sidebar"]);
    expect(configuresRender(code, "a.vue")).toBe(true);
    const barrel = `<p>src/*</p>\n<script module>\nexport { ss } from "tailess";\n</script>\n`;
    expect(linksOf(barrel, "a.svelte").fromTailess).toEqual(["ss"]);
  });

  it("says nothing about a comment beside it", () => {
    for (const [file, code] of [
      ["a.tsx", `${own}<p>http://x.io {/* ss({ md: size }) */} src/*</p>; // ss({ md: size })`],
      ["a.tsx", `${own}<p\n  // ss({ md: size })\n  title="//" /* ss({ md: size }) */>//</p>`],
      ["a.vue", `${script}<template>http://x.io {{ /* ss({ md: size }) */ a }}</template>`],
      ["a.vue", `${script}<template>src/* <!-- {{ ss({ md: size }) }} --></template>`],
      ["a.svelte", `${script}<p>http://x.io {/* ss({ md: size }) */ a}</p>`],
      ["a.astro", `---\n${own}// ss({ md: size })\n---\n<p>// {/* ss({ md: size }) */}</p>`],
      ["a.mdx", `${own}\nhttp://x.io {/* ss({ md: size }) */} \`ss({ md: size })\`\n`],
      ["a.md", `${script}\nhttp://x.io:\n\n    ss({ md: size });\n`],
      // README's own example of an extension to scan besides the default ones.
      ["a.html.erb", `<p>http://x.io</p>\n<script>\n${own}// ss({ md: size })\n</script>\n`],
    ] as const) {
      expect(at(file, code), code).toEqual([]);
    }
  });
});

describe("where an import statement is prose rather than code", () => {
  it("says nothing about a renamed import inside Markdown or HTML", () => {
    // The scanner reads Markdown because a class can appear in one, but the imports
    // there are examples — a README documenting the anti-pattern would otherwise be
    // reported for committing it, which is a warning fired at working docs.
    const code = `Do not do this:\n\n\`\`\`ts\nimport { ss as tw } from "tailess";\n\`\`\``;
    expect(diagnose(code, "docs/guide.md")).toEqual([]);
    expect(diagnose(code, "README.markdown")).toEqual([]);
    expect(diagnose(code, "page.html")).toEqual([]);
  });

  it("says nothing about an import that is commented out or quoted", () => {
    // A commented-out line is the everyday shape, and this check asserts the strongest
    // failure the package reports — in the same output that says every class has CSS.
    const commented = `import { ss, cn } from "tailess";
// import { ss as tw } from "tailess";
export const cls = ss({ base: "flex", md: "p-6" });`;
    expect(diagnose(commented, "src/Card.tsx")).toEqual([]);

    const quoted = `import { ss } from "tailess";
const sample = \`import { ss as tw } from "tailess";\`;
export const cls = ss({ base: "flex" });`;
    expect(diagnose(quoted, "src/Docs.tsx")).toEqual([]);

    const inString = `import { ss } from "tailess";
const sample = 'import { ss as tw } from "tailess";';
export const cls = ss({ base: "flex" });`;
    expect(diagnose(inString, "src/Docs.tsx")).toEqual([]);
  });

  it("still reports it in a file whose imports run", () => {
    const code = `import { ss as tw } from "tailess";`;
    expect(diagnose(code, "src/App.tsx").map((d) => d.kind)).toEqual(["renamed-import"]);
    // `.mdx` imports really do run, so it is deliberately not treated as prose.
    expect(diagnose(code, "docs/page.mdx").map((d) => d.kind)).toEqual(["renamed-import"]);
    // No path in hand means no reason to assume prose.
    expect(diagnose(code).map((d) => d.kind)).toEqual(["renamed-import"]);
  });

  it("still reports everything else in a Markdown file that imports the helpers", () => {
    // Only the import check is gated by the extension; a class written in a fence whose
    // sample imports tailess is still a class.
    expect(diag(`ss({ base: "p-4 p-2" })`, "docs/guide.md").map((d) => d.kind)).toEqual([
      "dead-class",
    ]);
    // Without that import there is nothing saying the call is ours, so it stays quiet.
    expect(diagnose(`ss({ base: "p-4 p-2" })`, "docs/guide.md")).toEqual([]);
  });
});

describe("an ss map handed to a helper that takes a flat class value", () => {
  it("reports it, because the keys become the class names", () => {
    // Composition runs one way: a helper nests *inside* an `ss` bucket. The other way
    // round, the object is a clsx dictionary and `on("hover", { base: "underline" })`
    // builds "hover:base" — silently, in JavaScript or where a cast let it past the types.
    const [first] = diag(`on("hover", { base: "underline", md: "font-bold" })`);
    expect(first?.kind).toBe("bucket-as-dictionary");
    expect(first?.message).toContain("ss({ base: on(…) })");
    expect(kinds(`until("md", { base: "hidden" })`)).toEqual(["bucket-as-dictionary"]);
    expect(kinds(`supports("display:grid", { base: "grid" })`)).toEqual(["bucket-as-dictionary"]);
    expect(kinds(`group("row", "hover", { md: "underline" })`)).toEqual(["bucket-as-dictionary"]);
    expect(kinds(`has("> img", { hover: "p-0" })`)).toEqual(["bucket-as-dictionary"]);
  });

  it("reports one inside responsive()'s breakpoints and match()'s options too", () => {
    // Nothing else catches these two: `responsive("p-2", { md: { hover: "p-4" } })`
    // builds `md:hover`, `match(size, { sm: { md: "p-4" } })` builds `md`, and neither
    // utility exists — so `check` skips them as junk, and the element ships unstyled.
    const [fromResponsive] = diag(`responsive("p-2", { md: { hover: "p-4" } })`);
    expect(fromResponsive?.kind).toBe("bucket-as-dictionary");
    expect(fromResponsive?.message).toContain('ss({ md: { hover: "…" } })');
    const [fromMatch] = diag(`match(size, { sm: { md: "p-4" }, lg: "p-8" })`);
    expect(fromMatch?.kind).toBe("bucket-as-dictionary");
    expect(fromMatch?.message).toContain("ss(");
    // Its first argument is a class value too, and builds "base md" out of a map for ss().
    const [fromFirst] = diag(`responsive({ base: "p-2", md: "p-4" })`);
    expect(fromFirst?.kind).toBe("bucket-as-dictionary");
    expect(fromFirst?.message).toContain('ss({ base: "…" })');
    expect(kinds(`responsive({ md: size }, { lg: "p-4" })`)).toEqual(["bucket-as-dictionary"]);
    // A real clsx dictionary there is fine.
    expect(kinds(`responsive("p-2", { md: { hidden: !open } })`)).toEqual([]);
    expect(kinds(`match(size, { sm: { "p-2": dense }, lg: "p-8" })`)).toEqual([]);
  });

  it("says nothing about the composition that is correct", () => {
    expect(kinds(`ss({ md: on("hover", "underline") })`)).toEqual([]);
    expect(kinds(`ss({ base: "p-4", md: "p-6" })`)).toEqual([]);
    expect(kinds(`responsive("p-4", { md: "p-6" })`)).toEqual([]);
  });

  it("says nothing about a real clsx dictionary, which is the documented shape", () => {
    expect(kinds(`until("md", { hidden: !open })`)).toEqual([]);
    expect(kinds(`on("hover", { "sr-only": cond, underline: isActive })`)).toEqual([]);
    expect(kinds(`on("hover", { block: a, flex: b })`)).toEqual([]);
    // Read as buckets, these were reported for a "hidden" one nobody can read.
    expect(kinds(`responsive({ hidden: !open }, { md: "block" })`)).toEqual([]);
    expect(kinds(`responsive(open ? { active } : size, { md: "block" })`)).toEqual([]);
    expect(kinds(`const look = { hidden: !open };\nresponsive(look, { md: "block" })`)).toEqual([]);
  });

  it("says nothing about a class of the project's own in a match() option", () => {
    // match() adds no prefix, so `active` is Bootstrap's `.active` and `dark` the class
    // Tailwind's class strategy for dark mode looks for — both of which work.
    expect(kinds(`match(placement, { header: { active: isActive }, sheet: "block p-2" })`)).toEqual(
      [],
    );
    expect(kinds(`match(theme, { night: { dark: true }, day: "" })`)).toEqual([]);
    expect(kinds(`match(row, { first: { first: i === 0, last: i === n - 1 } })`)).toEqual([]);
  });

  it("still reports a match() option whose bucket holds classes", () => {
    // A class list for the value: the key was meant as a bucket, and `underline` never
    // reaches the element.
    const [found] = diag(`match(size, { sm: { hover: "underline" }, lg: "p-8" })`);
    expect(found?.kind).toBe("bucket-as-dictionary");
    expect(found?.message).toContain('ss({ hover: "…" })');
    // There is no prefix to blame, so the other reading is not offered.
    expect(found?.message).not.toContain("a class of your own");
    expect(kinds(`match(size, { sm: { hover: wide ? "p-4" : "p-2" }, lg: "p-8" })`)).toEqual([
      "bucket-as-dictionary",
    ]);
    // A key nobody names a class is a bucket, whatever `dense` is.
    expect(kinds(`match(size, { sm: { md: dense }, lg: "p-8" })`)).toEqual([
      "bucket-as-dictionary",
    ]);
    // Holding a map says it as plainly as holding classes does.
    expect(kinds(`match(size, { sm: { dark: { hover: "p-4" } }, lg: "p-8" })`)).toEqual([
      "bucket-as-dictionary",
    ]);
    expect(kinds(`responsive({ dark: { hover: "p-4" } }, { lg: "p-4" })`)).toEqual([
      "bucket-as-dictionary",
    ]);
  });

  it("says nothing about such a key when what it holds is plainly a condition", () => {
    // The types take these too: a class `md` is the project's own, however odd its name.
    expect(kinds(`match(size, { sm: { md: !dense }, lg: "p-8" })`)).toEqual([]);
    expect(kinds(`match(size, { sm: { "group-hover": true, md: a === b }, lg: "" })`)).toEqual([]);
    expect(kinds(`responsive({ md: size === "md" }, { lg: "p-4" })`)).toEqual([]);
    // One answer that is a condition says nothing of the other.
    expect(kinds(`match(size, { sm: { md: dense ? true : size }, lg: "" })`)).toEqual([
      "bucket-as-dictionary",
    ]);
    // Behind a prefix no such class can be.
    expect(kinds(`responsive("p-1", { md: { lg: !dense } })`)).toEqual(["bucket-as-dictionary"]);
  });

  it("reads the fallback of match() as it reads an option", () => {
    const [found] = diag(`match(size, { sm: "p-1" }, { md: "p-4" })`);
    expect(found?.kind).toBe("bucket-as-dictionary");
    expect(found?.message).toContain('Wrap the fallback in ss(): ss({ md: "…" })');
    expect(kinds(`match(size, { sm: "p-1" }, { hover: "p-4" })`)).toEqual(["bucket-as-dictionary"]);
    expect(kinds(`match(size, { sm: "p-1" }, { active: isActive })`)).toEqual([]);
    expect(kinds(`match(size, { sm: "p-1" }, ["p-2", { "p-3": dense }])`)).toEqual([]);
    expect(kinds(`match(size, { sm: "p-1" }, ss({ md: "p-4" }))`)).toEqual([]);
  });
});

/**
 * The places where a dictionary is what an object is *for*: `cn`, and a list handed to `ss`
 * or a recipe. The types let everything through there, so this check is all there is — and
 * any key can be a class of the project's own. In the `clsx` calls of 40 public projects, 103
 * of 1,531 dictionary keys were a word `ss` has a key for: `active`, `disabled`, `open`.
 */
describe("an ss map where a clsx dictionary goes", () => {
  it("says nothing about a dictionary of conditions, whatever its keys are", () => {
    for (const code of [
      `cn("tab", { active: isActive, open, disabled: !enabled })`,
      `cn("tab", { active: tab ? tab === id : false, first: i === 0, last: i === n - 1 })`,
      `cn("button", { sm: size === "sm", lg: isLarge, "@md": wide })`,
      `cn("card", { dark: theme === "dark", base: isBase, "p-4": open, hidden: !open })`,
      `cn("tab", { active: styles.active && isActive, checked: value ?? false })`,
      `cn("tab", { disabled: "", open: null, invalid: undefined })`,
      // Conditions that start as classes, a list or a map would.
      `cn("tab", { active: "/" + locale === pathname })`,
      `cn("tab", { active: "href" in props })`,
      `cn("tab", { active: ["home", "about"].includes(page) })`,
      `cn("tab", { active: (["home", "about"] as const).includes(page) })`,
      `cn("tab", { active: [a, b].some(Boolean) })`,
      `cn("tab", { active: { home: true, about: false }[page] })`,
      // Calls nobody here knows the answer of.
      `cn("tab", { active: pathname.startsWith("/home"), open: isOpen("menu") })`,
      `cn("tab", { active: useMatch({ to: "/home" }) })`,
      // A pattern, and a map that is picked before it is handed over.
      `cn(({ open, active }) => "p-1")`,
      `cn({ hover: "p-1", focus: "p-2" }[state])`,
      // The same in a list.
      `ss(["tab", { active: isActive, open, disabled: !enabled }])`,
      `ss({ base: ["tab", { active: ["home", "about"].includes(page), lg: size === "lg" }] })`,
      `variants({ base: ["tab", { active: isActive }] })`,
      `variants({ variants: { size: { sm: ["tab", { active: isActive }] } } })`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });

  it("reports one given to cn(), by what its keys hold", () => {
    const [found] = diag(`cn("p-2", { md: "p-4" })`);
    expect(found?.kind).toBe("bucket-as-dictionary");
    expect(found?.message).toContain('Give the map to ss(), which reads one: ss(…, { md: "…" })');
    // There is no prefix to blame here either.
    expect(diag(`cn({ hover: "p-4" })`)[0]?.message).not.toContain("a class of your own");
    for (const code of [
      `cn("p-2", open && { hover: "p-4" })`,
      `cn(open ? { md: "p-4" } : "p-2")`,
      `cn("p-2", { hover: open ? "p-4" : "p-2" })`,
      `cn("p-2", { hover: open && "p-4" })`,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
      "cn({ hover: `bg-${tone}` })",
      `cn({ hover: "bg-" + tone })`,
      `cn({ dark: { hover: "p-4" } })`,
      `cn({ md: ["p-1", size] })`,
      `cn({ md: on("hover", "p-1") })`,
      `cn(["p-1", { md: "p-4" }])`,
      `cn({ md: "p-4" } as const)`,
    ]) {
      expect(kinds(code), code).toEqual(["bucket-as-dictionary"]);
    }
  });

  it("offers a rewrite that runs, for a key that needs quotes too", () => {
    expect(diag(`cn({ "group-hover": "p-4" })`)[0]?.message).toContain(
      'ss(…, { "group-hover": "…" })',
    );
    expect(diag(`on("hover", { "@md": "p-4" })`)[0]?.message).toContain('ss({ "@md": on(…) })');
    expect(diag(`ss({ "@md": ["p-1", { hover: "p-4" }] })`)[0]?.message).toContain(
      '{ "@md": { hover: "…" } }',
    );
  });

  it("reports one in a list given to ss(), at any depth", () => {
    // Everywhere else in `ss` an object is a map, which is what makes this easy to miss.
    const [found] = diag(`ss(["p-1", { md: "p-4" }])`);
    expect(found?.kind).toBe("bucket-as-dictionary");
    expect(found?.message).toContain('Take the map out of it: { md: "…" }.');
    expect(diag(`ss({ md: ["p-1", { hover: "p-4" }] })`)[0]?.message).toContain(
      'Take the map out of it: { md: { hover: "…" } }.',
    );
    for (const code of [
      `ss({ base: ["p-1", { md: "p-4" }] })`,
      `ss({ md: ["p-1", ["p-2", { hover: "p-4" }]] })`,
      `ss({ md: { dark: ["p-1", { hover: "p-4" }] } })`,
      `ss({ md: open ? ["p-1", { hover: "p-4" }] : "p-2" })`,
      `ss("p-1", ["p-1", { md: "p-4" }], className)`,
      `const row = ["p-1", { hover: "p-4" }];\nss({ md: row });`,
    ]) {
      expect(kinds(code), code).toEqual(["bucket-as-dictionary"]);
    }
  });

  it("knows which lists have a variant in front, where no key can be a class", () => {
    // `md:active`: Tailwind has no utility of that name, and the project's own class no variants.
    const [found] = diag(`ss({ md: ["p-1", { active: isActive }] })`);
    expect(found?.kind).toBe("bucket-as-dictionary");
    expect(found?.message).toContain('it still takes the "md:" prefix');
    expect(kinds(`ss({ md: { base: ["p-1", { active: isActive }] } })`)).toEqual([
      "bucket-as-dictionary",
    ]);
    // `base` adds none.
    expect(kinds(`ss({ base: ["p-1", { active: isActive }] })`)).toEqual([]);
    expect(kinds(`ss({ md: ["p-1", { hidden: !open }] })`)).toEqual([]);
  });

  it("says nothing about a map in a list that is picked from, or walked", () => {
    for (const code of [
      `ss([{ hover: "p-1" }, { hover: "p-2" }][i])`,
      `ss({ md: [{ hover: "p-1" }, { hover: "p-2" }][i] })`,
      `ss(...[{ md: "p-4" }])`,
      `ss(["a", "b"].includes(x) ? { hover: "p-1" } : { hover: "p-2" })`,
      `const looks = [{ hover: "p-1" }, { hover: "p-2" }];\nss(looks[i]);`,
      `const looks = [{ hover: "p-1" }, { hover: "p-2" }];\nlooks.map((look) => ss(look));`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });

  it("reports one in a list of a recipe, and none of the keys that are its own", () => {
    for (const code of [
      `variants({ base: ["p-1", { md: "p-4" }] })`,
      `variants(["p-1", { md: "p-4" }], { variants: { size: { sm: "p-1" } } })`,
      `variants({ variants: { size: { sm: ["p-1", { hover: "p-4" }] } } })`,
      `variants({ variants: { size: { sm: { md: ["p-1", { active: isActive }] } } } })`,
      `variants({ slots: { root: { md: ["p-1", { hover: "p-4" }] } } })`,
      `variants({ variants: { a: { true: "p-1" } }, compound: [{ a: true, class: ["p-1", { hover: "p-4" }] }] })`,
    ]) {
      expect(kinds(code), code).toEqual(["bucket-as-dictionary"]);
    }
    // A group called `open`, options `sm` and `md`, a slot called `base`, a list of rules.
    for (const code of [
      `variants({ base: { md: "p-4" }, variants: { open: { true: { hover: "p-4" } } } })`,
      `variants({ variants: { size: { sm: "p-1", md: "p-2" } }, compound: [{ size: ["sm", "md"], class: { md: "p-4" } }] })`,
      `variants({ slots: { base: ["p-1"], md: "p-1" }, variants: { active: { true: { base: ["p-1"], md: "p-4" } } } })`,
      `variants({ compound: [{ active: true, class: "p-4" }], variants: { active: { true: "p-1" } } })`,
      // The spread may bring `slots`, and then `md` is a part of the component.
      `variants({ ...shared, variants: { size: { sm: { md: ["p-1", { hover: "p-4" }] } } } })`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });

  it("reports a mistake once, by the call that puts its classes on the element", () => {
    const names = (code: string): string[] =>
      diag(code).map((d) => /^\w+\(\)/.exec(d.message)?.[0] ?? d.message);
    expect(names(`on("hover", cn("p-1", { md: "p-4" }))`)).toEqual(["on()"]);
    expect(names(`ss({ md: cn("p-1", { hover: "p-4" }) })`)).toEqual(["ss()"]);
    expect(names(`match(size, { sm: cn("p-1", { hover: "p-4" }), lg: "" })`)).toEqual(["match()"]);
    expect(names(`cn("p-1", cn("p-2", { md: "p-4" }))`)).toEqual(["cn()"]);
    // Calls with nothing to find in them, before it and around it.
    expect(names(`cn("p-1", cn("p-2"));\ncn(size, cn("p-1", { md: "p-4" }));`)).toEqual(["cn()"]);
    // Another map in there is another mistake.
    expect(names(`on("hover", [{ md: "p-4" }, cn({ focus: "p-2" })])`)).toEqual(["on()", "cn()"]);
    // So is the same one in a call of its own.
    expect(names(`on("hover", { md: "p-4" });\ncn({ md: "p-4" });`)).toEqual(["on()", "cn()"]);
    expect(names(`cn({ md: "p-4" });\non("hover", { md: "p-4" });`)).toEqual(["on()", "cn()"]);
  });

  it("leaves a cn() that is not tailess's alone", () => {
    // shadcn/ui's own, a class-name library's, one the file wrote itself.
    for (const code of [
      `import { ss } from "tailess";\nimport { cn } from "@/lib/utils";\ncn({ hover: "p-4" });`,
      `import { ss } from "tailess";\nconst cn = (...c) => twMerge(clsx(c));\ncn({ hover: "p-4" });`,
      `import { cn } from "@bem-react/classname";\ncn("Button")({ hover: "p-4" });`,
      `import { cn } from "tailess";\nstyles.cn({ hover: "p-4" });`,
      `import { cn } from "tailess";\n// cn({ hover: "p-4" });`,
    ]) {
      expect(diagnose(code, "src/a.tsx"), code).toEqual([]);
    }
    const whole = `import * as tl from "tailess";\ntl.cn({ hover: "p-4" });`;
    expect(diagnose(whole, "src/a.tsx").map((d) => d.kind)).toEqual(["bucket-as-dictionary"]);
  });
});

describe("when a bucket key is also a plausible class name", () => {
  it("names both readings, since only one of them has the suggested rewrite as its fix", () => {
    // `.active` in Bootstrap, `.open` in a CSS module: `{ first: i === 0 }` is an
    // ordinary clsx dictionary, and there the class is dead for a different reason than
    // the message asserted — and the rewrite it suggested builds something else entirely.
    const [first] = diag(`until("md", cn(styles.row, { first: i === 0, last: i === n - 1 }))`);
    expect(first?.kind).toBe("bucket-as-dictionary");
    expect(first?.message).toContain("ss({ first: until(…) })");
    expect(first?.message).toContain('If "first" is a class of your own');
    // What this one holds has said already which of the two it is.
    const [bucket] = diag(`until("md", { first: "mt-0" })`);
    expect(bucket?.message).toContain("ss({ first: until(…) })");
    expect(bucket?.message).not.toContain("a class of your own");
  });

  it("says when such a class works, and takes it in the spelling it asks for", () => {
    // `@utility active` has variants, which `.active` has not. There are projects with one.
    const [found] = diag(`on("hover", { active: isActive })`);
    expect(found?.message).toContain('only an "@utility active" in your CSS gives that a rule');
    const [listed] = diag(`ss({ md: ["p-4", { active: isActive }] })`);
    expect(listed?.message).toContain('it still takes the "md:" prefix');
    expect(kinds(`on("hover", isActive && "active")`)).toEqual([]);
    expect(kinds(`ss({ md: ["p-4", isActive && "active"] })`)).toEqual([]);
  });

  it("says nothing extra for a key nobody would name a class", () => {
    // Nobody writes a class called `base`, `2xl`, `group-hover` or `*`, so there is only
    // one reading and a second sentence would be noise on every report.
    for (const code of [
      `on("hover", { base: "underline", md: "font-bold" })`,
      `until("md", { "2xl": "hidden" })`,
      `on("hover", { "group-hover": "underline" })`,
      `on("hover", { "*": "underline" })`,
    ]) {
      const [found] = diag(code);
      expect(found?.kind).toBe("bucket-as-dictionary");
      expect(found?.message).not.toContain("a class of your own");
    }
  });
});

describe("a bucket the scanner cannot read", () => {
  it("reports the shapes the README lists as invisible", () => {
    // The package's most common support case, and the type system cannot express any
    // of it: `ss({ md: size })` is perfectly well typed and completely unstyled.
    expect(kinds(`ss({ md: size })`)).toEqual(["dynamic-value"]);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
    expect(kinds("ss({ md: `text-${scale}` })")).toEqual(["dynamic-value"]);
    expect(kinds(`ss({ hover: props.className })`)).toEqual(["dynamic-value"]);
    expect(kinds(`responsive("p-4", { md: size })`)).toEqual(["dynamic-value"]);
  });

  it("reads past a list that is only the condition", () => {
    // Read as a list from its first bracket, `["sm", "md"].includes(bp)` vouched for the
    // whole value with its own strings, and `size` in the branch behind it went unread.
    expect(kinds(`ss({ md: ["sm", "md"].includes(bp) ? size : "p-2" })`)).toEqual([
      "dynamic-value",
    ]);
    expect(kinds(`ss({ md: ["sm", "md"].includes(bp) ? "p-4" : "p-2" })`)).toEqual([]);
  });

  it("reports one nested under another prefix, and a base under a prefix", () => {
    // A value that was itself a map was skipped outright, so the stacked bucket inside
    // it was never looked at — `dark:md:<size>` shipped with no rule and no word.
    expect(kinds(`ss({ dark: { md: size } })`)).toEqual(["dynamic-value"]);
    expect(kinds(`ss({ md: { base: size } })`)).toEqual(["dynamic-value"]);
    expect(kinds(`ss({ base: { md: size } })`)).toEqual(["dynamic-value"]);
  });

  it("reports one inside a recipe, wherever the recipe keeps its classes", () => {
    // The recipe helper had no case at all, so every one of these was silent.
    for (const code of [
      `variants({ variants: { s: { lg: { md: size } } } })`,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
      "variants({ variants: { s: { lg: { md: `p-${n}` } } } })",
      `variants({ base: { md: size }, variants: {} })`,
      `variants({ variants: { s: { a: "p-1" } }, compound: [{ s: "a", class: { md: size } }] })`,
      `variants({ slots: { root: { md: size } }, variants: {} })`,
      `variants({ slots: { root: "p-1" }, variants: { s: { a: { root: { md: size } } } } })`,
      `variants({ md: size }, { variants: { s: { a: "p-1" } } })`,
    ]) {
      expect(kinds(code), code).toEqual(["dynamic-value"]);
    }
  });

  it("stays quiet about an unprefixed value in a recipe, which Tailwind finds itself", () => {
    // The same rule as `base` in ss: no prefix, nothing for the scanner to add.
    for (const code of [
      `variants({ base: size, variants: { s: { a: tone } } })`,
      `variants({ slots: { root: size }, variants: { s: { a: { root: tone } } } })`,
      `variants({ variants: { s: { a: "p-1" } }, compound: [{ s: "a", class: extra }] })`,
      `variants({ slots: { root: "p-1" }, variants: {}, compound: [{ class: { root: extra } }] })`,
      `variants(size, { variants: { s: { a: "p-1" } } })`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });

  it("names the value and the way out", () => {
    const [first] = diag(`ss({ md: size })`);
    expect(first?.message).toContain('"md" bucket is set to `size`');
    expect(first?.message).toContain("match(size, { … })");
    expect(first?.message).toContain("vars()");
  });

  it("says nothing about base, where the value passes through unprefixed", () => {
    // Tailwind finds the literal wherever it really lives, so the same shape works —
    // and reporting it would be a warning fired at code that is fine.
    expect(kinds(`ss({ base: size })`)).toEqual([]);
    expect(kinds(`ss({ base: props.className })`)).toEqual([]);
  });

  it("says nothing when every part that becomes a class is a literal", () => {
    expect(kinds(`ss({ md: cond && "p-4" })`)).toEqual([]);
    expect(kinds(`ss({ md: a && b && "p-4" })`)).toEqual([]);
    expect(kinds(`ss({ md: cond ? "p-4" : "p-2" })`)).toEqual([]);
    expect(kinds(`ss({ md: cond ? "p-4" : undefined })`)).toEqual([]);
    expect(kinds(`ss({ md: a ? "p-1" : b ? "p-2" : "p-3" })`)).toEqual([]);
    expect(kinds(`ss({ md: [cond && "p-4", "flex"] })`)).toEqual([]);
    expect(kinds(`ss({ md: [{ "p-4": open }, "flex"] })`)).toEqual([]);
    expect(kinds(`ss({ md: cn({ hidden: !open }) })`)).toEqual([]);
    expect(kinds(`ss({ md: cond ? cn({ hidden }, [{ flex: open }]) : "p-2" })`)).toEqual([]);
    expect(kinds(`const box = { md: cn({ hidden: !open }) };\nss(box)`)).toEqual([]);
    expect(kinds(`ss({ md: (cond ? "p-4" : "p-2") })`)).toEqual([]);
    expect(kinds(`ss({ md: user?.admin ? "p-4" : "p-2" })`)).toEqual([]);
    expect(kinds(`ss({ md: { hover: "underline" } })`)).toEqual([]);
    expect(kinds(`ss({ md: on("hover", "underline") })`)).toEqual([]);
    expect(kinds(`ss({ base: "p-1", md: "p-2" })`)).toEqual([]);
  });

  it("reports the part that is not a literal, even beside one that is", () => {
    // A literal anywhere in the value vouched for all of it, so each of these built a
    // class nothing enumerated — `md:<size>` — and said nothing. `[x, "p-4"]` was in the
    // quiet list above until the audit that found this: `md:<x>` has no rule either.
    for (const code of [
      `ss({ md: cond ? size : "p-2" })`,
      `ss({ md: [size, "flex"] })`,
      `ss({ md: [x, "p-4"] })`,
      `ss({ md: size ?? "p-2" })`,
      `ss({ md: size || "p-2" })`,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
      'ss({ md: [`text-${scale}`, "font-bold"] })',
      `ss({ md: ["p-4", button({ tone })] })`,
      `ss({ md: cn({ hidden: !open }, className) })`,
      `ss({ md: cn({ hidden: !open, ...rest }) })`,
      `ss({ md: button({ hidden: !open }) })`,
      `ss({ md: cn(nth(3, { hidden: !open }), className) })`,
      `ss({ md: cn(ss(className)) })`,
      `ss({ md: useMemo(() => cn({ hidden: !open }), [open]) })`,
      `ss({ base: "p-1", md })`,
      `ss({ md: { base: "p-1", hover } })`,
    ]) {
      expect(kinds(code), code).toEqual(["dynamic-value"]);
    }
    const [first] = diag(`ss({ md: cond ? size : "p-2" })`);
    expect(first?.message).toContain(
      '"md" bucket is set to `cond ? size : "p-2"`, and `size` in it',
    );
    expect(first?.message).toContain("match(size, { … })");
  });

  it("says nothing about a value that contributes no class at all", () => {
    for (const value of ["true", "false", "null", "undefined", "0"]) {
      expect(kinds(`ss({ md: ${value} })`)).toEqual([]);
    }
  });

  it("says nothing about a TypeScript object type, which is not a bucket map", () => {
    // Every class here is enumerated and has CSS; the `string` the warning quoted is a type.
    expect(kinds(`ss({ md: cond ? "p-4" : "p-2" } as { md: string })`)).toEqual([]);
    expect(kinds(`ss({ md: "p-4" } satisfies { md: string })`)).toEqual([]);
    expect(kinds(`ss({ md: "m-1" }, ((x: { md: string }) => x.md)(v) && { lg: "p-6" })`)).toEqual(
      [],
    );
    expect(kinds(`ss({ md: void 0 })`)).toEqual([]);
  });

  it("still reads the other branch of a ternary, whose colon is not a type's", () => {
    expect(kinds(`ss(cond ? { md: "p-4" } : { md: size })`)).toEqual(["dynamic-value"]);
    expect(kinds(`ss(a ? b : { md: size })`)).toEqual(["dynamic-value"]);
    expect(kinds(`ss({ base: "p-1", md: { base: size } })`)).toEqual(["dynamic-value"]);
  });

  it("says nothing about a later argument, which is not a bucket", () => {
    expect(kinds(`ss({ md: "p-4" }, className)`)).toEqual([]);
    expect(kinds(`ss(base, cond && { md: "p-4" })`)).toEqual([]);
  });
});

/**
 * The same failure one step removed: a helper that builds a variant from an argument the
 * scanner cannot read. Only `ss`, `responsive` and recipes were looked at, so each of these
 * built its class out of view, and `check` — which verifies what was enumerated — passed
 * with nothing to fail.
 */
describe("an argument of a helper the scanner cannot read", () => {
  it("reports a variable class handed to any helper that prefixes it", () => {
    for (const code of [
      `on("hover", size)`,
      `until("md", size)`,
      `between("sm", "lg", size)`,
      `data("state", "open", size)`,
      `aria("expanded", size)`,
      `aria("current", "page", size)`,
      `withPrefix("md", size)`,
      `supports("display: grid", size)`,
      `has(":checked", size)`,
      `inside(".dark", size)`,
      `nth(2, size)`,
      `group("row", "hover", size)`,
      `container("sidebar", "@md", size)`,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
      'on("hover", `text-${scale}`)',
      `on("hover", [size, "underline"])`,
      `on("hover", cond ? size : "underline")`,
      `on("hover", button({ tone }))`,
    ]) {
      expect(kinds(code), code).toEqual(["dynamic-value"]);
    }
  });

  it("reports a variant built from what the scanner cannot read", () => {
    for (const code of [
      `on(state, "p-4")`,
      `on([state, "hover"], "p-4")`,
      `on(["dark", ...rest], "p-4")`,
      `on(state ?? "hover", "p-4")`,
      `until(bp, "p-2")`,
      `between("sm", bp, "p-2")`,
      `data(name, "open", "p-2")`,
      `data("state", state, "opacity-100")`,
      `data("index", i + 1, "p-2")`,
      `data("value", Infinity, "p-2")`,
      `aria("expanded", open, "rotate-180")`,
      `withPrefix(prefix, "grid")`,
      `supports(query, "grid")`,
      `has(selector, "p-4")`,
      `nth(n, "bg-neutral-50")`,
      `nth(n + 1, "bg-neutral-50")`,
      `group(id, "hover", "underline")`,
      `peer("email", state, "text-red-600")`,
      `container(name, "@md", "grid")`,
    ]) {
      expect(kinds(code), code).toEqual(["dynamic-value"]);
    }
  });

  it("says nothing about an attribute's value that answers yes or no", () => {
    // Each is `true` or `false`, and the scanner enumerates both.
    for (const code of [
      `aria("pressed", a === b, "bg-blue-50")`,
      `data("open", !closed, "p-2")`,
      `data("big", n > 3, "p-2")`,
      `data("selected", selected.has(id), "bg-blue-50")`,
      `data("ok", Boolean(value), "p-2")`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });

  it("still reports an answer where a variant needs a word, and a value that is only a name", () => {
    // A position or a state is no `true`; and a variable may hold anything at all.
    expect(kinds(`nth(i === 0, "p-2")`)).toEqual(["dynamic-value"]);
    expect(kinds(`data("open", isOpen, "p-2")`)).toEqual(["dynamic-value"]);
  });

  it("reports one through a namespace import, and one inside a bucket", () => {
    const code = `import * as tl from "tailess";\ntl.on(state, "p-4");`;
    expect(diagnose(code, "src/app.ts").map((d) => d.kind)).toEqual(["dynamic-value"]);
    // `ss` reads the call where it stands; the call's own arguments are checked as its own.
    expect(kinds(`ss({ md: on("hover", size) })`)).toEqual(["dynamic-value"]);
  });

  it("reports a call once, by the variant, when the variant cannot be read either", () => {
    // Nothing under an unreadable variant is enumerated, so the classes are moot.
    const found = diag(`on(state, size)`);
    expect(found.map((d) => d.kind)).toEqual(["dynamic-value"]);
    expect(found[0]?.message).toContain("on() is given `state` for its state");
  });

  it("names the argument, the part of it that cannot be read, and the way out", () => {
    const [variant] = diag(`on(open ? state : "hover", "p-4")`);
    expect(variant?.message).toContain(
      'on() is given `open ? state : "hover"` for its state, and `state` in it',
    );
    expect(variant?.message).toContain("match(state, { … })");
    const [cls] = diag(`on("hover", size)`);
    expect(cls?.message).toContain("on() is given `size` for its classes");
    expect(cls?.message).toContain("vars()");
    const [between] = diag(`between(from, "lg", "block")`);
    expect(between?.message).toContain("for its lower breakpoint");
    // An attribute that is on or off has a spelling that needs no value at all.
    expect(diag(`data("open", open, "block")`)[0]?.message).toContain("data(name, null, classes)");
    expect(diag(`aria("expanded", open, "rotate-180")`)[0]?.message).toContain(
      "aria(name, classes)",
    );
  });

  it("says nothing when every part that builds a variant or a class is a literal", () => {
    for (const code of [
      `on("hover", "underline")`,
      `on(["dark", "hover"], "underline")`,
      `on(cond ? "hover" : "focus", "underline")`,
      `until(wide ? "lg" : "md", "p-2")`,
      `data("state", open ? "open" : "closed", "opacity-100")`,
      `data("state", open ? "open" : null, "opacity-100")`,
      `data("dir", forward ? 1 : -1, "-translate-x-full")`,
      `data("checked", true, "underline")`,
      `data("count", 0, "p-2")`,
      `data("disabled", null, "pointer-events-none")`,
      `data("disabled", undefined, "pointer-events-none")`,
      `data("state", "open" as const, "opacity-100")`,
      `aria("level", 2, "text-lg")`,
      `aria("expanded", "rotate-180")`,
      `aria("expanded", "rotate-180",)`,
      `nth(3, "bg-neutral-50")`,
      `nth(-1, "bg-neutral-50")`,
      `nth("2n + 1", "border-t")`,
      `group("row", "hover", "underline")`,
      `container("sidebar", "@md", "grid")`,
      `supports(\`display: grid\`, "grid")`,
      `on(match(kind, { a: "hover", b: "focus" }), "p-2")`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });

  it("says nothing about classes the scanner reads, whatever shape they take", () => {
    for (const code of [
      `on("hover", cond && "underline")`,
      `on("hover", cond ? "underline" : undefined)`,
      `on("hover", ["underline", cond && "font-bold"])`,
      `on("hover", { underline: open })`,
      `on("hover", [{ "font-bold": open }, "underline"])`,
      `on("hover", match(tone, { a: "p-1", b: "p-2" }))`,
      `on("hover", cn("p-1", cond && "p-2"))`,
      `on("hover", cn({ underline: open }))`,
      `on("hover", cond && clsx([{ underline: open }], cond && { italic }))`,
      `on("hover", cn(nth(3, { underline: open })))`,
      `on("hover", cn(responsive({ underline: open }, { md: { italic } })))`,
      `on("hover", until("md", "p-2"))`,
      `on("hover", "p-2" as const)`,
      `on("hover", \`underline\`)`,
      `on("hover", { sm: "underline", lg: "font-bold" }[size])`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });

  it("reads a class that is a key through a namespace import too", () => {
    const said = (call: string) =>
      diagnose(`import * as t from "tailess";\n${call}`, "a.ts").map(({ kind }) => kind);
    expect(said(`t.ss({ md: t.cn({ hidden: !open }) })`)).toEqual([]);
    expect(said(`t.on("hover", t.nth(3, { underline: open }))`)).toEqual([]);
    expect(said(`t.on("hover", t.ss(className))`)).toEqual(["dynamic-value"]);
  });

  it("says nothing about a call that builds nothing, or prefixes nothing", () => {
    for (const code of [
      `on("hover", undefined)`,
      `on(state, false)`,
      `on(state, null)`,
      `on("hover", "")`,
      `on("hover")`,
      `on([], size)`,
      // A function contributes nothing to a class value, as `false` does.
      `on("hover", ({ base }) => render(base))`,
      `on("hover", (x: number): string => x.toFixed())`,
      `until("md", function () { return size; })`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });

  it("says nothing about a method of the same name on anything else", () => {
    // `stream.on("end", …)` in a file that imports tailess is an event emitter's.
    for (const code of [
      `stream.on(event, handler)`,
      `$(el).on("click", handler)`,
      `emitter.data(key, value, cb)`,
      `router.has(path, handler)`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });

  it("says nothing in a file that does not import the helper", () => {
    // `on` from Solid, `has` from a set: ordinary identifiers.
    expect(diagnose(`import { on } from "solid-js";\non(signal, (v) => v);`, "a.ts")).toEqual([]);
    expect(
      diagnose(`import { ss } from "tailess";\nconst has = (s, x) => x;\nhas(sel, size);`, "a.ts"),
    ).toEqual([]);
  });
});

/**
 * A call that puts no prefix of its own in front hands its classes on, and they take the
 * prefix it stands under. Any string in it vouched for all of them, and a helper's name for
 * itself, so each of these left a class with no rule and `check --strict` with nothing to
 * say.
 */
describe("what a call under a prefix hands on", () => {
  const said = (code: string) => diagnose(code, "a.ts").map(({ kind }) => kind);

  it("reports a class nobody can read in it, as if it stood there itself", () => {
    for (const code of [
      `on("hover", ss(size))`,
      `on("hover", ss({ base: size }))`,
      `on("hover", ss({ base: size, md: "p-1" }))`,
      `on("hover", ss({ base, md: "p-1" }))`,
      `on("hover", ss({ base: ["p-1", size] }))`,
      `on("hover", ss({ ...box, md: "p-1" }))`,
      `on("hover", ss({ [bp]: "p-1" }))`,
      `on("hover", ss("p-1", className))`,
      `on("hover", ss(open ? { md: "p-1" } : { base: size }))`,
      `ss({ md: ss(size) })`,
      `ss({ md: ss({ base: "p-1" }, className) })`,
      `on("hover", responsive(size, { md: "p-2" }))`,
      `on("hover", responsive("p-1", { ...box }))`,
      `ss({ md: match(tone, { a: "p-1", b: size }) })`,
      `ss({ md: match(tone, { a: "p-1", b: ["p-2", size] }) })`,
      `ss({ md: match(tone, { a: "p-1", b: { underline: open, ...rest } }) })`,
      `ss({ md: match(tone, { a: "p-1", size }) })`,
      `ss({ md: match(tone, { a: "p-1" }, size) })`,
      `ss({ md: match(step, ["p-1", size]) })`,
      `ss({ md: match(tone, open ? { a: "p-1" } : { a: size }) })`,
      `on("hover", match(tone, { a: "p-1", ...sizes }))`,
      `on("hover", match(tone, { a: "p-1", ...(open && { b: size }) }))`,
      `ss({ md: { a: "p-1", b: size }[tone] })`,
      `ss({ md: ({ a: "p-1", b: size } as const)[tone] })`,
      `on("hover", { a: "p-1", ...sizes }[tone])`,
      `ss({ md: cn("p-1", className) })`,
      `ss({ md: clsx("p-1", open && className) })`,
      `ss({ md: (cn("p-1", className)) as string })`,
      `ss({ md: ["p-1", ...(open ? [size] : ["p-2"])] })`,
      // The same calls with types on them, or optional. Each was a group with a string in it.
      `on("hover", match<Tone, Record<Tone, string>>(tone, { a: "p-1", b: size }))`,
      `ss({ md: match<Tone, Options<Tone>>(tone, { a: "p-1", b: size }) })`,
      `on("hover", match?.(tone, { a: "p-1", b: size }))`,
      `on("hover", cn<string>("p-1", size))`,
      `on("hover", { [cn("p-1", size)]: open })`,
      `ss({ md: variants({ base: size })() })`,
      `ss({ md: variants({ base: "p-1" })(props, className) })`,
      `variants({ base: { hover: ss({ base: size }) }, variants: {} })`,
      `variants({ base: { hover: match(tone, { a: "p-1", b: size }) }, variants: {} })`,
      `variants({ base: { hover: match(tone, { a: "p-1", ...sizes }) }, variants: {} })`,
      `variants({ base: "p-1", variants: { size: { lg: { md: cn("p-4", className) } } } })`,
    ]) {
      expect(kinds(code), code).toEqual(["dynamic-value"]);
    }
    expect(
      said(`import * as t from "tailess";\nt.ss({ md: t.match(tone, { a: "p-1", b: size }) })`),
    ).toEqual(["dynamic-value"]);
  });

  it("reports it once, by the call whose prefix it takes", () => {
    for (const [code, by] of [
      [`ss({ md: on("hover", size) })`, "on() is given `size`"],
      [`ss({ md: ss({ lg: ss(size) }) })`, 'the "lg" bucket is set to `ss(size)`'],
      [`on("hover", ss({ base: on("focus", ss(size)) }))`, "on() is given `ss(size)`"],
      [`on("hover", ss({ base: "p-1", md: size }))`, 'the "md" bucket is set to `size`'],
      [`on("hover", responsive("p-1", { md: size }))`, 'the "md" bucket is set to `size`'],
      [`on("hover", match(tone, { a: "p-1", b: nth(3, size) }))`, "nth() is given `size`"],
      [`ss({ md: variants({ base: { hover: size } })() })`, 'the "hover" bucket is set to `size`'],
    ] as const) {
      const found = diag(code);
      expect(
        found.map(({ kind }) => kind),
        code,
      ).toEqual(["dynamic-value"]);
      expect(found[0]?.message, code).toContain(by);
    }
    expect(said(`import * as t from "tailess";\nt.on("hover", t.nth(3, size))`)).toEqual([
      "dynamic-value",
    ]);
    // A map in an option is a mistake of its own, and `match` says so.
    expect(kinds(`on("hover", match(tone, { a: { md: "p-4" } }))`)).toEqual([
      "bucket-as-dictionary",
    ]);
  });

  it("names what cannot be read, and the way out that fits it", () => {
    const message = (code: string) => diag(code)[0]?.message;
    const caller = message(`ss({ md: cn("p-1", className) })`);
    expect(caller).toContain('is set to `cn("p-1", className)`, and `className` in it');
    // No lookup can hold what the caller of a component may pass.
    expect(caller).toContain("where nothing prefixes it: ss({ … }, className)");
    expect(message(`on("hover", props.className)`)).toContain("ss({ … }, props.className)");
    expect(message(`on("hover", ss({ base: size }))`)).toContain("match(size, { … })");
    expect(message(`on("hover", match(tone, sizes))`)).toContain("match(tone, { … })");
    expect(message(`on("hover", match(tone, { a: "p-1", ...sizes }))`)).toContain(
      "`...sizes` in it",
    );
    // One that runs over many lines is not quoted whole.
    const long = message(`on("hover", cn("${"p-1 ".repeat(30)}", size))`);
    expect(long).toContain("on() is given `size` in its classes");
  });

  it("says nothing where nothing prefixes it, for Tailwind finds the literal itself", () => {
    for (const code of [
      `ss({ md: "p-4" }, className)`,
      `ss(ss(size), { md: "p-1" })`,
      `ss({ base: ss({ base: size }), md: "p-1" })`,
      `ss({ base: cn("p-1", className) })`,
      `cn(ss({ md: "p-1" }), className)`,
      `match(tone, { a: size })`,
      `match(tone, { a: "p-1", ...sizes }, className)`,
      `ss({ base: match(tone, { a: "p-1", b: size }) })`,
      `ss({ md: "p-1" }, match(tone, { a: size }))`,
      `responsive(size, { md: "p-2" })`,
      `responsive(cn("p-1", className), { md: "p-2" })`,
      `variants({ base: ss(size), variants: { tone: { a: cn("p-1", extra) } } })`,
      `variants({ base: "p-1" })(props, className)`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });

  it("says nothing when every class in it is there to read", () => {
    for (const code of [
      `on("hover", ss("p-1", open && "p-2", ["p-3", { underline: open }]))`,
      `on("hover", ss({ base: "p-1", md: open ? "p-2" : undefined }))`,
      `on("hover", ss({ ...(open && { md: "p-2" }) }))`,
      `on("hover", ss())`,
      `on("hover", responsive("p-1", open && { md: "p-2" }))`,
      `on("hover", responsive({ underline: open }, { md: "p-2" }))`,
      `ss({ md: match(tone, { a: "p-1", b: undefined, c: "", d: null, e: false }) })`,
      `ss({ md: match(tone, { a: "p-1", [other]: "p-2", ...{ c: "p-3" } }, "p-4") })`,
      `ss({ md: match(tone, { a: "p-1", ...(open && { b: "p-2" }) }) })`,
      `ss({ md: match(tone, { a: { underline: open }, b: [{ italic }] }, cn({ flex: open })) })`,
      `ss({ md: match(size, { [size]: "p-1" }) })`,
      `ss({ md: match(step, ["p-1", "p-2"] as const) })`,
      `ss({ md: match(tone, {}) })`,
      `ss({ md: { a: "p-1", b: "p-2" }[tone] ?? "p-3" })`,
      `ss({ md: ({ a: "p-1", b: "p-2" } as const)[tone] })`,
      `on("hover", (open ? { a: "p-1" } : { a: "p-2" })?.[tone])`,
      `on("hover", { a: { underline: open }, b: { italic: open } }[tone])`,
      `ss({ md: cn("p-1", open && "p-2", closed ? undefined : "p-3") })`,
      `ss({ md: cn("p-1", !open || "p-2", count > 5 && "p-3") })`,
      `ss({ md: cn(cn(cn("p-1"), { underline: open }), nth(3, "p-2")) })`,
      `ss({ md: cn() })`,
      `ss({ md: ["p-1", ...(open ? ["p-3"] : ["p-2"])] })`,
      `ss({ md: cn("p-1", () => size) })`,
      `ss({ md: variants({ base: "p-1" })(props, open && "p-2") })`,
      `ss({ md: variants({ ...shared, base: "p-1" })(props) })`,
      // A type is no class, and what follows its comma no argument.
      `ss({ md: match(tone, { a: "p-1", b: "p-2" } satisfies Record<Tone, string>) })`,
      `ss({ md: match(tone, { a: "p-1" } as Partial<Record<Tone, string>>, "p-3") })`,
      `on("hover", ss({ base: "p-1", md: "p-2" } satisfies Record<Key, string>))`,
      `ss({ md: cn({ underline: open } as Record<string, boolean>, "p-1") })`,
      `ss({ md: cn("p-1", pick<Tone, string>("p-2")) })`,
      `ss({ md: "p-1" } as Record<Tone, { md: string }>)`,
      `ss({ md: match<Tone, Options<Tone>>(tone, { a: "p-1", b: "p-2" }) })`,
      `ss({ md: match<Tone, { a: string; b: string }>(tone, { a: "p-1", b: "p-2" }) })`,
      `on("hover", (<const>{ a: "p-1" })[tone])`,
      `on("hover", variants<Props>({ base: { md: "p-1" } })())`,
      `on("hover", ss?.(open && { md: "p-1" }))`,
      `ss({ md: define<Box>({ hover: cn({ underline: open }) }) })`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });

  it("says nothing about a value that is only an answer, beside a class", () => {
    // Each is a class or a boolean, and a boolean builds none. Only `cn(…)` around it kept
    // this from being reported.
    for (const code of [
      `ss({ md: !open || "p-2" })`,
      `ss({ md: a === b || "p-2" })`,
      `ss({ md: ["p-1", !open] })`,
      `on("hover", count > 5 || "p-2")`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });

  it("does not know what any other call hands on, so a class in one vouches for it", () => {
    // It may be what the call returns, and it is listed. README.md says so.
    for (const code of [
      `ss({ md: twMerge("p-1", className) })`,
      `ss({ md: button({ tone: "primary" }) })`,
      `ss({ md: cn("p-1", size).trim() })`,
      `ss({ md: variants({ slots: { root: ["p-1", size] } })().root })`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
    // Another library's `match` and `on` are such calls too, whatever they are given.
    const theirs = `import { ss } from "tailess";\nimport { match, on } from "elsewhere";\n`;
    expect(said(`${theirs}ss({ md: match(tone, { a: "p-1", b: size }) })`)).toEqual([]);
    expect(
      said(`${theirs}ss({ md: match(tone).with("a", () => size).otherwise(() => "p-1") })`),
    ).toEqual([]);
    expect(said(`${theirs}ss({ md: on("hover", size) })`)).toEqual([]);
    // With none in it there is nothing to go by, whatever the call is named.
    for (const code of [
      `ss({ md: on(size) })`,
      `ss({ md: ss(size).trim() })`,
      `ss({ md: text.match(pattern)?.[0] ?? "p-2" })`,
    ]) {
      expect(said(theirs + code), code).toEqual(["dynamic-value"]);
    }
  });

  it("does not take what a call with types is given for a map or a dictionary", () => {
    // `sm` names a size here, as it does without the types, where nothing was said.
    for (const code of [
      `ss(pick<Size>(size, { sm: small, md: medium }))`,
      `ss({ md: pick<Size>(size, { sm: "p-1", md: medium }) })`,
      `on("hover", pick<Size>(size, { sm: "p-1", md: "p-2" }))`,
      `on("hover", pick<Size>(size, ({ sm: "p-1", md: "p-2" } as const)))`,
      `on("hover", button?.({ disabled: true, tone: "primary" }))`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
    // Its keys are no classes to vouch for it. What a function in it returns is a map.
    for (const code of [
      `ss({ md: pick<Size>(size, { sm: small, md: medium }) })`,
      `on("hover", pick<Size>(size, { sm: small, md: medium }))`,
      `on("hover", pick<Size>(size, open ? { sm: small } : { md: medium }))`,
      `on("hover", pick<Size>(size, ({ sm: small, md: medium } as const)))`,
      `ss(useMemo<Box>(() => ({ md: size }), [size]))`,
    ]) {
      expect(kinds(code), code).toEqual(["dynamic-value"]);
    }
  });

  it("does not let a blank string vouch for a call", () => {
    // The `" "` a list is joined with is a string as well, and it was enough.
    for (const code of [
      `ss({ md: names.join(" ") })`,
      `ss({ md: cn("p-1", names.join(" ")) })`,
      `ss({ md: names.filter(Boolean).join(" ") })`,
      `ss({ md: ["p-1", size + " "] })`,
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
      'ss({ md: " " + `p-${size}` })',
      `on("hover", size.replace(/\\s+/g, " "))`,
      `on("hover", { [names.join(" ")]: open })`,
    ]) {
      expect(kinds(code), code).toEqual(["dynamic-value"]);
    }
    // Where it is the value itself it is there to read, and builds nothing.
    for (const code of [
      `ss({ md: " " })`,
      `ss({ md: open ? "p-1" : " " })`,
      `ss({ md: match(tone, { a: "p-1", b: " " as string }) })`,
      `on("hover", cn("p-1", open && " "))`,
      `on("hover", { [" "]: open, "p-1": !open })`,
      `ss({ md: ["p-1", open && "p-2"].filter(Boolean).join(" ") })`,
      `ss({ md: cn("p-1", pick("p-2")) })`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });

  it("does not follow a value nested deeper than anyone writes, which could end the stack", () => {
    for (const [open, close] of [
      ["[", "]"],
      ["cn(", ")"],
      ['"" + (', ")"],
      ['(open ? "p-1" : ', ")"],
    ] as const) {
      const nested = (depth: number) => `${open.repeat(depth)}size${close.repeat(depth)}`;
      expect(kinds(`ss({ md: ${nested(60)} })`), open).toEqual(["dynamic-value"]);
      expect(kinds(`ss({ md: ${nested(3000)} })`), open).toEqual([]);
    }
  });

  it("does not fail the build on a ternary with more branches than the stack has room for", () => {
    const branches = 'open ? "p-1" : '.repeat(9000);
    expect(() => diag(`ss({ md: ${branches}size })`)).not.toThrow();
  });
});

/**
 * `"text-" + size` is as far out of sight as the template that says the same, but any string
 * in it vouched for all of it. Whole classes joined that way work, so what counts is whether
 * a class runs over a `+`. Only one that always does is reported.
 */
describe("a class or a variant put together with +", () => {
  const message = (code: string) => diag(code)[0]?.message ?? "";

  it("reports a piece nobody can read, and a class that runs from one piece into the next", () => {
    for (const code of [
      `ss({ md: "text-" + size })`,
      `ss({ md: size + "-lg" })`,
      `ss({ md: size! + " p-1" })`,
      `ss({ md: "p-1 " + size })`,
      `ss({ md: "w-[" + n + "px]" })`,
      `ss({ md: open ? "p-1" : "text-" + size })`,
      `ss({ md: "p-1 " + ("text-" + size) })`,
      `ss({ md: "p-1 " + cn("m-2", size) })`,
      `ss({ md: ["p-1", "m-2"].join(" ") + " text-" + size })`,
      `ss({ md: cn({ ["text-" + size]: open }) })`,
      `on("hover", "text-" + size)`,
      `on("hover", ss({ base: "text-" + size }))`,
      `variants({ base: { md: "text-" + size } })`,
      `const box = { md: "text-" + size };\nss(box);`,
      // Every piece is there to read here, and the class is in none of them.
      `ss({ md: "p-1" + "m-2" })`,
      `ss({ md: "grid-cols-" + 3 })`,
      `ss({ md: "p-" + (open ? "4" : "2") })`,
      `ss({ md: (open ? "text-" : "bg-") + (dark ? "black" : "white") })`,
      `ss({ md: "p-1" + (open ? "m-2" : "") })`,
      `ss({ md: "p-1" + (open ? " m-2" : undefined) })`,
      `ss({ md: "p-1" + (open ? " m-2 " : "") + "flex" })`,
      `ss({ md: "p-1 " + (open ? "m-" + 2 : "m-3") })`,
      `ss({ md: "p-" + match(size, { sm: "2", lg: "4" }) })`,
      `ss({ md: "p-1" + match(size, { sm: "" }, "m-2") })`,
      `ss({ md: "p-" + ((open ? "4" : "2") as string) })`,
      `ss({ md: "p-1" + (open ? "m-2 " + "flex" : " m-3") })`,
      `ss({ md: "p-" + { sm: "2", lg: "4" }[size] })`,
      `ss({ md: "p-" + ([1, 2, 4] as const)[step]! })`,
      `ss({ md: { sm: "p-2", lg: "p-4" }[size] + "m-2" })`,
      // `match` leaves no space around what it picks.
      `ss({ md: "p-1" + match(tone, { a: " m-2", b: " m-3" }) })`,
    ]) {
      expect(kinds(code), code).toEqual(["dynamic-value"]);
    }
  });

  it("names the piece, or else the class", () => {
    const piece = message(`ss({ md: "text-" + size })`);
    expect(piece).toContain('is set to `"text-" + size`, and `size` in it');
    expect(piece).toContain("match(size, { … })");
    expect(message(`ss({ md: "p-1 " + className })`)).toContain("ss({ … }, className)");
    for (const [code, made] of [
      [`ss({ md: "p-" + (open ? "4" : "2") })`, "p-4"],
      [`ss({ md: "flex p-1" + "m-2 grid" })`, "p-1m-2"],
      [`ss({ md: "flex w-[" + 10 + "px] grid" })`, "w-[10px]"],
      [`ss({ md: "p-1 " + 3 + "xl" })`, "3xl"],
      [`ss({ md: ["text-", "bg-"][kind]! + "black" })`, "text-black"],
    ] as const) {
      expect(message(code), code).toContain(`The \`+\` makes "${made}", which none`);
    }
    // A long one is shown by its two ends, on one line.
    const long = message(`ss({ md: "flex ${"p-1 ".repeat(30)}m-2" +\n  "grid text-sm" })`);
    expect(long).toContain('is set to `"flex p-1 ');
    expect(long).toContain('m-2" + "grid text-sm"`, which');
    expect(long).toContain('makes "m-2grid"');
    expect(long.length).toBeLessThan(400);
  });

  it("says nothing where a space keeps every class whole", () => {
    for (const code of [
      `ss({ md: "p-1 " + "m-2" })`,
      `ss({ md: "p-1" + " " + "m-2" })`,
      `ss({ md: "p-1\\n" + "m-2" })`,
      `ss({ md: "flex items-center " +\n  "p-4 text-sm" +\n  " font-medium" })`,
      `ss({ md: "p-1 " + (open ? "m-2" : "m-3") + " flex" })`,
      `ss({ md: "p-1" + (open ? " m-2" : "") })`,
      `ss({ md: "p-1 " + (open ? "m-2" : undefined) })`,
      `ss({ md: "p-1" + (open ? " m-2" + (n ? " flex" : "") : "") })`,
      `ss({ md: ("p-1 " + "m-2") as string })`,
      `ss({ md: "p-1 " + match(tone, { a: "m-2", b: "m-3" }) + " flex" })`,
      `ss({ md: "p-1 " + { a: "m-2", b: "m-3" }[tone] })`,
      `ss({ md: "p-1 " + cn("m-2", open && "m-3") })`,
      `ss({ md: "p-1 " + on("hover", "m-2") })`,
      `ss({ md: "p-1 " + pick<Tone>("m-2") + " flex" })`,
      `ss({ md: ["p-1", "m-2"].join(" ") + " flex" })`,
      `ss({ md: cn({ ["p-1 " + "m-2"]: open }) })`,
      // `md:false` is no class anyone waits for.
      `ss({ md: "p-1 " + (open && "m-2") })`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });

  it("says nothing where it cannot tell which pieces come together", () => {
    for (const code of [
      `ss({ md: "p-1" + (open ? " " : "") + (open ? "m-2" : "") })`,
      `ss({ md: "p-1" + ((open ? " " : "") + (open ? "m-2" : "")) })`,
      `ss({ md: (open ? "p-1 " : "p-2") + (open ? "m-2" : " m-3") })`,
      `ss({ md: (label && "m-2") + (label ? " " : "") + "flex" })`,
      // Works where `open` is "", and where it is `false` the class is `p-1false`.
      `ss({ md: "p-1" + (open && " m-2") })`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });

  it("takes no other + for one", () => {
    for (const code of [
      `ss({ md: n + 1 > 1 && "p-1" })`,
      `ss({ md: a + b === "ab" ? "p-1" : "p-2" })`,
      `ss({ md: "w-[calc(100%+1rem)]" })`,
      `ss({ md: () => "text-" + size })`,
      `data("active", n + 1 > 1, "p-1")`,
      `data("step", back ? -1 : +1, "p-1")`,
      `data("max", 1e+3, "p-1")`,
      `nth("2n+1", "p-1")`,
      `has("+ p", "p-1")`,
      // Under no prefix Tailwind finds each whole class itself.
      `ss({ base: "p-1 " + className, md: "p-1" })`,
      `ss("p-1 " + className, { md: "p-1" })`,
      `match(tone, { a: "p-1 " + className })`,
      `variants({ base: "p-1 " + shared })`,
    ]) {
      expect(kinds(code), code).toEqual([]);
    }
  });

  it("reports a variant made with it once, whatever its pieces are", () => {
    // The scanner reads each piece as a variant of its own, so `"op" + "en"` is none it has.
    for (const code of [
      `on("group-" + tone, "p-1")`,
      `on(["dark", "" + state], "p-1")`,
      `on(open ? "group-" + tone : "hover", "p-1")`,
      `on(("group-" + tone) as Key, "p-1")`,
      `until("m" + "d", "p-1")`,
      `between("lg" + x, "md", "p-1")`,
      `data("state", "op" + tone, "p-1")`,
      `data("state", "op" + "en", "p-1")`,
      `data("state", "on " + tone, "p-1")`,
      `data("is " + name, "open", "p-1")`,
      `data("open", "" + open, "p-1")`,
      `aria("current", "pa" + tone, "p-1")`,
      `withPrefix("data-[" + tone + "]", "p-1")`,
      `withPrefix("" + prefix, "p-1")`,
      `supports("display: " + mode, "p-1")`,
      `group("row-" + id, "hover", "p-1")`,
      `container("side-" + id, "@md", "p-1")`,
      `has(" " + selector, "p-1")`,
      `nth("2n+" + n, "p-1")`,
    ]) {
      expect(kinds(code), code).toEqual(["dynamic-value"]);
    }
    expect(message(`on("group-" + tone, "p-1")`)).toContain(
      'is given `"group-" + tone` for its state',
    );
  });

  it("looks four sums down for what stands next to a +, and no further", () => {
    // Further down it is the time that counts: see `deepest`. Nobody nests five.
    const sums = (depth: number) => `${'("" + '.repeat(depth)}"m-2"${")".repeat(depth)}`;
    expect(kinds(`ss({ md: "p-1" + ${sums(4)} })`)).toEqual(["dynamic-value"]);
    expect(kinds(`ss({ md: "p-1" + ${sums(5)} })`)).toEqual([]);
  });
});

/**
 * The walk over a recipe's class values was written out twice — once to enumerate them,
 * once to check them — and the second copy only ever asked one question. Both read
 * `recipeValues` now, so what is checked in `ss` is checked in a recipe.
 */
describe("a recipe, walked once for the scanner and the checks alike", () => {
  it("reports a class the merge always discards, wherever the recipe keeps it", () => {
    // The oldest check there is, and a recipe is where a design system keeps most of
    // its classes: every one of these was reported in `ss` and passed over here.
    for (const code of [
      `variants({ base: "p-4 p-2", variants: {} })`,
      `variants({ variants: { s: { lg: { md: "text-sm text-lg" } } } })`,
      `variants({ variants: { s: { a: "p-1" } }, compound: [{ s: "a", class: "flex block" }] })`,
      `variants({ slots: { root: "p-4 p-2" }, variants: {} })`,
      `variants({ slots: { root: "p-1" }, variants: { s: { a: { root: "mt-1 mt-2" } } } })`,
      `variants("flex block", { variants: {} })`,
      `variants("flex block")`,
    ]) {
      expect(kinds(code), code).toEqual(["dead-class"]);
    }
  });

  it("says nothing when one place overrides another, which is what they are for", () => {
    // An option over the base, a compound rule over an option: each is its own string,
    // and which of them applies is decided by the props, not by the merge.
    expect(kinds(`variants({ base: "p-2", variants: { s: { a: "p-4", b: "p-6" } } })`)).toEqual([]);
    expect(
      kinds(`variants({ variants: { s: { a: "p-4" } }, compound: [{ s: "a", class: "p-8" }] })`),
    ).toEqual([]);
    expect(kinds(`variants({ slots: { root: "p-2", title: "p-4" }, variants: {} })`)).toEqual([]);
  });

  it("says nothing about a bucket it cannot read in a recipe built with a spread", () => {
    // A spread can bring in `slots`, which makes `root` below a part's name rather than a
    // bucket — and `rootLarge` a perfectly good class value under it. Nothing in view
    // says which, and reporting it was a warning fired at code that works.
    const spread = `variants({ ...cardConfig, variants: { size: { lg: { root: rootLarge } } } })`;
    expect(kinds(spread)).toEqual([]);
    expect(kinds(`variants({ ...shared, variants: { s: { a: { md: pad } } } })`)).toEqual([]);
    // What is true of either shape is still said.
    expect(kinds(`variants({ ...shared, variants: {}, base: "p-4 p-2" })`)).toEqual(["dead-class"]);
    expect(kinds(`variants(...parts)`)).toEqual([]);
    expect(kinds(`variants(open ? { ...shared, md: pad } : "p-1")`)).toEqual([]);
    // A `...` inside a string is not a spread.
    expect(
      kinds(`variants({ base: { md: pad, after: "content-['...']" }, variants: {} })`),
    ).toEqual(["dynamic-value"]);
  });

  it("reports one beside a spread that can bring in nothing but more of the same", () => {
    // Any `...` in the call kept the whole recipe from being looked at, down to one in a list.
    for (const code of [
      `variants({ base: { md: pad }, variants: { s: { a: ["p-1", ...rest] } } })`,
      `variants({ base: { ...shared, md: pad }, variants: {} })`,
      `variants({ variants: { ...shared, s: { a: { md: pad } } } })`,
      `variants({ variants: { s: { ...shared, a: { md: pad } } } })`,
      `variants({ slots: { ...shared, root: { md: pad } } })`,
      `variants({ variants: {}, compound: [...rules, { class: { md: pad } }] })`,
      `variants({ a: "p-1", ...{ b: { md: pad } } }[tone], { variants: {} })`,
    ]) {
      expect(kinds(code), code).toEqual(["dynamic-value"]);
    }
  });

  it("says nothing about a method that only shares the name", () => {
    expect(kinds(`product.variants({ base: "p-4 p-2", variants: {} })`)).toEqual([]);
  });

  it("knows a config that has no variants at all, by the keys only a config has", () => {
    // Each of these is a config, and `extend: button` is a recipe, not a bucket set to a
    // variable. Read as a base value — an `ss` map — every one was reported for a key
    // that prefixes nothing.
    expect(kinds(`variants({ extend: button, defaults: chosen })`)).toEqual([]);
    expect(kinds(`variants({ extend: button, base: "shadow-md" })`)).toEqual([]);
    expect(kinds(`variants({ slots: { root: rootBase, title: "font-semibold" } })`)).toEqual([]);
    expect(kinds(`variants({ base: "rounded", compound: rules, defaults: chosen })`)).toEqual([]);
    expect(kinds(`variants({ slots, extend })`)).toEqual([]);
    // …and what is wrong inside one is still found, a level down where the parts are.
    expect(kinds(`variants({ slots: { root: { md: pad } } })`)).toEqual(["dynamic-value"]);
    expect(kinds(`variants({ extend: button, base: { md: pad } })`)).toEqual(["dynamic-value"]);
    expect(kinds(`variants({ slots: { root: "p-4 p-2" } })`)).toEqual(["dead-class"]);
  });
});

describe("aria(), in both of its shapes", () => {
  it("reads the class argument from where the count puts it", () => {
    expect(kinds(`aria("expanded", "flex block")`)).toEqual(["dead-class"]);
    expect(kinds(`aria("current", "page", "flex block")`)).toEqual(["dead-class"]);
    expect(kinds(`aria("current", "page", { base: "underline" })`)).toEqual([
      "bucket-as-dictionary",
    ]);
  });

  it("reports whitespace inside the variant, as data() does", () => {
    const [first] = diag(`aria("label", "close menu", "p-2")`);
    expect(first?.kind).toBe("spaced-prefix");
    expect(first?.message).toContain('aria(…, "close menu", …)');
    expect(first?.message).toContain("close_menu");
  });

  it("says nothing about the spellings that work", () => {
    expect(kinds(`aria("expanded", "rotate-180")`)).toEqual([]);
    expect(kinds(`aria("current", "page", "font-semibold")`)).toEqual([]);
    expect(kinds(`aria("label", "close_menu", "p-2")`)).toEqual([]);
    // Two arguments: the second is the class list, and a class list has spaces in it.
    expect(kinds(`aria("expanded", "rotate-180 opacity-100")`)).toEqual([]);
    expect(kinds(`aria(\n  "expanded",\n  "rotate-180 opacity-100",\n)`)).toEqual([]);
  });
});

describe("a container key handed to a helper that takes a flat class value", () => {
  it("is reported like any other bucket key", () => {
    // `@md` is as much an `ss` key as `md` is, and the family was missing from the set
    // this check compares against — so it was the one spelling of the mistake let through.
    expect(kinds(`on("hover", { "@md": "grid-cols-2" })`)).toEqual(["bucket-as-dictionary"]);
    expect(kinds(`until("md", { "@max-lg": "hidden" })`)).toEqual(["bucket-as-dictionary"]);
  });
});

describe("a file saved with a byte order mark", () => {
  it("is checked like any other", () => {
    // Common on Windows. The BOM sat in front of the first-line import, which the
    // import patterns are anchored to, and every check in the file went quiet.
    const bom = "﻿";
    expect(
      diagnose(`${bom}import { ss as tw } from "tailess";\ntw({ md: "p-1" });`).map((d) => d.kind),
    ).toEqual(["renamed-import"]);
    expect(
      diagnose(`${bom}import { between } from "tailess";\nbetween("lg", "sm", "block");`).map(
        (d) => d.kind,
      ),
    ).toEqual(["empty-range"]);
  });
});

describe("a prefixed class the build cannot hand to Tailwind", () => {
  it("names it, since the literal in the source is not the class on the element", () => {
    // `{`, `}` and `\` break @source inline(…), so the scanner drops the class — and the
    // runtime builds `md:after:content-['{']` while Tailwind only ever sees the unprefixed
    // literal. Silent until this.
    const [found] = diag(`ss({ md: "after:content-['{']" })`);
    expect(found?.kind).toBe("uncarried-class");
    expect(found?.message).toContain("md:after:content-['{']");
    // Four backslashes in this template are two in the source, which is one in the value.
    expect(kinds(`on("hover", "before:content-['\\\\']")`)).toEqual(["uncarried-class"]);
    expect(kinds(`on("hover", "after:content-['}']")`)).toEqual(["uncarried-class"]);
  });

  it("names one whose backslash is in the prefix, not the class", () => {
    // What the literal-underscore warning used to advise: `\_` in a helper's selector,
    // condition or attribute value. The scanner drops it like any other backslash, and
    // `check --strict` said "nothing to check" and exited 0 over an unstyled element.
    const [found] = diag(`withPrefix("has-[.my\\\\_class]", "p-2")`);
    expect(found?.kind).toBe("uncarried-class");
    expect(found?.message).toContain("has-[.my\\_class]:p-2");
    expect(kinds(`withPrefix("supports-[--my\\\\_var:1]", "grid")`)).toEqual(["uncarried-class"]);
    expect(kinds(`data("status", "in\\\\_progress", "p-2")`)).toEqual(["uncarried-class"]);
    // A backslash outside any bracket is not a Tailwind class to begin with.
    expect(kinds(`withPrefix("md", "a\\\\b")`)).toEqual([]);
  });

  it("stays quiet about the same class unprefixed, and about a brace that is not a class", () => {
    expect(kinds(`ss({ base: "after:content-['{']" })`)).toEqual([]);
    expect(kinds(`ss("after:content-['{']")`)).toEqual([]);
    expect(kinds(`on("hover", fmt("{", x))`)).toEqual([]);
    // And about a double quote, which is carried now.
    expect(kinds(`ss({ md: 'after:content-["x"]' })`)).toEqual([]);
    // And about a semicolon, carried too: Tailwind generates `md:bg-[url(…;base64,…)]`.
    expect(kinds(`ss({ md: "bg-[url(data:image/png;base64,AAAA)]" })`)).toEqual([]);
  });

  it("names one holding both kinds of quote, which no directive string can hold", () => {
    // Dropped like a brace, and as silent: `check` said there was nothing to check.
    const [found] = diag("ss({ md: `after:content-['a\"b']` })");
    expect(found?.kind).toBe("uncarried-class");
    expect(found?.message).toContain(`"md:after:content-['a"b']"`);
    expect(found?.message).toContain("both kinds of quote");
    expect(kinds('on("hover", `before:content-[\'"\']`)')).toEqual(["uncarried-class"]);
  });

  it("names a both-quote value once, by the helper that took it", () => {
    // The helper's own report already names it; the class built from it — `_` for each
    // space — is the same mistake, not a second one.
    expect(kinds(`supports('(content: "it\\'s")', "italic")`)).toEqual(["unusable-query"]);
    expect(kinds(`has('[data-x="it\\'s"]', "p-2")`)).toEqual(["unusable-query"]);
  });
});

describe("a call that does not run", () => {
  // Enumeration reads comments and docs on purpose — an extra candidate is free. The
  // checks must not: each of these failed `check --strict` over a line that never runs.
  const at = (file: string, code: string) => diagnose(code, file).map((d) => d.kind);
  const live = `import { ss } from "tailess";\nexport const a = ss({ base: "flex", md: big ? "p-6" : "p-2" });\n`;

  it("says nothing about one in a comment", () => {
    expect(at("a.ts", `${live}// was: ss({ md: size });\n`)).toEqual([]);
    expect(at("a.ts", `${live}/** Do not write \`ss({ md: size })\`. */\n`)).toEqual([]);
    expect(at("a.ts", `${live}/* ss({ md: size }) */\n`)).toEqual([]);
  });

  it("says nothing about one in an HTML comment in markup", () => {
    const vue =
      `<script setup>\nimport { ss } from "tailess";\n</script>\n<template>\n` +
      `  <!-- old: <div :class="ss({ md: props.size })"> -->\n` +
      `  <div :class="ss({ base: 'flex', md: 'gap-2' })" />\n</template>\n`;
    expect(at("App.vue", vue)).toEqual([]);
  });

  it("says nothing about one in a Markdown code fence or code span", () => {
    for (const fence of ["```", "~~~"]) {
      const md = `# ui\n\n${fence}ts\nimport { ss } from "tailess";\nss({ md: size });\n${fence}\n`;
      expect(at("README.md", md), fence).toEqual([]);
    }
    const mdx =
      `import { ss } from "tailess"\n\n<div className={ss({ base: "p-2", md: "p-4" })} />\n\n` +
      "Never write `ss({ md: size })`.\n\n```tsx\nss({ md: size });\n```\n";
    expect(at("docs.mdx", mdx)).toEqual([]);
  });

  it("still reports the same call where it runs", () => {
    expect(at("a.ts", `${live}ss({ md: size });\n`)).toEqual(["dynamic-value"]);
    // Inside a template's interpolation is code, not a string.
    expect(at("a.ts", `${live}const c = \`x \${ss({ md: size })}\`;\n`)).toEqual(["dynamic-value"]);
    const vue =
      `<script setup>\nimport { ss } from "tailess";\n</script>\n` +
      `<template><div :class="ss({ md: props.size })" /></template>\n`;
    expect(at("App.vue", vue)).toEqual(["dynamic-value"]);
    const mdx = `import { ss } from "tailess"\n\n<div className={ss({ md: size })} />\n`;
    expect(at("docs.mdx", mdx)).toEqual(["dynamic-value"]);
  });
});

describe("a file a bundler wrote", () => {
  // Qwik's `server/` and vinxi's `.vinxi/build` hold minified bundles such as
  // `import{ss as s}from"tailess"`. Each helper there was reported as a renamed import,
  // so `check --strict` and `diagnostics: "error"` failed after a successful build.
  const statements = Array.from({ length: 60 }, (_, i) => `var a${i}=s({md:"p-${i % 9}"})`);
  const minified = `import{ss as s,on as o}from"tailess";${statements.join(";")};export{a1};`;

  it("is not checked when it is minified", () => {
    expect(minified.length).toBeGreaterThan(1000);
    expect(diagnose(minified, "server/entry.preview.js")).toEqual([]);
  });

  it("is not checked when it carries a source map comment", () => {
    const code = `import { ss as s } from "tailess";\ns({ md: size });\n//# sourceMappingURL=index.js.map\n`;
    expect(diagnose(code, ".output/index.js")).toEqual([]);
  });

  it("still checks source with a long line that is not code, like an SVG path", () => {
    const path = `M0 0${" L1 1".repeat(300)}`;
    const code = `import { ss as tw } from "tailess";\nexport const Icon = () => <svg><path d="${path}" /></svg>;\n`;
    expect(diagnose(code, "Icon.tsx").map((d) => d.kind)).toEqual(["renamed-import"]);
  });
});

describe("keys a project declares for its own CSS", () => {
  // Read back so the build's note about a breakpoint or variant the CSS adds can go quiet
  // for one that already has its key. See `declaredKeys`.
  const lines = (...parts: string[]) => parts.join("\n");

  it("reads configure({ keys }) in a file that imports tailess", () => {
    const esm = lines(
      `import { configure } from "tailess";`,
      `configure({ keys: ["3xl", 'sidebar-open'] });`,
    );
    expect(declaredKeys(esm).sort()).toEqual(["3xl", "sidebar-open"]);
    const cjs = lines(
      `const { configure } = require("tailess");`,
      `configure({ merge: m, keys: ["hocus"] });`,
    );
    expect(declaredKeys(cjs)).toEqual(["hocus"]);
  });

  it("reads a CustomKeys augmentation, quoted or bare", () => {
    const code = lines(
      "export {};",
      `declare module "tailess" {`,
      "  interface CustomKeys {",
      `    "3xl": true;`,
      "    'sidebar-open': true;",
      "    hocus?: true",
      "  }",
      "}",
    );
    expect(declaredKeys(code).sort()).toEqual(["3xl", "hocus", "sidebar-open"]);
  });

  it("ignores a configure() that is not tailess's, and a commented-out one", () => {
    expect(
      declaredKeys(lines(`import { configure } from "other";`, `configure({ keys: ["3xl"] });`)),
    ).toEqual([]);
    expect(
      declaredKeys(lines(`import { ss } from "tailess";`, `// configure({ keys: ["3xl"] });`)),
    ).toEqual([]);
  });

  it("ignores a CustomKeys that does not add to tailess's types", () => {
    expect(declaredKeys(lines("// tailess", `interface CustomKeys { "3xl": true }`))).toEqual([]);
  });
});

describe("a call of configure()", () => {
  // It is looked for in the text as it is, before that is read for what in it is a comment.
  it.each(["configure({", "configure\n  ({", "configure /* once */ ({", "configure // once\n  ({"])(
    "is found written as %j",
    (call) => {
      const source = `import { configure } from "tailess";
${call} prefix: "tw", keys: ["3xl"], merge: m });`;
      expect(configuresRender(source)).toBe(true);
      expect(configuredPrefixes(source).own).toEqual(["tw"]);
      expect(declaredKeys(source)).toEqual(["3xl"]);
      expect(configuresMerge(source)).toBe(true);
      expect(callsConfigureMerge(source)).toBe(true);
    },
  );
});

describe("configuresRender", () => {
  // Whether an app calls configure() with what a render depends on. The browser reports
  // a call like this that never ran there, so a false "yes" is a warning on working code:
  // most of these are the cases that must read "no".
  const withImport = (...lines: string[]) =>
    [`import { configure } from "tailess";`, ...lines].join("\n");

  it("reads a merge or keys at the top of the call's object", () => {
    expect(configuresRender(withImport(`configure({ keys: ["3xl"] });`))).toBe(true);
    expect(
      configuresRender(withImport(`configure({ merge: extendTailwindMerge({ extend: {} }) });`)),
    ).toBe(true);
    expect(configuresRender(withImport(`configure({ onWarn, keys: ["3xl"] });`))).toBe(true);
    expect(configuresRender(withImport(`configure({ merge });`))).toBe(true);
  });

  it("reads tailess' configure through a namespace import", () => {
    const source = [`import * as t from "tailess";`, `t.configure({ keys: ["3xl"] });`].join("\n");
    expect(configuresRender(source)).toBe(true);
  });

  it("is no for onWarn alone, which no render depends on", () => {
    expect(configuresRender(withImport(`configure({ onWarn: () => {} });`))).toBe(false);
  });

  it("does not take another object's merge for the call's", () => {
    // configuresMerge reads the first as a merge, and a mistake there only silences a check.
    expect(
      configuresRender(withImport(`configure({ onWarn });`, `const x = { merge: 1, keys: [] };`)),
    ).toBe(false);
    expect(configuresRender(withImport(`configure({ onWarn: pick({ merge: 1 }) });`))).toBe(false);
    // A key after a comma inside a nested object is that object's, not the call's.
    expect(
      configuresRender(withImport(`configure({ onWarn: pick({ level: 1, merge: 1 }) });`)),
    ).toBe(false);
  });

  it("is no for some other object's configure, though tailess' is imported", () => {
    expect(configuresRender(withImport(`i18n.configure({ keys: ["en"] });`))).toBe(false);
  });

  it("is no for another library's configure", () => {
    const source = [
      `import { ss } from "tailess";`,
      `import { configure } from "mobx";`,
      `configure({ keys: 1 });`,
    ].join("\n");
    expect(configuresRender(source)).toBe(false);
  });

  it("reads no call out of a comment or a string", () => {
    expect(configuresRender(withImport(`// configure({ keys: ["3xl"] });`))).toBe(false);
    expect(configuresRender(withImport(`const s = "configure({ keys: [] })";`))).toBe(false);
  });

  it("counts nothing it cannot name: a spread, a quoted key", () => {
    expect(configuresRender(withImport(`configure({ ...settings });`))).toBe(false);
    expect(configuresRender(withImport(`configure({ "keys": ["3xl"] });`))).toBe(false);
  });

  it("reads a prefix, which changes every variant class a render builds", () => {
    expect(configuresRender(withImport(`configure({ prefix: "tw" });`))).toBe(true);
    // One the build cannot read still changes the render.
    expect(configuresRender(withImport(`configure({ prefix: PREFIX });`))).toBe(true);
    // The default spelled out changes nothing, and a browser without it renders the same.
    expect(configuresRender(withImport(`configure({ prefix: "" });`))).toBe(false);
  });
});

describe("configuredPrefixes", () => {
  // The prefix the runtime puts first, so the one `collect` has to put first too. A miss
  // here leaves every variant class unstyled with the build reporting it; a false read
  // fronts a prefix no class carries, which changes nothing.
  const withImport = (...lines: string[]) =>
    [`import { configure } from "tailess";`, ...lines].join("\n");

  it("reads the prefix handed to tailess' configure as a string", () => {
    expect(configuredPrefixes(withImport(`configure({ prefix: "tw" });`))).toEqual({
      own: ["tw"],
      bare: ["tw"],
    });
    expect(configuredPrefixes(withImport(`configure({ prefix: 'tw', merge });`)).own).toEqual([
      "tw",
    ]);
    expect(configuredPrefixes(withImport("configure({ onWarn,\n  prefix: `ui`,\n});")).own).toEqual(
      ["ui"],
    );
  });

  it("reads it through a namespace import", () => {
    const source = [`import * as t from "tailess";`, `t.configure({ prefix: "tw" });`].join("\n");
    expect(configuredPrefixes(source)).toEqual({ own: ["tw"], bare: [] });
  });

  it("reads it however the package is reached: require, await import, a namespace of either", () => {
    // Only the `import` spellings were read. A CommonJS app's prefix never reached the
    // build, every class was listed as `md:tw:p-4`, and the message blamed the project for
    // calling configure() nowhere.
    for (const source of [
      `const { configure } = require("tailess");\nconfigure({ prefix: "tw" });`,
      `const { configure } = await import("tailess");\nconfigure({ prefix: "tw" });`,
      `const { ss, configure } = require('tailess');\nconfigure({ prefix: 'tw' });`,
    ]) {
      expect(configuredPrefixes(source), source).toEqual({ own: ["tw"], bare: ["tw"] });
    }
    for (const source of [
      `const t = require("tailess");\nt.configure({ prefix: "tw" });`,
      `const t = await import("tailess");\nt.configure({ prefix: "tw" });`,
    ]) {
      expect(configuredPrefixes(source), source).toEqual({ own: ["tw"], bare: [] });
    }
  });

  it("reads past a type, which leaves the value as written", () => {
    for (const value of [`"tw" as const`, `"tw" as Prefix`, `"tw" satisfies string`]) {
      expect(configuredPrefixes(withImport(`configure({ prefix: ${value} });`)).own).toEqual([
        "tw",
      ]);
      expect(configuredPrefixes(withImport(`configure({ prefix: ${value}, merge });`)).own).toEqual(
        ["tw"],
      );
    }
    // A value after the literal is not the literal.
    expect(configuredPrefixes(withImport(`configure({ prefix: "tw" as const + x });`)).own).toEqual(
      [],
    );
  });

  it("reads no namespace that is not the package's", () => {
    const source = [`const t = require("./tailess");`, `t.configure({ prefix: "tw" });`];
    expect(configuredPrefixes(source.join("\n"))).toEqual({ own: [], bare: [] });
  });

  it("keeps a plain call to a configure from elsewhere apart, for collect to decide", () => {
    // A barrel of the project's own hands `configure` on; this file cannot tell.
    const source = [`import { configure } from "@/lib/utils";`, `configure({ prefix: "tw" });`];
    expect(configuredPrefixes(source.join("\n"))).toEqual({ own: [], bare: ["tw"] });
  });

  it("reads nothing that is not a string written there", () => {
    expect(configuredPrefixes(withImport(`configure({ prefix: PREFIX });`)).own).toEqual([]);
    expect(configuredPrefixes(withImport(`configure({ prefix });`)).own).toEqual([]);
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder is the fixture
    expect(configuredPrefixes(withImport("configure({ prefix: `${p}` });")).own).toEqual([]);
    expect(configuredPrefixes(withImport(`configure({ prefix: "t" + "w" });`)).own).toEqual([]);
    expect(configuredPrefixes(withImport(`configure({ prefix: "" });`)).own).toEqual([]);
  });

  it("reads no prefix that is not the call's own", () => {
    expect(
      configuredPrefixes(withImport(`configure({ onWarn: pick({ prefix: "tw" }) });`)).own,
    ).toEqual([]);
    expect(configuredPrefixes(withImport(`logger.configure({ prefix: "app" });`))).toEqual({
      own: [],
      bare: [],
    });
    expect(configuredPrefixes(withImport(`// configure({ prefix: "tw" });`)).own).toEqual([]);
    expect(configuredPrefixes(withImport(`const s = 'configure({ prefix: "tw" })';`)).own).toEqual(
      [],
    );
  });
});

describe("what a file hands on, and takes, from tailess", () => {
  // A project's own barrel — `@/lib/utils` handing on `cn` and `ss` — is how a shadcn/ui
  // project reaches the helpers. `collect` reads these to check calls made through one.
  it("names what is handed on from the package, under its own name only", () => {
    expect(linksOf(`export { ss, on } from "tailess";`).fromTailess).toEqual(["on", "ss"]);
    expect(linksOf(`import { ss, on } from "tailess";\nexport { ss, on };`).fromTailess).toEqual([
      "on",
      "ss",
    ]);
    expect(linksOf(`export * from "tailess";`).fromTailess).toEqual(
      expect.arrayContaining(["configure", "match", "on", "ss", "variants"]),
    );
    // Renamed on the way out is handed on under a name the scanner does not look for.
    expect(linksOf(`export { ss as tw } from "tailess";`).fromTailess).toEqual([]);
    // A `cn` comes along with another helper. Alone it is nothing to follow: nearly every
    // file of a shadcn/ui project takes one, and reading them all would double a cold scan.
    expect(linksOf(`export { ss, cn } from "tailess";`).fromTailess).toEqual(["cn", "ss"]);
    expect(linksOf(`export { cn } from "tailess";`).fromTailess).toEqual([]);
  });

  it("names what is handed on from another of the project's files", () => {
    expect(linksOf(`export { ss } from "./utils";`).passes).toEqual([
      { from: "./utils", names: ["ss"] },
    ]);
    expect(linksOf(`export * from "./utils";`).passes).toEqual([{ from: "./utils", names: "*" }]);
    // A namespace is not the helpers themselves.
    expect(linksOf(`export * as u from "./utils";`).passes).toEqual([]);
  });

  it("names the helpers a file takes, and as what", () => {
    const links = linksOf(`import { ss, Button, on as when } from "@/lib/utils";`);
    expect(links.takes).toEqual([
      {
        from: "@/lib/utils",
        names: [
          { imported: "ss", local: "ss" },
          { imported: "on", local: "when" },
        ],
      },
    ]);
    expect(linksOf(`import { useState } from "react";`).takes).toEqual([]);
  });

  it("reads nothing out of prose, a comment, or a bundle", () => {
    expect(linksOf(`export { ss } from "tailess";`, "README.md").fromTailess).toEqual([]);
    expect(linksOf(`// export { ss } from "tailess";`).fromTailess).toEqual([]);
    expect(linksOf(`/* import { cn } from "./utils"; */`).takes).toEqual([]);
    // At the start of a line, inside a comment: what the raw text shows is not code.
    expect(linksOf(`/*\nimport { on } from "./utils";\n*/`).takes).toEqual([]);
  });

  it("reads each form however it is laid out, and in whatever order", () => {
    // Imports are hoisted, so the list can hand on what an import below it brings in.
    expect(linksOf(`export { ss };\nimport { ss } from "tailess";`).fromTailess).toEqual(["ss"]);
    expect(linksOf(`import {\n  Button,\n  on,\n} from "@/lib/utils";`).takes).toEqual([
      { from: "@/lib/utils", names: [{ imported: "on", local: "on" }] },
    ]);
    expect(linksOf(`import React, { ss } from "@/lib/utils";`).takes).toHaveLength(1);
    expect(linksOf(`export {\n  ss,\n} from "./utils";`).passes).toEqual([
      { from: "./utils", names: ["ss"] },
    ]);
  });

  it("finds nothing in a file that hands on and takes none of the helpers", () => {
    const none = { fromTailess: [], passes: [], takes: [] };
    // A shadcn/ui component, and one that imports its helpers from the package itself.
    expect(
      linksOf(`import { cn } from "@/lib/utils";\nexport { Button, buttonVariants };`),
    ).toEqual(none);
    expect(linksOf(`import { ss } from "tailess";\nexport const a = ss("p-4");`)).toEqual(none);
    expect(linksOf(`import type { on } from "./events";`)).toEqual(none);
  });
});

describe("a call made through the project's own barrel", () => {
  const card = `import { ss } from "@/lib/utils";\nss({ md: size });`;
  const through = (code: string, ...names: string[]) =>
    diagnosticsIn(sourceOf(code, "src/Card.tsx"), "src/Card.tsx", new Set(names));

  it("is checked once collect says the name came from one", () => {
    expect(through(card, "ss").map((d) => d.kind)).toEqual(["dynamic-value"]);
  });

  it("is left alone when nothing says so — the file never names tailess", () => {
    expect(diagnose(card, "src/Card.tsx")).toEqual([]);
    expect(through(card)).toEqual([]);
  });

  it("has its cn() checked when that came through as well", () => {
    const cls = `import { cn, ss } from "@/lib/utils";\ncn("p-1", { md: "p-4" });`;
    expect(through(cls, "cn", "ss").map((d) => d.kind)).toEqual(["bucket-as-dictionary"]);
    expect(through(cls, "ss")).toEqual([]);
  });

  it("checks only the names that came through it", () => {
    // `on` from somewhere else in the same file is not tailess's because `ss` is.
    const both = `import { ss } from "@/lib/utils";\nimport { on } from "./events";\non("click", { first: true });`;
    expect(through(both, "ss")).toEqual([]);
  });
});
