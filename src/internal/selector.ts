/**
 * How Tailwind escapes a class name inside a selector.
 *
 * Needed anywhere a generated stylesheet has to be searched for a *class*, which is
 * the only assertion that can actually catch this package's failure mode: a class on
 * the element with no rule behind it. Unescaping the stylesheet instead would mean
 * reimplementing the other direction and getting it wrong somewhere else.
 *
 * Notably a leading digit becomes a hex escape, so `2xl:flex` is emitted as
 * `.\32 xl\:flex`. Anything from U+0080 up is written as it is, as `CSS.escape` does
 * — `data-[state=geöffnet]:` keeps its `ö`, and an emoji its whole code point — and a
 * control character becomes a hex escape.
 */
export function selectorFor(cls: string): string {
  let out = "";
  let first = true;
  for (const ch of cls) {
    const code = ch.codePointAt(0) as number;
    if (first && ch >= "0" && ch <= "9") out += `\\3${ch} `;
    else if (code < 0x20 || code === 0x7f) out += `\\${code.toString(16)} `;
    else if (code >= 0x80 || /[a-zA-Z0-9_-]/.test(ch)) out += ch;
    else out += `\\${ch}`;
    first = false;
  }
  return `.${out}`;
}

/**
 * True if `ch` can continue a class name, so a match that ends in one is a longer class —
 * including a character past ASCII, which a selector carries unescaped.
 */
const continuesName = (ch: string): boolean =>
  /[\w-]/.test(ch) || (ch.codePointAt(0) as number) >= 0x80;

/**
 * True if `css` contains a rule for `cls`, spelled as Tailwind spells it.
 *
 * The match has to end where the selector does. A plain `includes` says `xl` resolves
 * because `.xl\:text-2xl` starts the same way, and says `md:p-4` resolves because
 * `.md\:p-40` does — the first reports a healthy build, the second hides a broken one.
 * A backslash counts as a continuation too, since that is how the next `:` is escaped.
 */
export function hasSelector(css: string, cls: string): boolean {
  const selector = selectorFor(cls);
  let at = css.indexOf(selector);
  while (at !== -1) {
    const next = css[at + selector.length];
    if (next === undefined || (next !== "\\" && !continuesName(next))) return true;
    at = css.indexOf(selector, at + 1);
  }
  return false;
}

/** The whitespace a hex escape may end with, and which then belongs to the escape. */
const escapeEnd = /[ \t\n\f]/;

/** A code point a hex escape may not name, which CSS reads as U+FFFD. */
const invalid = (code: number): boolean =>
  code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff);

/**
 * Every class name a selector in `css` names, with its escapes undone.
 *
 * {@link hasSelector} looks for the spelling Tailwind writes. What a build wrote may have
 * passed through its own minifier, which can spell the same class another way: `\3a `
 * is the colon `\:` is, to a browser, and a class it finds one way and not the other
 * would be reported missing from a working build. So a build's CSS is asked both ways,
 * and only a class neither finds is missing.
 *
 * Comments and strings are skipped. Any other `.` that starts a name counts, which reads
 * too much — `.5rem`, the `.png` of an unquoted `url()` — and never too little.
 */
export function classesIn(css: string): Set<string> {
  const found = new Set<string>();
  const n = css.length;
  let i = 0;
  while (i < n) {
    const ch = css[i] as string;
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      i = end === -1 ? n : end + 2;
      continue;
    }
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < n && css[j] !== ch && css[j] !== "\n") j += css[j] === "\\" ? 2 : 1;
      i = j + 1;
      continue;
    }
    if (ch !== ".") {
      i += 1;
      continue;
    }
    let j = i + 1;
    let name = "";
    while (j < n) {
      const at = css[j] as string;
      if (at === "\\") {
        const next = css[j + 1];
        // A backslash before a line break, or at the end, escapes nothing: the name ends.
        if (next === undefined || next === "\n" || next === "\r" || next === "\f") break;
        const hex = /^[0-9a-fA-F]{1,6}/.exec(css.slice(j + 1, j + 7))?.[0];
        if (hex === undefined) {
          const code = css.codePointAt(j + 1) as number;
          name += String.fromCodePoint(code);
          j += 1 + (code > 0xffff ? 2 : 1);
          continue;
        }
        const code = Number.parseInt(hex, 16);
        name += invalid(code) ? "\uFFFD" : String.fromCodePoint(code);
        j += 1 + hex.length;
        if (css[j] === "\r" && css[j + 1] === "\n") j += 2;
        else if (escapeEnd.test(css[j] ?? "") || css[j] === "\r") j += 1;
        continue;
      }
      const code = at.codePointAt(0) as number;
      if (!(/[\w-]/.test(at) || code >= 0x80)) break;
      // A character past the BMP is two code units, and both belong to the name.
      const width = (css.codePointAt(j) as number) > 0xffff ? 2 : 1;
      name += css.slice(j, j + width);
      j += width;
    }
    if (name !== "") found.add(name);
    i = j;
  }
  return found;
}

/** Whether a class has a rule in `css`, asked both ways: see {@link classesIn}. */
export function rulesOf(css: string): (cls: string) => boolean {
  // Read once, and only when a class is not found the way Tailwind spells it.
  let names: Set<string> | undefined;
  return (cls) => {
    if (hasSelector(css, cls)) return true;
    names ??= classesIn(css);
    return names.has(cls);
  };
}

/** The stylesheets {@link hasRule} was asked about last: as many as one build may write. */
const asked = new Map<string, (cls: string) => boolean>();
const maxAsked = 16;

/**
 * Whether the stylesheet `css` has a rule for the class `cls`.
 *
 * It is made to be asked of the CSS a build wrote, once for each class. A minifier spells some
 * classes its own way. For `2xl:flex`, Tailwind writes `.\32 xl\:flex` and esbuild
 * `.\32xl\:flex`, and both are found.
 */
export function hasRule(css: string, cls: string): boolean {
  let has = asked.get(css);
  if (has === undefined) {
    if (asked.size === maxAsked) asked.clear();
    has = rulesOf(css);
    asked.set(css, has);
  }
  return has(cls);
}
