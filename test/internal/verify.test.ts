import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The dev-time check that turns "my styles silently don't apply" — the failure this
 * package exists to prevent — into a message that names the fix.
 *
 * Each case re-imports the module because the warning is deliberately once-per-
 * process.
 */

interface FakeDocument {
  readyState: string;
  documentElement: object;
}

function setupDom(markerValue: string, readyState = "complete") {
  const listeners: Array<() => void> = [];
  const document: FakeDocument = { readyState, documentElement: {} };
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", {
    addEventListener: (_event: string, listener: () => void) => listeners.push(listener),
  });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => markerValue }));
  return { document, listeners };
}

async function loadWithPrefix() {
  vi.resetModules();
  const { withPrefix } = await import("../../src/utils/prefix.js");
  return withPrefix;
}

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  warn.mockRestore();
});

describe("integration check", () => {
  it("warns when the marker is missing, naming both integrations", async () => {
    setupDom("");
    const withPrefix = await loadWithPrefix();

    withPrefix("md", "text-lg");
    await vi.runAllTimersAsync();

    expect(warn).toHaveBeenCalledOnce();
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toContain("[tailess]");
    expect(message).toContain("tailess/vite");
    expect(message).toContain("tailess/postcss");
  });

  it("stays quiet when the integration injected the marker", async () => {
    setupDom("1");
    const withPrefix = await loadWithPrefix();

    withPrefix("md", "text-lg");
    await vi.runAllTimersAsync();

    expect(warn).not.toHaveBeenCalled();
  });

  it("warns at most once no matter how many classes are built", async () => {
    setupDom("");
    const withPrefix = await loadWithPrefix();

    for (let i = 0; i < 50; i += 1) withPrefix("md", `p-${i}`);
    await vi.runAllTimersAsync();

    expect(warn).toHaveBeenCalledOnce();
  });

  it("never runs when no prefixed class is produced", async () => {
    setupDom("");
    const withPrefix = await loadWithPrefix();

    expect(withPrefix("md", "")).toBe("");
    expect(withPrefix("md", false)).toBe("");
    await vi.runAllTimersAsync();

    expect(warn).not.toHaveBeenCalled();
  });

  it("waits for window load before deciding stylesheets are missing", async () => {
    const { listeners } = setupDom("", "loading");
    const withPrefix = await loadWithPrefix();

    withPrefix("md", "text-lg");
    await vi.runAllTimersAsync();
    // Still loading: judging now would flag a stylesheet that simply hasn't
    // arrived yet.
    expect(warn).not.toHaveBeenCalled();
    expect(listeners).toHaveLength(1);

    listeners[0]?.();
    await vi.runAllTimersAsync();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("stays quiet in a DOM that loaded no stylesheet at all", async () => {
    // jsdom and happy-dom under Vitest or Jest load no CSS, so the marker cannot be there
    // however the build is wired — and every component test file, in a project wired
    // correctly, printed the whole "add the integration" message.
    const { document } = setupDom("");
    vi.stubGlobal("document", { ...document, styleSheets: { length: 0 } });
    const withPrefix = await loadWithPrefix();

    withPrefix("md", "text-lg");
    await vi.runAllTimersAsync();
    expect(warn).not.toHaveBeenCalled();
  });

  it("still warns on a page whose stylesheets lack the marker", async () => {
    const { document } = setupDom("");
    vi.stubGlobal("document", { ...document, styleSheets: { length: 2 } });
    const withPrefix = await loadWithPrefix();

    withPrefix("md", "text-lg");
    await vi.runAllTimersAsync();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("does nothing on the server, where there is no document", async () => {
    vi.stubGlobal("document", undefined);
    vi.stubGlobal("window", undefined);
    const withPrefix = await loadWithPrefix();

    expect(withPrefix("md", "text-lg")).toBe("md:text-lg");
    await vi.runAllTimersAsync();

    expect(warn).not.toHaveBeenCalled();
  });
});

describe("the check that each class on the page has a rule", () => {
  // It lives in `rules.ts`, loaded with `import()` so a production bundle never requests
  // it (`rules.test.ts` covers what it does). These cover when it is started at all.
  afterEach(() => {
    vi.doUnmock("../../src/internal/rules.js");
  });

  async function start(markerValue: string, hasEscape: boolean) {
    const watch = vi.fn();
    vi.doMock("../../src/internal/rules.js", () => ({ watch }));
    setupDom(markerValue);
    if (hasEscape) vi.stubGlobal("CSS", { escape: (value: string) => value });
    const withPrefix = await loadWithPrefix();

    withPrefix("md", "text-lg");
    await vi.runAllTimersAsync();
    await vi.dynamicImportSettled();
    return watch;
  }

  it("starts once the marker shows the integration is wired", async () => {
    const watch = await start("1", true);
    expect(watch).toHaveBeenCalledOnce();
    expect(watch).toHaveBeenCalledWith(
      "--tailess",
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
      expect.any(Function),
    );
    expect(warn).not.toHaveBeenCalled();
    // A class was built here, which is what started it.
    const built = watch.mock.calls[0]?.[4] as () => boolean;
    expect(built()).toBe(true);
    // And what moves the prefix `configure()` set, read at each check rather than once.
    const lead = watch.mock.calls[0]?.[5] as () => unknown;
    expect(lead()).toBeUndefined();
  });

  it("is not loaded while the integration is missing, which is reported instead", async () => {
    const watch = await start("", true);
    expect(watch).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("is not loaded where there is no CSS.escape to match a class with", async () => {
    const watch = await start("1", false);
    expect(watch).not.toHaveBeenCalled();
  });
});

describe("checkStyles(), for a page whose every call ran on the server", () => {
  // A Next.js server component or an Astro page builds its classes on the server. No
  // browser reaches `withPrefix` there, so neither check started — not even the one that
  // says the integration is missing.
  async function load() {
    vi.resetModules();
    const { checkStyles } = await import("../../src/internal/verify.js");
    const { withPrefix } = await import("../../src/utils/prefix.js");
    return { checkStyles, withPrefix };
  }

  afterEach(() => {
    vi.doUnmock("../../src/internal/rules.js");
  });

  it("reports a missing integration with no class built in the browser", async () => {
    setupDom("");
    const { checkStyles } = await load();
    checkStyles();
    await vi.runAllTimersAsync();
    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toContain("doesn't include tailess' generated classes");
  });

  it("starts the class check once the marker shows the integration is wired", async () => {
    const watch = vi.fn();
    vi.doMock("../../src/internal/rules.js", () => ({ watch }));
    setupDom("1");
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    const { checkStyles, withPrefix } = await load();
    checkStyles();
    await vi.runAllTimersAsync();
    await vi.dynamicImportSettled();
    expect(watch).toHaveBeenCalledOnce();
    expect(warn).not.toHaveBeenCalled();

    // No class built in this browser yet, so the configure() check holds its tongue —
    // until one is.
    const built = watch.mock.calls[0]?.[4] as () => boolean;
    expect(built()).toBe(false);
    withPrefix("md", "text-lg");
    expect(built()).toBe(true);
  });

  it("starts them once, however often it is called, and with classes built as well", async () => {
    setupDom("");
    const { checkStyles, withPrefix } = await load();
    checkStyles();
    checkStyles();
    withPrefix("md", "text-lg");
    await vi.runAllTimersAsync();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("does nothing on the server, and still starts in the browser after", async () => {
    const { checkStyles } = await load();
    checkStyles(); // no window, no document
    await vi.runAllTimersAsync();
    expect(warn).not.toHaveBeenCalled();

    setupDom("");
    checkStyles();
    await vi.runAllTimersAsync();
    expect(warn).toHaveBeenCalledOnce();
  });

  it("is exported from the package", async () => {
    const api = await import("../../src/index.js");
    expect(api.checkStyles).toBeTypeOf("function");
  });
});

describe("server-side rendering", () => {
  it("does not spend the one-shot check on a render that had no document", async () => {
    // SSR reaches withPrefix too. If the server pass claimed the flag, the browser
    // pass — the only one that can observe the marker — would never warn, and a
    // missing integration would go back to being silent. That is the exact failure
    // this check exists to catch, so it must survive a server render first.
    const withPrefix = await loadWithPrefix();

    withPrefix("md", "text-lg"); // no window/document stubbed yet
    await vi.runAllTimersAsync();
    expect(warn).not.toHaveBeenCalled();

    // Now the same module reaches a browser without the marker.
    setupDom("");
    withPrefix("md", "text-lg");
    await vi.runAllTimersAsync();

    expect(warn).toHaveBeenCalledOnce();
    expect(String(warn.mock.calls[0]?.[0])).toContain("[tailess]");
  });
});
