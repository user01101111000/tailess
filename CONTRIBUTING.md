# Contributing to tailess

Thanks for your interest in improving **tailess**! 🎉
This package is open for contributions from everyone. If you want to add new helpers,
improve types, fix bugs, or sharpen the docs, please follow the guidelines below so we
keep the toolkit small, type-safe, and stable.

## 🔧 What You Can Contribute

You may contribute:

- New class-composition helpers (in the spirit of `ss`, `responsive`, `on`, `match`…)
- Improvements to existing helpers or their TypeScript types
- Bug fixes
- Additional tests and edge-case coverage
- Documentation updates (README, JSDoc, this guide)

### Important Requirements

- Keep the runtime footprint tiny. tailess has exactly one runtime dependency,
  `tailwind-merge` — **avoid adding another** unless there is a strong, discussed reason.
  (`clsx` is vendored as `src/internal/join.ts` rather than depended on.)
- Helpers must be **general-purpose and framework-agnostic** (no React/Vue/etc. coupling).
- Every export must ship **proper TypeScript types**, and custom config keys must stay
  type-safe at the call site.
- Add or update **tests** for every change — the code and its test live in mirrored trees.
- Every module must stay **side-effect free** so it tree-shakes. `sideEffects` lists only
  `./dist/cli.js`, which is the binary and calls `main()`; nothing else may.

## 🗂 Project Structure

Source lives in `src/`, tests mirror it in `test/`:

```text
src/
  utils/        # the runtime helpers — ss, cn, on, has, nth, variants, vars…
  internal/     # what they share, not exported: settings.ts is configure(), verify.ts,
                # rules.ts and late.ts are the checks a browser runs in development.
                # Some of it serves the build too, and selector.ts, shared.ts and once.ts
                # only that
  extract/      # the scanner: scan.ts tokenises, extract.ts enumerates candidates,
                # diagnose.ts proves what cannot work, collect.ts walks the files,
                # recipe.ts says where the class values are in a variants() config,
                # names.ts puts a map held in a variable in the place of its name,
                # language.ts tells comments from code and text in each kind of file,
                # modules.ts finds what a file imports, packages.ts where a package is,
                # in node_modules or in Yarn's Plug'n'Play, and read.ts reads the files,
                # a few at a time
  integration/  # inject.ts writes the @source inline(…) prelude, theme.ts reads
                # @theme / @custom-variant, merge.ts finds the classes tailwind-merge
                # misreads, notes.ts makes findings of those two, css.ts tells the
                # at-rules of a stylesheet from its comments and strings, entry.ts finds
                # the Tailwind entry and stylesheet.ts the file an @import names,
                # share.ts says which classes each of several stylesheets needs, by
                # what its Tailwind reads (reach.ts) and what its pages import
                # (pages.ts), awaited.ts finds the modules that an import names and that
                # are not there yet, sidecar.ts, options.ts and report.ts serve the plugins
  check/        # the `tailess` binary: run.ts drives it, verify.ts is the comparison,
                # foreign.ts tells another library's classes from tailess's, dist.ts
                # reads what a build wrote, list.ts the file `tailess emit` wrote, and
                # imports.ts says where CSS ignores an @import of it. aliases.ts tells
                # which file an alias in a stylesheet means. watch.ts is `emit --watch`,
                # and setup.ts is `doctor` and `init`. modules.ts reads what a config
                # takes from other files and packages, and nuxt.ts knows what Nuxt loads
                # beside those. cli.ts finds the stylesheets that Tailwind's CLI alone
                # compiles, from what buildfiles.ts reads around them, and read.ts and
                # result.ts serve them all
  vite/         # the Vite plugin
  postcss/      # the PostCSS plugin
  build.ts      # the `tailess/build` entry — the scanner, as a library
  constants.ts  # the 305 keys and the breakpoint table
  types.ts      # the public types
  index.ts      # public entry — re-exports the public API
  cli.ts        # argv in, exit code out; everything else lives in check/run.ts
```

