# tailess with Vite, Tailwind through PostCSS

Tailwind is compiled by `@tailwindcss/postcss` from [`postcss.config.mjs`](./postcss.config.mjs)
rather than by `@tailwindcss/vite`, and tailess still comes from the Vite plugin, in
[`vite.config.js`](./vite.config.js), on its own.

Not `tailess/postcss`: Vite rebuilds a stylesheet only when a file it already depends on
changes, so the PostCSS plugin builds every class but misses a variant class in a file
created while the dev server runs, until another file is saved. The Vite plugin has the dev server's
watcher and follows it. A `postcss.config` shared with Next.js, as under Storybook's
`nextjs-vite`, can keep `tailess/postcss` as well: it steps aside wherever the Vite plugin
has run.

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
