import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Options } from "tsup";

/** What the app imports. Built on its own, so nothing the build half needs decides how it is cut. */
const runtime = { index: "src/index.ts" };

/** What runs in the user's build. */
const plugins = {
  build: "src/build.ts",
  "postcss/index": "src/postcss/index.ts",
  "vite/index": "src/vite/index.ts",
};

/**
 * Every module is in the package once per format, in a chunk that the entries share, and
 * `test/package.test.ts` keeps it so. The scanner is most of the code. With each
 * CommonJS entry and the CLI holding a copy of their own, it was in there five times.
 */
const shared: Options = {
  tsconfig: "tsconfig.build.json",
  treeshake: true,
  // Not minified, for whoever reads a stack trace: Node prints the line that threw, and in a
  // minified file that is the whole file.
  minify: false,
  // For the same reason nobody needs source maps here. They hold a copy of the source, its
  // comments too, and were a third of what npm installs.
  sourcemap: false,
  // Keep the `node:` prefix the source is written with. tsup strips it by default
  // for pre-Node-14 compatibility, turning `node:fs/promises` into bare
  // `fs/promises` — which Node still resolves, but which reads as an npm package to
  // bundlers and to non-Node runtimes.
  removeNodeProtocol: false,
  outExtension: ({ format }) => ({ js: format === "cjs" ? ".cjs" : ".js" }),
};

/**
 * Delete the last build. A chunk is named after what is in it, so an old one would stay behind.
 *
 * Not with tsup's `clean`: the builds below run side by side, and one would delete what another
 * has just written. The folders stay, since a dev server may be watching them, and Windows sends
 * it events without end for one that is gone.
 */
function empty(folder: string): void {
  if (!existsSync(folder)) return;
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) rmSync(join(entry.parentPath, entry.name));
  }
}

export default defineConfig(() => {
  empty("dist");

  return [
    {
      ...shared,
      entry: runtime,
      format: ["esm", "cjs"],
      // The declarations of every entry, in both formats, from one run of the compiler.
      dts: { entry: { ...runtime, ...plugins } },
    },
    // The CLI is an ES module only: `bin` names one file, and nothing imports it.
    { ...shared, entry: { ...plugins, cli: "src/cli.ts" }, format: ["esm"] },
    // tsup shares chunks between CommonJS entries only when it is asked to.
    { ...shared, entry: plugins, format: ["cjs"], splitting: true },
  ];
});
