<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/user01101111000/tailess/main/assets/hero-dark.svg">
  <img src="https://raw.githubusercontent.com/user01101111000/tailess/main/assets/hero.svg" alt="tailess — write Tailwind classes as a readable object" width="840">
</picture>

<br>

<a href="https://www.npmjs.com/package/tailess"><img alt="npm version" src="https://img.shields.io/npm/v/tailess?style=flat-square&labelColor=0A0A0A&color=CB3837&logo=npm&logoColor=white&label=npm"></a>
<a href="https://www.npmjs.com/package/tailess"><img alt="downloads per month" src="https://img.shields.io/npm/dm/tailess?style=flat-square&labelColor=0A0A0A&color=F59E0B&label=downloads"></a>
<a href="https://github.com/user01101111000/tailess/actions/workflows/ci.yml"><img alt="CI status" src="https://img.shields.io/github/actions/workflow/status/user01101111000/tailess/ci.yml?style=flat-square&labelColor=0A0A0A&color=22C55E&logo=githubactions&logoColor=white&label=CI"></a>

<a href="#requirements"><img alt="Tailwind CSS v4" src="https://img.shields.io/badge/Tailwind_CSS-v4-38BDF8?style=flat-square&labelColor=0A0A0A&logo=tailwindcss&logoColor=white"></a>
<a href="#api"><img alt="TypeScript strict" src="https://img.shields.io/badge/TypeScript-strict-3178C6?style=flat-square&labelColor=0A0A0A&logo=typescript&logoColor=white"></a>
<a href="#keys"><img alt="305 typed keys" src="https://img.shields.io/badge/typed_keys-305-EC4899?style=flat-square&labelColor=0A0A0A"></a>
<a href="./LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-8B5CF6?style=flat-square&labelColor=0A0A0A"></a>

</div>

---

A long Tailwind `className` is one flat string with base classes, breakpoints and states
all interleaved. `tailess` lets you write the same thing as an object — every key
autocompleted, every typo a compile error.

```tsx
// ❌ one string, everything jumbled together
<div className="text-xl flex sm:block md:text-2xl hover:opacity-100 dark:bg-black" />

// ✅ grouped, readable, typed
<div className={ss({
  base:  "text-xl flex",
  sm:    "block",
  md:    "text-2xl",
  hover: "opacity-100",
  dark:  "bg-black",
})} />
```

Same output, same runtime cost profile as any `clsx` + `tailwind-merge` setup — but the
structure is visible, and the compiler checks it.

And one call is the whole `className`. Conditions, a caller's `className`, and compound
variants all go **inside** it — no wrapper helper, no second `ss()`:

```tsx
// ❌ a wrapper, and ss() again for every condition
className={cn(
  ss({ base: "rounded-lg border p-4", md: "p-6" }),
  ss({ dark: "border-neutral-800" }),
  isDisabled && ss({ base: "opacity-50", sm: "bg-red-500" }),
  className,
)}

// ✅ one call
className={ss(
  {
    base: "rounded-lg border p-4",
    md:   "p-6",
    dark: "border-neutral-800",
  },
  isDisabled && { base: "opacity-50", sm: "bg-red-500" },
  className,
)}
```

`ss` is a superset of a `cn()` helper for strings and arrays: hand it those and it *is*
`cn`. A bare `clsx` dictionary is the one exception — to `ss` an object is a bucket map —
so wrap one in an array: `ss([{ "font-bold": isActive }])`.

## Contents

