/**
 * The dev-time check that every variant class on the page has a CSS rule.
 *
 * tailess builds `md:p-6` at runtime, and the build only hands Tailwind the classes it can
 * read in the source. One built from a variable, a computed key or a map that arrives as a
 * prop lands on the element with no rule behind it, and nothing says so — `tailess check`
 * reports a variable or a template, but a computed key and such a map enumerate nothing for
 * it to fail. The browser can tell, though: the class is on the page, and no stylesheet
 * names it.
 *
 * This module is loaded with `import()` by `verify.ts`, in the browser, in development,
 * once the page has loaded and the marker shows the integration is wired. Dev-only code a
 * bundle can reach ships to production — `env.ts` explains why it cannot be dropped — and
 * this is too much code to ship unused, so it is a chunk of its own that a production
 * bundle never requests. It imports nothing for the same reason: what it needs from the
 * rest of the runtime is handed to {@link watch}, so no shared chunk is split off to carry
 * it into every page.
 */

type Warn = (message: string) => void;
type FirstTime = (seen: Set<string>, key: string) => boolean;
type Flag = () => boolean;
/** What puts the prefix `configure()` set first in a class, when it set one. */
type Lead = () => ((cls: string) => string) | undefined;

/** Where each message points: written once, since a minifier keeps every copy of a string. */
const readme = "https://github.com/user01101111000/tailess#";

/**
 * How long a class has to be on the page without a rule before it is reported. A save
 * that adds one re-renders before the rebuilt stylesheet arrives — half a second under
 * Vite and Turbopack, up to two and a half under webpack, measured — and that class is
 * fine; it is only late.
 */
const settle = 5000;

/**
 * A class a selector names, spelled as the browser serializes it — which is how
 * `CSS.escape` spells one, so the two compare directly: `2xl:flex` is `\32 xl\:flex` on
 * both sides, and a rule for `md:p-60` is no rule for `md:p-6`.
 */
const className = /\.((?:\\[\da-f]{1,6} ?|\\[\s\S]|[\w-]|\P{ASCII})+)/giu;

interface Sheet {
  /** How many top-level rules it had when read — a sheet edited in place is read again. */
  length: number;
  classes: Set<string>;
  marker: boolean;
}

const read = new WeakMap<CSSStyleSheet, Sheet>();

function parse(sheet: CSSStyleSheet, marker: string): Sheet {
  const parsed: Sheet = { length: sheet.cssRules.length, classes: new Set(), marker: false };
  const walk = (list: ArrayLike<CSSRule>): void => {
    for (const rule of Array.from(list) as Array<CSSStyleRule & CSSGroupingRule & CSSImportRule>) {
      if (rule.selectorText) {
        for (const match of rule.selectorText.matchAll(className)) {
          parsed.classes.add(match[1] ?? "");
        }
        parsed.marker ||= rule.style.getPropertyValue(marker) !== "";
      }
      // Nested rules — `@media`, `@layer`, native nesting — and an `@import`'s sheet. A
      // web font's `@import url(https://…)` from another origin throws on read; caught
      // here, it does not take the stylesheet importing it, Tailwind's, down with it.
      try {
        walk(rule.cssRules ?? rule.styleSheet?.cssRules ?? []);
      } catch {}
    }
  };
  walk(sheet.cssRules);
  return parsed;
}

/**
 * Stylesheets from another origin, read by fetching them: `undefined` while the request is
 * out, `null` once it failed.
 *
 * The browser will not let a script read such a sheet's rules, but it will let one fetch the
 * file when the server allows the page's origin — and the case that matters most is one that
 * does. Laravel serves Tailwind's output from the Vite dev server, on another port, and the
 * check stayed silent there for want of a sheet it could read. The text is parsed into a
 * stylesheet nothing adopts, so it is read like any other.
 */
const fetched = new WeakMap<CSSStyleSheet, Sheet | null | undefined>();

function fetchSheet(sheet: CSSStyleSheet, marker: string, done: () => void): void {
  fetched.set(sheet, undefined);
  // Asked for as a `<link>` asks, or the Vite dev server answers with the module that
  // injects the stylesheet — the same path serves both, told apart by this header.
  fetch(sheet.href as string, { headers: { accept: "text/css" } })
    .then((response) => (response.ok ? response.text() : Promise.reject()))
    .then((text) => {
      const copy = new CSSStyleSheet();
      // A constructed sheet refuses `@import`, with a warning in the console for each; this
      // needs only the rules, and an imported sheet is one of its own.
      copy.replaceSync(text.replace(/@import[^;]*;/g, ""));
      fetched.set(sheet, parse(copy, marker));
    })
    .catch(() => fetched.set(sheet, null))
    .then(done);
}

/**
 * The classes named in each stylesheet this page can read — or nothing, when none of them
 * carries the marker, or one is still being fetched. Without the marker the integration is
 * missing, which `verify.ts` reports, or Tailwind's output is a sheet from another origin
 * that could not be fetched either. Either way nothing here could be proved.
 */
function readSheets(marker: string, fetchedOne: () => void): Set<string>[] | undefined {
  const sheets: Set<string>[] = [];
  let wired = false;
  let waiting = false;
  for (const sheet of Array.from(document.styleSheets)) {
    let parsed: Sheet | null | undefined;
    try {
      parsed = read.get(sheet);
      if (parsed?.length !== sheet.cssRules.length) {
        parsed = parse(sheet, marker);
        read.set(sheet, parsed);
      }
    } catch {
      // Another origin's stylesheet, which the browser will not let a script read.
      if (!sheet.href) continue;
      if (!fetched.has(sheet)) fetchSheet(sheet, marker, fetchedOne);
      parsed = fetched.get(sheet);
      waiting ||= parsed === undefined;
      if (!parsed) continue;
    }
    sheets.push(parsed.classes);
    wired ||= parsed.marker;
  }
  // A sheet still on its way may hold the rule for any class here.
  return wired && !waiting ? sheets : undefined;
}

