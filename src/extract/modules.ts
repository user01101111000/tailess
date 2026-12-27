import { runningCode } from "./diagnose.js";
import { argumentText, extractStrings, skipTrivia, skipTypes } from "./scan.js";

/** What a file says of the page it is part of. */
export interface Named {
  /**
   * The modules and stylesheets it names, as written there. Where any file of a folder may be
   * meant, as in `import.meta.glob` or with a name made on the spot, it is `./pages/*`.
   */
  modules: string[];
  /** Whether a page starts with it: an HTML file, or a root layout of Next.js or Astro. */
  document: boolean;
  /** Whether it has a page keep the stylesheets of another: see {@link keepsStylesheets}. */
  mixes: boolean;
}

/**
 * A name in quotes, up to a `${…}` in it. What stands before it can make it a module's, as in
 * `from "@/ui/Table"`, `import("./Chart")` and `new URL("./theme.css", import.meta.url)`.
 */
const quotedName =
  /(\bfrom\s*|\b(?:import|URL|require)\s*(?:\(\s*)?)?(["'`])(.*?)(\$\{|\2(?:\s*\+)?)/g;
/** A name without quotes, which HTML allows: `<script type=module src=/src/main.tsx>`. */
const bareName = /\s(?:src|href)\s*=\s*([^\s"'`<>][^\s<>]*)/gi;
/** What takes the files of a folder: `import.meta.glob`, and in webpack `require.context`. */
const folderCall = /\b(?:glob|require\.context|webpackContext)\b/g;
/** A name that is a module's wherever it stands: `"./Chart"`, `<script src="/src/main.tsx">`. */
const moduleName = /^(?:\.\.?\/[^*{]+|[^*{]+\.(?:[cm]?[jt]sx?|vue|svelte|astro|css)(?:\?.*)?)$/;
/** How a name starts, and not the code between two strings: `e("import"), x = "a"`. */
const nameStart = /^[\p{L}\d_.@~#$/]/u;
/** An import that is gone once the types are. `import type from "./type"` is not one. */
const typeImport =
  /\b(?:import|export)\s+type(?:\s+[\w$]+\s+|\s*\{[^{}]*\}\s*|\s*\*\s*(?:as\s+[\w$]+\s+)?)from\s*(?:"[^"]*"|'[^']*')/g;
/** `layout: ../layouts/Post.astro` in the front matter of a Markdown page. */
const layoutName = /^---\r?\n(?:(?!---|layout:).*\r?\n)*layout:[ \t]*([^\s"'#]+)/;
/**
 * What only the first file of a page has. The tag may be left out, and then this one is there.
 * `<Html>` is a component: Nuxt has one that any part of a page can use.
 */
const pageStart = /<html[\s>]|<!(?:doctype|DOCTYPE)\s+html/;
/**
 * Turbo puts the next page in the place of this one, and leaves this one's stylesheets there.
 * So does swup when told to. With `cssCodeSplit: false` Vite writes one file for every page.
 */
const keepsStylesheets =
  /@hotwired\/turbo\b|\bturbolinks\b|\bpersistAssets\s*:\s*true\b|\bcssCodeSplit\s*:\s*false\b/;

/**
 * A module named where code asks for one: `from "./Hero"`, `require("./Hero")`, or
 * `import("./Hero")` with comments for webpack before the name.
 */
const asked =
  /(?:\bfrom|\b(?:import|require)(?:\s*\()?)\s*(?:\/\*[^*]*\*\/\s*)*(["'`])([^"'`\r\n]+)\1/g;
/** The names among those of what holds no classes that tailess could build. */
const noSource =
  /\.(?:css|s[ac]ss|less|styl|json|svg|png|jpe?g|gif|webp|avif|ico|woff2?|txt|wasm)(?:\?.*)?$/i;
/** And what is no path: `https://…`, `node:fs/promises`, `raw-loader!./Hero`. */
const noPath = /^(?:\/\/|[^?]*[:*"<>|!{}])/;

/**
 * The modules `code` asks for by a path, as written there: not `from "react"`, which is none.
 * For the scan to note of every file it reads: a comment is not told from code, which
 * {@link namedIn} does, and takes thirty times as long for it.
 */
export function pathsAsked(code: string): string[] {
  const names = new Set(Array.from(code.matchAll(asked), ([, , name = ""]) => name));
  return [...names].filter(
    (name) => name.includes("/") && !noSource.test(name) && !noPath.test(name),
  );
}

/** `path` up to the folder in which it first has one of `wildcards`. */
export function fixedPart(path: string, wildcards: RegExp): string {
  const at = path.search(wildcards);
  return at === -1 ? path : path.slice(0, path.lastIndexOf("/", at) + 1);
}

/** The folders that a {@link folderCall} in `code` names, each as `./pages/*`. */
function foldersIn(code: string): string[] {
  return [...code.matchAll(folderCall)].flatMap(({ 0: call, index }) => {
    const open = skipTrivia(code, skipTypes(code, index + call.length));
    if (code[open] !== "(") return [];
    return extractStrings(argumentText(code, call, open)).flatMap((path) => {
      // `**/*.tsx` is all there is, wherever the file is.
      if (path.startsWith("*")) return "/*";
      // The `base` of a glob is a folder too, and has no wildcard.
      const folder = fixedPart(path, /[*?{([]/);
      return /^\.|^[^!]*\//.test(folder) ? `${folder.replace(/\/$/, "")}/*` : [];
    });
  });
}

/**
 * What the code of `file` names. A string that only looks like a module's name counts for one,
 * which costs a stylesheet a few classes at most: see `shareOf`. A link to a page,
 * `href="/admin/users"`, does not look like one.
 */
export function namedIn(code: string, file: string): Named {
  const running = runningCode(code, file).replace(typeImport, "");
  const modules = new Set(foldersIn(running));
  quotedName.lastIndex = 0;
  for (let found = quotedName.exec(running); found; found = quotedName.exec(running)) {
    const [, importing, , name = "", end = ""] = found;
    // The quote may open nothing, as in `don't` and `/"/`. So the next one is tried as well.
    quotedName.lastIndex = found.index + (importing?.length ?? 0) + 1;
    if (importing === undefined) {
      if (end !== "${" && moduleName.test(name)) modules.add(name);
    } else if (nameStart.test(name)) {
      // `import("./pages/" + name)`, or the same with a `${name}`.
      if (end.length === 1) modules.add(name);
      else if (name.includes("/")) modules.add(`${name.slice(0, name.lastIndexOf("/"))}/*`);
    }
  }
  for (const [, name = ""] of [...running.matchAll(bareName), layoutName.exec(running) ?? []]) {
    if (moduleName.test(name)) modules.add(name);
  }
  return {
    modules: [...modules],
    document: pageStart.test(running),
    mixes: keepsStylesheets.test(running),
  };
}
