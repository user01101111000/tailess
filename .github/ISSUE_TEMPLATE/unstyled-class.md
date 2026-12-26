---
name: A class has no styles
about: The class is on the element and nothing applies
labels: bug
---

<!--
This is the failure the package exists to prevent, so it is worth reporting. Two
commands answer most of it before you write anything:

    npx tailess doctor        # is the plugin actually wired up?
    npx tailess check         # which classes have no rule, and in which file?

If `check` names the class, paste its output and stop there — that is the whole report.
-->

**The class:**  <!-- e.g. md:p-6 -->

**The call that builds it:**

```tsx

```

**`npx tailess check --content src` says:**

```

```

**Setup:** <!-- Vite / Next.js / other; Tailwind version; tailess version -->

<!--
Known cases that are not bugs, all listed under "What the scanner can and cannot see":
a variable or an interpolated template that builds a class, in a bucket or in a helper's
argument, a computed key, a class map from a prop, a function or a package, and
`import { ss as tw }`. `tailess check` reports each of them by name, except the computed
key and that map. It also reports Tailwind imported with `prefix(...)` where nothing calls
`configure({ prefix })`, which is what makes that work.
-->
