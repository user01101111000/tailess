/// <reference types="node" />
import { dirname, join } from "node:path";
import { folderAlias, withoutAlias } from "../extract/packages.js";
import { readFolder } from "../extract/read.js";
import { type Export, endOfValue, keysAround, type Reached } from "./modules.js";
import { resolveLocal } from "./read.js";

/** A Nuxt config: the project's, or that of a layer. */
export const nuxtConfig = /^nuxt\.config\.[cm]?[jt]s$/;

/** A module that Nuxt loads by its name. */
export interface Named extends Export {
  /**
   * What the name can stand for, and the file each is looked for from. None for a layer that
   * Nuxt downloads: `github:acme/base`.
   */
  places: Array<readonly [specifier: string, from: string]>;
}

/**
 * What Nuxt loads for `file`, a `nuxt.config`, that nothing in it imports: the layers it
 * `extends`, the `modules` it names, and what is in the folders called that. The apps of a
 * company share their plugins through one of them, where a Vite project imports a preset.
 *
 * `host` is the config of the project. A layer's modules are looked for from there too, and
 * only the project has a folder of `layers`.
 */
export async function loadedByNuxt(
  file: string,
  host: string,
  { code, blank }: Reached,
): Promise<Named[]> {
  const found: Named[] = [];
  const add = (specifier: string, places: Named["places"]) => {
    found.push({ specifier, name: "default", places });
  };

  const layer = async (name: string): Promise<Named["places"]> => {
    if (/^[a-z]{2,}:/i.test(name)) return [];
    if (folderAlias.test(name)) return [[`./${withoutAlias(name)}/nuxt.config`, host]];
    const folder = `./${name}/nuxt.config`;
    if (name.startsWith(".")) return [[folder, file]];
    // The `main` of a package names its config, and a folder can go without its `./`.
    return [[name, file], ...((await resolveLocal(file, folder)) ? [[folder, file] as const] : [])];
  };
  /**
   * One can be the `nuxt` of a package, beside its components. Nuxt looks for it from the
   * project, whichever layer names it, and a layer that means its own folder spells that out:
   * `resolve("./tailwind")`.
   */
  const module = (name: string): Named["places"] => {
    const path = withoutAlias(name);
    const bases: Named["places"] = folderAlias.test(name)
      ? [
          [`./app/${path}`, host],
          [`./${path}`, host],
        ]
      : [
          [name, host],
          [name, file],
        ];
    return bases.flatMap(([base, from]) =>
      ["/nuxt", "/module", ""].map((suffix) => [base + suffix, from] as const),
    );
  };

  for (const { 0: key, 1: option, index } of blank.matchAll(
    /(?<![\w$.])(extends|modules)\s*:\s*/g,
  )) {
    const around = [...keysAround(blank, index)];
    if (around.some((outer) => outer !== undefined)) continue;
    const from = index + key.length;
    const value = blank.slice(from, endOfValue(blank, from));
    for (const { 0: text, index: at } of value.matchAll(/(["'`])\s*\1/g)) {
      // A module can have its options beside it: `["@acme/nuxt", { fonts: ["Inter"] }]`.
      if ([...keysAround(blank, from + at)].length > around.length) continue;
      const name = code.slice(from + at + 1, from + at + text.length - 1);
      add(name, option === "extends" ? await layer(name) : module(name));
    }
  }

  // Nuxt passes over what has no such file in it.
  const scan = async (folder: string, inside: string) => {
    for (const { name } of (await readFolder(join(dirname(file), folder))) ?? []) {
      const path = `./${folder}/${name}`;
      if (await resolveLocal(file, path + inside)) add(path, [[path + inside, file]]);
    }
  };
  if (file === host) await scan("layers", "/nuxt.config");
  await scan("modules", "");
  return found;
}
