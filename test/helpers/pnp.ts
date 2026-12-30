import module from "node:module";
import { join, sep } from "node:path";
import { onTestFinished } from "vitest";

/**
 * Has the project at `root` run with Yarn's Plug'n'Play until the test ends.
 *
 * Yarn's own takes over Node's `fs` and its resolver for as long as the process lives. This one
 * only answers what tailess asks, the way that of Yarn 4.19 was seen to. `answers` has for a
 * package's name the path from `root` that it gives: a folder, with a slash at the end. A
 * package with peer dependencies is in `.yarn/__virtual__/<any name>/1/` and not where it is on
 * the disk. A test that has a file read there has to put it there as well.
 */
export function withPnp(root: string, answers: Record<string, string> = {}): void {
  const api = {
    resolveToUnqualified(name: string, _issuer: string, { considerBuiltins = true } = {}) {
      if (considerBuiltins && module.isBuiltin(name)) return null;
      const answer = name === "" ? "./" : answers[name];
      if (answer === undefined) {
        const codes = { code: "MODULE_NOT_FOUND", pnpCode: "UNDECLARED_DEPENDENCY" };
        throw Object.assign(new Error(`${name} isn't declared in your dependencies`), codes);
      }
      return join(root, answer);
    },
    resolveVirtual(path: string): string | null {
      const [, rest] = /[\\/]\.yarn[\\/]__virtual__[\\/][^\\/]+[\\/]1[\\/](.*)$/.exec(path) ?? [];
      return rest === undefined ? null : join(root, rest);
    },
  };
  const node = module as { findPnpApi?: (path: string) => typeof api | null };
  // A folder without a slash at the end is a file of the folder above, and not in the project.
  node.findPnpApi = (path) => (path.startsWith(root + sep) ? api : null);
  Object.defineProperty(process.versions, "pnp", { value: "3", configurable: true });
  onTestFinished(() => {
    delete node.findPnpApi;
    delete (process.versions as { pnp?: string }).pnp;
  });
}
