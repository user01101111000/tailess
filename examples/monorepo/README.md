# tailess — a design system in a monorepo

[`packages/ui`](./packages/ui) is a design system built with tailess: a `Button` and its
recipe in [`button.styles.ts`](./packages/ui/src/button.styles.ts). Two apps use it, the two
ways a design system gets used.

**[`apps/web`](./apps/web) compiles it from its source**, as most monorepos do. Two lines
make that work, and both are needed:

- `content` in [`vite.config.ts`](./apps/web/vite.config.ts) makes the plugin scan the
  package, so Tailwind gets the classes tailess builds there;
- `@source` in [`src/app.css`](./apps/web/src/app.css) makes Tailwind scan it for the
  literal ones.

Leave out the `@source` and `tailess check` still passes, while every `base` class of the
button is unstyled: the check answers for what tailess builds, and those are literals. So
`npm run verify` looks for a few of them in the built stylesheet as well.

**[`apps/consumer`](./apps/consumer) uses it from its build**, the way npm would serve it. It
has no tailess plugin and does not scan the package. One line in
[`src/app.css`](./apps/consumer/src/app.css) — `@import "@acme/ui/styles.css";` — and the
package's [`styles.css`](./packages/ui/styles.css) brings both halves: the file
`tailess emit` writes at the package's build, imported first, and its bundle as an
`@source`. The `@import` has to come first: Vite drops one that follows another
statement, so a consumer with a `postcss.config` would get none of the classes tailess
builds.

**The design system's own Storybook** is where it gets worked on. Storybook's Vite builder
loads a project's `vite.config` by itself, but `packages/ui` has none — it builds with
tsup — so [`.storybook/main.ts`](./packages/ui/.storybook/main.ts) adds the two plugins in
`viteFinal`. The stylesheet is [`.storybook/preview.css`](./packages/ui/.storybook/preview.css),
`@import "tailwindcss"` and nothing else: the package is Storybook's root, so both the
plugin and Tailwind scan it without being told where.

The example installs tailess from the repository, and `dist/` is not committed, so build
the package at the repository root first:

```bash
npm ci && npm run build      # at the repository root
cd examples/monorepo
npm install                  # every workspace
npm run verify               # builds ui, both apps and Storybook; checks all three stylesheets
npm run smoke                # web's dev server, then Storybook's, edited in packages/ui
npm run storybook -w @acme/ui
```
