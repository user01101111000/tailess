# tailess with Vite, Tailwind through PostCSS

Tailwind is compiled by `@tailwindcss/postcss` from [`postcss.config.mjs`](./postcss.config.mjs)
rather than by `@tailwindcss/vite`, and tailess still comes from the Vite plugin, in
[`vite.config.js`](./vite.config.js), on its own.

Not `tailess/postcss`: Vite rebuilds a stylesheet only when a file it already depends on
changes, so the PostCSS plugin builds every class but misses a variant class in a file
created while the dev server runs, until another file is saved. The Vite plugin has the dev server's
watcher and follows it. A `postcss.config` shared with Next.js, as under Storybook's
`nextjs-vite`, can keep `tailess/postcss` as well: it still adds its own list, and stops
warning about what the Vite plugin covers.

[`src/app.css`](./src/app.css) has a statement after its import, as shadcn/ui's stylesheet
does, and limits Tailwind's own scan to `src/`. A class named in a script or in this README
then cannot stand in for one tailess failed to hand over, so the build check below fails
when tailess does.

The example installs tailess from the repository, and `dist/` is not committed, so build the
package at the repository root first:

```bash
npm ci && npm run build      # at the repository root
cd examples/vite-postcss
npm install
npm run verify               # builds, checks the built stylesheet, then runs the gate
npm run smoke                # npm run dev, edited until the stylesheet follows
```

`npm run smoke` writes a file nothing imports while the dev server runs, and waits for its
class to be served: the step `tailess/postcss` fails here.
