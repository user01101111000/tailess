// Types for expected-css.mjs, so test/examples.test.ts can import it.

export interface Build {
  app?: string;
  css: string;
  built: string[];
  shared?: string[];
  literal?: string[];
}

export const builds: Record<string, Build>;
