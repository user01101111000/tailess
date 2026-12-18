import { relative } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

/**
 * What a consumer's bundler actually emits for the browser.
 *
 * Two things are worth pinning here. The dev-only warnings must survive into a
 * development build — they are the guarantee this package is built around, and a
 * mistake in the `isDev` plumbing would remove them silently. And the runtime must
 * stay small: the warning text cannot be dead-code-eliminated (see the note in
 * `src/internal/env.ts` for the two rejected ways to try), so its cost is fixed and
 * should not be allowed to creep.
 */

interface Bundle {
  /** What a page loads up front: the entry, and each chunk it imports statically. */
  initial: string;
  /** Everything emitted, the chunks only an `import()` reaches included. */
  all: string;
}

/** Bundle the public entry the way a consumer's bundler would. */
async function bundleFor(mode: "production" | "development"): Promise<Bundle> {
  const result = await build({
    entryPoints: ["src/index.ts"],
    bundle: true,
    minify: true,
    format: "esm",
    write: false,
    // Vite, webpack, Next and Turbopack each give an `import()` a chunk of its own, fetched
    // only when the call runs. The dev-time rule check in `src/internal/rules.ts` is reached
    // that way, so a single bundle would count code no production page ever downloads.
    splitting: true,
    outdir: "out",
    metafile: true,
    // tailwind-merge is the consumer's to bundle; this is tailess' own cost. `clsx`
    // is no longer a dependency — `src/internal/join.ts` replaces it — so its bytes
    // are counted here rather than externalised.
    external: ["tailwind-merge"],
    define: { "process.env.NODE_ENV": JSON.stringify(mode) },
  });
  const outputs = result.metafile?.outputs ?? {};
  const text = new Map(
    (result.outputFiles ?? []).map((file) => [
      relative(process.cwd(), file.path).replaceAll("\\", "/"),
      file.text,
    ]),
  );
  const loaded = new Set<string>();
  const load = (path: string): void => {
    if (loaded.has(path)) return;
    loaded.add(path);
    for (const imported of outputs[path]?.imports ?? []) {
      if (imported.kind === "import-statement" && !imported.external) load(imported.path);
    }
  };
  const entry = Object.keys(outputs).find((path) => outputs[path]?.entryPoint);
  if (entry) load(entry);
  const read = (paths: Iterable<string>) => [...paths].map((path) => text.get(path)).join("\n");
  return { initial: read(loaded), all: read(Object.keys(outputs)) };
}

/** A distinctive fragment of each warning, so a reworded message still matches. */
const warnings = [
  "doesn't include tailess",
  "not one of ss()'s keys",
  "empty prefix",
  "contains whitespace",
  "empty range",
  "false in every browser",
  "not valid CSS",
  "literal underscore",
  "not a CSS custom property",
  "letters, digits",
  "was given an empty",
  "positions count from 1",
  "so no rule is ever generated for it",
  "not a config object",
  "names a recipe without slots",
  "No CSS rule for",
  "a variant comes before the prefix",
  "configure() ran after tailess had built",
  "replaced the prefix",
];