/**
 * Check the page now and whenever it changes, and warn — once per class — about each
 * variant class that has been on it without a rule for {@link settle} milliseconds.
 *
 * And once, first: whether the `configure()` the build saw ran here too. The build marks
 * an app that calls it with a merge, keys or a prefix beside the marker (`marker.ts`);
 * this runs after the page has loaded and rendered, so a call that has not run by now did
 * not run before the render it was for. Called only on the server — a root layout alone
 * — it leaves this side merging with the defaults, blind to the keys and putting variants
 * in front of the Tailwind prefix, and React's hydration error is all anyone saw of that.
 * It is asked only once `built` says this browser built a class, and again at every check
 * until it has: a page whose every class came from the server has nothing here to get
 * wrong.
 *
 * A class with a variant in front of the prefix `configure()` set is told apart: the build
 * did read it — tailess builds it with the prefix first, which is the class the build
 * enumerated — so blaming a variable would send someone looking in the wrong place. It
 * was built before that call ran, here or on the server, or written so by hand.
 */
export function watch(
  marker: string,
  warn: Warn,
  firstTime: FirstTime,
  configured: Flag,
  built: Flag,
  lead: Lead,
): void {
  let wanted =
    getComputedStyle(document.documentElement).getPropertyValue(`${marker}-configure`).trim() !==
    "";
  const askConfigure = (): void => {
    if (!wanted || !built() || configured()) return;
    wanted = false;
    warn(
      "[tailess] This project calls configure() with a merge, keys or a prefix, but it has " +
        "not run in this browser, so ss() and cn() here run on the defaults. Where a " +
        "server rendered the page with your settings, the two differ, and " +
        "React reports a hydration mismatch. Import the module that calls configure() in the " +
        "browser too, before anything renders — on Next.js, from instrumentation-client.ts. " +
        `${readme}on-nextjs-and-anywhere-else-that-renders-on-the-server`,
    );
  };
  askConfigure();

  const reported = new Set<string>();
  const suspects = new Map<string, number>();
  // At most one check a second, however often the page changes.
  let scheduled = false;
  const schedule = (): void => {
    if (scheduled) return;
    scheduled = true;
    setTimeout(check, 1000);
  };

  function check(): void {
    scheduled = false;
    askConfigure();
    const sheets = readSheets(marker, schedule);
    if (!sheets) return;

    // Every class with a colon in it: each variant, which is what tailess builds, and an
    // arbitrary property. A class with no colon is plain Tailwind's business, and one
    // Tailwind does not generate is as likely to be a hook for a script as a mistake.
    const onPage = new Set<string>();
    for (const element of Array.from(document.querySelectorAll('[class*=":"]'))) {
      for (const cls of Array.from(element.classList)) if (cls.includes(":")) onPage.add(cls);
    }
    for (const cls of suspects.keys()) if (!onPage.has(cls)) suspects.delete(cls);

    const now = Date.now();
    const missing: string[] = [];
    const behind: string[] = [];
    const moved = lead();
    for (const cls of onPage) {
      if (reported.has(cls)) continue;
      const escaped = CSS.escape(cls);
      if (sheets.some((classes) => classes.has(escaped))) {
        suspects.delete(cls);
        continue;
      }
      const since = suspects.get(cls) ?? now;
      suspects.set(cls, since);
      if (now - since < settle) continue;
      suspects.delete(cls);
      if (firstTime(reported, cls)) {
        if (moved && moved(cls) !== cls) behind.push(cls);
        else missing.push(`"${cls}"`);
      }
    }

    if (moved && behind.length > 0) {
      const fixed = moved(behind[0] as string);
      const prefix = fixed.slice(0, fixed.indexOf(":"));
      warn(
        `[tailess] No CSS rule for "${behind.join('", "')}", which the page uses: a variant ` +
          `comes before the prefix "${prefix}", and Tailwind has rules only for classes that ` +
          `start with it, such as "${fixed}". tailess builds a class that way once ` +
          `configure({ prefix: "${prefix}" }) has run, so one spelled like this was built ` +
          "before that call — in this browser or on the server — or written by hand. " +
          `${readme}before-the-first-style-is-built`,
      );
    }
    if (missing.length > 0) {
      warn(
        `[tailess] No CSS rule for ${missing.join(", ")}, which the page uses. Either ` +
          "Tailwind does not know the class, or the build never read it: it reads only " +
          "classes written as literals, not ones from a variable, a template or a computed " +
          "key, or in a map from a prop, a function or a package. Where a project has " +
          "several stylesheets, the rule may be in one this page does not load. " +
          `${readme}what-the-scanner-can-and-cannot-see`,
      );
    }
    if (suspects.size > 0) schedule();
  }

  // A class changing, an element arriving, a stylesheet replaced by a hot update. Text
  // changing inside an element is none of those, and a ticking clock would otherwise
  // re-read every stylesheet once a second for as long as the page is open.
  new MutationObserver((records) => {
    if (records.some((record) => record.type === "attributes" || record.addedNodes.length)) {
      schedule();
    }
  }).observe(document, { subtree: true, childList: true, attributeFilter: ["class"] });
  schedule();
}