`test/` mirrors it directory for directory. The one thing worth knowing about the shape:
`utils/`, with what it takes from `internal/` and `constants.ts`, is what runs in the
browser, and everything else runs in the build. They meet at one invariant, which the next
section is about.

## ⛓ The one invariant

**Every class the runtime can build must be a candidate the scanner enumerates.**

The runtime writes `md:p-4` at render time; Tailwind never sees that in your source, so
the scanner has to predict it and hand it over via `@source inline(…)`. When the two
disagree the class still lands on the element — with no rule behind it. No console error,
no build error, nothing: the styles just do not apply. That is the failure this whole
package exists to prevent, and it is why the checklists below are not optional.

`test/extract/runtime-parity.test.ts` is the file that holds the two halves together.
Every helper has a case there that calls the runtime and the scanner on the same source
and asserts they agree.

### Adding a helper

A helper touches seven places. Miss the second one and everything is green while every
class it builds is unstyled.

1. `src/utils/<name>.ts` — the helper, with `@example` JSDoc. Its class argument is a
   `PrefixedClass<Key>` of `types.ts`, which refuses an `ss` map and a recipe nobody called.
   `test/types/class-values.test.ts` fails until the helper has a call in it.
2. `src/extract/scan.ts` — add its name to `helperNames`. **The scanner finds calls by
   identifier; without this it does not exist.** One that takes a bucket map, as `ss` and
   `responsive` do, goes into `readers` in `names.ts` as well: only there is a map held in a
   variable read.
3. `src/extract/extract.ts` — a `case` in `enumerate()` that builds the same class the
   runtime does, from the source text.
4. `src/extract/diagnose.ts` — a `case` in `check()` if any argument can be proven wrong
   (a dead class, an unusable arbitrary value).