describe("the browser bundle", () => {
  it("keeps every dev warning in a development build", async () => {
    const { all } = await bundleFor("development");
    for (const fragment of warnings) expect(all).toContain(fragment);
    expect(all).toContain("getComputedStyle");
  });

  it("keeps the dev-time checks out of what a page loads up front", async () => {
    // A class on the page with no rule is checked by `rules.ts`, behind an `import()` that
    // only a development page runs. In the initial load it would cost every consumer
    // 1,290 characters (574 gzipped) of code that never runs — a fifth of `ss` + `cn`.
    // What a `configure()` call changes about the classes built before it is checked by
    // `late.ts` the same way: inline, it cost every project that calls `configure()` 1,239
    // characters (499 gzipped), measured, for code no production page runs.
    const { initial, all } = await bundleFor("production");
    for (const message of ["No CSS rule for", "configure() ran after tailess had built"]) {
      expect(initial).not.toContain(message);
      expect(all).toContain(message);
    }
    // The chunks themselves. The rule check: 1,654 characters (971 gzipped) when it moved
    // out, 2,264 (1,262) once it also said when the configure() the build saw never ran in
    // the browser, 2,600 (1,421) once it fetched a stylesheet from another origin to read
    // it, and 3,142 (1,690) once it named a class with a variant in front of the prefix as
    // built before configure() rather than blaming a variable. The `configure()` check:
    // 1,295 (740).
    expect(all.length - initial.length).toBeLessThan(4_650);
  });

  it("stays within its size budget", async () => {
    const { initial: code } = await bundleFor("production");
    // 6,165 chars minified today (~2.8 kB gzipped), roughly a fifth of which is the
    // warning text that cannot be eliminated. Raise this deliberately, and only for
    // something worth shipping to every consumer's users. Raised from 5,500 for
    // variadic arguments and nested buckets in `ss` — +634 chars, +270 gzipped — which
    // is what removed `cn(ss(…), …)` from every call site. Vendoring `clsx` as
    // `join` moved 135 chars in and a dependency out, and gzipped 35 bytes smaller.
    // Raised again from 6,000 for the container-query and `not-*` keys: +265 chars,
    // +100 gzipped, for 84 keys — container queries being the one Tailwind v4 feature
    // `ss` could not express at all. Deriving both families from a size list rather
    // than writing them out kept that number down by another 94.
    //
    // Raised from 6,400 for `supports`/`notSupports`/`vars`: 6,165 -> 8,219 chars,
    // 2,835 -> 3,660 gzipped. Most of that is warning text, and it buys five silent
    // failures a `withPrefix` spelling could not catch — a combined query missing a
    // pair of parentheses on either side (compiles, false in every browser), a
    // top-level `not` beside an `and` (invalid CSS, rule discarded), an empty query,
    // a character no class name can carry (the build enumerates nothing, so the
    // class has no rule), and a literal underscore (read as a space).
    //
    // Raised again to 9,300 for the named `group`/`peer`/`container` variants:
    // 8,219 -> 9,020 chars, 3,660 -> 3,978 gzipped. Names fail silently in several
    // ways — an empty one, a `/` or a `:` gets no rule at all, and a `.` emits a
    // parent matcher that reads as two classes — and a container name is stricter
    // again, because Tailwind writes it into `container-name:` and the `@container`
    // prelude where CSS demands a <custom-ident>. That second alphabet, and the
    // keyword list that goes with it, is most of the cost here.
    //
    // Raised again to 10,000 for the `has-*` / `in-*` key families and the
    // `has`/`notHas`/`inside` helpers: 9,020 -> 9,789 chars, 3,978 -> 4,179 gzipped.
    // Tailwind compounds both with exactly the 36 states `group-*` and `peer-*` use,
    // so the keys derive from one list rather than being written out, and 72 of them
    // cost 47 characters — which is the whole of what a consumer importing only `ss`
    // and `cn` pays, since `ss` needs the key order. The rest is the helpers.
    //
    // Raised again to 10,800 for the four `nth-*` helpers: 9,789 -> 10,510 chars,
    // 4,179 -> 4,440 gzipped. Less than it looks: the empty-value and unusable-character
    // checks `has`, `inside` and `supports` each carried a copy of now live in one
    // `internal/arbitrary.ts`, which paid for about half of what the four added.
    //
    // Raised again to 11,200 for `variants()`: 10,510 -> 10,935 chars, 4,440 -> 4,601
    // gzipped, and 425 of those characters are the whole recipe builder — it is a
    // wrapper over `ss`, not a second engine, which is the reason it costs so little
    // and the reason a variant option can be an `ss` map at all.
    //
    // Raised again to 12,200 for slots, `extend`, boolean variants and compound rules
    // that match a list: 10,935 -> 11,933 chars. All of it lands in `variants`, which
    // goes 497 -> 1,733 chars on top of `ss` + `cn`. Those four are the whole of what
    // sends a team to `tailwind-variants` instead, and a multi-part component is the
    // shape every non-trivial one has — but it is a real doubling of that helper, and
    // the reason it is acceptable is the line below.
    //
    // Raised again to 13,000 for the two `variants` defects an adversarial review found:
    // 11,933 -> 12,640 chars. A numbered variant group — `{ cols: { 1: …, 2: … } }` —
    // was typed as a *boolean* one, because numeric keys leave `keyof O & string` empty
    // and `never` extends `"true" | "false"`, so every value the types accepted did
    // nothing and `2`, the one that worked, was a compile error. And a flat recipe could
    // extend a slotted one: it compiled as returning `string`, returned an object of
    // parts, and dropped every class the child declared. The types refuse both now; most
    // of the 707 characters is the warning text for the second, which is only reachable
    // through a cast — and is exactly where it used to be silent.
    //
    // Raised again to 13,500 for the `variants` hardening the same review asked for:
    // 12,640 -> 13,226, all of it inside that helper (7,666 -> 8,250 on top of `ss` + `cn`)
    // and none of it paid by a consumer who does not import it. A slot or group named
    // `__proto__` was silently dropped and reassigned the accumulator's prototype — a
    // declared class emitted nowhere, with no error. `config` and `variants` were the
    // caller's own live objects behind a `readonly` declaration, so writing to them made a
    // parent and a child disagree about the parent, and adding an option to
    // `component.variants` produced a class the runtime builds and the scanner can never
    // enumerate. Both are snapshots now. `variants("flex")` — cva's one-argument call —
    // threw an unattributed TypeError, and an `extend` cycle a bare `RangeError`.
    //
    // Raised again to 14,000 for four `configure` defects from the same review:
    // 13,226 -> 13,645, and this is the raise that moves `ss` + `cn` — 5,344 -> 5,683 —
    // so it is the one to weigh hardest. `configure({ keys })` promised declared keys "a
    // stable position, in the order given" and gave every one of them the same rank, so
    // the emitted order was whatever order the object literal happened to use and which
    // key won a `tailwind-merge` conflict depended on how someone typed it. The unknown-key
    // warning — the highest-frequency site in the package, one bucket map per component
    // per render — was the one with no memo, so a project mid-migration got a console line
    // per render and, under the documented fatal `onWarn`, a throw per render. `onWarn`
    // could not see a warning that had already fired, which made "collect it in a test"
    // pass vacuously. And a custom `merge` returning a non-string put that value straight
    // into the class attribute.
    //
    // Raised again to 15,000 for the pre-announcement audit: 13,645 -> 14,659 chars,
    // 6,141 gzipped. `ss` + `cn` went 5,690 -> 5,808, and that is the part to weigh:
    // freezing the exported key lists the runtime itself reads (a caller's in-place
    // `screenKeys.reverse()` made `between()` warn falsely and reordered `responsive()`),
    // and ranking an undeclared key after every declared one rather than tied with the
    // first. Everything else is in `variants`, and is warning text for failures that were
    // silent: an `ss` map passed as a component's extra argument (the build reads the
    // recipe, never the component's calls, so `md:w-auto` had no rule and `check --strict`
    // passed), a compound rule naming a group the recipe does not declare (it applied to
    // everything; cva and tv never apply it), and `class`/`className` in the props (cva
    // and tv read them there; here they were dropped).
    //
    // Raised again to 15,500 for six more defects from the same audit: 14,659 -> 15,468
    // chars, 6,141 -> 6,466 gzipped. Four are in `variants` (+533). The snapshot was one
    // level deep, so a write to a compound rule, a default or an `ss` map inside an option
    // still changed a built recipe — the fix the 13,500 raise paid for, half done.
    // `component.slots` handed out the arrays every call spreads, which read as clsx
    // dictionaries through `ss` and which one write corrupted for good. And `extend`
    // inherited nothing, silently, from a plain config object (typed as inheriting its
    // variants) and from a flat recipe under a slotted one (whose `ss`-map options were
    // spread by slot name).
    //
    // The fifth is the one that moves `ss` + `cn`, 5,808 -> 6,003 (2,752 -> 2,811 gzipped):
    // the depth bound slowed a cycle rather than stopping it, so a map reaching itself from
    // four keys walked 4¹⁰ paths — nine seconds for one call, in production too — and warned
    // once per path on every call. It is cut where it closes now, and said once. The render
    // path costs the same, measured over a million calls. And 6,003 -> 6,077 for keeping the
    // settings on `globalThis`: an ESM app with a CommonJS component library loads both
    // builds, and `configure()` from the app never reached the library's copy.
    //
    // Raised again to 16,000 for the release-candidate audit: 15,468 -> 15,724 chars
    // (6,552 gzipped). +12 in `ss` + `cn` for an unknown-key warning that called working
    // Tailwind variants (`aria-checked`) "not a Tailwind variant". +244 in the helpers that
    // take an arbitrary value (`has`, `supports`, `nth`…): once the plugin carried a lone
    // `"` in a single-quoted `@source inline`, the check still called `[data-state="open"]`
    // unusable — a warning on working code that failed `--strict` — so the rule became
    // "an unclosed quote or both kinds", and a quoted `nth` position, which the old rule
    // caught by accident, got a check of its own rather than going silent.
    //
    // Raised to 16,250 for the audit's last round: 15,724 -> 16,006 chars (6,686 gzipped).
    // +220 in `variants`, for four regressions its own earlier fixes caused: a recipe map
    // that contains itself threw `RangeError` at import (the snapshot had no cycle guard),
    // `button(props, props.className)` warned that `className` was dropped, an extra
    // `{ base: "mt-2" }` was said to get no CSS, and the one-argument overload took a config
    // without `variants` as base classes. +34 in `ss` + `cn`: the integration check told
    // every jsdom and happy-dom test file that a correctly wired build was not. +28 in the
    // arbitrary-value helpers, whose underscore advice pointed at a spelling that is dropped.
    //
    // Raised to 16,500 for three things, none of them in `ss` + `cn`: 16,006 -> 16,307
    // chars (6,784 gzipped). +107 across the small helpers: `aria` takes a value, the way
    // `data` does — `aria-current="page"` and `aria-sort` had no spelling short of
    // `withPrefix` — `responsive(base, null)` threw out of a render, a `match` keyed by
    // `null` found a case spelled "null", and `vars` wrote `--w: false` for a condition
    // that was. +143 in `variants`, which no longer needs `variants`: `{ slots }` alone
    // and `{ extend, defaults }` were read as base classes, emitting `slots:root:p-2` for
    // one and dropping the parent for the other. The types refused both, which is how
    // anyone found out; the runtime asks the question the types ask now, of the same keys.
    // And +51 for a variant nobody passed being `false`: read as nothing, a boolean's
    // `false` option and every compound rule asking for `false` went unapplied until
    // someone remembered `defaults: { active: false }` — no error, no warning, an element
    // missing the classes written for exactly that state.
    //
    // Not raised for the check that each variant class on the page has a rule — the
    // silent failure `tailess check` cannot see, a class built from a spread or a computed
    // key. 16,307 -> 16,407 chars (6,835 gzipped), all 100 of them in `ss` + `cn`: the
    // `import()` that loads the check once the marker shows the integration is wired. The
    // check itself is a chunk of its own, measured apart by the test above. Inline it was
    // +1,290 (+574 gzipped), a fifth of `ss` + `cn`, for code no production page runs.
    //
    // Raised to 16,750 for the check that the browser ran the `configure()` the build saw:
    // 16,407 -> 16,506 chars (6,890 gzipped). Called only in a root layout, it ran on the
    // server alone; the browser merged with the defaults, and React's hydration error was
    // all anyone saw of it. +62 in `ss` + `cn`, the `configured()` reader the lazy chunk
    // is handed, and +37 in `configure` itself, which records that it set a merge or keys.
    // The check and its message are in the lazy chunk.
    //
    // Raised to 17,250 for Tailwind's `prefix()`: 16,581 -> 17,118 chars (6,915 -> 7,144
    // gzipped). With `@import "tailwindcss" prefix(tw)` only a class that starts with the
    // prefix has a rule — `tw:md:p-4`, never `md:tw:p-4` — and every variant tailess added
    // went in front of it, so no class it built in such a project had CSS. +57 in `ss` +
    // `cn`, which hand each class to what `configure({ prefix })` set. The other 480 — the
    // code that moves the prefix, and a warning for one Tailwind refuses — load with
    // `configure`, which a project with a prefix calls anyway, so the projects without one
    // pay 57 characters for it.
    //
    // Raised to 17,650 for a `configure()` that comes too late: 17,118 -> 17,511 chars
    // (7,144 -> 7,331 gzipped). A module builds its classes when it is imported, so a call
    // in the body of an entry ran after every styles file it imported — with a prefix that
    // is `md:tw:p-4`, a class with no rule; with a merge, a theme token dropped — and
    // nothing said so. +143 in `ss` + `cn` (+70 gzipped), which keep a bounded record of
    // what they build before a prefix or a merge is set, in development; the call re-runs
    // it, so it speaks only when something would have come out differently. +246 in
    // `configure`, which reads that record and loads the check — a chunk of its own — only
    // when there is something to check.
    //
    // Note what this number is and isn't: every module here is side-effect free, so it
    // is the cost of importing *everything*. A consumer using only `ss` and `cn` loads
    // 6,522 chars (3,068 gzipped), which is the number worth watching, since it is what
    // most projects actually pay; `variants` on top costs 4,811 (11,333). Measured with the
    // same esbuild settings as `bundleFor`, over `export { ss, cn } from "src/index.ts"`.
    expect(code.length).toBeLessThan(17_650);
  });

  it("pulls in no Node builtins", async () => {
    // This entry runs in the browser; a `node:` import here breaks web bundling.
    const { all: code } = await bundleFor("production");
    expect(code).not.toMatch(/require\(["']node:|from["']\s*node:/);
  });
});
