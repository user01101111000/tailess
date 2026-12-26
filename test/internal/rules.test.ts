import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watch } from "../../src/internal/rules.js";
import { firstTime } from "../../src/internal/settings.js";
import { prefixFirst } from "../../src/internal/tailwind-prefix.js";

/**
 * The dev-time check that a variant class on the page has a CSS rule — the one silent
 * failure `tailess check` cannot see, because a computed key, or a map that arrives as a
 * prop, enumerates nothing for it to fail.
 *
 * The bar is the package's own: a warning that fires on working code is a bug. So most
 * of these are the quiet half — a rule wrapped in every shape Tailwind writes one, a
 * stylesheet still on its way after a save, one this page is not allowed to read.
 */

interface FakeRule {
  selectorText?: string;
  style?: { getPropertyValue(name: string): string };
  cssRules?: FakeRule[];
  styleSheet?: FakeSheet;
}

interface FakeSheet {
  cssRules: FakeRule[];
  href?: string | null;
}

function rule(selectorText: string, declarations: Record<string, string> = {}): FakeRule {
  return { selectorText, style: { getPropertyValue: (name) => declarations[name] ?? "" } };
}

const marker = rule(":root", { "--tailess": "1" });

/**
 * A stylesheet from another origin, which the browser will not let a script read. With an
 * `href` it came from a `<link>`, and can be fetched; without one it is an `@import`'s.
 */
function foreign(href: string | null = null): FakeSheet {
  return {
    href,
    get cssRules(): FakeRule[] {
      throw new Error("SecurityError: cannot access rules");
    },
  };
}

/** A constructed stylesheet that understands the flat CSS these tests fetch. */
class ConstructedSheet {
  cssRules: FakeRule[] = [];
  replaceSync(text: string): void {
    this.cssRules = [...text.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(([, selector, body]) => {
      const declarations: Record<string, string> = {};
      for (const pair of (body ?? "").split(";")) {
        const [name = "", ...value] = pair.split(":");
        if (name.trim() !== "") declarations[name.trim()] = value.join(":").trim();
      }
      return rule((selector ?? "").trim(), declarations);
    });
  }
}

/** `fetch`, answering with `css` — or with `answer`, to control when and how. */
function serve(css: string, answer?: () => Promise<unknown>) {
  const request = vi.fn(
    answer ?? (() => Promise.resolve({ ok: true, text: () => Promise.resolve(css) })),
  );
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("CSSStyleSheet", ConstructedSheet);
  return request;
}

/** Tailwind's output as the Vite dev server sends it: the marker and one variant rule. */
const remoteCss = ":root{--tailess:1}.md\\:p-4{padding:1rem}";

/** `CSS.escape` as the CSSOM spec defines it — which is how a browser serializes a class. */
function cssEscape(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    const digit = code >= 48 && code <= 57;
    if ((code >= 1 && code <= 31) || code === 127 || (i === 0 && digit)) {
      out += `\\${code.toString(16)} `;
    } else if (i === 1 && digit && value.charCodeAt(0) === 45) {
      out += `\\${code.toString(16)} `;
    } else if (
      code >= 128 ||
      code === 45 ||
      code === 95 ||
      digit ||
      (code >= 65 && code <= 90) ||
      (code >= 97 && code <= 122)
    ) {
      out += value[i];
    } else {
      out += `\\${value[i]}`;
    }
  }
  return out;
}

/**
 * A page: its stylesheets, the class list of each element on it, and the custom
 * properties its root element computes — where the build marks what it saw.
 */
function page(sheets: FakeSheet[], elements: string[][], root: Record<string, string> = {}) {
  let notify: ((records: Array<{ type: string; addedNodes: unknown[] }>) => void) | undefined;
  vi.stubGlobal("getComputedStyle", () => ({
    getPropertyValue: (name: string) => root[name] ?? "",
  }));
  vi.stubGlobal("document", {
    documentElement: {},
    styleSheets: sheets,
    querySelectorAll: () =>
      elements
        .filter((list) => list.some((cls) => cls.includes(":")))
        .map((list) => ({ classList: list })),
  });
  vi.stubGlobal(
    "MutationObserver",
    class {
      constructor(callback: typeof notify) {
        notify = callback;
      }
      observe(): void {}
    },
  );
  vi.stubGlobal("CSS", { escape: cssEscape });
  return {
    elements,
    /** The page changed: an element arrived, or a class did. */
    changed: (type = "attributes") => notify?.([{ type, addedNodes: [] }]),
  };
}

