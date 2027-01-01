---
"tailess": minor
---

**Breaking: the build plugins and the `tailess` command ask for Node 22.12 or later.** They asked for 20.19, and Node's own project ended support for 20 on 30 April 2026.

If an older one builds your project, change that. In a CI workflow it is a line like this:

```yaml
node-version: 24
```

22 is supported until April 2027, 24 until April 2028 and 26 until April 2029. Or stay on the release before this one, which takes 20.19: `npm install tailess@0.35`.

On an older Node npm says `EBADENGINE` and installs tailess all the same, while Yarn 1 stops the install. tailess may go on working there, but CI no longer tries it, and a later release may use what only 22 has. The helpers that your components import have no Node in them, and run as before in a browser and on a server.