5. `test/extract/runtime-parity.test.ts` — a case pinning that 2 and 3 agree with 1.
6. `src/index.ts` — the export, plus its types. `test/surface.test.ts` fails until each name
   is on its list, and a name on that list [stays](#-what-counts-as-stable).
7. `README.md` — the API section, and the two editor lists in *Sorting classes* and
   *Editor setup*. Add it to the prettier `tailwindFunctions` list **only** if every one
   of its string arguments is a class list; the plugin sorts all of them, and sorting a
   selector rewrites it.

### Adding a key

1. `src/constants.ts` — the key, in the family it belongs to.
2. `test/constants.test.ts` — it is verified against the real Tailwind compiler there, so
   a key that does not compile fails rather than shipping.
3. `README.md` — the Keys table, its per-family count, the total in three places, and the
   badge at the top. `llms.txt` and this guide give the total too. All written by hand, and
   `test/readme.test.ts` fails on each one that is wrong.

## 🛠 How to Contribute

1. **Fork** the project and clone your fork.
2. Install dependencies: `npm install`, on Node 22 from 22.18, 24 from 24.11, or 26. Those are
   what tsup asks for, which builds the package.
3. Create a new branch from `main` (e.g. `feat/until-helper` or `fix/ss-warning`).
4. Add your helper/fix following the existing structure, **with tests**.
5. Run the full check suite locally (see below) and make sure it is green.
6. **Add a changeset**: `npm run changeset` — pick the bump type and write a short summary
   (this is how the release is versioned; see [Versioning & Releases](#-versioning--releases)).
7. Open a **Pull Request** against `main`.
8. PRs are merged with **Squash and Merge**.
9. After approval and merge, CI opens a release PR from the changesets, or updates the open
   one. Merging that PR is what publishes to npm.

## ✅ Before You Open a PR

Run these locally — CI runs the exact same steps and must pass:

```sh
npm run lint        # Biome: lint + format check
npm run typecheck   # tsc --noEmit (checks src and test)
npm run build       # tsup: ESM + CJS + d.ts — before the tests, see below
npm test            # Vitest
```

**Build before you test.** `test/integration/plugin-shape.test.ts` asserts on `dist/` and
skips itself when there is none, so running the suite first leaves the check guarding the
string-named PostCSS entry green by never executing. CI builds first for the same reason,
and that suite now fails loudly rather than skipping when it finds no build there.

**Adding an entry, or a file to the package?** What npm installs shows nowhere in this
repository. It had grown to three times its size before anybody looked. `tsup.config.ts` puts
every module in it once per format, in chunks that the entries share, and
`test/package.test.ts` holds it to that: a second copy of the scanner, a source map, a file
that nothing loads or anything but `dist/` under `files` fails there.

**Touching `src/vite`, `src/postcss` or `src/integration`?** The suites call the plugins'
hooks directly, and a production build scans the source once, so neither shows that a save
reaches the stylesheet while a dev server runs. `scripts/hmr-smoke.mjs` does: it starts one,
adds a class by an edit and by a new file, and checks that each rule arrives and leaves
again. A last new file holds only a plain class with no tailess call. Tailwind reads that
class itself, and it arrives only if the stylesheet is rebuilt for the file. CI runs the
probe on the example's dev server, once for each Vite the README promises, and on `next dev`
with both bundlers. To run it yourself, after `npm run build` and an `npm install` in
`examples/vite-react`:

```sh
cd examples/vite-react
node ../../scripts/hmr-smoke.mjs --url http://127.0.0.1:5180/ --css src/app.css \
  --expect md:space-y-8 --edit src/App.styles.ts --new-file src/HmrProbe.ts \
  -- node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5180 --strictPort
```

Everything but CI's `example` job has Vite 8, and the README promises 5.2 and up. The commands
above try an older one once it is in the example, and `TAILESS_VITE` has the tests that build
with Vite use that one. A plain `npm install` in the example puts Vite 8 back:

```sh
npm install --no-save vite@5.2.0
cd ../..
TAILESS_VITE=examples/vite-react/node_modules/vite \
  npx vitest run $(grep -rl "helpers/vite.js" test)
```

The SvelteKit, Nuxt, React Router and Astro apps beside it carry the same probe as
`npm run smoke`, and `npm run verify` for the build and the gate — what CI's `frameworks`
job runs in each. So do `examples/monorepo`, whose smoke also edits the design system
under its Storybook, `examples/tailwind-cli`, whose probe reads the stylesheet
`tailwindcss --watch=always` writes beside `tailess emit --watch` (`--file` rather than
`--url`, since nothing serves it), and `examples/vite-postcss`, Vite with Tailwind through
`postcss.config`, where only the Vite plugin passes the probe's new-file step.

The gate reads the CSS the build wrote, with `--dist`. What it does not cover, a literal
class of another package or an app with no tailess of its own, `scripts/verify-css.mjs`
looks for, from the lists in `scripts/expected-css.mjs`. Keep such a list out of the app's
folder. Tailwind reads every text file there, so a class written in a script, a README or a
comment has a rule whether or not tailess ran, and a check that asks for it passes either
way. `test/examples.test.ts` compiles each folder with Tailwind alone to catch one.

**Touching the types?** CI checks them on TypeScript 5.0 and 7 as well. 5.0 is the oldest
the README promises, so a published type can use nothing newer. 7 reports a call no
overload accepts against the last overload alone, so the order of `variants()`'s overloads
decides what a mistake reads as there. `test/types` compiles against `dist/` with this
repository's TypeScript; point `TAILESS_TSC` at another one's `bin/tsc` to ask that one:

```sh
npm install --prefix ../ts5.0 typescript@5.0
node ../ts5.0/node_modules/typescript/bin/tsc --noEmit -p tsconfig.types.json
TAILESS_TSC=../ts5.0/node_modules/typescript/bin/tsc npx vitest run test/types
```

For 7 it is `typescript@7` and `-p tsconfig.json`: that one reads all of `src` and every
test. `tsconfig.types.json` holds only the types and the tests of them, so a test in
`test/utils` that loads the scanner belongs in `test/extract` instead.

Handy extras: `npm run lint:fix` (auto-fix formatting), `npm run test:coverage`,
`npm run test:watch`, and `npm run bench`, which measures the README's Performance table. To
see the gate at work, run `npm run verify` in an example: `src/` here has no Tailwind
stylesheet for it to read.

## 🧭 What counts as stable

The README's [Versioning](README.md#versioning) is the promise: what a release may ask of a
project that uses tailess. This table keeps it. Go down the rows, and the first that fits is
the bump:

| The change | Bump |
| --- | --- |
| Code that works has to change for it. A name, a key, an option, a flag or a `--json` field goes or means something else, a call gives other classes, a type refuses what worked, or support for a version ends. | **major** |
| A project that passed can fail, on code that never worked. `check`, `doctor`, `diagnostics: "error"`, a type or a warning in development catches more, the scanner finds a class it missed, or a build stops where it went on without one. | **minor** |
| There is something new to use, or something is deprecated. | **minor** |
| None of these. | **patch** |

The second row is easy to miss, since the change is a bug fix. 0.32.3 read the files that a
scan had lost, and went out as a patch. But `check` could then fail on a class in one of them,
so it should have been a minor.

**While the version is `0.x`, a major is a minor too**, because `major` would release 1.0.0.
Start its changeset with **Breaking** and give the line to change: the README sends people to
the top of the entry for that.

`test/surface.test.ts` has the names written down that a script, a config or a component goes
by. Put a new one on its list. If one has to come off for the tests to pass, the change is a
major.

Some have a rule of their own:

- **Keys.** One is removed only if Tailwind removes the variant.
- **The plugins' shape**, a default export that is the creator itself, never changes. A named
  export there breaks every string-named PostCSS config.
- **Exit codes.** There are `0`, `1` and `2`, and a new failure takes one of them.
- **`--json`.** `test/check/answers.test.ts` has every answer, field by field. The
  `"tailess": 1` in `src/check/result.ts` goes up with a field that goes or holds something
  else.
- **`tailess/build`.** A name goes in only when a caller outside this repository needs it,
  since taking one back is a major.
- **Deprecation.** What is on its way out keeps working until the major, with a warning that
  names its replacement: a helper gives it in development, an option or a flag when it is used.

**Tailwind.** `tailwindcss` is a peer dependency at `^4.1.0`. A weekly CI job runs the
whole suite against the *latest* Tailwind rather than the pinned one, because the 305
keys are a contract with Tailwind's variant registry and a change there would otherwise
reach a consumer before it reached us.

**Node.** `engines` says what is tested, not the lowest that happens to work — the floor is
what Vite 8 asks of the oldest Node that still gets fixes, and raising it takes a major. CI
loads the built package on exactly that version, and runs the tests on the newest of each line
from there up.

**Vite and the browsers.** Both lists are Tailwind's own: what `@tailwindcss/vite` takes, and
the browsers its CSS is made for. CI's `example` job builds and serves an app on the oldest
Vite and on the newest of each major, so a new major goes into its matrix as well as the
README. `test/browsers.test.ts` holds the runtime to the browsers. One that Tailwind drops can
go from here only in a major.

## 📦 Versioning & Releases

tailess uses [**Changesets**](https://github.com/changesets/changesets), **not** commit
messages, to drive versioning. Every PR that changes published behavior must include a
changeset:

```sh
npm run changeset
```

Pick the bump type when prompted. [What counts as stable](#-what-counts-as-stable) says which
one a change takes. While the version is `0.x`, **major** is for releasing 1.0.0 and nothing
else.

This creates a small markdown file under `.changeset/`. Commit it with your PR. On merge to
`main`, Changesets opens a release PR, or updates the open one: it bumps the version and
writes `CHANGELOG.md` from every changeset waiting there. Merging that PR publishes to npm.

> **Do not edit `CHANGELOG.md` by hand** — it is generated from your changesets.

Docs-only or tooling-only PRs that don't affect the published package don't need a changeset.

### How the release job proves who it is

The publish step authenticates to npm with **trusted publishing**, and with nothing else:
`npm publish` trades the job's OIDC token for one that can publish this package, for the
length of the job, and only a run of this repository's `release.yml` can make that trade.
No workflow is given an npm token. The trusted publisher is set on npmjs.com, under
the package's Settings, with direct `npm publish` allowed, since that is what
`changeset publish` runs — or from a terminal signed in to npm:

```sh
npm trust github tailess --file release.yml --repository user01101111000/tailess --allow-publish
```

Renaming `release.yml` or the repository means changing that entry with it. To see which
credential published a version, read `versions["X"]._npmUser` from
`https://registry.npmjs.org/tailess`: trusted publishing shows `GitHub Actions`, and a
person's account means a token did it. Every version up to 0.23.0 was published with a
token, because no entry matched and npm reports a failed exchange only at verbose level.

A publish that fails at `PUT https://registry.npmjs.org/tailess` is not a missing package.
The registry answers `E404 Not Found` to a publish it does not recognise — it did when the
token behind 0.13.0 stopped working — and with no token to fall back on, the cause is the
trusted publisher entry: none at all, or one whose owner, repository or workflow filename
does not match the run. Rerunning the failed job is enough once the npm side is right —
the version is already bumped, and the job publishes whatever is not on the registry yet.

### Trying a release before it is one

An npm version cannot be unpublished, so anything large goes out on a tag first:

```sh
npx changeset pre enter next   # from here on, releases are x.y.z-next.N under `next`
npx changeset pre exit         # back to `latest`
```

Install it with `npm i tailess@next`. Use it for a change big enough that you want it in
a real project before it reaches everyone — the slots work, or anything touching the
scanner.

**Check the version before merging a release PR.** `changeset version` computes the next
number from `package.json`, not from npm, so a branch that is behind `main` will compute
one that is already published and the release fails at `npm publish`. `git merge main`
first.

### When a release does not reach npm

`release.yml` publishes only after the whole CI matrix passes, so a job GitHub never
starts — the macOS one, say, waiting for a runner that never comes —
skips the publish as surely as a failing test does. `release-watch.yml` covers both:

- A CI or Release run whose only unfinished jobs never got a runner is re-run straight
  away, up to five attempts. Nothing in those jobs ran, so the re-run gives them their
  first verdict, not a second chance at one. A job that failed, timed out or was cancelled
  after it started is never re-run, and neither is a CI run nobody waits for: one a newer
  run has replaced, or one whose pull request is closed.
- When the version in `package.json` on `main` is not on npm, the watch finds the Release
  run that should publish it. One still stuck on a runner after five attempts is re-run
  once an hour. Anything else opens an issue, **"tailess X is not on npm"**, assigned to
  the owner, with the run, its jobs and the command that re-runs it. The issue closes
  itself once X is on npm; close it yourself and the watch will not raise X again.

To see what it would do right now, without changing anything:

```sh
GITHUB_TOKEN=$(gh auth token) GITHUB_REPOSITORY=user01101111000/tailess \
  node scripts/release-watch.mjs npm --dry-run
```

## 📝 Commit Messages

We recommend [Conventional Commits](https://www.conventionalcommits.org/) for readable
history, e.g. `feat: add until() helper`, `fix: stop ss() warning on falsy values`,
`docs: clarify match() fallback`. Note that — unlike some setups — the commit message does
**not** decide the version bump here; your **changeset** does.

## Final Note

Your involvement is highly appreciated! The more people contribute, the more powerful and
useful this toolkit becomes. Let's build something reliable and reusable for all of us. 🚀
