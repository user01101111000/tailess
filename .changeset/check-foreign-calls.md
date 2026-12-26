---
"tailess": patch
---

`tailess check` no longer fails on another library's call that shares a helper's name. The scanner finds calls by name, so `client.variants({ visibility: "visible" })` read as the class `visibility:visible`, and `api.group("users", "list", "table")` as `group-list/users:table`. Neither has a rule, because neither is a class, and the check exited `1` on code that works.

A class with no rule now fails it in two cases:

- A call of tailess's builds it. The file takes the helper from `"tailess"` or from one of the project's barrels, or uses it with no import at all, which is how auto-import leaves it. An installed package that depends on tailess counts as a barrel, as a monorepo's own `@acme/ui` does. The report names only the files where such a call is.
- Its variant can only be a variant: a breakpoint, a container size, a key the project declares, a state like `group-hover`. A `md:p-4` with no rule still fails whoever built it.

A misspelled key is no longer caught in a call through a wrapper of your own, such as `ui.ss({ mdd: "p-4" })`, since that looks like anyone's `ss`. TypeScript refuses it if the wrapper keeps tailess's types, and in development the console names it when it renders.

The same cause was behind three more false alarms:

- A call in a comment or in a README's code fence could fail the check.
- In a file that imports tailess, `i18n.has("greeting", "{name}")` was reported as a class whose braces cannot be handed to Tailwind. That failed `check --strict`, and a build under `diagnostics: "error"`.
- In a project that takes only `cn` from tailess, one `socket.on("open", "hidden")` was enough for the check to ask for `configure({ prefix })`, or for the plugin under `--strict`.

None of this changes what the build hands to Tailwind.