- [Features](#features)
- [Requirements](#requirements)
- [Install](#install)
- [Setup](#setup)
  - [Vite](#vite)
  - [Next.js](#nextjs)
  - [Other PostCSS setups](#other-postcss-setups)
- [The one rule](#the-one-rule)
- [Sorting classes](#sorting-classes)
- [Editor setup](#editor-setup)
- [API](#api)
  - [`ss` — group by breakpoint and state](#ss--group-by-breakpoint-and-state)
  - [`cn` — compose and merge](#cn--compose-and-merge)
  - [`responsive` — mobile-first](#responsive--mobile-first)
  - [`until` / `between` — max-width ranges](#until--between--max-width-ranges)
  - [`on` — state variants](#on--state-variants)
  - [`data` / `aria` — attribute variants](#data--aria--attribute-variants)
  - [`supports` / `notSupports` — feature queries](#supports--notsupports--feature-queries)
  - [`group` / `peer` / `container` — named variants](#group--peer--container--named-variants)
  - [`has` / `notHas` / `inside` — selector variants](#has--nothas--inside--selector-variants)
  - [`nth` — position variants](#nth--position-variants)
  - [`match` — exhaustive variant selection](#match--exhaustive-variant-selection)
  - [`variants` — component recipes](#variants--component-recipes)
    - [`slots` — a component with named parts](#slots--a-component-with-named-parts)
    - [`extend` — building on another recipe](#extend--building-on-another-recipe)
    - [With `isolatedDeclarations`](#with-isolateddeclarations)
    - [Coming from cva or tailwind-variants](#coming-from-cva-or-tailwind-variants)
  - [`withPrefix` — the escape hatch](#withprefix--the-escape-hatch)
  - [`vars` — values a class cannot carry](#vars--values-a-class-cannot-carry)
  - [`configure` — what depends on your project](#configure--what-depends-on-your-project)
  - [Keys your own CSS adds](#keys-your-own-css-adds)
  - [Also exported](#also-exported)
- [Styles in their own file](#styles-in-their-own-file)
  - [Every kind of state, and where it is written](#every-kind-of-state-and-where-it-is-written)
  - [A part with a state of its own](#a-part-with-a-state-of-its-own)
  - [Sharing between recipes](#sharing-between-recipes)
  - [Pass state, not classes](#pass-state-not-classes)
  - [Before the first style is built](#before-the-first-style-is-built)
- [Keys](#keys)
- [Framework examples](#framework-examples)
- [What the scanner can and cannot see](#what-the-scanner-can-and-cannot-see)
- [Build-time checks](#build-time-checks)
- [Checking your build](#checking-your-build)
- [`tailess/build` — the scanner, as a library](#tailessbuild--the-scanner-as-a-library)
- [`tailess emit` — the stylesheet, as a file](#tailess-emit--the-stylesheet-as-a-file)
- [Plugin options](#plugin-options)
  - [Several stylesheets](#several-stylesheets)
- [Performance](#performance)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)
- [Upgrading from 0.8](#upgrading-from-08)
- [Versioning](#versioning)
- [Contributing](#contributing)
- [License](#license)

---

## Features

<table>
<tr>
<td width="50%" valign="top">

🎯 &nbsp;**Typed against Tailwind itself**

305 keys, every one verified against the real Tailwind compiler in CI.

</td>
<td width="50%" valign="top">

🔌 &nbsp;**One plugin, no config**

A Vite or PostCSS plugin. No config file, no CSS changes, nothing to commit.

</td>
</tr>
<tr>
<td valign="top">

🧯 &nbsp;**Tells you when it isn't wired up**

A dev-time check warns if the build plugin is missing, naming the line of config to add.

</td>
<td valign="top">

♻️ &nbsp;**Instant in dev**

Add a class and it appears without restarting; delete it and it stops being emitted.

</td>
</tr>
<tr>
<td valign="top">

🔍 &nbsp;**Provable**

`tailess check` compiles your project and fails the build if a class has no CSS behind it.

</td>
<td valign="top">

⚡ &nbsp;**Fast**

`ss()` with three groups costs ~330 ns, one `tailwind-merge` pass whatever the shape.

</td>
</tr>
</table>

---

## Requirements

| | |
| --- | --- |
| **Tailwind CSS** | v4.1 or later — the plugins inject `@source inline(…)`, which 4.0 cannot parse; v3 is not supported |
| **Node** | 22.12+ for the build plugins and the CLI, which is what Vite 8 asks of Node 22. CI runs the tests on 22, 24 and 26. The runtime has no Node dependency |
| **Bundler** | anything using `@tailwindcss/vite` or `@tailwindcss/postcss` — anything else via [`tailess emit`](#tailess-emit--the-stylesheet-as-a-file) |
| **Vite** | 5.2 or later, as for `@tailwindcss/vite`. CI builds an app and runs its dev server on 5.2, 6, 7 and 8 |
| **Browsers** | the ones Tailwind CSS v4 is made for: Chrome 111, Safari 16.4, Firefox 128 and later. What tailess runs in them needs nothing newer |
| **TypeScript** | 5.0+ for the types, which use `const` type parameters; 4.9 cannot read them, even with `skipLibCheck`. CI checks them on 5.0, 6 and 7. Plain JavaScript needs nothing |
| **Dependencies** | one — `tailwind-merge` |

## Install

```bash
npm install tailess
```

A runnable app is in [`examples/vite-react`](https://github.com/user01101111000/tailess/tree/main/examples/vite-react) — Vite + React, every
class built at runtime, with `npm run verify` wired to the gate. CI builds it on every
push, and asserts the gate goes red when the plugin is removed.

> [!TIP]
> Already have a `cn()` helper? `ss` is a superset of it — the same call with strings and
> arrays behaves identically, so you can swap one file at a time. A bare `clsx` dictionary
> is the exception: `ss` reads an object as a bucket map, so `cn({ "font-bold": on })`
> becomes `ss([{ "font-bold": on }])`.

## Setup

Add the plugin to the config file you already have for Tailwind. There is no
`tailess.config`, nothing to add to your CSS, and no generated file to commit.

```bash
npx tailess init          # shows the edit it would make
npx tailess init --write  # makes it
npx tailess doctor        # says whether the plugin is wired up: exit 1 if not, 2 if no config
```

`init` reads your project, picks the right integration, and writes the edit — after
printing it. `doctor` is the same reading without the edit, and is worth a CI step: a
missing plugin is the one failure nothing else reports, because the build succeeds and
the class attributes are correct while nothing on the page has styles.

With Yarn's Plug'n'Play, write `yarn tailess` in place of `npx tailess` here and below.
npx does not load it, so `npx tailess check` cannot find your project's Tailwind.

Both read the file your build loads: `vite.config.*` in Vite's own order, the `vite` key of
an Astro, Nuxt or SolidStart config, and a PostCSS config wherever postcss-load-config
looks for one — `package.json` and every `.postcssrc` spelling included. A PostCSS entry
counts only when it is listed, not `false`, and ahead of `@tailwindcss/postcss`. A Vite
project is asked for the Vite plugin even when Tailwind comes from its `postcss.config`; one
already wired there with `tailess/postcss` passes, with a note about
[what that misses](#vite). That takes a `vite.config` that a `package.json` script runs, or
that calls `tailess()`: one kept only for Vitest — beside a Next.js app, which reads nothing
but its `postcss.config` — is left alone.

The plugin list can come from elsewhere, and both follow it there:

- into a file of yours: `plugins: sharedPlugins()` from `./vite.shared`
- into a package: one of your monorepo, or a preset from npm that depends on tailess or on
  Tailwind's plugin
- into what Nuxt loads on its own: the layers and modules its config names, and those in the
  folders `layers/` and `modules/`

What your config takes from there is what counts. A preset that adds the plugin in one of its
exports does nothing for an app that takes another. The order counts too: a PostCSS config that
adds tailess to a shared list with Tailwind's plugin in it says
`{ "tailess/postcss": {}, ...shared.plugins }`, not the other way round.

Where the code cannot be read to the end, as with a layer that Nuxt downloads, `doctor` names
it and exits `0`, and `init` writes nothing and exits `2`: only
[`check --dist`](#checking-your-build) can tell then.

A PostCSS config counts only where your build reads it:

- **Tailwind's own CLI** reads none. Where a `package.json` script gives it your entry and no
  page, module or config names that file, both fail, and print the
  [`tailess emit`](#tailess-emit--the-stylesheet-as-a-file) command the script needs.
- **Angular** reads a `postcss.config.json` or a `.postcssrc.json`, and no other kind, unless
  its build has a `customWebpackConfig` or plugins of your own. It and Next.js are the only
  ones to read a `postcss.config.json`.
- **Nuxt** takes the plugins of its own `postcss` key and, on Vite, looks for no file unless
  `vite.css.postcss` names one.
- **webpack and Rspack** read one through `postcss-loader`: the one that
  `postcssOptions.config` names, if it does. With `@tailwindcss/webpack` alone nothing does.
- **Vite** looks where `css.postcss` says, or else from the project up to the root of its
  workspace.

Where the project runs PostCSS by itself as well, with `postcss-cli` or in a script's code, the
config in its folder counts whatever the bundler reads.

`init` edits `vite.config` and `postcss.config` files. For a framework's config, or a JSON
or YAML one, it writes nothing and exits 2, and `doctor` prints the line to add. Where the
Vite config is one it cannot edit and Tailwind comes from a `postcss.config`,
`tailess/postcss` goes in there instead, and `doctor` prints the Vite line.

With no Vite or PostCSS config, `doctor` reads a `webpack.config`, `rspack.config` or
`rsbuild.config` instead, which can hand postcss-loader its plugins inline (Rsbuild's
`tools.postcss`), and asks the same of them: `tailess/postcss` listed, and ahead of
`@tailwindcss/postcss`. A PostCSS config in a folder above counts too, as these builds find
it there — a monorepo's root — and its plugins run first. So do those of a `postcss.config`
beside it: with no Tailwind among them, the bundler's own list is the one that is asked. A
`next.config` with no `postcss.config` here or above fails, since that is the only place
Next.js reads PostCSS plugins from, and so does an `angular.json` with neither of Angular's
two files. `init` reads those configs and edits none of them; `doctor` prints the line.

An `rsbuild.config` that calls `pluginTailwindcss()` fails both, whatever its
`postcss.config` says, or with none at all: that plugin compiles Tailwind before PostCSS
runs. So does a webpack or Rspack `use` that lists `@tailwindcss/webpack` after
`postcss-loader`, since loaders run from the last to the first. `init` leaves either to you
— see [Other PostCSS setups](#other-postcss-setups).

A project whose Tailwind entry `@import`s the list
[`tailess emit`](#tailess-emit--the-stylesheet-as-a-file) writes passes `doctor`, whatever
its config holds, and `init` adds nothing: that list reaches Tailwind without a plugin. So
does a fresh clone that has no such file yet, when a `package.json` script writes it.
Whether the list has every class is what [`tailess check`](#checking-your-build) answers.

Or do it by hand — an import and a `plugins` entry in Vite, one entry in PostCSS.

### Vite

React, Vue, Svelte, Solid, Qwik, Astro — anything on Vite.

```ts
// vite.config.ts
import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";
import tailess from "tailess/vite";

export default defineConfig({
  plugins: [tailwindcss(), tailess()],
});
```

Order in the array doesn't matter — the hook is registered `order: "pre"`, so it always
runs before Tailwind wherever you put it. A CommonJS config works the same way:
`require("tailess/vite")` is the plugin itself. An `@import "tailwindcss"` written in a
Vue or Svelte `<style>` block, or an inline `<style>` in `index.html`, is handled like a
`.css` file — though `tailess check` only reads stylesheet files, so give it one with
`--css` or it exits `2` with nothing checked.

**Tailwind through PostCSS.** A Vite project that compiles Tailwind with
`@tailwindcss/postcss` in a `postcss.config` still takes the Vite plugin, alone:
`plugins: [tailess()]`, with Tailwind left where it is. Vite rebuilds a stylesheet only
when a file it already depends on changes, so `tailess/postcss` there builds every class
but misses a class in a file created while the dev server runs — a new story, a page
found by `import.meta.glob` — until another file is saved. The Vite plugin watches for
those files. A `postcss.config` shared with Next.js can keep `tailess/postcss`: beside
the Vite plugin it still adds its own list and stops warning, and when it runs in Vite's
dev server without it, it says so once. [`examples/vite-postcss`](https://github.com/user01101111000/tailess/tree/main/examples/vite-postcss)
is this setup, and CI adds a file nothing imports under its running dev server.

**Storybook** on its Vite builder loads your `vite.config` by itself, so it needs nothing
more. A package with no Vite config of its own — a design system that builds with tsup —
adds the two plugins in `.storybook/main.ts`:

```ts
// .storybook/main.ts
import tailwindcss from "@tailwindcss/vite";
import tailess from "tailess/vite";
import { mergeConfig } from "vite";

export default {
  framework: "@storybook/react-vite",
  stories: ["../src/**/*.stories.tsx"],
  viteFinal: (config) => mergeConfig(config, { plugins: [tailwindcss(), tailess()] }),
};
```

[`examples/monorepo`](https://github.com/user01101111000/tailess/tree/main/examples/monorepo)
does that in its design system, and CI builds that Storybook and edits the package under a
running one until the stylesheet follows.

With `@storybook/nextjs-vite`, Tailwind comes from the Next.js `postcss.config` instead,
so `viteFinal` adds the tailess plugin alone — `plugins: [tailess()]` — and
`tailess/postcss` stays in that config for `next dev`. Without it, a story you create
while Storybook runs has no variant CSS until another file is saved.

### Next.js

Add it to the `postcss.config.mjs` that `create-next-app` already generated, **before**
`@tailwindcss/postcss`:

```js
// postcss.config.mjs
const config = {
  plugins: {
    "tailess/postcss": {},
    "@tailwindcss/postcss": {},
  },
};

export default config;
```

Works with Turbopack and webpack, in `dev` and `build`. If you call
[`configure`](#configure--what-depends-on-your-project), call it on both
sides — [the server and the browser](#on-nextjs-and-anywhere-else-that-renders-on-the-server).
If your pages are server components throughout, also call
[`checkStyles()`](#when-one-slips-through-anyway) from `instrumentation-client.ts`.
Otherwise the development checks never start, because nothing of tailess runs in the
browser.

### Other PostCSS setups

The same `postcss.config.*` works for webpack's `postcss-loader`, the PostCSS CLI, and
anything else that runs PostCSS outside Vite — including the array form:

```js
module.exports = {
  plugins: [require("tailess/postcss")(), require("@tailwindcss/postcss")()],
};
```

Tailwind's own CLI runs no PostCSS plugin, and takes
[the list as a file](#tailess-emit--the-stylesheet-as-a-file) instead.

**Angular and Parcel** take the two entries as JSON, in the file Tailwind's own guide has
you create: `.postcssrc.json` for Angular, `.postcssrc` for Parcel.

```json
{
  "plugins": {
    "tailess/postcss": {},
    "@tailwindcss/postcss": {}
  }
}
```

Angular reads no other kind, so with a `postcss.config.mjs` there neither plugin runs, and
`doctor` says so.
Parcel does read one, and warns that it cannot cache the result. A call in an Angular
template is scanned like any other, in the component or in its `.html` file. CI builds
neither of the two: both were tried by hand, on Angular 22 and Parcel 2.16, in a build and
under the dev server.

> [!IMPORTANT]
> **On Vite, use `tailess/vite` — not `tailess/postcss` — however Tailwind is compiled.**
> That includes Astro, Nuxt, SvelteKit and every other framework built on Vite.
> `@tailwindcss/vite` compiles CSS in a `pre` transform, which runs *before* Vite's
> PostCSS stage, so a PostCSS plugin can never reach it. With `@tailwindcss/postcss` in a
> `postcss.config` it does, and builds are complete, but the dev server misses a file
> created while it runs: see [Tailwind through PostCSS](#vite).

> [!IMPORTANT]
> **On Rsbuild, remove `pluginTailwindcss()`.** `create-rsbuild --tools tailwindcss`
> writes it, and its `@tailwindcss/webpack` loader compiles the stylesheet before
> Rsbuild's `postcss-loader` runs: `tailess/postcss` is handed finished CSS, and no
> variant class has a rule. Rsbuild reads `postcss.config.*` on its own, so with the
> plugin gone `@tailwindcss/postcss` there compiles Tailwind after tailess. A webpack or
> Rspack config whose `@tailwindcss/webpack` loader runs before `postcss-loader`, or with
> none, is the same trap. To keep such a plugin, `@import` the stylesheet
> [`tailess emit`](#tailess-emit--the-stylesheet-as-a-file) writes instead. The build
> says "Tailwind compiled this stylesheet before PostCSS ran" when it happens, and
> `npx tailess check --dist` finds it in what the build wrote.

That's the whole setup:

```tsx
import { ss } from "tailess";
```

## The one rule

**Every class goes in as a literal, right beside its variant.** The runtime builds
`md:p-6` while the page renders, so Tailwind never sees that string in your source; the
plugin predicts it by reading the call. A class the plugin cannot read still lands on
the element, with no CSS behind it — no error anywhere, just an unstyled element.

So never, however natural it looks:

- pass a class in a variable: `ss({ md: size })`
- interpolate one: `` ss({ md: `text-${scale}` }) ``
- put one together with `+`: `ss({ md: "text-" + scale })`
- compute a key: `ss({ [key]: "grid" })`
- take the map itself from a prop, a function or a package: `ss(props.box)`,
  `ss({ ...makeBox() })`
- rename the import: `import { ss as tw }` — the plugin finds the helpers by name

And instead:

- `match(value, { sm: "p-2", lg: "p-8" })` for a lookup — every branch is a literal
- `ss({ md: open ? "p-4" : "p-2" })` — both branches are read
- `` vars({ "--w": `${n}%` }) `` with `w-[var(--w)]` for a value that comes from data
- `const box = { base: "p-4", md: "p-8" }` and `ss(box)` for a map used twice — the plugin
  [follows the name](#a-map-in-a-variable) to where the map is written

Two things catch the mistake when it happens anyway. [`tailess check`](#checking-your-build)
in CI reports a variable, a template or a `+` that builds a class — in an `ss` bucket, or in
any helper's argument. And in development, the browser console names any variant class on the
page that has no CSS — one from a computed key or a prop's map included. The full list is in
[what the scanner can and cannot see](#what-the-scanner-can-and-cannot-see).

## Sorting classes

tailess sorts your *keys* — `base`, breakpoints, `max-*`, containers, states — but not
the classes inside them. For that, point Tailwind's own formatter at the helpers — in
`.prettierrc.json`:

```json
{
  "plugins": ["prettier-plugin-tailwindcss"],
  "tailwindStylesheet": "./src/index.css",
  "tailwindFunctions": [
    "ss", "cn", "variants", "responsive", "match",
    "on", "until", "between", "data", "aria",
    "group", "peer", "container", "withPrefix"
  ]
}
```

`tailwindStylesheet` is the CSS entry holding your `@import "tailwindcss"` — on Next.js
usually `./app/globals.css`. Leave it out and anything from your own `@theme` or
`@utility` is treated as an unknown class and sorted to the front.

> [!WARNING]
> Do **not** add `supports`, `notSupports`, `has`, `notHas`, `inside` or the `nth*`
> helpers to that list. The plugin sorts *every* string argument of a listed function,
> and the first argument of those is a selector or a feature query, not a class list.
> It reorders that too: `has("table [data-open]", …)` is rewritten to
> `has("[data-open] table", …)` — Tailwind knows `table` as a utility and `[data-open]`
> as unknown, so it moves them — and the selector now means the opposite of what it
> said. Format-on-save does it silently. Their class arguments go unsorted; that is the
> trade, and it is the right way round.

```tsx
// before
ss({ base: "text-sm p-4 flex items-center", md: "gap-2 p-8 grid" })

// after
ss({ base: "flex items-center p-4 text-sm", md: "grid gap-2 p-8" })
```

Each string is sorted on its own. Separate arguments are never reordered, so a trailing
`className` still wins.

> [!NOTE]
> Two conflicting utilities in **one** string can be reordered — `"p-4 p-2"` becomes
> `"p-2 p-4"`, and `tailwind-merge` then keeps `p-4` where it kept `p-2`. Write the
> override as its own argument instead, which nothing reorders: `ss({ base: "p-4" }, "p-2")`.

## Editor setup

Tailwind's VS Code extension recognises `class` and `className` out of the box — not the
strings inside `ss({ … })`. Without this, moving a `className` into a bucket costs you
class-name completion, colour swatches, hover previews and the unknown-class warning,
which is the only thing catching a typo *inside* a class string. tailess types the keys;
this is what types the values.

`.vscode/settings.json`:

```json
{
  "tailwindCSS.classFunctions": [
    "ss", "cn", "variants", "responsive", "match",
    "on", "until", "between", "data", "aria",
    "group", "peer", "container", "withPrefix",
    "supports", "notSupports", "has", "notHas", "inside",
    "nth", "nthLast", "nthOfType", "nthLastOfType"
  ]
}
```

Unlike the prettier list above, this one is safe to give *every* helper: the extension
reads, it never rewrites. Commit the file so the whole team gets it.

If completions do not appear in some shape, `tailwindCSS.experimental.classRegex` is the
escape hatch — it matches on surrounding text where `classFunctions` matches only on the
function name.

---

## API

Every helper is a plain function. No factory, no instance, no config object.

```ts
import {
  ss, cn, responsive, on, until, between,
  data, aria, supports, notSupports, match, withPrefix, vars,
  group, peer, container, has, notHas, inside,
  nth, nthLast, nthOfType, nthLastOfType, variants,
} from "tailess";
```

| | | needs the plugin |
| --- | --- | :---: |
| [`ss`](#ss--group-by-breakpoint-and-state) | groups, composition, nesting — the whole `className` | ✅ |
| [`cn`](#cn--compose-and-merge) | join and merge, nothing else | — |
| [`responsive`](#responsive--mobile-first) | a base plus min-width overrides | ✅ |
| [`until`](#until--between--max-width-ranges) / [`between`](#until--between--max-width-ranges) | max-width ranges | ✅ |
| [`on`](#on--state-variants) | one state variant, or a stack of them | ✅ |
| [`data`](#data--aria--attribute-variants) / [`aria`](#data--aria--attribute-variants) | attribute variants, for headless UI | ✅ |
| [`supports`](#supports--notsupports--feature-queries) / [`notSupports`](#supports--notsupports--feature-queries) | feature queries, spaces escaped for you | ✅ |
| [`group`](#group--peer--container--named-variants) / [`peer`](#group--peer--container--named-variants) / [`container`](#group--peer--container--named-variants) | the *named* group, peer and container variants | ✅ |
| [`has`](#has--nothas--inside--selector-variants) / [`notHas`](#has--nothas--inside--selector-variants) / [`inside`](#has--nothas--inside--selector-variants) | `has-[…]` and `in-[…]` from a selector | ✅ |
| [`nth`](#nth--position-variants) and its three siblings | `:nth-child()` and friends, by position or expression | ✅ |
| [`match`](#match--exhaustive-variant-selection) | exhaustive lookup by a discriminant | — |
| [`variants`](#variants--component-recipes) | a component recipe, with `ss` maps as options | ✅ |
| [`withPrefix`](#withprefix--the-escape-hatch) | any variant tailess doesn't model | ✅ |
| [`vars`](#vars--values-a-class-cannot-carry) | custom properties, for values no class can hold | — |

"Needs the plugin" means the helper builds a variant prefix at runtime, so Tailwind never
sees the finished class in your source. `cn` and `match` only ever pass through classes
you already wrote as literals, and `vars` produces no class at all.

### `ss` — group by breakpoint and state

The main event. `base` holds classes with no further prefix; every other key is a
breakpoint, a `max-*` range, a container query, or a state variant.

```ts
ss({ base: "text-xl flex", sm: "block", md: "text-2xl" });
// → "text-xl flex sm:block md:text-2xl"

ss({ base: "grid", "max-md": "gap-2", "group-hover": "underline" });
// → "grid max-md:gap-2 group-hover:underline"

// Sized by the nearest `@container` ancestor rather than the viewport:
ss({ base: "grid", "@md": "grid-cols-2", "@max-sm": "hidden" });
// → "grid @md:grid-cols-2 @max-sm:hidden"

ss({ base: "opacity-100", "not-hover": "opacity-70", "not-dark": "text-black" });
// → "opacity-100 not-hover:opacity-70 not-dark:text-black"
```

Keys are emitted `base` → breakpoints mobile-first → `max-*` largest-first → `@` containers
smallest-first → `@max-*` largest-first → states → the keys you declared in
[`configure({ keys })`](#keys-your-own-css-adds), in the order given → anything
undeclared, **whatever order you wrote them in**, and the result runs through
[`cn`](#cn--compose-and-merge). Stable order is what keeps `tailwind-merge`'s
"last one wins" predictable.

Values are `clsx`-style, so conditions go inline. A falsy value drops the whole group,
prefix included:

```ts
ss({ base: "text-sm", md: isActive && "text-2xl" });
// isActive === false → "text-sm"
```

#### Many arguments, one call

`ss` is variadic, and an argument is anything a bucket accepts: another map, a class
string, a `clsx` array, or a condition that produces one. This is what a `className`
looks like in practice — and why nothing needs to wrap it:

```ts
ss(
  { base: "rounded-lg border p-4", md: "p-6" },
  isDisabled && { base: "opacity-50", sm: "bg-red-500" },
  match(tone, { info: "bg-blue-50", danger: "bg-red-50" }),
  className,
);
```

**Keys are sorted inside each map; the arguments themselves are never reordered.**
That is what makes the last argument win, exactly as it does in `cn`:

```ts
ss({ base: "p-4", md: "p-6" }, "md:p-10");   // → "p-4 md:p-10"
ss({ base: "p-4" }, { base: "p-8" });        // → "p-8"
```

Sorting a bare string into the `base` bucket instead would put a caller's
`className="md:p-10"` *ahead* of your own `md:p-6` and quietly lose to it. It doesn't.

Given only strings and arrays, `ss` is `cn`:

```ts
ss("px-2 py-1", isActive && "bg-blue-500", "px-4");  // → "py-1 bg-blue-500 px-4"
```

#### Nested groups, for compound variants

A bucket's value can be another map, which stacks the prefixes. Each breakpoint gets its
own group, with the same keys and the same rules:

```ts
ss({
  base: "text-black p-4",
  md: {
    base:     "p-6",     // → md:p-6
    hover:    "p-8",     // → md:hover:p-8
    "max-lg": "grid",    // → md:max-lg:grid
  },
  dark: {
    base:  "text-white",       // → dark:text-white
    hover: "text-blue-300",    // → dark:hover:text-blue-300
  },
});
```

`md: "p-6"` and `md: { base: "p-6" }` mean the same thing, so nothing has to change to
start nesting. A falsy nested bucket drops, prefix included, like any other.

> [!NOTE]
> A plain object is *always* a nested map, and an array is *always* `clsx` classes.
> Nothing is decided by looking at your key names, so the same source always means the
> same thing. Put a `clsx` dictionary inside an array — `md: [{ "text-lg": cond }]` —
> where there is nothing to confuse it with.

### `cn` — compose and merge

`clsx`-style conditional joining, then `tailwind-merge` for conflict resolution. `ss` is
a superset of it for strings and arrays (a bare dictionary goes in an array there), so
reach for `cn` when there are no breakpoints or states in sight and you'd rather say so.

```ts
cn("px-2 py-1", isActive && "bg-blue-500", "px-4");
// → "py-1 bg-blue-500 px-4"   (px-2 dropped in favour of px-4)
```

Its argument type is `clsx`'s own, so it accepts any object — a function included. A
recipe handed over uncalled, `cn(button, className)`, type-checks and contributes
nothing; call it — `button({ tone }, className)` takes the extra classes itself. Every
other helper refuses an uncalled recipe, and `ss` any function at all.

### `responsive` — mobile-first

```ts
responsive("text-sm", { md: "text-lg", xl: "text-2xl" });
// → "text-sm md:text-lg xl:text-2xl"

responsive("text-sm", isWide && { md: "text-lg" });
// isWide === false → "text-sm"   (a falsy map drops whole, like a falsy class)
```

### `until` / `between` — max-width ranges

```ts
until("md", "hidden");          // → "max-md:hidden"      (below md)
between("sm", "lg", "block");   // → "sm:max-lg:block"    (sm up to, not incl., lg)
```

### `on` — state variants

```ts
on("hover", "bg-blue-600 text-white");  // → "hover:bg-blue-600 hover:text-white"
on(["dark", "hover"], "bg-black");      // → "dark:hover:bg-black"
```

#### Each of these is a shape of `ss`

Now that `ss` is variadic and nests, every helper above is one of its forms. They are
staying — each reads better on its own, and an unused one costs nothing — but if you'd
rather write everything one way, here is the translation:

| helper | the `ss` form |
| --- | --- |
| `responsive("text-sm", { md: "text-lg" })` | `ss({ base: "text-sm", md: "text-lg" })` |
| `on("hover", x)` | `ss({ hover: x })` |
| `on(["dark", "hover"], x)` | `ss({ dark: { hover: x } })` |
| `until("md", x)` | `ss({ "max-md": x })` |
| `between("sm", "lg", x)` | `ss({ sm: { "max-lg": x } })` |
| `cn(a, cond && b)` | `ss(a, cond && b)` |

### `data` / `aria` — attribute variants

For headless UI libraries (Radix, Ark, React Aria).

```ts
data("state", "open", "opacity-100");           // → "data-[state=open]:opacity-100"
data("disabled", null, "pointer-events-none");  // → "data-[disabled]:pointer-events-none"
aria("expanded", "rotate-180");                 // → "aria-expanded:rotate-180"
aria("current", "page", "font-semibold");       // → "aria-[current=page]:font-semibold"
```

`aria` with two arguments is the bare variant, which Tailwind compiles to
`[aria-expanded="true"]` — every boolean ARIA state. The ones that are not boolean need
the value said — `aria-current="page"`, `aria-sort="ascending"`,
`aria-orientation="vertical"` — so give it as a middle argument, exactly as `data` takes
its own. `null` there is the attribute merely being present, again as in `data`.

A value containing a space can't appear in a class name, so write it Tailwind's way —
with `_`, which Tailwind reads back as a space:

```ts
data("state", "half_open", "opacity-50");  // matches data-state="half open"
```

Passing a literal space warns in development rather than silently producing a class that
matches nothing.

### `supports` / `notSupports` — feature queries

Apply classes only when the browser understands a CSS feature. Write the query the way
CSS spells it; the space is escaped for you.

```ts
supports("display: grid", "grid");     // → "supports-[display:_grid]:grid"
supports("gap", "gap-4");              // → "supports-[gap]:gap-4"
notSupports("display: grid", "flex");  // → "not-supports-[display:_grid]:flex"
```

A query with no `:` tests the property itself, so `supports("gap", …)` asks whether `gap`
is understood at all.

Combining queries needs every term in its own parentheses — `supports("(display:grid) and
(gap:1rem)", …)`. Without them the whole string becomes a single condition that is false
in every browser, so a missing pair warns in development. A *combined* query cannot be
negated, because `@supports not (a) and (b)` is not valid CSS; write
`supports("not ((a) and (b))", …)` instead.

### `group` / `peer` / `container` — named variants

The unnamed forms are already keys: `group-hover` and `peer-checked` are state variants,
`@md` and `@max-md` are container queries. They reach the *nearest* group, peer or
container — which stops being enough the moment those nest. Name the parent and these
target that one.

```ts
group("row", "hover", "underline");          // → "group-hover/row:underline"
peer("email", "invalid", "text-red-600");    // → "peer-invalid/email:text-red-600"
container("sidebar", "@md", "grid-cols-2");  // → "@md/sidebar:grid-cols-2"
container("main", "@max-lg", "hidden");      // → "@max-lg/main:hidden"
```

The name goes on the element you are naming, with the same `/` spelling:

```tsx
<li className="group/row">
  <span className={group("row", "hover", "underline")} />
</li>

<aside className="@container/sidebar">
  <div className={container("sidebar", "@md", "grid-cols-2")} />
</aside>
```

A `group` or `peer` name may contain letters, digits, `-` and `_`. Anything else — a
space, a `/`, a `:`, or an empty name — produces a class Tailwind generates no rule for.

A **container** name is stricter, because Tailwind also writes it into `container-name:`
and the `@container` prelude, where CSS requires an identifier: it cannot start with a
digit, and cannot be `none`, `and`, `or`, `not` or a CSS-wide keyword.
`container("2xl-panel", …)` compiles to CSS the browser then discards entirely.

Both are checked in development, so a name that cannot work says so.

### `has` / `notHas` / `inside` — selector variants

For a plain state these are **keys**, not calls: `has-checked` and `in-focus` cover the
same 36 states `group-*` and `peer-*` do, so write those in `ss` directly. These helpers
are for the other form — an arbitrary selector.

```ts
has(":checked", "bg-blue-50");        // → "has-[:checked]:bg-blue-50"
has("> img", "p-0");                  // → "has-[>_img]:p-0"
has("input[type=text]", "ring-2");    // → "has-[input[type=text]]:ring-2"
notHas(":checked", "opacity-50");     // → "not-has-[:checked]:opacity-50"
inside(".dark", "text-white");        // → "in-[.dark]:text-white"
```

Write the selector the way CSS spells it; the space is escaped for you. `inside` is named
that way because `in` is a reserved word.

Mind which negation you want. `notHas(":checked", …)` builds `not-has-[:checked]:`, which
is `:not(:has(…))` — *no* checked descendant. Tailwind also accepts `has-not-[:checked]`,
which is `:has(:not(…))` — a descendant that is *not* checked. Both compile and they mean
different things; for the second, write `has(":not(:checked)", …)`.

### `nth` — position variants

A number is a position, counting from 1. A string is an `An+B` expression or a keyword,
and goes in brackets — spaces and all, since they are escaped for you.

```ts
nth(3, "bg-neutral-50");        // → "nth-3:bg-neutral-50"
nth("3n + 1", "border-t");      // → "nth-[3n_+_1]:border-t"
nth("-n+3", "font-bold");       // → "nth-[-n+3]:font-bold"
nthLast(1, "border-b-0");       // → "nth-last-1:border-b-0"
nthOfType("odd", "bg-white");   // → "nth-of-type-[odd]:bg-white"
nthLastOfType(1, "mb-0");       // → "nth-last-of-type-1:mb-0"
```

`odd` and `even` are their own variants and already keys, so reach for those directly:
`ss({ odd: "bg-neutral-50" })`.

`:nth-child()` counts from 1, so `nth(0, …)` builds a class that can never match — that,
a fraction, and a negative number all warn in development.

### `match` — exhaustive variant selection

Map a discriminant to a class value. Every case must be covered, so a missing one is a
compile error; extra cases are allowed.

```tsx
function Button({ size }: { size: "sm" | "md" | "lg" }) {
  const sizing = match(size, {
    sm: "px-2 py-1 text-sm",
    md: "px-3 py-2 text-base",
    lg: "px-4 py-3 text-lg",   // omit one and it won't compile
  });
}

match(tone, { primary: "bg-blue-600", danger: "bg-red-600" }, "bg-gray-200");
// unknown tone at runtime → the fallback
```

The discriminant is whatever the component already has — a string union, a number, a
boolean, or any of those made optional:

```ts
match(cols, { 1: "grid-cols-1", 2: "grid-cols-2", 3: "grid-cols-3" });  // cols: 1 | 2 | 3
match(isOpen, { true: "rotate-180", false: "rotate-0" });               // both halves required
match(size, { sm: "p-2", lg: "p-8" }, "p-4");                           // size?: "sm" | "lg"
```

`null` and `undefined` name no case, so an optional prop that nobody passed takes the
fallback rather than needing a `??` in front of it.

Every class here is already a literal, so `match` needs no build integration.

### `variants` — component recipes

A component's `className` built from typed variants, with `defaults` and compound rules.
The familiar shape, with one difference: every value is an `ss` argument, so **a variant
option can be an `ss` map** and carry breakpoints and states of its own.

```ts
const button = variants({
  base: { base: "rounded font-medium", hover: "brightness-110" },
  variants: {
    tone: { primary: "bg-blue-600", danger: "bg-red-600" },
    size: { sm: "text-sm px-2", lg: { base: "text-lg px-4", md: "px-6" } },
  },
  compound: [{ tone: "danger", size: "lg", class: "ring-2" }],
  defaults: { tone: "primary", size: "sm" },
});

button();                              // → the defaults
button({ size: "lg" });                // → "… text-lg px-4 md:px-6"
button({ tone: "danger" }, className); // extra arguments, exactly like cn
```

Both halves of `{ size: "lg" }` are checked: a variant you did not declare and an option
that variant does not have are each a compile error. So is a prop given to a recipe that
has no variants, and a key `ss` does not take inside the recipe's own maps — an option's,
a part's, at any depth — exactly as it is in `ss()` itself.

Emission is `base`, then each variant in the order you declared it, then the compound
rules, then whatever the caller passed — so a trailing `className` still wins, and the
same props always produce the same string. The whole thing ends in `ss`, so conflicts
merge once, across all of it.

`{ size: undefined }` leaves the default in place, which is what a component writes when
it forwards an optional prop it did not receive. So does `{ size: "" }`, which is what an
empty form field or `?size=` hands over, unless the variant has an option called `""`. The
config takes `undefined` the same way, `exactOptionalPropertyTypes` or not:
`defaults: on ? { … } : undefined`, a child's `defaults: { size: big ? "lg" : undefined }`,
which keeps the size its parent set, or `extend: parent` with a parent that may not be
there — whose variants the child then takes as props, and whose parts, in a recipe with
slots, it does not promise.

`null` turns a variant off, as it does in cva: `button({ size: null })` applies no size at
all, not the default and not a boolean's `false`. `defaults: { size: null }` does the same
for every call that picks none, which is how a child drops a default its parent set, and a
compound rule asks for an off variant with `null`. `VariantProps` leaves `null` out: it
lists the options, which is what a component's own props are made of.

A variant nobody passed, and that has no default, is `false`. For a choice between
options that changes nothing — there is no `false` option to find. For something that is
on or off it is what "not passed" means everywhere else, so both halves of a boolean
variant work with no default, and so does a compound rule that asks for `false`:

```ts
const tab = variants({
  base: "border-b-2",
  variants: {
    active: { true: "border-blue-600 text-blue-700", false: "border-transparent text-neutral-500" },
  },
  compound: [{ active: false, class: { hover: "text-neutral-900" } }],
});

tab();                       // → "border-b-2 border-transparent text-neutral-500 hover:text-neutral-900"
tab({ active: isActive });   // isActive may be undefined, and the tab is still styled
```

An extra argument is a `ClassArg` — a class string, an array, a falsy value — **not an
`ss` map**. The build reads your recipe and your `ss(…)` calls, never the calls of the
component the recipe builds, so a map there would put `md:w-auto` on the element with no
rule behind it. Wrap it instead; the `ss` call is literal, so the build reads it where
it is written:

```tsx
button({ tone: "danger" }, ss({ md: "w-auto" }));  // not button({…}, { md: "w-auto" })
```

`VariantProps` reads the prop type back off the component, so a component declares its
own props against the recipe rather than restating it:

```tsx
type ButtonProps = VariantProps<typeof button> & { children: ReactNode };

const Button = ({ tone, size, children }: ButtonProps) => (
  <button className={button({ tone, size })}>{children}</button>
);
```

#### `slots` — a component with named parts

A Dialog is root, overlay, panel, title and close. Declare the parts instead of `base`,
and every option says what it adds to each one. The call returns a class string per part:

```tsx
const card = variants({
  slots: {
    root:  { base: "rounded-lg border", dark: "border-neutral-800" },
    title: "font-semibold",
    body:  "text-sm",
  },
  variants: {
    size: {
      sm: { root: "p-3", title: "text-base" },
      lg: { root: { base: "p-5", md: "p-8" }, title: "text-xl" },
    },
    tone: { danger: { root: "border-red-500", title: "text-red-700" } },
  },
  compound: [{ size: "lg", tone: "danger", class: { root: "ring-2" } }],
  defaults: { size: "sm" },
});

const { root, title, body } = card({ size: "lg" });
```

A slot's value is an `SsArg` like anywhere else, so a part can carry its own breakpoints.
Each part merges **on its own**, so an override on `root` cannot disturb `title`. Extra
classes come in as a second argument, keyed by part:

```tsx
card({ size: "lg" }, { root: className, title: ss({ lg: "text-2xl" }) })
```

Each part's extra is a `ClassArg` for the same reason as above: a responsive override
from the call site goes through `ss()`.

`variants` is optional. A component whose parts never change is still a component with
parts, and its slots are the whole of its styles:

```ts
const field = variants({
  slots: {
    root:  "grid gap-1.5",
    label: { base: "text-sm font-medium", dark: "text-neutral-200" },
    hint:  "text-xs text-neutral-500",
  },
});

const { root, label, hint } = field();
```

#### `extend` — building on another recipe

```ts
const brand = variants({
  extend: button,
  base: "font-medium",
  variants: { tone: { brand: "bg-violet-600" } },
  defaults: { tone: "brand" },
});

brand({ tone: "danger" });   // still there — merging is per *option*, not per group
```

The parent's base, variants, compounds and defaults come first; anything declared here
wins. Merging per option is what lets a product package add one `tone` to a design
system's button without forking it. Types merge too, so `VariantProps<typeof brand>`
includes the inherited options. Slotted recipes extend the same way, gaining parts.

A child does not have to declare variants of its own. Changing what the parent defaults
to, or adding to its base, is a recipe too:

```ts
const destructive = variants({ extend: button, defaults: { tone: "danger" } });
const raised = variants({ extend: button, base: { base: "shadow-md", hover: "shadow-lg" } });
```

#### With `isolatedDeclarations`

That TypeScript option wants the type of every export written out, a recipe's too. The
recipe's names are enough, and the classes stay in the call:

```ts
import {
  type SlottedComponent,
  type SlotValue,
  type SsArg,
  type VariantComponent,
  variants,
} from "tailess";

export const badge: VariantComponent<{ tone: Record<"info" | "danger", SsArg> }> = variants({
  base: "rounded-full px-2",
  variants: {
    tone: { info: "bg-sky-100", danger: { base: "bg-red-100", hover: "bg-red-200" } },
  },
});

type Parts = Record<"root" | "title", SsArg>;

export const panel: SlottedComponent<{ size: Record<"sm" | "lg", SlotValue<Parts>> }, Parts> =
  variants({
    slots: { root: "rounded-lg border", title: "font-semibold" },
    variants: {
      size: {
        sm: { root: "p-3" },
        lg: { root: { base: "p-5", md: "p-8" }, title: "text-xl" },
      },
    },
  });
```

A name the recipe does not have is an error, and one the type leaves out is a name no
caller can use. With the options in a `const` there is no list of names to keep in step:
`typeof` is their type, and the build [follows the name](#a-map-in-a-variable) to the
classes.

```ts
const tones = {
  tone: { info: "bg-sky-100", danger: { base: "bg-red-100", hover: "bg-red-200" } },
};

export const tag: VariantComponent<typeof tones> = variants({ base: "px-1", variants: tones });
```

A recipe with parts is `SlottedComponent<typeof options, typeof parts>`.

#### Coming from `cva` or `tailwind-variants`

Same shape, and the renamed keys are accepted as aliases — so a port is `cva(` ->
`variants(`, plus the differences marked below. Every line is verified against the
current build.

| `cva` / `tv` | tailess | |
| --- | --- | --- |
| `variants` | `variants` | unchanged |
| `defaultVariants` | `defaults` | |
| `compoundVariants` | `compound` | |
| `class` / `className` in a compound rule | either | `className` is an alias; `class` wins if both are given |
| `cva("base", { … })` | `variants("base", { … })` | the same call shape; `base` also works as a config key |
| `button({ tone: "danger", class: "mt-2" })` | `button({ tone: "danger" }, "mt-2")` | **a difference:** extra classes are a second argument, like `cn`; `class`/`className` in the props is not applied, and warns in development when it would have added a class |
| `VariantProps<typeof button>` | `VariantProps<typeof button>` | **a difference** in the types only: it lists the options, and cva's takes `null` as well. A component that hands `null` on declares it, `size?: VariantProps<typeof button>["size"] \| null` |
| `slots` | `slots` | returns a record of strings, not slot functions |
| `extend` | `extend` | merges per option, so an inherited one is not dropped |
| `{ intent: ["a", "b"] }` in a compound | same | |
| `disabled?: boolean` | same | |
| `cva`: an omitted boolean prop picks nothing | an omitted prop is `false`, as in `tv` | **a difference:** the `false` option applies, and so does a compound rule asking for `false`. A recipe that sets `defaultVariants: { disabled: false }` — as cva's own docs do — reads the same either way |
| `{ size: null }` in a call, in `defaultVariants` or in a compound rule | same | the variant is off: none of its options applies, not even the default, and a compound rule matches it only by asking for `null` |
| `{ size: "" }` in a call | same | names no option, so it is read as not passed and the default applies |
| a compound rule, given `""` or a `"true"`/`"false"` string | it compares the option that value picked | **a difference:** cva compares the value as given, so a rule asking for the default, `true` or `false` is left out there, though the variant's own classes apply |

```diff
- import { cva } from "class-variance-authority";
+ import { variants } from "tailess";

- const button = cva("rounded", {
+ const button = variants("rounded", {
    variants: { tone: { … }, size: { … } },
    compoundVariants: [{ tone: "danger", className: "ring-2" }],
    defaultVariants: { tone: "primary" },
  });
```

Beyond the marked differences, that is the whole port — the renamed keys are accepted as
written and the call shape is the same, which is why there is no codemod to run.

**What you gain.** A variant option can be an `ss` map, so it carries its own breakpoints
and states — `lg: { base: "text-lg px-4", md: "px-6" }`, which a flat string cannot say.
Everything ends in one `ss` call, so `tailwind-merge` runs once across base, variants,
compounds and the caller's `className` together.

**What is deliberately absent.** Responsive variant selection at the call site —
`size={{ base: "sm", md: "lg" }}` — is not supported and will not be: the scanner reads
your *recipe*, never the call sites of the component it builds, so it would have to
enumerate every option under every breakpoint and container size, or let the class land with no CSS.
Put the breakpoints inside the option instead (`lg: { base: "text-lg", md: "px-6" }`),
which is statically knowable and is the shape this is built around.

**Boolean variants take a boolean**, the same as in `cva` and `tv` — the option keys are
the strings `"true"`/`"false"`, and both spellings are accepted:

```tsx
const box = variants({ variants: { disabled: { true: "opacity-50", false: "opacity-100" } } });
box({ disabled: isDisabled });   // forward the prop you already have
box();                           // → "opacity-100": not passed is false, as in tv
```

A group with `true` or `false` beside other options takes a boolean too, so a checkbox's
three states take the `boolean | "indeterminate"` Radix types `checked` as:

```tsx
const check = variants({
  variants: { checked: { true: "bg-blue-600", false: "bg-white", indeterminate: "bg-gray-400" } },
});
check({ checked });              // checked: boolean | "indeterminate"
```

### `withPrefix` — the escape hatch

For variants tailess doesn't model as keys: an arbitrary variant, an arbitrary
`group-*`/`peer-*` modifier, or one a plugin or your own `@custom-variant` defines.

```ts
withPrefix("[&>li]", "border-b");               // → "[&>li]:border-b"
withPrefix("group-[.open]", "rotate-90");       // → "group-[.open]:rotate-90"
withPrefix("peer-[.is-invalid]", "text-red-600");
withPrefix("sidebar-open", "translate-x-0");    // a @custom-variant of your own
```

It is the one helper that merges nothing — the others are built on it, and merge what it
returns — so `withPrefix("[&>svg]", "p-4 p-2")` hands on both classes, and the stylesheet
decides between them, in Tailwind's order rather than yours. Wrap it in `cn()` to merge.

### `vars` — values a class cannot carry

Every class tailess produces has to be enumerable at build time, so the values inside it
are written literally in your source. A width that comes from data is not, and
``w-[`${percent}%`]`` has no CSS behind it however it is built. Keep the class literal and
put the value in a custom property:

```tsx
<div
  className={ss({ base: "w-[var(--w)]", md: "w-[var(--w-md)]" })}
  style={vars({ "--w": `${percent}%`, "--w-md": "50%" })}
/>
```

Numbers are stringified, and `null`, `undefined`, `false` or `""` drops the property
rather than writing an invalid declaration — so a conditional variable reads like a
conditional class.

```ts
vars({ "--w": "42%", "--gap": 8 });        // → { "--w": "42%", "--gap": "8" }
vars({ "--w": "42%", "--h": undefined });  // → { "--w": "42%" }
vars({ "--w": isOpen && "42%" });          // isOpen === false → {}
```

<!-- The heading's name up to 0.30, which the console messages of those versions link to. -->
<a id="configure--the-two-things-that-depend-on-your-project"></a>

### `configure` — what depends on your project

```ts
// entry.ts, before anything renders
import { configure } from "tailess";
import { extendTailwindMerge } from "tailwind-merge";

configure({
  merge: extendTailwindMerge({ extend: { classGroups: { "font-size": ["text-hero"] } } }),
  onWarn: process.env.CI ? (m) => { throw new Error(m); } : undefined,
  keys: ["3xl", "sidebar-open"],
});
```

**`merge`** is how conflicting classes are resolved, `twMerge` by default.
`tailwind-merge` only knows Tailwind's own utilities, and it reads a name it does not
know by its shape: any `text-*` that is not a t-shirt size is a text color to it, any
unknown `font-*` a font family. A size your theme adds — `--text-hero` — is then a
color, and `cn("text-hero", "text-red-500")` returns `"text-red-500"`: the size is gone,
in every recipe that pairs it with a tone, and nothing says so. The same goes for a
`--shadow-*`, `--inset-shadow-*`, `--drop-shadow-*`, `--text-shadow-*` or
`--font-weight-*` token, and for a `@utility` named like a color (`bg-grid`,
`border-hairline`). `extendTailwindMerge` files each class where it belongs, and you do
not have to work out where: the build reads your CSS and
[prints the line](#build-time-checks), every class it found already in it. It settles
the opposite case too, where `cn("text-sm", "text-hero")` emits both and CSS source
order, not argument order, picks the winner. Pass `(classes) => classes` to skip
merging entirely.

**`onWarn`** is where a development warning goes, `console.warn` by default. Throw to
make them fatal in CI, collect to assert on them in a test, or pass `() => {}` to
silence them. Each warning is reported once per process, so passing `onWarn` also clears
that history — otherwise a collector set up after the code under test had already warned
would stay empty and the assertion would pass without asserting anything. `resetWarnings()`
clears it on its own, for a test that asserts on the same warning twice. Two checks report
a moment after the code they are about, because each loads as a chunk of its own: the
browser's rule check, and the check `configure()` runs on what was built before it. A test
that collects those waits a tick for them.

**`keys`** is the runtime half of the next section.

**`prefix`** is the one your CSS imports Tailwind with: `@import "tailwindcss" prefix(tw)`
is `prefix: "tw"`. Tailwind then generates a rule only for a class that *starts* with
the prefix — `tw:md:p-4` works and `md:tw:p-4` does not. You write every class `tw:…`
already; this is what puts the variants tailess adds after the prefix rather than in
front of it:

```ts
configure({ prefix: "tw" });

ss({ base: "tw:flex", md: "tw:p-4", lg: { hover: "tw:p-6" } });
// "tw:flex tw:md:p-4 tw:lg:hover:p-6"
```

Write it as a string literal, the way the CSS spells it: the build reads it off the call
to enumerate the same classes, and [says so](#build-time-checks) when your CSS has a
prefix that no call hands over as a string. `"tw" as const` is still the literal, and the
call is read however `configure` arrives — `import`, `require` or `await import()`, by
name or through the whole package. A prefix held in a variable is not: the build cannot
follow it there, and lists every class with the variants in front. A class handed to
tailess without the prefix is left as it is — Tailwind has no rule for that one either,
and `tailess check` names it with the spelling that works. `tailwind-merge` needs nothing
extra: it resolves `tw:p-2 tw:p-4` to `tw:p-4` as it is. A prefix a v3 `@config` file sets
takes the same call; the build cannot read that file, so there it is `tailess check` that
points at the missing call.

The settings are **process-global** — one set, shared by the ES module and CommonJS
builds when a process loads both — and the last call wins for every render already in
flight. That is why it belongs in a module of its own that your entry imports first
([before the first style is built](#before-the-first-style-is-built)). Calling it per
request — or per tenant in a shared SSR process — is not supported; two requests
configuring different `merge` functions produce wrong output for one of them, with no
error. For the same reason a component library never calls it: its call would replace the
app's settings for every class on the page. In development, a call that replaces a prefix
an earlier call set says so. A second `merge` cannot be told apart from the same call run
again by a hot update, so that one stays silent.

#### On Next.js, and anywhere else that renders on the server

A server-rendered app has two entries, not one: the server renders the HTML and the
browser hydrates it, each with its own copy of the settings. Configure only one side and
the other merges with the defaults. The browser then computes a different `className`
from the one in the HTML. React reports a hydration mismatch and keeps the server's
class, and every declared key warns as unknown in the browser console.

Put the call in a module of its own and import it on both sides:

```ts
// src/tailess.setup.ts
import { configure } from "tailess";
configure({ keys: ["3xl", "sidebar-open"], merge: /* … */ });
```

```tsx
// src/app/layout.tsx — the server; first, so it runs before any styles file is built
import "../tailess.setup";
```

```ts
// src/instrumentation-client.ts — the browser, before the page hydrates (Next.js 15.3+)
import "./tailess.setup";
```

`instrumentation.ts` is not a substitute for the layout import. `next build` prerenders
static pages without calling its `register()`, so a static page would be built with the
defaults.

Miss the browser side and, in development, the browser says so. The build marks an app
that calls `configure()` with a merge, keys or a prefix, and a page where that call never
ran prints:

```txt
[tailess] This project calls configure() with a merge, keys or a prefix, but it has not
run in this browser, so ss() and cn() here run on the defaults. …
```

The scanner reads the call off `configure({ … })` itself, imported from `"tailess"`. A
call with only `onWarn`, and one in a test, a story or a test setup file, does not count,
since neither is the app's own. The check starts once tailess builds a variant class in
the browser.

The same split exists in every framework that renders on the server. Where each one runs
a module first, on each side — every row tried in a real app, where the page hydrated
cleanly with the import in place and the browser named the missing call without it:

| Framework | Server | Browser |
| --- | --- | --- |
| Next.js | first import in `app/layout.tsx` | `instrumentation-client.ts` |
| SvelteKit | `src/hooks.server.ts` | `src/hooks.client.ts` |
| Nuxt | a plugin, `app/plugins/tailess.ts`: Nuxt runs it on both | |
| React Router | first import in `app/root.tsx`: loaded on both | |
| Astro | the page's or layout's frontmatter | none: a page ships no JavaScript |

An Astro island that builds classes in the browser is a side of its own, and imports the
setup module too. The last four rows are the apps in
[`examples/`](https://github.com/user01101111000/tailess/tree/main/examples).

### Keys your own CSS adds

The built-in keys are a closed union on purpose — that is what makes a typo a compile
error rather than an unstyled element. But a `@theme` that adds `--breakpoint-3xl`, or a
`@custom-variant sidebar-open`, creates a variant that genuinely works and that tailess
cannot know about. [Declare it](#build-time-checks) and it joins the union:

```ts
// tailess.d.ts, anywhere your tsconfig includes
export {}; // makes this file a module, so the block below adds to tailess's types
declare module "tailess" {
  interface CustomKeys {
    "3xl": true;
    "sidebar-open": true;
  }
}
```

The `export {}` matters. A `.d.ts` with no import or export of its own is a global
script, and there `declare module "tailess"` does not add to the package's types — it
*replaces* them, and every `import { ss } from "tailess"` stops compiling.

The package ships one set of declarations for `import` and one for `require`, and the
block adds to whichever one its own file resolves. A project that mixes the two —
`.cts` files in a `"type": "module"` package, or `.mts` in a CommonJS one — needs the
same block in a file of each kind: `tailess.d.ts` and a copy named `tailess-cjs.d.cts`.

```ts
ss({ md: "p-6", "3xl": "p-12", "sidebar-open": "translate-x-0" });
on(["dark", "sidebar-open"], "bg-black");   // on() takes a declared key too
```

Name them in `configure({ keys: [...] })` too, or the runtime — which cannot see a type —
goes on calling them unknown on every render. Declared keys are emitted after the
built-in ones, in the order given: Tailwind's ordering has no place for them, and a
stable position is what `tailwind-merge` needs.

### Also exported

```ts
import { screens, screenKeys, maxScreenKeys, containerKeys, maxContainerKeys, stateKeys } from "tailess";

screens.md;                                               // "48rem"
window.matchMedia(`(min-width: ${screens.md})`).matches;  // true above 768px
```

Every exported type, grouped by what it is for. A test holds this list to what
`src/index.ts` actually exports, so it cannot fall behind.

| | |
| --- | --- |
| **`ss` itself** | `SsInput` `SsValue` `SsArg` `ClassArg` `SsKey` `ClassValue` `ResponsiveMap` |
| **Key families** — for a `Record<…>` keyed by one | `ScreenKey` `MaxScreenKey` `ContainerKey` `MaxContainerKey` `AnyContainerKey` `StateKey` `ElementStateKey` `StandaloneStateKey` `GroupStateKey` `PeerStateKey` `HasStateKey` `InStateKey` `NotStateKey` `NegatableStateKey` |
| **Recipes** | `VariantProps` `VariantsConfig` `VariantComponent` `VariantGroups` `VariantOptions` `CompoundRule` `SlotDefaults` `SlotValue` `SlottedConfig` `SlottedComponent` `SlottedGroups` |
| **The rest** | `NthValue` `CssVars` `CssVarInput` `CssVarName` `CustomKeys` `TailessSettings` `ConfigureOptions` |

The plugin option types are on their own entries: `TailessViteOptions` from
`tailess/vite`, `TailessPostcssOptions` from `tailess/postcss`, and `CollectOptions`,
`CollectResult`, `Diagnostic`, `FileDiagnostic`, `DiagnosticMode`, `EntryOptions` and
`PreludeOptions` from [`tailess/build`](#tailessbuild--the-scanner-as-a-library).

## Styles in their own file

A component full of class strings is hard to read, and one full of `ss({ … })` is not
much better. The classes do not have to live in it. Put them in a file beside the
component — `Button.styles.ts` next to `Button.tsx` — and the component is left saying
only **which state it is in**:

```ts
// Button.styles.ts
import { variants, type VariantProps } from "tailess";

export const button = variants({
  base: {
    base: "inline-flex items-center justify-center rounded-lg font-medium",
    "focus-visible": "outline-2 outline-offset-2",
    disabled: "pointer-events-none opacity-50",
  },
  variants: {
    tone: {
      primary: { base: "bg-blue-600 text-white", hover: "bg-blue-700" },
      ghost: { base: "text-blue-700", hover: "bg-blue-50" },
    },
    size: {
      sm: "h-8 px-3 text-sm",
      lg: { base: "h-10 px-4", md: "h-12 px-6 text-lg" },
    },
    loading: { true: "cursor-progress opacity-70" },
  },
  defaults: { tone: "primary", size: "sm" },
});

export type ButtonStyle = VariantProps<typeof button>;
```

```tsx
// Button.tsx
import { button, type ButtonStyle } from "./Button.styles";

type ButtonProps = ButtonStyle & React.ComponentProps<"button">;

export function Button({ tone, size, loading, className, ...rest }: ButtonProps) {
  return <button className={button({ tone, size, loading }, className)} {...rest} />;
}
```

The component never mentions a class, and the styles file never mentions an element.
State goes in; a `className` comes out; a caller's own `className` goes in after the
state, as the last argument, so it still overrides.

It is ordinary TypeScript — `.ts` rather than `.tsx`, since there is no markup in it — and
nothing about the name is special. The plugin scans every source file, so a recipe is
found wherever it is written; `*.styles.ts` is worth having as a convention because it
says where to look.
[`examples/vite-react`](https://github.com/user01101111000/tailess/tree/main/examples/vite-react)
is built this way throughout: there is not one class in its components.

What a styles file exports is one of three things, and which one depends on what can
change about the element:

| What can change | Written as | Used as |
| --- | --- | --- |
| nothing | `export const title = ss({ base: "text-2xl", md: "text-4xl" })` | `className={s.title}` — a string, built once when the file loads |
| a state | `export const button = variants({ … })` | `className={s.button({ tone, loading })}` |
| something a recipe's options do not fit | `export const cell = (day) => ss({ … }, day.today && { … })` | `className={s.cell(day)}` |

The third is a plain function, and nothing about it is special either. The
[one rule](#what-the-scanner-can-and-cannot-see) still holds inside it — every class is a
literal at the call — so both branches of a condition are read:

```ts
export const cell = (day: { today: boolean; weekend: boolean }) =>
  ss(
    { base: "size-9 rounded-full text-sm", hover: "bg-neutral-100" },
    day.weekend && "text-neutral-400",
    day.today && { base: "bg-blue-600 text-white", hover: "bg-blue-700" },
  );
```

### Every kind of state, and where it is written

Most of what changes how a component looks is not JavaScript state at all, and each kind
has its own place in a styles file:

| What changes | Who knows | In the styles file |
| --- | --- | --- |
| a choice — tone, size | a prop | a variant: `tone: { primary: …, ghost: … }` |
| on or off — active, loading, open | a prop, or `useState` | a boolean variant: `loading: { true: … }` |
| two at once — danger *and* large | props | a `compound` rule |
| the browser's own — hover, focus, disabled, checked | CSS | a key: `hover`, `focus-visible`, `disabled` |
| one the markup carries — `data-state`, `aria-selected` | an attribute | `data("state", "open", …)`, `aria("selected", …)` |
| a parent's — the row is hovered, the field is invalid | CSS | `group-hover`, `peer-invalid`; `group("row", "hover", …)` for a named one |
| the screen, or the box it sits in | CSS | a breakpoint or container key, in any value |
| a number — progress, an offset | a custom property | a literal `w-[var(--w)]`, with [`vars`](#vars--values-a-class-cannot-carry) on `style` |
| the caller's own classes | `className` | nothing — it is the recipe's last argument |

Only the first three reach a recipe as arguments. Everything below them is the element's
own business, which is the point: a tab already carries `aria-selected` for the screen
reader, so the selected look can hang off that and no prop has to be threaded to say it
twice.

```ts
// Tabs.styles.ts
import { aria, ss } from "tailess";

export const tab = ss({
  base: [
    "border-b-2 border-transparent px-3 py-2 text-neutral-500",
    aria("selected", "border-blue-600 text-blue-700"),
  ],
  hover: "text-neutral-900",
});
```

```tsx
<button role="tab" aria-selected={id === current} className={s.tab} />
```

For a state that *is* a prop, a variant nobody passed is `false` — so an optional prop
needs no default, and the element is styled whether or not it arrived. Write both halves,
or only the difference, with the resting look in `base`; later wins, so it overrides:

```ts
export const row = variants({
  base: { base: "flex w-full items-center px-2 py-3", hover: "bg-neutral-50" },
  variants: {
    selected: { true: { base: "bg-blue-50 font-medium", hover: "bg-blue-50" } },
    dimmed: { true: "opacity-50", false: "opacity-100" },
  },
});
```

A number is the one thing no class can carry, because its value is not in the source to
be read. The class stays literal and names a custom property, and the styles file exports
the `style` that sets it beside the class that uses it:

```ts
// Meter.styles.ts
import { ss, vars } from "tailess";

export const fill = ss({ base: "h-full w-[var(--fill)] bg-blue-600", dark: "bg-blue-400" });
export const fillTo = (ratio: number) => vars({ "--fill": `${ratio * 100}%` });
```

```tsx
<div className={s.fill} style={s.fillTo(done / total)} />
```

### A part with a state of its own

A component with parts is one [slotted recipe](#slots--a-component-with-named-parts): one
call, one class per part. That call happens once per component, so it suits state the
whole component shares — a `size`, a `tone`.

State that belongs to *one item* — which row is selected, which day is today — wants a
recipe of its own, called once per item, rather than a variant on its parent's. The `row`
above is one:

```tsx
<ul>
  {items.map((item, i) => (
    <li key={item.id} className={s.row({ selected: i === current })} />
  ))}
</ul>
```

### Sharing between recipes

A fragment several components share is a **finished string**: build it with `ss(…)` where
it is defined, which is where the scanner reads it, and use it anywhere that adds no
prefix — a `base` bucket, an array, a trailing argument.

```ts
// tokens.styles.ts
import { ss } from "tailess";

export const focusRing = ss({ "focus-visible": "outline-2 outline-offset-2 outline-blue-600" });
```

```ts
// Button.styles.ts
import { variants } from "tailess";
import { focusRing } from "./tokens.styles";

export const button = variants({
  base: { base: [focusRing, "rounded-lg font-medium"], hover: "brightness-110" },
});
```

Under a prefixed key it would be the thing the scanner cannot read — `md: focusRing` is a
variable — and the [build says so](#build-time-checks), in a recipe exactly as in `ss`. For
a recipe that is another recipe plus a little, there is
[`extend`](#extend--building-on-another-recipe).

### Pass state, not classes

The scanner reads a recipe **where it is defined**. The function it returns can be called
anything, from any file, so there is no call for a scan to look for — which makes the call
site the one place a class can still be built out of sight. That is why what a recipe
takes after its props is a `ClassArg` and never an `ss` map:

```tsx
s.button({ size: "lg" }, className)             // ✅ a string passes straight through
s.button({ size: "lg" }, ss({ xl: "px-10" }))   // ✅ `ss` is a call the scanner knows
s.button({ size: "lg" }, { xl: "px-10" })       // ❌ refused by the types; from JavaScript, a warning
```

The same goes for a part's extra classes. And if a component needs a class at one
breakpoint, that is a variant: give it a name and put it in the styles file.

### Before the first style is built

A string exported from a styles file is built when that file is first imported — and
imports run before the importing module's own code. So a
[`configure`](#configure--what-depends-on-your-project) call written in the
body of your entry file runs *after* every static style has already been merged with the
defaults. Give it a module of its own and import that first:

```ts
// main.tsx
import "./tailess.setup";   // calls configure({ … })
import { App } from "./App";
```

Recipes are not affected — a recipe builds its string when it is called — so this only
matters for a project that both calls `configure` and exports plain `ss(…)` strings.

Get the order wrong and development says so when the call runs, naming a class it would
have built differently:

```txt
[tailess] configure() ran after tailess had built classes without it, and those keep what
they were built with: "md:tw:text-4xl" has no rule, where the prefix makes it
"tw:md:text-4xl". …
```

It finds them by re-running what was built before it, so a call that comes late but
changes nothing is quiet: no class there has the prefix behind a variant, and the merge
agrees with the default on every string. A key declared late costs only the warning that
it is unknown, since the classes are the same either way. When the page uses such a class,
the browser's rule check names it the same way. On a page rendered on the server, "before
the call" can mean on the server.

Shipping the styles as a package of their own is the
[component-library case](#tailess-emit--the-stylesheet-as-a-file) of `tailess emit`: your
consumer's scan never reaches `node_modules`, so enumerate the classes at your build.

## Keys

`ss` accepts `base` plus Tailwind's own keys — **305 in total**, and nothing else, so
autocomplete is exhaustive and a typo can't compile. The same 305 are available inside a
nested group, which is how a compound variant is spelled.

| Group | # | Keys |
| :-- | --: | :-- |
| `base` | 1 | unprefixed classes |
| Breakpoints | 5 | `sm` `md` `lg` `xl` `2xl` |
| Max-width ranges | 5 | `max-sm` `max-md` `max-lg` `max-xl` `max-2xl` |
| Container queries | 13 | `@3xs` `@2xs` `@xs` `@sm` `@md` `@lg` `@xl` `@2xl` `@3xl` `@4xl` `@5xl` `@6xl` `@7xl` — sized by the nearest `@container`, not the viewport |
| Container ranges | 13 | `@max-3xs` … `@max-7xl` |
| Interaction & links | 7 | `hover` `focus` `focus-within` `focus-visible` `active` `visited` `target` |
| Position among siblings | 9 | `first` `last` `only` `odd` `even` `first-of-type` `last-of-type` `only-of-type` `empty` |
| Form & input state | 16 | `disabled` `enabled` `checked` `indeterminate` `default` `optional` `required` `valid` `invalid` `user-valid` `user-invalid` `in-range` `out-of-range` `placeholder-shown` `autofill` `read-only` |
| Element state | 2 | `open` `inert` |
| Pseudo-elements | 10 | `before` `after` `first-letter` `first-line` `marker` `selection` `file` `backdrop` `placeholder` `details-content` |
| Media & feature queries | 17 | `dark` `motion-safe` `motion-reduce` `contrast-more` `contrast-less` `forced-colors` `inverted-colors` `portrait` `landscape` `print` `noscript` `pointer-fine` `pointer-coarse` `pointer-none` `any-pointer-fine` `any-pointer-coarse` `any-pointer-none` |
| Direction & transition | 3 | `rtl` `ltr` `starting` |
| Descendants | 2 | `*` direct children · `**` all descendants |
| `group-*` | 36 | the element's own state — the four state rows plus `rtl`/`ltr` — matched on the **parent**: `group-hover`, `group-checked`, … |
| `peer-*` | 36 | the same 36, matched on a **sibling**: `peer-hover`, `peer-checked`, … |
| `has-*` | 36 | the same 36, matched on a **descendant**: `has-checked`, `has-focus`, … |
| `in-*` | 36 | the same 36, matched on an **ancestor**: `in-focus`, `in-hover`, … |
| `not-*` | 58 | those same 36, plus every media query and breakpoint: `not-hover`, `not-dark`, `not-md`, … |

Anything with a value of its own (`data-*`, `aria-*`, `supports-[…]`, `has-[…]`,
`in-[…]`, arbitrary `min-[…]`) is deliberately absent — use
[`data`/`aria`](#data--aria--attribute-variants),
[`supports`](#supports--notsupports--feature-queries),
[`has`/`notHas`/`inside`](#has--nothas--inside--selector-variants),
[`group`/`peer`/`container`](#group--peer--container--named-variants) for the named
forms, [`nth`](#nth--position-variants) for positions, or
[`withPrefix`](#withprefix--the-escape-hatch). The exact list is exported as
`stateKeys` and is regenerated and re-verified against the Tailwind compiler in CI.

The breakpoint keys are Tailwind's five defaults. A `@theme` of your own can add to them,
remove them or move them, and none of that reaches the type — so the plugin reads your CSS
and [says so at build time](#build-time-checks). A breakpoint you added is reachable as
`withPrefix("3xl", …)`, and as a key like any other once you
[declare it](#keys-your-own-css-adds).

## Framework examples

<details open>
<summary><strong>React</strong></summary>

```tsx
import { ss, match } from "tailess";

export function Card({
  tone,
  wide,
  disabled,
  className,
}: {
  tone: "info" | "danger";
  wide: boolean;
  disabled: boolean;
  className?: string;
}) {
  return (
    <div
      className={ss(
        {
          base: "rounded-lg border p-4",
          md: wide && "p-6",
          dark: { base: "border-neutral-800", hover: "border-neutral-700" },
          hover: "shadow-md",
          "focus-visible": "ring-2 ring-offset-2",
        },
        disabled && { base: "opacity-50 pointer-events-none" },
        match(tone, { info: "bg-blue-50", danger: "bg-red-50" }),
        className,
      )}
    />
  );
}
```

</details>

<details>
<summary><strong>Vue</strong></summary>

```vue
<script setup lang="ts">
import { ss } from "tailess";
const props = defineProps<{ active: boolean }>();
</script>

<template>
  <div
    :class="ss(
      { base: 'rounded p-4', md: 'p-6', dark: { hover: 'bg-neutral-800' } },
      props.active && { base: 'ring-2' },
    )"
  >
    It's fine to write prose with apostrophes here.
  </div>
</template>
```

</details>

<details>
<summary><strong>Svelte</strong></summary>

```svelte
<script lang="ts">
  import { ss } from "tailess";
  let { active = false } = $props();
</script>

<div
  class={ss(
    { base: "rounded p-4", md: "p-6", dark: { hover: "bg-neutral-800" } },
    active && { base: "ring-2" },
  )}
>
  Let's go — apostrophes in markup are fine.
</div>
```

</details>

Each of these is also a real app in
[`examples/`](https://github.com/user01101111000/tailess/tree/main/examples) — Vite + React,
[SvelteKit](https://github.com/user01101111000/tailess/tree/main/examples/sveltekit),
[Nuxt](https://github.com/user01101111000/tailess/tree/main/examples/nuxt),
[React Router](https://github.com/user01101111000/tailess/tree/main/examples/react-router) and
[Astro](https://github.com/user01101111000/tailess/tree/main/examples/astro) — with the plugin
wired and a `*.styles.ts` beside the page. The four that render on a server also show
[where `configure()` goes](#on-nextjs-and-anywhere-else-that-renders-on-the-server). CI builds
each one, runs the gate over it, and edits it under a live dev server until the stylesheet
follows, on every push and again every week against whatever a fresh install resolves to.

A design system gets one too:
[a monorepo](https://github.com/user01101111000/tailess/tree/main/examples/monorepo) whose
`packages/ui` one app compiles from source and another uses from its build — the second
with no plugin and no scan, only the package's stylesheet.

---

## What the scanner can and cannot see

The scanner reads the *literal* strings in your calls, and in a map a call is given by
[name](#a-map-in-a-variable). It over-approximates on purpose:
both branches of a ternary, every key of an object, every element of an array. Extra
candidates cost nothing — Tailwind ignores ones that don't resolve — while a missing one
costs you the style.

What a helper builds a *variant* from is read only from the values its argument can take:
the branches of a ternary, both sides of `||` and `??`, the last of an `&&`. A literal a
condition compares against is none of them. `on(mode === "touch" ? "active" : "hover", …)`
builds `active:` or `hover:`, and reading `"touch"` as a state would put a variant with
no rule among the candidates, which `check` reports. An attribute's value that answers
yes or no — `tab === "home"`, `!closed`, `text.includes(" ")` — is `true` or `false`.

✅ **Seen**

```tsx
ss({ md: "text-2xl", hover: "underline" })          // literals
ss({ md: isWide ? "grid-cols-3" : "grid-cols-1" })  // both branches
ss({ md: ["flex", cond && "gap-4"] })               // arrays
ss({ md: "flex gap-4 " + "p-4 text-sm" })           // whole classes, joined with a space
ss({ md: [{ "text-lg": cond }] })                   // clsx dictionaries, quoted…
until("md", { hidden: !open })                      // …or not
ss({ md: "p-4", /* both survive */ lg: "p-6" })     // comments anywhere
ss({ dark: { hover: "bg-black" } })                 // nesting — dark:hover:bg-black
ss(a, cond && { sm: "bg-red-500" })                 // a map behind a condition
ss(a, open ? { md: "p-6" } : { md: "p-2" })         // both branches, as maps
ss({ md: withPrefix("has-[:x]", "underline") })     // a helper inside a group stacks
on(["dark", "hover"], "bg-black")                   // compound variants
data("state", open ? "open" : "closed", "p-2")      // both values
data("level", 2, "p-2")                             // numbers and booleans
data("dir", next ? 1 : -1, "p-2")                   // a negative number too
data("active", tab === "home", "font-bold")         // an answer: =true and =false
on("dark", match(tone, { a: { flex: isOpen } }))    // an option's class, never its name
on(mode === "touch" ? "active" : "hover", "p-2")    // the branches — never "touch"
aria("current", "page", "font-bold")                // aria-[current=page]:font-bold
supports("display: grid", "grid")                   // the space is escaped for you
group("row", "hover", "underline")                  // group-hover/row:underline
has("> img", "p-0")                                 // the space is escaped for you
nth(open ? 3 : 4, "bg-neutral-50")                  // a number, or an expression
variants({ variants: { s: { lg: { md: "p-6" } } } }) // only the leaves are classes

const box = { base: "p-4", md: "p-8" };
ss(box, { ...box, lg: "p-9" })                      // a map in a variable, a spread of it
```

❌ **Not seen** — the value isn't in the source to read:

```tsx
const size = "text-2xl";
ss({ md: size });                    // a variable
ss({ md: `text-${scale}` });         // an interpolated template
ss({ md: "text-" + scale });         // a class put together with +
ss({ [key]: "grid" });               // a computed key
withPrefix(dynamicPrefix, "grid");   // a computed prefix
ss(props.box);                       // a map from a prop, a function or a package
ss({ ...props.box });                // …or a spread of one
```

The scanner also finds helpers by **name**, so a renamed import hides them:

```tsx
import { ss as tw } from "tailess";
tw({ md: "p-6" });                   // ✗ not found — nothing supplies md:p-6

import * as t from "tailess";
t.ss({ md: "p-6" });                 // ✓ a namespace import is fine
t.ss?.({ md: "p-6" });               // ✓ so is an optional call
ui.on("sidebar-open", "p-6");        // ✓ and a barrel or an object of your own
t["ss"]({ md: "p-6" });              // ✗ not found — an element access is not a name
```

It reads a call's arguments as text, without a full JavaScript parser, so a regular
expression holding a quote — `ss({ md: "p-4" }, s.replace(/"/g, "") && { lg: "p-6" })` —
can hide the classes after it. Compute that value before the call.

If you need one of those, put the literal somewhere the scanner can reach it — usually by
writing the full class in a `match()` lookup, which needs no build integration at all
because every class in it is already a literal:

```tsx
const size = match(scale, { sm: "text-sm", lg: "text-2xl" });
```

When the value is genuinely continuous — a percentage, a pixel count — there is no set of
literals to write. Keep the class literal and move the value into a custom property with
[`vars`](#vars--values-a-class-cannot-carry).

Scanned by default: `tsx ts mts cts jsx js mjs cjs mdx md html vue svelte astro`.
Markup files work the same as JS ones — an apostrophe in your prose or a `:class="…"`
attribute won't throw the scanner off.

#### A map in a variable

`ss(box)` is read as if the map stood in the call, and so is a recipe's config, or any part
of one. The name is followed to where the map is written:

```tsx
const card = { base: "p-4", md: "p-8" } as const;   // a type, `satisfies` or `let` is fine
ss(card);
ss({ ...card, lg: "p-9" });                         // spread into another map

const sizes = { sm: { md: "p-2" }, lg: { md: "p-6" } };
ss(sizes.lg, sizes[size]);                          // a member, and a lookup: any of them
variants({ variants: { size: sizes } });            // options, one option, a base, slots…

import { panel } from "./panel.maps";               // from a file of the project
ss(panel);
```

It goes through a second name, a destructuring and a barrel, and takes in what a later
line puts there: `card.xl = "p-10"`. The other file has to be one the plugin scans, and an
alias is followed when exactly one scanned file fits it. In `t.variants(config)`, `t` has to
be a whole module — `import * as t from "tailess"` — since other code has a `variants` too.

Other maps cannot be followed. Each of these puts its classes on the page with no CSS, and
**nothing in the build says so**, `tailess check --strict` included:

```tsx
ss(props.box);                       // a prop, or any other parameter
items.map((item) => ss(item.box));   // …a callback's too
ss(makeBox());                       // what a function returns: useMemo(), ref(), useState()
ss(this.box);                        // a field of a class
ss({ [key]: "grid" });               // a key that is computed
```

So does a map a package exports, and a spread of any of them. Where only a part can be
read, that part is: a parameter's default and what later lines put in it, and not what a
caller passes instead; the entries of `box`, and not what `Object.assign(box, more)`,
`box[key] = "p-2"` or `({ box } = more)` adds.

They are not reported because working code looks no different: `ss({ md: "p-4" }, className)`
is how a component takes its caller's class, `ss(styles.root)` how one uses a CSS module,
and a map of plain classes needs no help from a build. Under a prefix there is nothing to
mistake them for, so `ss({ md: props.box })`, `ss({ md: { ...props.box } })` and
`ss({ md: { [key]: "grid" } })` [are reported](#build-time-checks).

#### When one slips through anyway

In development, the browser checks the page. A class with a colon in it — every variant —
that is on the page with no CSS rule behind it is named in the console:

```txt
[tailess] No CSS rule for "md:space-y-7", which the page uses. Either Tailwind does not
know the class, or the build never read it: it reads only classes written as literals, not
ones from a variable, a template or a computed key, or in a map from a prop, a function or
a package. Where a project has several stylesheets, the rule may be in one this page does
not load.
```

That covers what [`tailess check`](#checking-your-build) cannot see — a computed key, and
[a map it cannot follow](#a-map-in-a-variable) — and a typo in a hand-written `md:` class
too. Its last sentence is about [several stylesheets](#several-stylesheets), each for pages of
its own. It speaks once a class has gone five seconds without a rule, because a save that adds
one re-renders before the rebuilt stylesheet arrives, and it names each class once, through
[`configure({ onWarn })`](#configure--what-depends-on-your-project) like
every other warning.

It only knows what rendered, and it starts the first time tailess builds a variant class
in the browser. A page whose every call runs on the server — Next.js server components,
an Astro page — builds none there, so neither this check nor the one for a missing
integration ever starts. Start them from code that runs in the browser on every page:

```ts
// instrumentation-client.ts on Next.js; a <script> in your layout on Astro
import { checkStyles } from "tailess";

checkStyles();
```

`checkStyles()` does nothing on the server, in a production build, or once the checks are
running. The [`configure()` check](#on-nextjs-and-anywhere-else-that-renders-on-the-server)
waits for a class built in the browser even then, since a page whose every class came from
the server has nothing in the browser for a missing call to get wrong.

A stylesheet from another origin is one a script may not read — Laravel loads Tailwind's
from the Vite dev server, on another port — so the check fetches it instead, asking for it
the way the `<link>` did. The server has to allow the page's origin: Vite does for
`localhost`, and Laravel's plugin adds your `APP_URL` and `*.test`. A sheet it cannot
fetch stays unread, and if that is the one with Tailwind's output, the check says nothing.

Production pays only for the `import()` that loads it in development: the check itself is
a chunk a production page never requests.

## Build-time checks

The plugin reports what it can prove wrong from your source, while the project builds:

```
[tailess] src/Card.tsx: "p-4" never reaches the element — "p-2" replaces it in the same
  string. Drop the unused one, or move the override into its own argument.
[tailess] src/Card.tsx: between("lg", "sm", …) describes an empty range: "lg" is not
  narrower than "sm", so "lg:max-sm:" can never match a viewport.
[tailess] src/app.css: your theme removes the "sm" breakpoint, but tailess still offers
  it as a key — ss({ "sm": … }) compiles, emits "sm:", and no rule is generated for it.
[tailess] src/app.css: the default merge misreads a class your CSS adds: "text-hero" as
  a text color. So cn("text-hero", "text-red-500") keeps only "text-red-500", … Hand
  configure() a merge that knows it — configure({ merge: extendTailwindMerge({ extend:
  { classGroups: { "font-size": ["text-hero"] } } }) }), …
```

Twelve things are checked: two conflicting utilities in **one** string, a `between` range
no viewport can satisfy, an empty prefix, whitespace inside a variant, an arbitrary value
no variant can hold — a `supports` query, a `has`/`inside` selector, an `nth` position — a
helper imported under another name, an `ss` map where an object is a `clsx` dictionary and
its keys become the classes, a prefixed bucket or a helper argument whose value the scanner
cannot read, a prefixed class holding a `{`, `}` or `\`, or both kinds of quote, which
cannot be handed to Tailwind, CSS that moves the variants out from under the keys, CSS that
imports Tailwind with a `prefix(…)` no `configure({ prefix })` hands over as a string, and a
class your CSS adds that the default merge files under another group. Each is a class that
cannot work, or a note that says it works — nothing is reported for code that merely looks
unusual, and a later argument overriding an earlier one is never flagged, since that is
the point of passing `className` last.
The source checks speak only about calls that are really tailess's: a bare call under a
name the file imports from `"tailess"` — by `import`, `require` or `await import()` — or
from one of the project's own barrels, or a member of a name the whole package is bound
to (`import * as tl`, `const tl = require("tailess")`). Solid's `on`, `emitter.on(…)` and
`$(el).on(…)` are left alone.

A barrel is a file that hands a helper on under its own name — `export { ss } from
"tailess"`, `export * from "tailess"`, or an import exported again — as a shadcn/ui
project's `@/lib/utils` does when it hands on `ss` beside `cn`, and so is an `index.ts`
that re-exports one. A relative import is resolved the way a bundler resolves it. An
alias is matched against the project's files without reading its config, and counts only
when exactly one file fits it and that file is a barrel: where a scan holds two
`lib/utils` files, a file that imports `@/lib/utils` is left unchecked rather than
checked against the wrong one. Import from `"tailess"`, or by a relative path, in a file
you want checked there. A barrel reached as a namespace (`import * as u from
"@/lib/utils"`) is not followed, and neither is one that a file takes nothing but `cn` from,
as nearly every component of a shadcn/ui project does.

Two conflicting utilities are judged with the default `tailwind-merge`, because the build
cannot run yours. A project that calls `configure({ merge })` — shorthand or not — gets
no reports of that kind rather than wrong ones. Neither does a bare `withPrefix`, which
merges nothing: both classes reach the element and the stylesheet decides, so the one the
merge would drop is often the one that applies. Inside `on(…)` or a bucket, which merge
what it returns, its classes are judged like any other. When the class dropped, or the
one that replaces it, is one your CSS adds and the default merge misreads, the report says
that instead of calling a class unused: "drop the unused one" would delete the font size
you meant to keep.

**A renamed import** is the widest of them. The scanner finds calls by identifier, so
`import { ss as tw } from "tailess"` is one line that removes every prefixed class its
`tw(…)` calls build from the candidate list — while the file compiles, type-checks and
renders exactly the `class` attribute you wrote. Renaming `cn` or `match` is free;
renaming a helper that builds a variant prefix is not, and that is what this reports —
on the way in from a barrel too, and on the way out of one: `export { ss as tw } from
"tailess"`, or `export { ss as tw }` after importing `ss`.

**A bucket the scanner cannot read** is the package's most common support case, and the
type system cannot express any of it — `ss({ md: size })` is perfectly well typed and
completely unstyled. Every part of a value under a *prefixed* key that becomes a class —
both branches of a ternary, both sides of `||` and `??`, each array element, whatever a
`cn` or a `match` in it hands on — has to be one the
[scanner can see](#what-the-scanner-can-and-cannot-see), and the one that is not is
reported by name:

```ts
ss({ md: size })                 // ❌ reported
ss({ md: `text-${scale}` })      // ❌ reported
ss({ md: "text-" + scale })      // ❌ reported
ss({ md: "p-" + (xl ? 8 : 4) })  // ❌ reported — "p-8" stands nowhere
ss({ md: cond ? size : "p-2" })  // ❌ reported — "p-2" says nothing about `size`
ss({ md: [size, "flex"] })       // ❌ reported
ss({ md: cn("p-4", className) }) // ❌ reported — write ss({ md: "p-4" }, className)
ss({ md: names.join(" ") })      // ❌ reported — a blank string is no class
ss({ md: { ...props.box } })     // ❌ reported — a key it cannot see is no better
ss({ base: size })               // ✅ no prefix, so Tailwind finds the literal itself
ss({ md: cond && "p-4" })        // ✅ the sweep reads both halves
ss({ md: "p-4 " + "m-2" })       // ✅ a space keeps each class whole
```

What `+` puts together is read piece by piece, each as if it stood there alone. Where two
pieces meet with no space between them, the class that runs over the `+` is in neither, and is
reported too, if it always does. `"p-4" + (open && " m-2")` passes, since it works where
`open` is `""`, but where it is `false` the class is `p-4false`: write
`"p-4" + (open ? " m-2" : "")`. So does `"p-4" + cn("m-2")`, though it makes `p-4m-2`: keep the
space, `"p-4 " + cn("m-2")`.

A [map in a variable](#a-map-in-a-variable) is checked where it is used, as if it stood
there: with `const box = { md: size }`, it is `ss(box)` that is reported. For a map from
another file, the report names the import it came through.

**A helper argument** is read the same way, one step removed: `on("hover", size)` builds
`hover:<size>`, and `on(state, "p-4")` builds `<state>:p-4`. Each argument a helper builds
a variant from — a state, a breakpoint, a prefix, an attribute and its value, a selector,
a query, a position, a group or container name — and its classes have to be ones the
scanner can see:

```ts
on("hover", size)                                  // ❌ reported — the classes
on("hover", { ...flags })                          // ❌ reported — a dictionary's keys
on("hover", ss({ base: size }))                    // ❌ reported — `base` takes the prefix here
on(state, "p-4")                                   // ❌ reported — the state
until(bp, "p-2")                                   // ❌ reported — the breakpoint
withPrefix(prefix, "grid")                         // ❌ reported — the prefix
data("state", state, "opacity-100")                // ❌ reported — the value
data("state", "is-" + state, "opacity-100")        // ❌ reported — put together with +
ss({ md: on("hover", size) })                      // ❌ reported, by on() as its own call
data("state", open ? "open" : "closed", "p-2")     // ✅ both values are read
data("dir", next ? 1 : -1, "-translate-x-full")    // ✅ numbers too, and their sign
aria("pressed", a === b, "bg-blue-50")             // ✅ an answer — =true or =false
```

What a call in there hands on with no prefix of its own takes the prefix it stands under, so
it is read as if it stood there itself: every argument of `cn`, the `base` of an `ss` map
and what else `ss` is given, the first argument of `responsive`, the options and the
fallback of `match`.

A call the scanner does not know can still go unreported: a function of your own, `twMerge`,
a recipe, `cn` under another name. A string in it may be the class it returns, so that is
listed and taken for all there is. What else the call hands on has no CSS all the same: the
`className` in `ss({ md: twMerge("p-4", className) })`, and every class of the recipe in
`ss({ md: button({ tone: "primary" }) })`.

`data` was the quietest of these. For a value it cannot read, the scanner enumerates the
presence form, `data-[state]:`, which the call builds only for `null` or `undefined` — so
the check found that class styled and passed. An attribute that is merely present takes
`null` for its value, and an ARIA state that is `"true"` needs none:
`aria("expanded", "rotate-180")`.

**A recipe is read the same way.** The config of
[`variants`](#variants--component-recipes) is not a bucket map — `tone` and `lg` name
things, they prefix nothing — but every leaf of it is an `ss` argument, and that is where
a design system keeps most of its classes. So both of these checks reach into `base`,
every slot, every option and every compound rule:

```ts
variants({ variants: { size: { lg: { md: pad } } } })   // ❌ reported — "md" cannot be read
variants({ base: "p-4 p-2" })                           // ❌ reported — "p-4" is dead
variants({ variants: { tone: { primary: brand } } })    // ✅ `primary` is a name, not a prefix
```

A spread among the config's own fields that the scanner cannot follow,
`variants({ ...shared, variants })`, can bring in `slots`, which turns what reads as a bucket
key into a part's name — so in such a recipe only the conflict inside a single string is
reported, which is dead whatever the shape turns out to be. A spread further in changes
nothing for what stands beside it.

**An `ss` map in the wrong place.** Composition runs one way — a helper nests *inside*
an `ss` bucket, never the reverse. To every other helper an object is a `clsx` dictionary
(`until("md", { hidden: !open })` is the documented shape), and in a list it is one to `ss`
as well. So an `ss` map handed over there is read as a dictionary, and its **keys** become the
classes: `on("hover", { base: "underline", md: "font-bold" })` builds
`"hover:base hover:md"`, and the runtime is completely silent.

```ts
ss({ md: on("hover", "underline") })            // ✅ this way round — "md:hover:underline"
on("hover", { base: "underline" })              // ❌ "hover:base", and a compile error
responsive("p-2", { md: { hover: "p-4" } })     // ❌ "md:hover", and a compile error
match(size, { sm: { md: "p-4" }, lg: "p-8" })   // ❌ "md", and a compile error
on("hover", ["flex", { md: "p-4" }])            // ❌ "hover:md"
ss({ lg: ["flex", { hover: "p-4" }] })          // ❌ "lg:hover"
cn("flex", { md: "p-4" })                       // ❌ "md"
```

The types refuse a map where they can tell it from a dictionary, with the error on its key.
In a list and in `cn` they cannot, and JavaScript has no types to ask, so the build reports
each of these.

Where nothing goes in front of the classes, a key can also be a class of your own:
`{ active: isActive }` for a `.active` your CSS defines, `{ dark: true }` for the class that
dark mode's class strategy looks for. That is in `cn`, in an option and the fallback of
`match`, in the first argument of `responsive` and in a list with no bucket around it. What
the key holds tells the two apart there: a condition makes it a class, while a class list or
another map, as in `{ hover: "underline" }`, was meant for a bucket. Behind a variant such a
class has a rule only if an `@utility` declares it. Write that one as a string:
`on("hover", isActive && "active")`.

**A Tailwind `prefix(…)` nothing configures** is the one failure that is total rather
than local. `@import "tailwindcss" prefix(tw)` gives a rule only to a class that starts
with the prefix, so `ss({ md: "tw:p-4" })` has to build `tw:md:p-4`. Without
[`configure({ prefix: "tw" })`](#configure--what-depends-on-your-project)
it builds `md:tw:p-4`, and so does every other call — nothing tailess builds has styles.
The check compares the prefix your CSS imports Tailwind with against the ones the
source passes to `configure()`, written as a string, so you find that out from your
build rather than from a blank screen.

The theme check is another that reads your **CSS** rather than your source, and one of
the two in the list with cases that are *informational* rather than broken. The breakpoint keys are
compiled into the package, so `--breakpoint-sm: initial` leaves `ss({ sm: … })` compiling
and emitting a class nothing generates a rule for, `--breakpoint-md: 50rem` leaves
`screens.md` returning the old width to your JS, and the resets `--breakpoint-*: initial`
and `--*: initial` do the first of those to every breakpoint at once. Adding one is
reported too — that CSS works, so this is the exception to the rule above, and it is
there because the compile error you get from `ss({ "3xl": … })` says nothing about
`withPrefix("3xl", …)`, which does — or [declare the key](#keys-your-own-css-adds) and
use it like any other.

`@custom-variant` is read the same way. Defining one gives you a variant that works —
`midnight:bg-black` — but no key, so `ss({ midnight: … })` will not compile; the warning
names `withPrefix("midnight", …)`, which does — [declaring it](#keys-your-own-css-adds)
is the other answer. Redefining a name that *is* a key is not
reported: Tailwind just replaces the variant and the key still resolves.

Once a key is declared — in a `CustomKeys` augmentation or in `configure({ keys })`,
either is enough — the note about it stops. A project that has done what the note says
does not hear it on every build.

**A class the default merge misreads** is the other one that is only ever a note. The
build reads the tokens your `@theme` declares and the static `@utility` rules your CSS
defines, and asks `tailwind-merge` as it ships where it files each one: `--text-hero`
becomes `text-hero`, filed as a text color though it sets a font size, and
`@utility bg-grid { background-image: … }` is filed as a background color. The note names
every class like that and prints the `configure({ merge: extendTailwindMerge(…) })` line
that files each where it belongs — the font sizes with `font-size`, a `@utility` by what
it sets (a typography preset with the font sizes, a pattern with the background images)
or by what it `@apply`s. A `@utility` that sets nothing a group of Tailwind's own covers
gets a group of its own, which
TypeScript needs named in `extendTailwindMerge<"font-tabular">(…)`; leave the `<…>` out
in plain JavaScript. It is a note because the class works on its own, and in every call
that never pairs it with a color — the same pair in one string is a class that cannot
arrive, and is reported as one. A token Tailwind and the merge read alike says nothing:
`--text-2xs`, `--color-brand`, `--font-display`. Neither does a `@utility` that sets the
group's own property too — a gradient text's `color: transparent` — nor any of it once
the project hands `configure()` a merge of its own.

A `@config` pointing at a v3-style JS config can set `theme.screens` and add variants of
its own. That is a JavaScript file this never opens, so one anywhere in your stylesheet
chain silences these checks entirely — no answer rather than a wrong one.

The runtime warns about most of these too, but only once the line renders, in a browser,
with the console open. A branch that did not run during development ships either way —
these run on every build, for every call site, and show up in CI. They warn and let the
build go on. To fail on them, give the plugin
[`diagnostics: "error"`](#plugin-options), or run
[`tailess check --strict`](#checking-your-build) in CI.

## Checking your build

The plugin guarantees the *bridge*: it enumerates the classes tailess builds at runtime
and hands them to Tailwind. It cannot guarantee the far end — that Tailwind generated a
rule for each one. A `@theme` that dropped a breakpoint, a `@config` this deliberately
stays quiet about, or an arbitrary value Tailwind rejects all leave the bridge intact and
the element unstyled.

`tailess check` compiles your project for real and looks:

```bash
npx tailess check
```

```
[tailess] src/app.css: your theme removes the "md" breakpoint, but tailess still offers it as a key — ss({ "md": … }) compiles, emits "md:", and no rule is generated for it.
[tailess] 1 of 3 runtime-built classes reach the element with no rule behind them:

  md:p-4
    src/Card.tsx
    "p-4" resolves on its own, so the variant is what fails.

Usually a @theme that moved a breakpoint, a variant your CSS redefines, or an arbitrary value Tailwind rejects.
```

It exits `1` when something is wrong, so it can gate a build. In CI, run it after the
build, and point `--dist` at what the build wrote:

```yaml
- run: npm run build
- run: npx tailess check --strict --dist dist
```

On its own the check is a model of your build. It compiles your stylesheet with the
candidates the plugin *would* inject, so it proves the far end, not that the plugin ran:
with `tailess()` deleted from the config it prints a "no build config here calls the
plugin" warning and still exits `0`.

`--dist` closes that gap. It reads the CSS your build wrote — `dist`, `build`, `.next`,
or one stylesheet — and fails on every class that compiles in the check and has no rule
there. A plugin that never ran, one that ran after Tailwind had compiled, and a bundler
plugin that compiles Tailwind before PostCSS all look the same from there, so it needs
no guess about your config. It reads `.css` files and the `<style>` blocks of `.html`
pages, so build first: with no CSS there it exits `2` rather than pass.

Point it at the folder your framework builds into: `dist` for Vite and Astro, `.next` for
Next.js, `build` for React Router, `.output` for Nuxt, and `.svelte-kit/output` for
SvelteKit, whichever adapter it uses. In `.next` it leaves out `.next/dev`, which is what
`next dev` wrote and not the build.

`--strict` turns the wiring warning — and the [build-time checks](#build-time-checks) —
into exit `1`, which is what fails a project when there is no build to read. The warning
goes by the configs `doctor` reads, so a `webpack.config` or `rspack.config` that hands
postcss-loader `@tailwindcss/postcss` without `tailess/postcss` ahead of it fails as well,
and one that lists it where [your build never reads it](#setup) counts for nothing.
`--strict` also fails on a config that calls Rsbuild's `pluginTailwindcss()`, or has another
loader compile Tailwind before PostCSS ([why](#other-postcss-setups)).

A build that runs no plugin has only [the list on disk](#tailess-emit--the-stylesheet-as-a-file)
to go by, and the check reads that too. It names every class your build would have no rule
for, because the file was written before the class was, or is empty, or because the entry a
script compiles with Tailwind's CLI imports no list at all. `--strict` exits `1` on those.
It says nothing where the class may get its rule after all:

- A script, a workflow or another build file runs `tailess emit`, which writes the list
  again before the build. One with `--watch` doesn't count: it writes beside a dev server.
- A config wires the plugin in, or imports a module that may. Beside an entry that Tailwind's
  CLI alone compiles it doesn't count, since the CLI reads none.
- Tailwind finds the class written in full in one of your files.

With `--dist`, what the build wrote answers all of this instead. This repository's CI runs
both flags on a production build of every framework in
[`examples/`](https://github.com/user01101111000/tailess/tree/main/examples) and of Next.js. On
[`examples/vite-react`](https://github.com/user01101111000/tailess/tree/main/examples/vite-react) it also asserts that the gate goes red with
the plugin removed, both with a build to read and without one.

| | |
| --- | --- |
| `--content <dir>` | where your source lives. Repeatable, or comma-separated. Defaults to the working directory. |
| `--css <file>` | your Tailwind entry stylesheet. Found automatically when it sits inside a `--content` root. |
| `--dist <path>` | what your build wrote: a folder such as `dist`, `build` or `.next`, or one stylesheet. Every class that compiles must have a rule there too. Build first. |
| `--extensions <list>` | file extensions to scan, **replacing** the default list. |
| `--ignore <list>` | extra directory names to skip. |
| `--strict` | also fail on what is otherwise printed without affecting the exit code: the [build-time checks](#build-time-checks), a config that doesn't run the plugin, and a list on disk that lacks a class. |
| `--max <n>` | how many broken classes to name before summarising. Default `20`; `0` lists them all. |
| `--json` | print one JSON object instead of prose. |
| `--version` | |

> [!IMPORTANT]
> Give `--content`, `--extensions` and `--ignore` the same values as the
> [plugin](#plugin-options), or the gate reads a different set of files than your build
> does — a project scanning `["tsx", "vue"]` has a build enumerating two extensions and a
> gate reading fourteen, and a plugin narrowed to `content: ["src/pages"]` builds nothing
> for `src/components` while a gate reading all of `src` passes it. Wrong in both
> directions, and silently.

A class passes when **any** Tailwind entry stylesheet the check finds has a rule for it,
since a component is styled by whichever one its page loads. Where [no page loads
two](#several-stylesheets), it has to be one that the class is for, and the finding names it:
in the text, and as `stylesheet` in the JSON. A stale or unrelated entry
under `--content` — a storybook, an email template, `legacy/` — can therefore vouch for a
class the app's own stylesheet cannot build: leave it out with `--ignore`, or name the
app's entry with `--css`.

The check runs no bundler and reads no alias from its config. It takes
`@import "@/styles/theme.css"` for `styles/theme.css` in the folder of your package or in one
right in it, such as `src`, and else for the one file in the project whose path ends that
way. A `@plugin` or a `@config` by an alias goes the same way. Where no file fits, or several
do, it names each such import and exits `2`. Write those as relative paths, which your bundler
follows too.

Every finding names the file it came from, and `--json` gives a CI job something to read:

```json
{
  "tailess": 1, "command": "check", "ok": false, "code": 1,
  "checked": 312, "files": 84, "stylesheets": ["src/app.css"],
  "broken": [{ "class": "md:p-4", "utility": "p-4", "files": ["src/Card.tsx"] }],
  "diagnostics": [{ "kind": "dead-class", "file": "src/Row.tsx", "message": "…" }]
}
```

With `--dist` it adds `dist`, `built` (the files it read) and `missing`, each class with
no rule there and the files it came from, in the shape of `broken`. Classes that a list on
disk lacks are in `missing` as well, beside the `stylesheet` and the `list` it imports. The
finding is `"list-out-of-date"`, or `"no-list"` where it imports none: the `error` under
`--strict`, a `warning` without. An import that leads nowhere is in `unresolved`, under
`"error": "unresolved-import"`: the `import`, the `stylesheet` it is in, and in `fits` the
files it may mean.

The other commands answer `--json` as well, with the same first four fields. `doctor` adds the
`host`, the `file` it read and `wired`: `true`, `false`, or `null` where it cannot tell. `via`
is the file or the package it found the plugin in, where that is not the `file` itself, and
`unread` is what it could not follow.
`init` adds `written` and the `diff`, and `emit` the `classes`, each with its files, or their
number once `--out` has put the list in a file.

`"tailess": 1` is the version of all this. It goes up when a field goes or holds something
else, and that [takes a major](#versioning). A minor can add a field, or a value to `error`,
`warning` and `kind`, so have your script pass over what it does not know.

| Exit | Meaning |
| ---: | --- |
| `0` | every runtime-built class has a rule — or the scan ran and found no tailess calls |
| `1` | a class reaches the element with no rule behind it — every one of them, when the CSS imports Tailwind with a `prefix()` that no `configure({ prefix })` names, or, with `--dist`, the ones your build wrote no rule for, or, with `--strict` alone, the ones missing from the list it reads |
| `2` | nothing could be checked: no entry stylesheet (or none that generates utilities), an `@import` that leads nowhere, no files scanned, no CSS under `--dist`, or a bad option |

`2` is the one worth wiring an alert to. It means the gate did not run, which in CI looks
nothing like a failure but proves exactly as much: a `--content` typo, a task runner in
the wrong directory, or a glob where a directory was expected all land here rather than
passing quietly. When the scan does find files but no tailess calls, the exit is `0` and
the line says how many files it read, so the two are distinguishable in a log.

It also prints the build-time checks it computes on the way past. Those are the failures
compiling *cannot* find — a class carrying an unusable value never reaches Tailwind to be
found missing — so `--strict` is what makes one gate cover both.

The scanner over-approximates on purpose, so most of what it produces is not a class at
all. Rather than demand a rule for every candidate — which would report all of that — the
check asks whether the *utility inside* each class resolves on its own first. `p-4` works
and `md:p-4` does not, so something between the two is broken; `md:state` has no working
half, so it was never a class and is not reported.

"On its own" means Tailwind generates it. A rule your stylesheet writes by hand doesn't
count, such as shadcn/ui's `.dark { … }`. Neither does a class that only appears inside
another rule's selector, as `.open` does in `group-[.open]:`. Tailwind never puts a
variant on a hand-written class, so `md:dark` having no rule tells you nothing.

It also asks whose class it is. The scanner goes by a call's name, and other libraries
have a `variants`, a `group` and an `on` as well. It reads
`client.variants({ visibility: "visible" })` as the class `visibility:visible`, which has
no rule because nobody meant one. So a class with no rule fails the check in two cases:

- A call of tailess's builds it: the file takes the helper from `"tailess"`, from one of
  your [barrels](#build-time-checks) or from a package that depends on tailess, or uses it
  with no import at all, which is how auto-import leaves it.
- Its variant can only be a variant: a breakpoint, a container size, a key you declared, a
  state like `group-hover`. A `md:p-4` with no rule fails whoever built it, unless it was
  an `on` handed more than classes, which may be waiting for an event:
  `breakpoints.on("md", debounce(() => nav.show("flex")))`.

Either way the call has to be one that runs. The scanner also reads
`// was: ss({ md: "p-4" })`, the `@example` in a doc comment and the code blocks of a
README, since a rule too many costs little. No element is waiting for those, so a class
that stands nowhere else never fails the check, with `--dist` or without. What counts as a
comment is a matter of the file's own language: in the text of a page, `//` is part of a
URL and `src/*` is a glob, and the call after them is checked.

That leaves one gap. Through a wrapper of your own, `ui.ss({ mdd: "p-4" })` looks like
someone else's `ss`, and the misspelled `mdd` passes. TypeScript refuses it if the wrapper
keeps tailess's types, and in development the console names it when it renders.

It uses your Tailwind, resolved from your tree, and loads your `@plugin`s and `@config`
the way Tailwind itself does — so a variant or utility that only exists because of a
plugin counts as generated rather than missing.

## `tailess/build` — the scanner, as a library

The two plugins and the `tailess` command rest on one question: *which classes can this
source build at runtime?* This entry answers it for what they do not cover: a webpack or
Rspack loader, an esbuild plugin, an editor extension, a lint rule, your own CI script.

Say Tailwind runs as a webpack loader, with no PostCSS that `tailess/postcss` could join.
A loader of your own hands it the classes. Loaders run from the last one in `use` to the
first, so this one goes after Tailwind's:

```js
// tailess-loader.mjs
import { buildPrelude, collect, diagnoseStylesheet, isTailwindEntry } from "tailess/build";

export default async function tailess(css) {
  const file = this.resourcePath;
  if (!(await isTailwindEntry(css, file))) return css;

  const scan = await collect({ roots: [this.rootContext] });
  for (const path of scan.files) this.addDependency(path);
  for (const path of scan.folders) this.addContextDependency(path);
  for (const found of await diagnoseStylesheet(css, file, scan)) {
    this.emitWarning(new Error(`${found.file}: ${found.message}`));
  }
  return `${css}\n${buildPrelude(scan.classes, scan)}`;
}
```

All of it runs in Node.js, and none of it belongs in the browser:

| | |
| --- | --- |
| `collect({ roots })` | Reads a project. Returns its `classes`, its `diagnostics`, and what a dev server should watch: `files`, the ones it read, and `folders`, where new ones can appear. |
| `isTailwindEntry(css, file)` | Whether Tailwind puts its utilities in this stylesheet. In any other, the classes can stay behind as text. |
| `buildPrelude(classes, scan)` | The CSS that hands them to Tailwind. It goes at the end of the stylesheet: there is a rule in it, and CSS ignores an `@import` that follows one. |
| `diagnoseStylesheet(css, file, scan)` | All that the plugins report: what the scan found, and what takes the stylesheet to know. |
| `reportDiagnostics(found, root, mode)` | Prints findings the way the plugins do, each once. With `"error"` it throws after the last. |
| `extractClasses(code, file)` | The classes of one file, such as the one open in an editor. |
| `diagnose(code, file)` | The findings in one file. |
| `hasRule(css, cls)` | Whether the CSS that a build wrote has a rule for a class, minified or not. |
| `defaultExtensions` | The `extensions` that `collect` reads when you give it none. |
| `clearCache()` | Forgets the files `collect` has read. It reads one again by itself when the file changes, so this only gives the memory back. |

- **An `@import` through an alias** is one only your bundler can follow. Give
  `isTailwindEntry` its resolver as `{ resolve }`, a function that takes what the `@import`
  names and the file it stands in, and returns the path of a file.
- **A class you add while a dev server runs** gets its CSS with Tailwind 4.3.4 or later.
  Tailwind's own loaders before it look at the date of the stylesheet and not at its text,
  so they read the list again when you save the stylesheet. The two plugins hand the list
  over in a file, which every version reads again.
- **`folders` leaves out the project's own folder** once `node_modules` or a build's output
  is in it, since many bundlers watch everything below a folder they are given. An output
  folder that is not called `dist`, `build` or `out` is taken for source. Name it in
  `ignore`, or [each build starts the next](#troubleshooting).
- **`extractClasses` and `diagnose` see one file** and nothing around it. A
  [map imported from another one](#a-map-in-a-variable) takes `collect`, which reads the two
  together.
- **Leave room for more.** What these return can gain a field, and a finding's `kind` a value
  that you do not know yet.

## `tailess emit` — the stylesheet, as a file

The plugins hand Tailwind the class list in memory. `tailess emit` writes exactly the
same thing to a file you `@import` yourself:

```bash
npx tailess emit --content src --out src/tailess.css
```

```css
/* src/app.css */
@import "tailwindcss";
@import "./tailess.css";     /* the classes tailess builds at runtime */
```

It takes the same `--content`, `--extensions` and `--ignore` as the check, and writes to
stdout when given no `--out`. Two things need it.

**A host with no PostCSS chain.** The plugins cover Vite and anything with a
`postcss.config`. Tailwind's own CLI, Rspack's native CSS pipeline, Bun's bundler and the
standalone binary compile Tailwind without ever running one, whatever a `postcss.config`
beside them says — so run `emit` in the same script that builds your CSS. With the `@import`
in your entry, `doctor` and `check --strict` pass the project without a plugin. A list that no
script writes again goes out of date with the next class you add, and `check --strict` then
[fails on that class](#checking-your-build):

```json
{
  "scripts": {
    "css": "tailess emit --content src --out src/tailess.css && tailwindcss -i src/app.css -o dist/app.css"
  }
}
```

In development, `--watch` keeps the file up to date until you stop it. It rewrites the file
whenever a save changes what tailess builds, and only then, so the CSS watcher next to it
rebuilds once per real change. Emit once first, so the `@import` resolves before that
watcher starts, then run both side by side:

```bash
npx tailess emit --content src --out src/tailess.css
npx tailess emit --content src --out src/tailess.css --watch
npx tailwindcss -i src/app.css -o dist/app.css --watch=always
```

Give Tailwind's CLI `--watch=always` and not `--watch`. With plain `--watch` it stops
watching once its stdin closes, and under a process runner that runs both commands together,
stdin is closed from the start.
[`examples/tailwind-cli`](https://github.com/user01101111000/tailess/tree/main/examples/tailwind-cli)
is this setup, and CI edits it under a running pair until the stylesheet follows.

If the system will not let `emit --watch` watch a folder, it says so once and watches the
rest. On Linux that usually means `fs.inotify.max_user_watches` is used up. When it cannot
watch a single one, it exits `2`.

**Publishing a component library.** A consumer's scan skips `node_modules`, and even
pointed at your package it would be reading a bundled `dist` where the helper names are
gone. So enumerate the classes at *your* build time and ship the result — together with
a line that points the consumer's Tailwind at your bundle, because `emit` writes only the
classes tailess *builds*. Your `base` classes, flat variant options, `match` values and
plain `className` strings are literals, which in an app Tailwind finds by scanning; in a
consumer nothing scans your package unless your stylesheet says so.

```json
{
  "scripts": { "build": "tsup && tailess emit --content src --out dist/tailess.css" },
  "files": ["dist", "styles.css"],
  "exports": { ".": "./dist/index.js", "./styles.css": "./styles.css" }
}
```

```css
/* styles.css, at your package root, committed */
@import "./dist/tailess.css"; /* the classes tailess builds at runtime */
@source "./dist";             /* your bundle: every literal class in it */
```

The `@import` comes first. CSS ignores an `@import` that follows any other statement, and
Vite applies that rule when it inlines `@import`s, before a `postcss.config` runs. With the
`@source` above it, a consumer that builds with Vite and `@tailwindcss/postcss` gets no
rule for any class tailess builds, and its build passes. Tailwind's own `@import` reads it
anyway, so under `@tailwindcss/vite` the wrong order looks fine. `tailess emit` says so
when a stylesheet your package exports imports its file from there.

`@source` resolves relative to the file it is in, so your consumer still adds one line,
and needs neither the plugin nor a scan of your source:

```css
@import "tailwindcss";
@import "@acme/ui/styles.css";
```

Ship only the emitted file and the prefixed classes arrive while every literal one is
unstyled in the consumer — nothing in either build says so. `test/integration/library.test.ts`
builds this recipe end to end, through Tailwind's own `@import` and through Vite's.

Your package calls no `configure()`. The settings are process-global, so its call would
replace the app's for every class on the page, its own included. If your classes use a
key or a theme token of your own, say so in your README: the app declares the key, and
extends its merge with the token, in its own call.

The file is deterministic — same source, same bytes — so it diffs cleanly and caches.

## Plugin options

Both plugins take the same four options:

```ts
tailess({
  content: ["src", "../ui/src"],  // files or dirs to scan
  ignore: ["fixtures"],           // extra dir names to skip
  extensions: ["tsx", "vue"],     // replaces the default list
  diagnostics: "error",           // "warn" (default) | "error" | "off"
});
```

`content` is where tailess looks for the classes it builds — it does not tell Tailwind
where to look. A folder outside your project's root, like `../ui/src` above or a
monorepo's `packages/ui`, needs Tailwind's own `@source` as well. Without it every literal
class there — a recipe's `base`, a plain `className` — gets no CSS, and the gate still
passes, because it checks the classes tailess builds:

```css
@import "tailwindcss";
@source "../ui/src";
```

[`examples/monorepo`](https://github.com/user01101111000/tailess/tree/main/examples/monorepo)
does both, and also uses the same design system from its build, the way npm would serve it.

`diagnostics` is what the build does about the [checks](#build-time-checks) the scanner
can prove from your source. `"warn"` prints and keeps going, which is right in dev — a
dead class should not stop you seeing the rest of the page. `"error"` prints the whole
list and then fails, which is right in CI, where a warning about an unstyled element is
an unstyled element that ships:

```ts
tailess({ diagnostics: process.env.CI ? "error" : "warn" })
```

The notes about CSS that *works* — a breakpoint or `@custom-variant` your CSS adds, a
width it moves, a class the default merge misreads — are printed under `"warn"` and
`"error"` alike and fail nothing, so a project that
[declared its own keys](#keys-your-own-css-adds) builds under `"error"` too; the note
for a key it declared is not printed at all. A removed breakpoint still fails it: that
one leaves classes with no rule.

The PostCSS plugin takes one more, `cacheDir`, since it has no host to borrow one
from — on Vite it is not an option at all, and Vite's own `cacheDir` is used. Two apps
never share a list file under it, even when they share the directory. Vite gives every
root under one `package.json` the same `node_modules/.vite`, and a monorepo can point
every app at one `cacheDir`. So each app writes to a folder of its own there, keyed on
what it scans (`content`, `extensions`, `ignore`), and builds run in parallel cannot
swap lists. So does each stylesheet that [names its files](#several-stylesheets). An app that
scans its own directory with the defaults, in its own cache, writes to the plain
`tailess/tailess.css`.

The folder can be on another drive. One that cannot be written, as in a container whose
`node_modules` another user installed, costs a build nothing: the list goes into the
stylesheet itself. Only Vite, in dev or with `--watch`, misses something then, and
[says so](#troubleshooting).

```js
// postcss.config.mjs
export default {
  plugins: { "tailess/postcss": { cacheDir: "node_modules/.cache" }, "@tailwindcss/postcss": {} },
};
```

On Vite, a relative `content` path resolves against Vite's `root` — not the directory you
happened to run the command from — so `vite build apps/web` and monorepo task runners
behave the same as a plain `vite build`. On PostCSS there is no root, so paths resolve
against the working directory.

Note which way round those two go. `ignore` **adds** to the built-in list and matches a
bare directory *name* wherever it appears in the tree, so it cannot un-ignore
`node_modules` and cannot be scoped to one path. `extensions` **replaces** the default
list, so "the defaults plus one" means writing the whole list out — it is in the table
above, and `tailess check --extensions` takes the same one:

```ts
tailess({
  extensions: "tsx ts mts cts jsx js mjs cjs mdx md html vue svelte astro erb".split(" "),
})
```

`content` takes directories and files — **not globs**. `"src"` scans everything under
it, linked folders included (symlinks and junctions, which Tailwind's own scanner follows
too), so `"src/**/*.tsx"` is both unnecessary and inert. A `content` or `extensions` that
matches no files warns rather than quietly producing a stylesheet with nothing in it —
extensions are names (`"tsx"`), not globs (`"*.tsx"`).

| Option | Default |
| ------ | ------- |
| `content` | Vite's `root` / `process.cwd()` |
| `ignore` | **added to** the built-in list — a directory name, matched anywhere in the tree |
| `extensions` | **replaces** `tsx ts mts cts jsx js mjs cjs mdx md html vue svelte astro` |
| `diagnostics` | `"warn"` |
| `cacheDir` | `node_modules/.cache` (Vite uses its own `cacheDir`) — PostCSS only |

By default the whole project is scanned, skipping dependencies, build output (`dist`,
`build`, `.next`, `.output`, …) and caches. Dot-directories are *not* skipped wholesale,
so `.storybook/preview.tsx` is still found. `dist`, `build`, `out` and `coverage` are
skipped only where a build writes them — at the top of a scanned directory or beside a
`package.json` — so a route at `app/build/page.tsx` is read like any other source. Name
one in `ignore` to skip it everywhere. The folder Next.js builds into is known by what is in
it, so it is skipped whatever your `distDir` calls it. Output under any other name belongs in
`ignore`, or a dev server can [rebuild the CSS without end](#troubleshooting).

### Several stylesheets

A project can have a stylesheet for its site and one for its admin area, each naming the
files its Tailwind reads:

```css
/* src/admin/admin.css */
@import "tailwindcss" source(none);
@source "./";
@source "../shared";
```

tailess goes by those lines too, as long as no page loads both stylesheets. A class built only
in files that the admin's reads then stays out of the site's, unless a page of the site
imports such a file. It can tell that no page loads both when each is loaded, directly or
through imports, by documents of its own:

- HTML files, as in a Vite app with several pages
- root layouts in Next.js, each with its own `<html>`
- layouts in Astro, each with its own `<html>`

Anywhere else every stylesheet has every class. Two on one page need the same ones:
`hidden md:flex` in the first loses to the `hidden` of the second, unless that one has
`md:flex` too. So nothing is left out in an app with one HTML file, for layouts inside each
other, in SvelteKit, Nuxt or React Router's framework mode, with Hotwire's Turbo, under
Vite's `cssCodeSplit: false`, or when Storybook or a config loads one of the stylesheets.

A component that gets onto a page without an import, as an auto-imported one does, cannot be
seen there. Name its folder in that page's stylesheet: Tailwind needs the line for the classes
that are written out in it anyway. `tailess emit` writes one list of all it scans, so give it
the `--content` of one area for a list of that area's.

---

## Performance

Reproduce these yourself — they come from a script in the repository, not from memory:

```bash
npm run build && npm run bench
```

| | |
| --- | --- |
| `cn("px-2 py-1", …, "px-4")` | ~67 ns |
| `ss()` with 3 groups | ~330 ns |
| `ss()` with 8 groups | ~720 ns |
| Cold scan, 2,000-file project | ~220 ms |
| Warm rescan, same project | ~19 ms |

Measured on the **built** package — `src/` through a transform is a different program —
with `NODE_ENV=production`, on Node 26, Windows, one middling laptop. The absolute numbers
will differ on yours; the two worth reading are the shapes. Runtime cost is per call and
warm, because `tailwind-merge` keeps its own cache and a rendering app never pays the cold
price twice. In development `ss()` takes about twice as long, for its warnings. The
scanner's warm rescan is what a dev server does on every save, and it is about ten times
faster than the cold one because the per-file cache is keyed on mtime and size.

## Troubleshooting

<details>
<summary><strong>My prefixed classes have no styles</strong></summary>

The plugin isn't running. In dev you'll see a console message naming the exact fix.
Check that `tailess/vite` is in `vite.config.ts`, or that `tailess/postcss` is listed
**before** `@tailwindcss/postcss` in `postcss.config.*` — listing it after means Tailwind
has already compiled, and the plugin says so in the build output.

On Vite with `@tailwindcss/vite`, `tailess/postcss` cannot work — use `tailess/vite`.

If the build says "Tailwind compiled this stylesheet before PostCSS ran", your
`postcss.config` is right and something compiles Tailwind ahead of it: Rsbuild's
`pluginTailwindcss()`, a `@tailwindcss/webpack` loader, or `@tailwindcss/vite`. See
[Other PostCSS setups](#other-postcss-setups).

</details>

<details>
<summary><strong>One specific class has no styles</strong></summary>

It's almost certainly not a literal the build can read — see
[what the scanner can and cannot see](#what-the-scanner-can-and-cannot-see). In
development the browser console names it: `[tailess] No CSS rule for "md:p-6"`.

With a stylesheet for each area of the project, the class can be in another one's list alone.
Name the folder of the component in the `@source` of the one that lacks it — see
[Several stylesheets](#several-stylesheets).

With a Tailwind prefix, a class like `md:tw:p-6` has a variant in front of the prefix. It
was built before `configure({ prefix })` ran, and the console says that instead — see
[before the first style is built](#before-the-first-style-is-built).

</details>

<details>
<summary><strong>I get the warning but my styles work</strong></summary>

Something else supplies the CSS (your own safelist, say). Declare the marker to silence it:

```css
:root { --tailess: 1; }
```

</details>

<details>
<summary><strong>My classes live outside the scanned root</strong></summary>

A monorepo package or shared UI folder — point `content` at it, **and** add an `@source`
for it to your CSS. `content` finds the classes tailess builds; the literal ones are
Tailwind's to find, and its scan stops at your project's root. With `content` alone the
gate passes while every `base` class in that folder is unstyled — see
[Plugin options](#plugin-options).

</details>

<details>
<summary><strong>A library's built classes have no styles in my Vite app</strong></summary>

If the build warned that an `@import` must precede all other statements, at your `@import`
of the library's stylesheet, that stylesheet imports its list after another statement — an
`@source`, as this README's [library recipe](#tailess-emit--the-stylesheet-as-a-file) once
had it. Vite drops that `@import` before your `postcss.config` runs, so no class the
library builds has a rule, while its literal classes do. Your line is right: the library's
`@import` has to come first, and `tailess emit` tells its author so. Until it does,
`@tailwindcss/vite` reads the stylesheet anyway.

</details>

<details>
<summary><strong>Nothing is scanned, and <code>content</code> looks right</strong></summary>

`content` takes directories and files, not globs. `content: ["src/**/*.tsx"]` matches
nothing; `content: ["src"]` scans the whole tree, which is what the glob was reaching
for. The plugin warns when `content` or `extensions` matches no files, and names the
wildcard case.

</details>

<details>
<summary><strong>New classes only appear after I restart the dev server</strong></summary>

On Vite, check which plugin runs. With `tailess/postcss` — Tailwind through a
`postcss.config` — a class in a file created while the dev server runs waits for another
save, because Vite rebuilds a stylesheet only for files it already depends on. The plugin
says so once in the terminal. Add `tailess/vite`: see [Tailwind through PostCSS](#vite).

A plain class, written out with no tailess call, in a new file nothing imports yet waits
the same way under `@tailwindcss/vite` alone. Tailwind reads that file only when the
stylesheet is rebuilt. `tailess/vite` rebuilds it for every new file its scan reads, so
with the plugin in the Vite config that class arrives too.

If the terminal says that Vite's cache folder cannot hold the class list, the server most
likely runs as a user who may not write there. The list is in the stylesheet then, where
`@tailwindcss/vite` reads it once, so a variant class you add waits until you save the
stylesheet or restart. Make the folder writable, or point `cacheDir` in the Vite config at
one that is. Vite needs it as well: the packages it prepares for the browser go there.

In Next.js, webpack, Rspack and Parcel, a new file is read once it is saved, whether its
folder was there before or an import already names the file. One in a new folder at the top
of the project, which nothing imports yet, waits for the next save of another file. So does
a plain class there under Tailwind alone.

</details>

<details>
<summary><strong>The dev server keeps rebuilding the CSS</strong></summary>

Your build writes to a folder that is scanned, so each build is a change that starts the
next. Name that folder in `ignore`, or give `content` only the folders your source is in:

```js
// postcss.config.mjs
export default {
  plugins: { "tailess/postcss": { ignore: ["www"] }, "@tailwindcss/postcss": {} },
};
```

It has to be in `.gitignore` as well, which is what Tailwind's own scan goes by. What
tailess skips without being told is under [Plugin options](#plugin-options).

</details>

<details>
<summary><strong>How do I check for myself?</strong></summary>

Build, then search the output CSS with a fixed-string match, because Tailwind escapes `:`
in selectors — `md:text-2xl` is written `.md\:text-2xl`:

```bash
grep -rF 'md\:text-2xl' dist
```

A class starting with a digit is escaped further: `2xl:flex` becomes `.\32 xl\:flex`
(note the space).

`npx tailess check --dist dist` does this for every class the runtime builds, and reads a
minifier's spelling (`.md\3a text-2xl`) as the same class.

</details>

## FAQ

**Does this replace `clsx` / `tailwind-merge`?** `cn` behaves exactly like the
`twMerge(clsx(...))` helper nearly every Tailwind codebase already has, so tailess drops
straight into one. `tailwind-merge` is a real dependency and does the merging;
the `clsx` half is tailess' own forty-line equivalent, so it is not one.

**`ss` or `cn`?** `ss` does everything `cn` does, so either works. The habit worth having
is `cn` while a `className` is only plain strings, and `ss` the moment a breakpoint or a
state shows up — at which point everything, conditions included, moves inside the one
call.

**Do I have to migrate to nested groups?** No. `md: "p-6"` and `md: { base: "p-6" }` are
the same thing. Nesting is there for compound variants like `dark:hover:` and for
grouping a breakpoint's own states; a flat object stays perfectly idiomatic.

**Does it work without the plugin?** The unprefixed `base` classes and `match()` do,
because those are literals Tailwind finds by itself. Anything with a variant prefix
needs the plugin.

**Is there a runtime cost in production?** Only the string building above. Every
warning and the integration check sit behind `process.env.NODE_ENV !== "production"`,
so none of them runs. The message *text* still ships: the guard is written to survive
a bundler that leaves `process` undefined, and that is what keeps a minifier from
folding it away.

**Is `ss()` memoized?** No, and it would not help. `tailwind-merge` keeps its own LRU
cache, so the expensive half is already cached across calls. What is left is the object
walk — and in React the object is built fresh on every render, so nothing an identity or
string key could match survives to the next one. A cache there would cost a key and never
hit.

**Can it export my theme's colours and spacing the way it exports `screens`?** No.
`screens` is compiled in because the breakpoint *keys* are a closed union the compiler
checks and `matchMedia` needs the widths — nothing else has that justification, and a
second copy of your theme in JS is a copy that drifts from your CSS. Read a theme value
the way CSS does: `var(--color-brand)`, with [`vars`](#vars--values-a-class-cannot-carry)
when the value comes from data. Tailwind's own defaults are in
`tailwindcss/defaultTheme` if you want them.

**Could the plugin fold a static call into a literal at build time?** In principle yes —
for a call site with no conditions the answer is already known while the project builds,
and a large list would stop re-running `ss` per row. It is not built: it means rewriting
your JavaScript rather than only adding CSS, which is a much larger promise than the one
this package makes today.

**Tailwind v3?** No. v4's `@source inline(...)` is what makes the bridge possible.

**Does it work with a custom `@theme`?** Yes. Candidates go through Tailwind's own
pipeline, so your theme values resolve exactly as they do for classes written by hand.

## Upgrading from 0.8

0.9 changed two things, and **TypeScript catches both** — neither can turn into a style that
quietly stops appearing. It left the rest alone: every existing `ss({ … })` call, `cn`, and
all eight other helpers. What later versions changed is in the
[changelog](https://github.com/user01101111000/tailess/blob/main/CHANGELOG.md),
and the oldest Tailwind and Node they take are under [Requirements](#requirements).

**1. A `clsx` dictionary as a bucket value now goes in an array,** because a bare object
is a nested map:

```ts
ss({ md: { "text-lg": cond } })      // 0.8
ss({ md: [{ "text-lg": cond }] })    // 0.9
```

**2. `tailess/vite` is exported only as a default,** matching `tailess/postcss`:

```js
import tailess from "tailess/vite";      // ✅ unchanged — the only documented form
const tailess = require("tailess/vite"); // ✅ now the plugin itself, so a .cjs config works

import { tailess } from "tailess/vite";  // ✗ removed
require("tailess/vite").default;         // ✗ removed
```

Both plugin entries now have one shape: `require()` hands you the plugin creator. Before
this, a `vite.config.cjs` got a namespace object that Vite rejects.

---

## Versioning

tailess follows [semantic versioning](https://semver.org). For your project that means:

- **A patch** fixes something. What built, type-checked and passed `tailess check` still does.
- **A minor** adds something, and can find mistakes that went unseen before. `tailess check`,
  `tailess doctor`, a build with `diagnostics: "error"` or TypeScript may then fail on code
  that never worked, such as a class that had no CSS all along. If they fail on code that
  works, that is a bug: please [open an issue](https://github.com/user01101111000/tailess/issues).
- **A major** can ask you to change code that works. Nothing else can.

To take a minor only when you choose to, put a `~` in front of the version in your
`package.json`: `~1.2.0` installs no 1.3.

Until 1.0.0, what takes a major comes in a minor, called out at the top of its changelog entry
with the line to change. npm does not bring you one by itself: `^0.34.0` installs no 0.35.

Each of these takes a major:

| | |
| --- | --- |
| **`tailess`** | a name goes, or a call that works gives other classes |
| **Keys** | one goes, and only after Tailwind has dropped the variant |
| **Types** | one goes, or refuses code that works |
| **Plugins** | an option goes, or does something else |
| **Commands** | a command or a flag goes, or an [exit code](#checking-your-build) means something else |
| **`--json`** | a field goes, or holds something else |
| **`tailess/build`** | a name goes, or code that calls it has to change |
| **[Requirements](#requirements)** | support ends for a version of Tailwind CSS, Vite, Node.js, TypeScript or a browser |

All of them can grow in a minor. A helper, an option or a flag that is to go is deprecated in
one first: it works until the major, and says what to use instead.

The words of a message are no part of this, and neither are the order of the classes in a
string, the bytes of the CSS, what is in `dist/` beside the four entries, or a release under
npm's `next` tag.

Every release, and the reason for each change in it, is in the
[changelog](https://github.com/user01101111000/tailess/blob/main/CHANGELOG.md).

## Contributing

Issues and PRs welcome — see [CONTRIBUTING.md](https://github.com/user01101111000/tailess/blob/main/CONTRIBUTING.md).

```bash
npm install
npm run build   # before the tests: the plugin-shape test reads dist/
npm test
```

## License

[MIT](./LICENSE) © [user01101111000](https://github.com/user01101111000)

<br>

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/user01101111000/tailess/main/assets/logo-dark.svg">
  <img src="https://raw.githubusercontent.com/user01101111000/tailess/main/assets/logo.svg" alt="tailess" width="190">
</picture>

<br>

[npm](https://www.npmjs.com/package/tailess) · [Issues](https://github.com/user01101111000/tailess/issues) · [Contributing](https://github.com/user01101111000/tailess/blob/main/CONTRIBUTING.md) · [Changelog](https://github.com/user01101111000/tailess/blob/main/CHANGELOG.md)

</div>
