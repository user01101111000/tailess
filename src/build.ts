/// <reference types="node" />

/**
 * The scanner, as a library.
 *
 * Everything in this package that is not the runtime rests on one question — *which
 * classes can this source build at runtime?* The two plugins and the binary ask it for the
 * builds they know. A webpack or rspack loader, an esbuild plugin, an editor extension, a lint
 * rule, a company's own CI script needs the same answer, and gets it here.
 *
 * What is exported here is a promise, and the modules it comes from are not: a name leaves this
 * file only with a new major version, while the functions behind it change whenever the scanner
 * does. So it holds what such a caller needs and no more. Adding a name later costs nothing.
 *
 * It is Node-only — it walks the file system — which is why it is a subpath rather than part of
 * `tailess` itself: the runtime pulls in no Node types at all, and that has to stay true.
 *
 * @example
 * import { buildPrelude, collect, isTailwindEntry } from "tailess/build";
 *
 * if (await isTailwindEntry(css, file)) {
 *   const scan = await collect({ roots: ["src"] });
 *   css += `\n${buildPrelude(scan.classes, scan)}`; // the @source inline(…) Tailwind needs
 * }
 */

export type { CollectOptions, CollectResult, FileDiagnostic } from "./extract/collect.js";
export { clearCache, collect, defaultExtensions } from "./extract/collect.js";
export type { Diagnostic } from "./extract/diagnose.js";
export { diagnose } from "./extract/diagnose.js";
export { extractClasses } from "./extract/extract.js";
export type { EntryOptions } from "./integration/entry.js";
export { isTailwindEntry } from "./integration/entry.js";
export type { PreludeOptions } from "./integration/inject.js";
export { buildPrelude } from "./integration/inject.js";
export { diagnoseStylesheet } from "./integration/notes.js";
export type { DiagnosticMode } from "./integration/report.js";
export { reportDiagnostics } from "./integration/report.js";
export { hasRule } from "./internal/selector.js";
