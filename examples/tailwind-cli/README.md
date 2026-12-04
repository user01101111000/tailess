# tailess with Tailwind's own CLI

No bundler plugin and no PostCSS. Tailwind's CLI builds the stylesheet, and `tailess emit`
hands it the classes tailess builds at runtime, as a file that
[`src/app.css`](./src/app.css) imports. The same shape fits any host that compiles Tailwind
without a PostCSS chain, such as Bun's bundler or Rspack's native CSS.

- `npm run build` runs `tailess emit` once, then `tailwindcss`.
- `npm run dev` runs [`dev.mjs`](./dev.mjs): one emit, then `tailess emit --watch` and
  `tailwindcss --watch=always` side by side. A class you add under `src/` reaches
  `dist/app.css` when you save.

`--watch=always` rather than `--watch` matters: Tailwind's CLI stops watching once its stdin
closes, and under a process runner it is closed from the start.

The example installs tailess from the repository, and `dist/` is not committed, so build the
package at the repository root first:

```bash
npm ci && npm run build      # at the repository root
cd examples/tailwind-cli
npm install
npm run verify               # builds the stylesheet, then checks it for every class
npm run smoke                # npm run dev, edited until dist/app.css follows
```
