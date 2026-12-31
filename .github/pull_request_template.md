<!--
Thanks for contributing. The checklist is short because most of it is automated — the
command in its first box runs the same steps CI does.
-->

## What this changes

<!-- One or two sentences. What was wrong or missing, and what it does now. -->

## Checklist

- [ ] `npm run lint && npm run typecheck && npm run build && npm test` all pass
- [ ] Tests cover the change, and fail without it
- [ ] `npm run changeset` if this changes published behaviour ([why](../CONTRIBUTING.md#-versioning--releases), and [which bump](../CONTRIBUTING.md#-what-counts-as-stable))

<!--
Adding a helper? It touches seven places, and missing the second one leaves everything
green while every class it builds is unstyled. The checklist is in CONTRIBUTING.md
under "Adding a helper".
-->
