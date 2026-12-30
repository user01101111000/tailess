import { resolve } from "node:path";
import type { CollectResult, FileDiagnostic } from "../extract/collect.js";
import { explainMisreads, type Misread, mergeDiagnostics, misreadClasses } from "./merge.js";
import type { ImportResolver } from "./stylesheet.js";
import { type CollectedTheme, collectTheme, themeDiagnostics } from "./theme.js";

/** What a stylesheet says that the keys and the default merge were not made for. */
export interface SheetTheme extends CollectedTheme {
  /** The classes it adds that the default merge misreads. */
  misread: Misread[];
}

/** Read the theme of `css`, and of the project's stylesheets that `file` imports. */
export async function readTheme(
  css: string,
  file?: string,
  resolveImport?: ImportResolver,
): Promise<SheetTheme> {
  const theme = await collectTheme(css, file, resolveImport);
  return { ...theme, misread: misreadClasses(theme.tokens, theme.utilities) };
}

/** The notes about the stylesheet `file`, for the project that `scan` read. */
export function themeNotes(theme: SheetTheme, file: string, scan: CollectResult): FileDiagnostic[] {
  const { breakpoints, variants, prefix, misread } = theme;
  return [
    ...themeDiagnostics(breakpoints, variants, prefix, scan.keys, scan.prefixes),
    ...mergeDiagnostics(misread, scan.ownMerge),
  ].map((found) => ({ ...found, file }));
}

/**
 * Everything the build can prove wrong, for a project whose Tailwind starts from the
 * stylesheet `css` at `file`: the findings of `scan`, and the ones that take reading the CSS.
 *
 * Those are a `prefix(…)` that no `configure()` call names, a breakpoint that the theme
 * removes, moves or adds, a variant it adds, and a class of its own that the default merge
 * misreads. The findings of the scan come back with it because the CSS explains some of them.
 * One that says to drop an unused class is wrong about `text-hero`, a font size that
 * `tailwind-merge` took for a color, and here it says that instead.
 */
export async function diagnoseStylesheet(
  css: string,
  file: string,
  scan: CollectResult,
): Promise<FileDiagnostic[]> {
  const theme = await readTheme(css, file);
  return [
    ...explainMisreads(scan.diagnostics, theme.misread),
    ...themeNotes(theme, resolve(file), scan),
  ];
}
