# AGENTS.md

Rules for anything writing code in this repository. Copy the **Using tailess** section
into your own project's `AGENTS.md` or `CLAUDE.md` if you use tailess there — it is the
part that keeps generated code from being silently unstyled.

## Using tailess

**Every Tailwind class must be a literal, right beside its variant.** The runtime builds
`md:p-6` while the page renders; Tailwind never sees that string in the source, so a
build plugin predicts it by reading the call. When it cannot, the class lands on the
element with no rule behind it — no error anywhere, just an unstyled element.

Never do these, however natural they look:

- Hoist a class into a `const` and pass the variable: `ss({ md: size })`
- Build one by interpolation, `` ss({ md: `text-${scale}` }) ``, or with `+`:
  `ss({ md: "text-" + scale })`
- Use a computed key: `ss({ [bp]: "p-4" })`
- Take the map itself from a prop, a parameter, a function or a package: `ss(props.box)`,
  `items.map((item) => ss(item.box))`, `ss(makeBox())`, or a spread of one
- Rename the import: `import { ss as tw }` removes every prefixed class `tw()` builds

Do these instead:

- `match(value, { a: "p-2", b: "p-8" })` for a lookup — every branch stays literal
- `ss({ md: cond ? "p-4" : "p-2" })` — both branches are read
- `const box = { base: "p-4", md: "p-8" }` and `ss(box)` for a map used twice: a name is
  followed to the map it holds, in the same file or in a scanned file it is imported from.
  A recipe's config, a member (`styles.card`) and a lookup (`sizes[size]`) are read too
- `vars({ "--w": `${n}%` })` with `w-[var(--w)]` for a value that comes from data
- `button(props, ss({ md: "w-auto" }))` for a responsive override at a component's call
  site — the build reads `ss(…)` calls, never `button(…)`, so a bare map there is unstyled
- Keep a component's classes in a `*.styles.ts` beside it, as `variants(…)` recipes, and
  pass the recipe **state, not classes**: `button({ tone, loading }, className)`
- With `@import "tailwindcss" prefix(tw)`, call `configure({ prefix: "tw" })` — the prefix
  a string literal — and write `tw:` on every class: tailess then builds `tw:md:p-4`, the
  only spelling Tailwind has a rule for
- Call `configure()` in a module of its own that the entry imports first. A styles file
  builds its classes when it is imported, so a call in the entry's body comes too late for
  them: `md:tw:p-4` has no rule. A component library never calls it

`base` is exempt: it adds no prefix, so Tailwind finds the literal wherever it lives.

Run `npx tailess check` after generating class-building code. It compiles the project
and exits 1 if a class has no CSS. `npx tailess doctor` answers whether the plugin is
wired up at all. In CI, build first and run `npx tailess check --strict --dist <output>`
(`dist`, `build`, `.next`): `check` alone compiles the stylesheet itself, so it proves a
class would get CSS, and `--dist` proves the build gave it some. On Rsbuild, leave out
`pluginTailwindcss()` unless the CSS imports what `tailess emit` writes: it compiles
Tailwind before `tailess/postcss` can run.

**A green `check` is not proof for a computed key, or for a map from a prop, a function
or a package.** It verifies the classes the scanner enumerated, and those enumerate nothing
— so there is no candidate to fail and the gate exits 0 while the element is unstyled. It
cannot report them either: `ss({ md: "p-4" }, className)` is how a component takes its
caller's class, and looks the same. What it cannot read under a prefix *is* reported, in an
`ss` bucket and in any helper's argument — a variable, an interpolated template, a class put
together with `+`, a computed prefix, such a map: `on("hover", size)`, `until(bp, "p-2")`,
`ss({ md: props.box })` — and fails `check --strict`. So does what a `cn`, `match` or `ss`
call hands on there: `ss({ md: cn("p-4", className) })` has to be
`ss({ md: "p-4" }, className)`. A call it does not know still passes when it has a class in
it: `ss({ md: twMerge("p-4", className) })`. Follow the rules; do not lean on the check to
catch you.

In development the browser covers what the gate cannot: a variant class on the page with
no CSS rule prints `[tailess] No CSS rule for "…"` to the console a few seconds after it
renders. It only knows what was rendered, so it is a last line, not a reason to write the
shapes above. It starts once tailess builds a class in the browser; where every call runs
on the server (Next.js server components, Astro), call `checkStyles()` from
`instrumentation-client.ts` or a layout `<script>`.

## Working on this repository

Read `CONTRIBUTING.md` first — in particular **The one invariant** and the
**Adding a helper** checklist. The short version:

- A helper touches **seven** places. Miss the scanner's name list in
  `src/extract/scan.ts` and everything stays green while every class it builds is
  unstyled.
- `test/extract/runtime-parity.test.ts` is what holds the runtime and the scanner
  together. A new helper needs a case there.
- Build **before** you test: `test/integration/plugin-shape.test.ts` asserts on `dist/`
  and skips itself when there is none.

```sh
npm run lint && npm run typecheck && npm run build && npm test
```

### House rules

- **Verify, do not assert.** Every claim about Tailwind's behaviour in this repository
  was established by compiling something. If you are about to write "Tailwind does X",
  compile it first.
- **A warning that fires on working code is a bug.** The diagnostics have a deliberately
  high bar: report only what *cannot* work. The silent half of each test suite — the
  cases that must stay quiet — matters more than the loud half.
- **Do not widen the runtime.** It has one dependency and no Node imports. Anything that
  walks the file system belongs in `src/extract`, `src/integration` or `src/check`.
- Add a changeset for anything that changes published behaviour. A fix that lets `check` or a
  type fail a project that passed is a `minor`, not a `patch`: the table under **What counts
  as stable** in `CONTRIBUTING.md` has the rest.
