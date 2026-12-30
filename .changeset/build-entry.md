---
"tailess": minor
---

`tailess/build` is settled for 1.0: ten names, down from 29. They are the ones a bundler loader, an editor extension or a CI script needs, and the README has a webpack loader made of them.

The others were tailess's own parts. If you import one, this does its work now:

| Gone | In its place |
| --- | --- |
| `collectTheme`, `themeDiagnostics`, `misreadClasses`, `mergeDiagnostics`, `explainMisreads`, `collectBreakpoints`, `breakpointsIn`, `customVariantsIn`, `hasJsConfig` | `diagnoseStylesheet(css, file, scan)`, which is new. It returns all that the plugins report. |
| `isTailwindSpecifier`, `hasUtilitiesAtRule`, `importSpecifiers`, `tailwindPrefixIn` | `isTailwindEntry(css, file)` |
| `markerRule`, `markerProperty` | `buildPrelude`, which writes the marker. `buildPrelude([])` writes nothing else. |
| `isScannable`, `normalizeExtensions`, `defaultIgnore` | `files`, `folders` and `extensions` of what `collect` returns |
| `selectorFor` | `hasRule(css, cls)` |
| `clearReported` | `reportDiagnostics` prints a finding once. To have it again, print it yourself. |

The types `Misread`, `BreakpointDecl`, `CollectedTheme`, `ThemeDecl` and `UtilityDecl` are gone too, and `PreludeOptions` and `EntryOptions` are new. A scan's `linked` and a finding's `classes`, which only tailess reads, are out of the types.

What stays does more by itself:

- `isTailwindEntry` follows an `@import` into a package. For an alias, hand it your bundler's resolver as `isTailwindEntry(css, file, { resolve })`. That was the fifth argument.
- `hasRule` finds a class in CSS that esbuild has minified. It missed `2xl:flex` and others there.
- `collect` takes any iterable of names, and a single name as a string. With `extensions: "tsx"` it read no file, and said nothing.
- `extractClasses` takes the file's path after the code, as `diagnose` does. Without it, it has to tell the language from the code. `diagnose` no longer has a third argument, which only a scan could fill.
