---
"tailess": minor
---

A class map or a recipe's config held in a variable gets its CSS.

`const box = { base: "p-4", md: "p-8" }; ss(box)` put `md:p-8` on the page like the map written in the call, but the build read only the call. It had no rule for the class, and `tailess check --strict` passed with "nothing to check". The same went for `variants(config)`, `variants({ variants: sizes })`, `variants({ base: box })`, `variants({ slots })`, an option written `lg: large`, and a map imported from another file.

The build now follows the name to the map it holds: through `as const`, `satisfies` and a type, another name, a member, a lookup (`sizes[size]` is any of its maps), a destructuring, a spread, and what later lines put in it. It does so in the same file and in any scanned file the map is imported from, by a relative path or by an alias that exactly one file fits. A parameter of the same name is not taken for the map.

A few maps that did stand in the call were missed as well, and are read now: one spread or looked up on the spot, `ss({ ...(open && { md: "p-8" }) })` and `ss({ sm: { … }, lg: { … } }[size])`, and the second config of `variants(dense ? { … } : { … })`.

`check --strict` can fail where it passed, on classes that had no CSS all along:

- What such a map holds under a prefix: `const box = { md: size }; ss(box)`.
- A map, a spread or a computed key it cannot read under a prefix: `ss({ md: { ...props.box } })`, `ss({ md: { [key]: "grid" } })`, `on("hover", { ...flags })`.
- The branch beside a map: `ss({ md: open ? { hover: "p-2" } : size })`.

A map that arrives as a prop or a parameter, from a function or from a package still builds its classes with no CSS and no word from the build, and so does a computed key: `ss({ md: "p-4" }, className)` looks the same and works. The README lists these, and in development the browser names the class.
