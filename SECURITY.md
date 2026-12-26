# Security

## Reporting a vulnerability

Report privately through GitHub's
[security advisories](https://github.com/user01101111000/tailess/security/advisories/new)
rather than in a public issue. You should hear back within a week.

Please include what an attacker gets and what they need to already have — that is the
part that decides how urgent it is.

## What is in scope

The **build side** is where the risk lives, because it runs on a developer's machine and
in CI, and it reads files:

- `tailess/vite`, `tailess/postcss` and the `tailess` binary read your source files and
  your stylesheets, and follow a stylesheet's `@import`s up to eight levels deep — into a
  package as well, where one is imported.
- `tailess check` **executes** two things from your project: your Tailwind installation,
  and any `@plugin` or `@config` your stylesheet names. That is what Tailwind's own build
  does, and it is the only way to compile your project honestly — but it means running
  `tailess check` in a repository you do not trust runs that repository's code.
- `tailess init`, with or without `--write`, executes your Vite installation, whose parser
  reads the edited config before the edit is shown. The same caution applies. `doctor` and
  `emit` read the project and execute none of it.
- `tailess init --write` edits a build config file. It shows the edit first, and without
  `--write` it changes nothing.

The **runtime** — `ss`, `cn` and the rest — builds strings. It touches no file system and
no `eval`, and in production no network. In development the browser check requests a
stylesheet the page already loads from another origin, to read the rules in it. It has one
dependency, `tailwind-merge`.

## What is not

- Class names built from unsanitised user input. `ss({ md: userInput })` puts that text
  into a `class` attribute; that is your framework's escaping to do, and the scanner
  [reports it](README.md#build-time-checks) as unreadable anyway.
- Anything Tailwind itself generates. Report that to
  [tailwindlabs/tailwindcss](https://github.com/tailwindlabs/tailwindcss).

## Supply chain

Releases are published from CI through npm's
[trusted publishing](https://docs.npmjs.com/trusted-publishers): the release job proves who
it is with a short-lived OIDC token, which only `release.yml` in this repository can trade
for the right to publish, and no workflow is given an npm token. Every version
carries [npm provenance](https://docs.npmjs.com/generating-provenance-statements), so it is
traceable to the commit and the workflow run that built it. The release job's actions are
pinned to a commit SHA rather than a moving tag, since that job can publish.

## Supported versions

The latest minor. This is a `0.x` package: fixes go into the next release rather than
being backported.
