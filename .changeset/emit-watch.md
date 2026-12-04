---
"tailess": minor
---

`tailess emit --watch` keeps the emitted stylesheet up to date until you stop it.

This is for hosts that compile Tailwind without a PostCSS chain and without a tailess plugin: Tailwind's own CLI, Bun's bundler, and Rspack's native CSS. Their watchers rebuild when a stylesheet the entry imports changes. Before this release, nothing changed the emitted one, so a class added after `emit` ran had no rule until `emit` was run again.

```bash
npx tailess emit --content src --out src/tailess.css
npx tailess emit --content src --out src/tailess.css --watch
npx tailwindcss -i src/app.css -o dist/app.css --watch=always
```

How it works:

- It rewrites the file only when what tailess builds has changed, so every write is one real rebuild.
- It renames the new file over the old one, so a watcher never reads half of it. A plain `emit --out` now writes the same way.
- It watches every folder the scan reads, one at a time, and skips `node_modules` and the other folders the scan skips. A folder made later is picked up too.

`--watch` needs `--out`. It does not combine with `--json`.
