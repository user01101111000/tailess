---
"tailess": patch
---

`on()` with a key of your own gets its CSS through a barrel imported whole and through an object. With `export * from "tailess"` in `lib/ui.ts`, `import * as u from "./lib/ui"; u.on("sidebar-open", "p-1")` put `sidebar-open:p-1` on the element with no rule behind it. So did `ui.on("sidebar-open", "p-2")` through a wrapper like `export const ui = { on }`. The scanner took `on` for an event emitter's unless the file bound the package itself to the name, and passed over every state that is not one of Tailwind's own. `tailess check` never heard of the class and said that every one has CSS.

Both are on the list now. So is an emitter's `stream.on("end", "animate-spin")`, which costs the stylesheet nothing, because Tailwind knows no `end:`.

A function handed to `on()` is no longer read for its strings, because the runtime drops one:

- `socket.on("open", () => show("hidden"))` no longer leaves an unused rule for `open:hidden` in the stylesheet.
- Behind `@import "tailwindcss" prefix(tw)`, `sensor.on("in-range", () => light.show("block"))` no longer fails `tailess check`.

Nor does `sensor.on("in-range", throttle(() => light.show("block")))`. An `on` handed what another call returns may be waiting for an event, so `check` leaves out a class of its that has no rule, unless the call is known to be tailess's.