let warn: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers();
  warn = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/**
 * Start the check. `configured` is whether `configure()` set a merge, keys or a prefix
 * here, `built` whether this browser has built a class — whether not all of the page
 * was rendered on the server — and `prefix` the one `configure()` set, if any.
 */
function start(configured = false, built: () => boolean = () => true, prefix = ""): void {
  const lead = prefix ? (cls: string) => prefixFirst(cls, prefix) : undefined;
  watch(
    "--tailess",
    warn as (message: string) => void,
    firstTime,
    () => configured,
    built,
    () => lead,
  );
}

describe("the configure() the build saw", () => {
  // A root layout that calls it runs on the server alone. The browser then merges with
  // the defaults and does not know the keys, and React's hydration error was all anyone
  // saw of it.
  it("is reported when it never ran in this browser, with where to call it", () => {
    page([{ cssRules: [marker] }], [], { "--tailess-configure": "1" });
    start(false);

    expect(warn).toHaveBeenCalledOnce();
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toContain("calls configure() with a merge, keys or a prefix");
    expect(message).toContain("has not run in this browser");
    expect(message).toContain("instrumentation-client.ts");
    expect(message).toContain("#on-nextjs-and-anywhere-else-that-renders-on-the-server");
  });

  it("is quiet once it ran here", () => {
    page([{ cssRules: [marker] }], [], { "--tailess-configure": "1" });
    start(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("is quiet when the build saw no such call", () => {
    page([{ cssRules: [marker] }], []);
    start(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it("is quiet on a page whose every class was built on the server", async () => {
    // checkStyles() on an Astro page or a page of server components: nothing in this
    // browser merges or builds a class, so a missing configure() gets nothing wrong.
    page([{ cssRules: [marker] }], [], { "--tailess-configure": "1" });
    start(false, () => false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).not.toHaveBeenCalled();
  });

  it("is reported once this browser builds a class after all", async () => {
    // A client component arriving later — a navigation to a page that has one.
    let built = false;
    const { changed } = page([{ cssRules: [marker] }], [], { "--tailess-configure": "1" });
    start(false, () => built);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).not.toHaveBeenCalled();

    built = true;
    changed();
    await vi.advanceTimersByTimeAsync(1000);
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toContain("has not run in this browser");

    changed();
    await vi.advanceTimersByTimeAsync(5000);
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe("a class on the page with no rule", () => {
  it("is named, with the reason and where to read more", async () => {
    page([{ cssRules: [marker, rule(".md\\:p-4")] }], [["md:p-7", "md:p-4"]]);
    start();

    await vi.advanceTimersByTimeAsync(1000);
    expect(warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(6000);

    expect(warn).toHaveBeenCalledOnce();
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toContain('No CSS rule for "md:p-7"');
    expect(message).not.toContain("md:p-4");
    expect(message).toContain("classes written as literals");
    expect(message).toContain("may be in one this page does not load");
    expect(message).toContain("#what-the-scanner-can-and-cannot-see");
  });

  it("is not answered for by a rule for a longer class", async () => {
    page([{ cssRules: [marker, rule(".md\\:p-70"), rule(".md\\:p-7x")] }], [["md:p-7"]]);
    start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("is reported once, and the ones found in the same check together", async () => {
    const { changed } = page([{ cssRules: [marker] }], [["md:p-7"], ["lg:grid", "md:p-7"]]);
    start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toContain('"md:p-7", "lg:grid"');

    // The component keeps rendering it.
    changed();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("is found when the page changes to show it", async () => {
    const { elements, changed } = page([{ cssRules: [marker] }], []);
    start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).not.toHaveBeenCalled();

    elements.push(["md:p-7"]);
    changed();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("reads past a web font's @import from another origin", async () => {
    // The `@import` is the first rule of Tailwind's own stylesheet. Reading it throws, and
    // a check that let that throw lose the whole sheet would never find the marker again.
    page(
      [{ cssRules: [{ styleSheet: foreign() }, marker, rule(".md\\:p-4")] }],
      [["md:p-4"], ["md:p-7"]],
    );
    start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toContain('"md:p-7"');
  });
});

describe("a class with a variant in front of the prefix configure() set", () => {
  // `md:tw:text-4xl` is what a styles module builds when it is imported before the module
  // that calls `configure({ prefix: "tw" })` — or what a server built before its call. The
  // build enumerated `tw:md:text-4xl` from that very literal, so the generic message, which
  // blames a variable or a template, sent people looking in the wrong place.
  it("is named with the cause: built before the call, or written so", async () => {
    page([{ cssRules: [marker, rule(".tw\\:md\\:text-4xl")] }], [["md:tw:text-4xl"]]);
    start(true, () => true, "tw");
    await vi.advanceTimersByTimeAsync(10_000);

    expect(warn).toHaveBeenCalledOnce();
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toContain('No CSS rule for "md:tw:text-4xl"');
    expect(message).toContain('a variant comes before the prefix "tw"');
    expect(message).toContain('"tw:md:text-4xl"');
    expect(message).toContain('once configure({ prefix: "tw" }) has run');
    expect(message).toContain("#before-the-first-style-is-built");
    expect(message).not.toContain("classes written as literals");
  });

  it("is told apart from a class the build never read, found in the same check", async () => {
    page([{ cssRules: [marker] }], [["md:tw:p-4", "tw:md:p-7", "lg:hover:tw:grid"]]);
    start(true, () => true, "tw");
    await vi.advanceTimersByTimeAsync(10_000);

    expect(warn).toHaveBeenCalledTimes(2);
    const [behind, unread] = warn.mock.calls.map((call) => String(call[0]));
    expect(behind).toContain('No CSS rule for "md:tw:p-4", "lg:hover:tw:grid"');
    expect(behind).toContain('"tw:md:p-4"');
    // Already prefix-first: the class tailess builds, so the build is what missed it.
    expect(unread).toContain('No CSS rule for "tw:md:p-7"');
    expect(unread).toContain("classes written as literals");
  });

  it("gets the generic message where configure() set no prefix", async () => {
    // Nothing here says "tw" is Tailwind's prefix rather than a variant of the project's.
    page([{ cssRules: [marker] }], [["md:tw:p-4"]]);
    start(true, () => true);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toContain("classes written as literals");
  });
});

describe("a stylesheet from another origin", () => {
  // Laravel serves Tailwind's output from the Vite dev server, on another port. The page
  // may not read that sheet's rules, so no sheet it could read carried the marker, and the
  // check had nothing to prove on every Laravel page. It may fetch the file, though:
  // Vite answers a localhost origin, and Laravel's plugin adds the app's.
  const link = "http://[::1]:5173/resources/css/app.css";

  it("is fetched and read, so a class it has no rule for is named", async () => {
    const request = serve(remoteCss);
    page([foreign(link)], [["md:p-4"], ["md:p-7"]]);
    start();
    await vi.advanceTimersByTimeAsync(10_000);

    // As a `<link>` asks for it: Vite answers the same path with a JS module otherwise.
    expect(request).toHaveBeenCalledWith(link, { headers: { accept: "text/css" } });
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toContain('"md:p-7"');
    expect(String(warn.mock.calls[0]?.[0])).not.toContain("md:p-4");
  });

  it("is fetched once, not on every check", async () => {
    const request = serve(remoteCss);
    const { changed } = page([foreign(link)], [["md:p-4"]]);
    start();
    await vi.advanceTimersByTimeAsync(3000);
    changed();
    await vi.advanceTimersByTimeAsync(3000);
    changed("childList");
    await vi.advanceTimersByTimeAsync(3000);
    expect(request).toHaveBeenCalledOnce();
    expect(warn).not.toHaveBeenCalled();
  });

  it("reads past an @import at the top of what it fetched", async () => {
    // Tailwind keeps a web font's `@import url(…)` first in its output. A constructed sheet
    // refuses `@import`, so it is taken out before the text is parsed.
    serve(`@import url("https://fonts.example/css?family=Inter");${remoteCss}`);
    page([foreign(link)], [["md:p-4"], ["md:p-7"]]);
    start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toContain('"md:p-7"');
  });

  it("reports nothing while the request is out, and starts the clock once it is back", async () => {
    let answer: (value: unknown) => void = () => {};
    serve(remoteCss, () => new Promise((resolve) => (answer = resolve)));
    page([foreign(link)], [["md:p-4"], ["md:p-7"]]);
    start();
    // Well past the five seconds a class gets: the sheet may still hold its rule.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).not.toHaveBeenCalled();

    answer({ ok: true, text: () => Promise.resolve(remoteCss) });
    await vi.advanceTimersByTimeAsync(3000);
    expect(warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4000);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("stays quiet when the server refuses the request, and does not ask again", async () => {
    const request = serve(remoteCss, () => Promise.reject(new TypeError("Failed to fetch")));
    const { changed } = page([foreign(link)], [["md:p-7"]]);
    start();
    await vi.advanceTimersByTimeAsync(10_000);
    changed();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledOnce();
  });

  it("stays quiet when the server answers with an error", async () => {
    serve(remoteCss, () => Promise.resolve({ ok: false, text: () => Promise.resolve("") }));
    page([foreign(link)], [["md:p-7"]]);
    start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("staying quiet", () => {
  it("finds a rule in every shape Tailwind writes one", async () => {
    const shapes: Array<[string, string]> = [
      ["md:p-7", ".md\\:p-7"],
      ["md:space-y-8", ":where(.md\\:space-y-8>:not(:last-child))"],
      ["2xl:flex", ".\\32 xl\\:flex"],
      ["[&>p]:mt-2", ".\\[\\&\\>p\\]\\:mt-2>p"],
      ["md:p-0.5", ".md\\:p-0\\.5"],
      [
        "group-hover/row:underline",
        ".group-hover\\/row\\:underline:is(:where(.group\\/row):hover *)",
      ],
      ["has-[>_img]:p-0", ".has-\\[\\>_img\\]\\:p-0:has(>img)"],
      ["after:content-['→']", ".after\\:content-\\[\\'→\\'\\]::after"],
      ["md:p-6!", ".md\\:p-6\\!"],
    ];
    // And one nested the way `@media` and `@layer` nest them.
    const nested: FakeRule = { cssRules: [{ cssRules: [rule(".lg\\:grid")] }] };
    page(
      [{ cssRules: [marker, ...shapes.map(([, selector]) => rule(selector)), nested] }],
      [...shapes.map(([cls]) => [cls]), ["lg:grid"]],
    );
    start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).not.toHaveBeenCalled();
  });

  it("waits out a stylesheet still on its way after a save", async () => {
    // The edit re-renders at once; the rebuilt CSS lands a second or two later — two and a
    // half under webpack, measured. That class is fine, only late.
    const sheet: FakeSheet = { cssRules: [marker] };
    const { changed } = page([sheet], [["md:p-7"]]);
    start();
    await vi.advanceTimersByTimeAsync(3000);
    sheet.cssRules.push(rule(".md\\:p-7"));
    changed("childList");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(warn).not.toHaveBeenCalled();
  });

  it("forgets a class that leaves the page before it is reported", async () => {
    const { elements, changed } = page([{ cssRules: [marker] }], [["md:p-7"]]);
    start();
    await vi.advanceTimersByTimeAsync(3000);
    elements.length = 0;
    changed();
    await vi.advanceTimersByTimeAsync(3000);
    // Back again: its five seconds start over.
    elements.push(["md:p-7"]);
    changed();
    await vi.advanceTimersByTimeAsync(3000);
    expect(warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4000);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("has nothing to prove when no stylesheet it can read carries the marker", async () => {
    // Integration missing — which the marker check reports — or Tailwind's output in a
    // sheet from another origin with no address to fetch it from.
    page([foreign(), { cssRules: [rule(".card")] }], [["md:p-7"]]);
    start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).not.toHaveBeenCalled();
  });

  it("leaves a class without a colon alone", async () => {
    // Plain Tailwind's business — and one with no rule is as likely a hook for a script.
    page([{ cssRules: [marker] }], [["card", "js-toggle", "is-open"]]);
    start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not wake for text that changes inside an element", () => {
    const { changed } = page([{ cssRules: [marker] }], []);
    start();
    vi.runOnlyPendingTimers();
    changed("characterData");
    expect(vi.getTimerCount()).toBe(0);
    changed("attributes");
    expect(vi.getTimerCount()).toBe(1);
  });
});
