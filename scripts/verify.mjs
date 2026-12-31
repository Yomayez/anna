#!/usr/bin/env node
// QA for the Anna one-page site. Zero dependencies, no network.
// Usage (from the repo root): node scripts/verify.mjs
// Exit code 0 only when every check passes; 1 otherwise.
// Output is ASCII-only so it reads fine in any Windows console.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ------------------------------------------------------------------ constants

const RABBIT_NUMBERS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
const RABBIT_FILES = RABBIT_NUMBERS.map((n) => `assets/rabbits/rabbit-${n}.jpg`);

const REQUIRED_FILES = [
  'index.html',
  'styles.css',
  'script.js',
  ...RABBIT_FILES,
  'assets/rabbits/credits.json',
  '.github/workflows/pages.yml',
  'README.md',
  'scripts/verify.mjs',
];

// Verbatim timeline lines, in order: backslash dates, " | " separator, straight double quotes.
const DATE_LINES = [
  '07\\11\\26 | Начало нашей переписки',
  '08\\11\\26 | Мы впервые встретились',
  '14\\11\\26 | Наш первый совместный просмотр',
  '24\\11\\26 | Мы наконец-то признались друг другу в чувствах',
  '05\\12\\26 | Наш первый поцелуй в щеку',
  '14\\12\\26 | Наш первый поцелуй не в щеку',
  '24\\12\\26 | Наша "годовщина"',
  '31\\12\\26 | Наш первый совместный новый год',
];

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

// ------------------------------------------------------------- result tracking

const results = { pass: 0, fail: 0, skip: 0 };
const SKIP = Symbol('skip');
const skipErr = (reason) => ({ [SKIP]: reason });

class CheckFailure extends Error {}

function assert(condition, reason) {
  if (!condition) throw new CheckFailure(reason);
}

function section(title) {
  console.log(`\n== ${title} ==`);
}

function check(name, fn) {
  const report = (status, detail) => console.log(`[${status}] ${name}${detail ? ` -- ${detail}` : ''}`);
  try {
    const r = fn();
    if (r && typeof r === 'object' && SKIP in r) {
      results.skip++;
      return report('SKIP', r[SKIP]);
    }
    results.pass++;
    return report('PASS');
  } catch (err) {
    if (err && typeof err === 'object' && SKIP in err) {
      results.skip++;
      return report('SKIP', err[SKIP]);
    }
    const msg = err instanceof CheckFailure ? err.message : `internal checker error: ${err && err.message ? err.message : err}`;
    results.fail++;
    return report('FAIL', msg);
  }
}

// ------------------------------------------------------------------ file helpers

const abs = (rel) => path.join(ROOT, rel);

function isFile(rel) {
  try {
    return fs.statSync(abs(rel)).isFile();
  } catch {
    return false;
  }
}

function readText(rel) {
  try {
    return fs.readFileSync(abs(rel), 'utf8').replace(/^\uFEFF/, '');
  } catch {
    return null;
  }
}

// Throws a SKIP when a file the check depends on is missing.
function need(value, what) {
  if (value === null || value === undefined) throw skipErr(`${what} is missing`);
  return value;
}

// ---------------------------------------------------------------- text helpers

const truncate = (s, n = 90) => {
  const one = String(s).replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 3)}...` : one;
};

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const NAMED_ENTITIES = {
  quot: '"', amp: '&', lt: '<', gt: '>', apos: "'", laquo: '«', raquo: '»', nbsp: ' ',
  mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…',
  times: '×', middot: '·', bull: '•', copy: '©', thinsp: ' ', ensp: ' ', emsp: ' ',
};

// Single pass, so "&amp;quot;" becomes "&quot;", not a quote.
function decodeEntities(s) {
  return s.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (all, body) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const cp = parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : all;
    }
    const key = body.toLowerCase();
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, key) ? NAMED_ENTITIES[key] : all;
  });
}

const normalizeText = (s) => decodeEntities(s).replace(/\s+/g, ' ').trim();

const stripHtmlComments = (html) => html.replace(/<!--[\s\S]*?-->/g, ' ');

// Inner HTML -> plain text: drop comments, script/style bodies and tags (tags become spaces),
// then decode entities and collapse whitespace.
function htmlToText(fragment) {
  return fragment
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style)\b(?:"[^"]*"|'[^']*'|[^>"'])*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[a-zA-Z/!?](?:"[^"]*"|'[^']*'|[^>"'])*>/g, ' ');
}

// ------------------------------------------------------------------ HTML helpers

function parseAttrs(rawAttrs) {
  const map = new Map();
  const re = /([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(rawAttrs))) {
    const name = m[1].toLowerCase();
    if (!map.has(name)) map.set(name, m[2] ?? m[3] ?? m[4] ?? '');
  }
  return map;
}

// Yields every start tag (comments must already be stripped). Tolerant of attribute order,
// quoting style, and ">" inside quoted attribute values.
function* tags(html) {
  const re = /<([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
  let m;
  while ((m = re.exec(html))) {
    yield {
      tag: m[1].toLowerCase(),
      rawAttrs: m[2],
      attrs: parseAttrs(m[2]),
      text: m[0],
      start: m.index,
      end: m.index + m[0].length,
    };
  }
}

// Finds the element with the given id and returns its opening tag, inner HTML and outer HTML.
function extractElementById(html, id) {
  for (const t of tags(html)) {
    if (t.attrs.get('id') !== id) continue;
    const info = {
      tag: t.tag, attrs: t.attrs, inner: '', outer: t.text,
      start: t.start, openEnd: t.end, end: t.end, unclosed: false,
    };
    if (VOID_TAGS.has(t.tag) || /\/\s*$/.test(t.rawAttrs)) return info;

    // Walk same-name tags to find the matching close.
    const closeRe = new RegExp(`<(\\/?)${t.tag}(?=[\\s/>])((?:"[^"]*"|'[^']*'|[^>"'])*)>`, 'gi');
    closeRe.lastIndex = t.end;
    let depth = 1;
    let m;
    while ((m = closeRe.exec(html))) {
      if (m[1] === '/') {
        depth--;
        if (depth === 0) {
          info.inner = html.slice(t.end, m.index);
          info.outer = html.slice(t.start, m.index + m[0].length);
          info.end = m.index + m[0].length;
          return info;
        }
      } else if (!/\/\s*$/.test(m[2])) {
        depth++;
      }
    }
    info.inner = html.slice(t.end);
    info.outer = html.slice(t.start);
    info.end = html.length;
    info.unclosed = true;
    return info;
  }
  return null;
}

const isExternalUrl = (v) => /^(?:https?:)?\/\//i.test(String(v).trim());

// ------------------------------------------------------------------- CSS helpers

const stripCssComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');

// Splits "@font-face { ... }" blocks out of the stylesheet (brace-aware).
function splitFontFaces(css) {
  let body = '';
  const faces = [];
  let i = 0;
  while (i < css.length) {
    const re = /@font-face\s*\{/gi;
    re.lastIndex = i;
    const m = re.exec(css);
    if (!m) {
      body += css.slice(i);
      break;
    }
    body += `${css.slice(i, m.index)} `;
    let j = m.index + m[0].length;
    let depth = 1;
    while (j < css.length && depth > 0) {
      const ch = css[j];
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      j++;
    }
    faces.push(css.slice(m.index, j));
    i = j;
  }
  return { body, faces };
}

function collectCssVars(css) {
  const vars = new Map();
  for (const m of css.matchAll(/(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+)/g)) {
    if (!vars.has(m[1])) vars.set(m[1], m[2].trim());
  }
  return vars;
}

function resolveVars(value, vars, depth = 0) {
  if (depth > 6 || !value.includes('var(')) return value;
  return value.replace(/var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([^()]*))?\)/g, (all, name, fallback) => {
    if (vars.has(name)) return resolveVars(vars.get(name), vars, depth + 1);
    return fallback !== undefined ? fallback.trim() : all;
  });
}

// Monospace = the value mentions "mono" anywhere (monospace, monospace fallback, var(--font-mono),
// JetBrains Mono, ui-monospace, SFMono-Regular) or is a pure CSS-wide keyword.
function isMonospace(raw) {
  const v = String(raw).replace(/!important/gi, '').trim();
  if (!v) return false;
  if (/^(?:inherit|initial|unset|revert|revert-layer)$/i.test(v)) return true;
  return /mono/i.test(v);
}

// "font: [style] [weight] <size>[/<line-height>] <family>" -> true when a font size is present.
const FONT_SIZE_RE = /^(?:[^;]*?\s)?(?:[\d.]+(?:px|rem|em|pt|%|vw|vh|vmin|vmax|ch|ex|cm|mm|in|pc|q|svh|lvh|dvh)|xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|smaller|larger)(?:\s*\/\s*[^\s]+)?\s+(.+)$/i;
const FONT_KEYWORDS_RE = /^(?:inherit|initial|unset|revert|revert-layer|caption|icon|menu|message-box|small-caption|status-bar)$/i;

// Scans a chunk of CSS (a stylesheet body or an inline style attribute) for font declarations.
// Returns { bad: [declaration strings that are not monospace], count: declarations seen }.
function findNonMonoFonts(cssChunk, vars) {
  const bad = [];
  let count = 0;

  for (const m of cssChunk.matchAll(/font-family\s*:\s*([^;{}]+)/gi)) {
    const value = m[1].replace(/!important/gi, '').trim();
    if (!value) continue;
    count++;
    if (!isMonospace(resolveVars(value, vars))) bad.push(`font-family: ${value}`);
  }

  for (const m of cssChunk.matchAll(/(?<![-\w])font\s*:\s*([^;{}]+)/gi)) {
    const value = m[1].replace(/!important/gi, '').trim();
    if (!value || FONT_KEYWORDS_RE.test(value)) continue;
    if (!FONT_SIZE_RE.test(value) && !/^var\(/i.test(value)) continue; // not a shorthand that sets a family
    count++;
    if (!isMonospace(resolveVars(value, vars))) bad.push(`font: ${value}`);
  }

  return { bad, count };
}

function collectCssUrls(css) {
  const out = [];
  for (const m of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"]*?))\s*\)/gi)) {
    out.push((m[1] ?? m[2] ?? m[3] ?? '').trim());
  }
  return out;
}

// ------------------------------------------------------------------ link helpers

// Anything that is not a local file reference.
function isSkippableRef(value) {
  const s = String(value).trim();
  if (!s) return true;
  if (s.startsWith('#')) return true;
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(s)) return true; // http:, https:, mailto:, tel:, data:, javascript:, //
  if (s.includes('${') || s.includes('{{')) return true; // template placeholders
  return false;
}

// "assets/rabbits/a.jpg?x=1#y" -> "assets/rabbits/a.jpg"; null for directory-style links ("./", "/anna/").
function localPathFromRef(value) {
  let s = String(value).trim().split(/[?#]/)[0];
  if (!s || s.endsWith('/') || s === '.' || s === '..') return null;
  try {
    s = decodeURIComponent(s);
  } catch {
    // keep the raw value
  }
  s = s.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  return path.posix.normalize(s);
}

// ============================================================================ main

function main() {
  console.log('Anna site verification');
  console.log(`Root: ${ROOT}`);

  // ---------------------------------------------------------------- required files
  section('Required files');
  for (const rel of REQUIRED_FILES) {
    check(`${rel} exists and is not empty`, () => {
      let st;
      try {
        st = fs.statSync(abs(rel));
      } catch {
        assert(false, 'file is missing');
      }
      assert(st.isFile(), 'not a regular file');
      assert(st.size > 0, 'file is empty (0 bytes)');
    });
  }

  const htmlRaw = readText('index.html');
  const doc = htmlRaw === null ? null : stripHtmlComments(htmlRaw);
  const cssRaw = readText('styles.css');
  const css = cssRaw === null ? null : stripCssComments(cssRaw);
  const js = readText('script.js');

  // ---------------------------------------------------------------- index.html structure
  section('index.html - structure');

  check('<html lang="ru">', () => {
    const d = need(doc, 'index.html');
    const m = d.match(/<html\b((?:"[^"]*"|'[^']*'|[^>"'])*)>/i);
    assert(m, 'no <html> start tag found');
    const lang = parseAttrs(m[1]).get('lang');
    assert(lang !== undefined, '<html> has no lang attribute (expected lang="ru")');
    assert(/^ru(?:-|$)/i.test(lang.trim()), `<html lang="${lang}"> is not Russian (expected lang="ru")`);
  });

  check('viewport meta tag is present', () => {
    const d = need(doc, 'index.html');
    let found = false;
    for (const t of tags(d)) {
      if (t.tag !== 'meta') continue;
      if ((t.attrs.get('name') || '').trim().toLowerCase() !== 'viewport') continue;
      const content = t.attrs.get('content') || '';
      assert(/width\s*=\s*device-width/i.test(content), `viewport meta content is "${truncate(content)}" (expected width=device-width, ...)`);
      found = true;
    }
    assert(found, 'no <meta name="viewport" content="width=device-width, initial-scale=1">');
  });

  check('non-empty <title>', () => {
    const d = need(doc, 'index.html');
    const m = d.match(/<title\b(?:"[^"]*"|'[^']*'|[^>"'])*>([\s\S]*?)<\/title\s*>/i);
    assert(m, 'no <title>...</title> element');
    assert(normalizeText(htmlToText(m[1])).length > 0, '<title> is empty');
  });

  check('document has balanced <html>, <head>, <body> tags', () => {
    const d = need(doc, 'index.html');
    const count = (re) => (d.match(re) || []).length;
    const problems = [];
    for (const tag of ['html', 'head', 'body']) {
      const opens = count(new RegExp(`<${tag}(?=[\\s>])`, 'gi'));
      const closes = count(new RegExp(`</${tag}\\s*>`, 'gi'));
      if (opens !== 1) problems.push(`<${tag}> opened ${opens} time(s) (expected 1)`);
      if (closes !== 1) problems.push(`</${tag}> closed ${closes} time(s) (expected 1)`);
    }
    if (problems.length === 0) {
      const order = [
        d.search(/<html(?=[\s>])/i), d.search(/<head(?=[\s>])/i), d.search(/<\/head\s*>/i),
        d.search(/<body(?=[\s>])/i), d.search(/<\/body\s*>/i), d.search(/<\/html\s*>/i),
      ];
      const sorted = order.every((v, i) => i === 0 || order[i - 1] < v);
      if (!sorted) problems.push('tag order is not <html><head>...</head><body>...</body></html>');
    }
    assert(problems.length === 0, problems.join('; '));
  });

  check('exactly one <h1>', () => {
    const d = need(doc, 'index.html');
    const h1s = [...tags(d)].filter((t) => t.tag === 'h1');
    assert(h1s.length === 1, `found ${h1s.length} <h1> elements (expected exactly 1)`);
  });

  check('<h1> is #main-text and has non-empty visible text', () => {
    const d = need(doc, 'index.html');
    const el = extractElementById(d, 'main-text');
    assert(el, 'no element with id="main-text"');
    assert(el.tag === 'h1', `element #main-text is <${el.tag}>, expected <h1>`);
    assert(!el.unclosed, '#main-text has no closing </h1>');
    const text = normalizeText(htmlToText(el.inner));
    assert(text.length > 0, '#main-text has no visible text (fill in the placeholder headline)');
  });

  check('#dates-button exists and has href="#dates"', () => {
    const d = need(doc, 'index.html');
    const el = extractElementById(d, 'dates-button');
    assert(el, 'no element with id="dates-button"');
    const href = el.attrs.get('href');
    assert(href !== undefined, `#dates-button (<${el.tag}>) has no href attribute (expected href="#dates")`);
    assert(href.trim() === '#dates', `#dates-button href is "${truncate(href)}" (expected "#dates")`);
  });

  check('#dates target exists', () => {
    const d = need(doc, 'index.html');
    assert(extractElementById(d, 'dates'), 'no element with id="dates"');
  });

  check('DOM order is headline -> dates button -> dates section', () => {
    const d = need(doc, 'index.html');
    const a = extractElementById(d, 'main-text');
    const b = extractElementById(d, 'dates-button');
    const c = extractElementById(d, 'dates');
    assert(a, '#main-text not found');
    assert(b, '#dates-button not found');
    assert(c, '#dates section (#dates) not found');
    assert(a.start < b.start, '#dates-button comes before the #main-text headline');
    assert(b.start < c.start, '#dates section (#dates) comes before #dates-button');
  });

  check('rabbit regions #rabbits-top and #rabbits-bottom exist', () => {
    const d = need(doc, 'index.html');
    assert(extractElementById(d, 'rabbits-top'), 'no element with id="rabbits-top"');
    assert(extractElementById(d, 'rabbits-bottom'), 'no element with id="rabbits-bottom"');
  });

  for (const id of ['rabbits-top', 'rabbits-bottom']) {
    check(`#${id} references all 12 local rabbit images`, () => {
      const d = need(doc, 'index.html');
      const el = extractElementById(d, id);
      assert(el, `no element with id="${id}"`);
      const present = new Set();
      for (const m of el.outer.matchAll(/assets\/rabbits\/rabbit-(\d{2})\.jpg/g)) present.add(m[1]);
      const missing = RABBIT_NUMBERS.filter((n) => !present.has(n));
      assert(missing.length === 0, `not referenced in index.html #${id}: ${missing.map((n) => `rabbit-${n}.jpg`).join(', ')} (list every image in the region's static HTML)`);
    });
  }

  check('no external http(s) images in index.html or styles.css', () => {
    if (doc === null && css === null) throw skipErr('index.html and styles.css are missing');
    const problems = [];
    if (doc !== null) {
      for (const t of tags(doc)) {
        if (t.tag === 'img' || t.tag === 'source') {
          for (const attr of ['src', 'srcset']) {
            const v = t.attrs.get(attr);
            if (!v) continue;
            if (isExternalUrl(v) || /(?:^|[\s,])(?:https?:)?\/\//i.test(v)) problems.push(`<${t.tag} ${attr}="${truncate(v, 60)}">`);
          }
        }
        const style = t.attrs.get('style');
        if (style && /url\(\s*["']?\s*(?:https?:)?\/\//i.test(style)) problems.push(`inline style with external url(): ${truncate(style, 60)}`);
      }
      for (const m of doc.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) {
        for (const u of collectCssUrls(stripCssComments(m[1]))) if (isExternalUrl(u)) problems.push(`<style> url(${truncate(u, 60)})`);
      }
    }
    if (css !== null) {
      for (const u of collectCssUrls(css)) {
        if (isExternalUrl(u) && !/\.(?:css|js)(?:[?#]|$)/i.test(u)) problems.push(`styles.css url(${truncate(u, 60)})`);
      }
    }
    assert(problems.length === 0, `external image reference(s): ${problems.slice(0, 4).join('; ')}${problems.length > 4 ? ` (+${problems.length - 4} more)` : ''}`);
  });

  check('script.js is loaded with defer, type="module", or before </body>', () => {
    const d = need(doc, 'index.html');
    const scripts = [...tags(d)].filter((t) => t.tag === 'script' && /(?:^|\/)script\.js(?:[?#]|$)/i.test(t.attrs.get('src') || ''));
    assert(scripts.length > 0, 'no <script src="script.js"> tag found');
    const bodyOpen = d.search(/<body(?=[\s>])/i);
    const bodyClose = d.toLowerCase().lastIndexOf('</body');
    const ok = scripts.some((t) => {
      if (t.attrs.has('defer')) return true;
      if ((t.attrs.get('type') || '').trim().toLowerCase() === 'module') return true;
      return bodyOpen !== -1 && t.start > bodyOpen && bodyClose !== -1 && t.start < bodyClose;
    });
    assert(ok, 'script.js is loaded in <head> without defer/module; add defer or move the tag before </body>');
  });

  // ---------------------------------------------------------------- dates
  section('Dates timeline');

  check('all 8 timeline lines appear verbatim and in order in the dates list', () => {
    const d = need(doc, 'index.html');
    let region = extractElementById(d, 'dates-list');
    let regionName = '#dates-list';
    if (!region) {
      region = extractElementById(d, 'dates');
      regionName = '#dates';
    }
    assert(region, 'neither #dates-list nor #dates exists');
    const text = normalizeText(htmlToText(region.inner));
    let from = 0;
    DATE_LINES.forEach((line, i) => {
      const at = text.indexOf(line, from);
      if (at === -1) {
        const detail = text.includes(line)
          ? 'line exists but is out of order'
          : 'line missing or formatted differently (check backslash dates, the " | " separator, straight double quotes, exact wording)';
        assert(false, `line ${i + 1}/8 in ${regionName}: ${detail}: ${line}`);
      }
      from = at + line.length;
    });
  });

  // ---------------------------------------------------------------- fonts
  section('Fonts - monospace everywhere');

  let cssBody = null;
  let cssVars = new Map();
  if (css !== null) {
    const split = splitFontFaces(css);
    cssBody = split.body;
    cssVars = collectCssVars(cssBody);
  }

  check('styles.css sets monospace fonts only (outside @font-face)', () => {
    const c = need(cssBody, 'styles.css');
    const { bad, count } = findNonMonoFonts(c, cssVars);
    assert(count > 0, 'no font-family (or font shorthand) declaration found in styles.css - cannot confirm monospace');
    assert(bad.length === 0, `non-monospace declaration(s): ${bad.slice(0, 4).join('; ')}${bad.length > 4 ? ` (+${bad.length - 4} more)` : ''}. Use a "Mono" family or a monospace fallback`);
  });

  check('inline style attributes in index.html do not use non-monospace fonts', () => {
    const d = need(doc, 'index.html');
    const bad = [];
    for (const t of tags(d)) {
      const style = t.attrs.get('style');
      if (!style) continue;
      for (const b of findNonMonoFonts(style, cssVars).bad) bad.push(`<${t.tag} style="${truncate(style, 50)}"> -> ${b}`);
    }
    assert(bad.length === 0, `non-monospace inline font(s): ${bad.slice(0, 4).join('; ')}`);
  });

  check('script.js does not set a non-monospace font', () => {
    const j = need(js, 'script.js');
    const bad = [];
    const consider = (raw) => {
      const value = String(raw).replace(/!important/gi, '').trim();
      if (!value || value.includes('${')) return;
      if (!isMonospace(value)) bad.push(value);
    };
    for (const m of j.matchAll(/fontFamily\s*[:=]\s*(["'`])([^"'`]+)\1/g)) consider(m[2]);
    for (const m of j.matchAll(/setProperty\(\s*["'`]font-family["'`]\s*,\s*(["'`])([^"'`]+)\1/g)) consider(m[2]);
    for (const m of j.matchAll(/["'`][^"'`]*font-family\s*:\s*([^"'`;{}]+)/gi)) consider(m[1]);
    assert(bad.length === 0, `script.js sets non-monospace font(s): ${bad.slice(0, 4).join('; ')}`);
  });

  check('no external font or stylesheet dependencies in index.html', () => {
    const d = need(doc, 'index.html');
    const bad = [];
    for (const t of tags(d)) {
      if (t.tag !== 'link') continue;
      const href = (t.attrs.get('href') || '').trim();
      const rel = (t.attrs.get('rel') || '').trim().toLowerCase();
      if (!isExternalUrl(href)) continue;
      const runtimeRel = /\b(?:stylesheet|preload|preconnect|dns-prefetch|modulepreload)\b/.test(rel);
      const fontHost = /fonts\.(?:googleapis|gstatic|bunny)\.net|fonts\.cdnfonts\.com|use\.typekit\.net|use\.fontawesome\.com|cdn\.jsdelivr\.net\/npm\/@fontsource/i.test(href);
      if (runtimeRel || fontHost) bad.push(`<link rel="${rel}" href="${truncate(href, 70)}">`);
    }
    for (const m of d.matchAll(/@import\s+(?:url\(\s*)?["']?\s*((?:https?:)?\/\/[^"')\s]+)/gi)) bad.push(`@import ${truncate(m[1], 70)}`);
    assert(bad.length === 0, `external runtime dependency (host fonts/styles locally): ${bad.slice(0, 3).join('; ')}`);
  });

  check('styles.css has no external @import', () => {
    const c = need(css, 'styles.css');
    const bad = [...c.matchAll(/@import\s+(?:url\(\s*)?["']?\s*((?:https?:)?\/\/[^"')\s]+)/gi)].map((m) => truncate(m[1], 70));
    assert(bad.length === 0, `external @import: ${bad.slice(0, 3).join(', ')}`);
  });

  // ---------------------------------------------------------------- marquee
  section('Marquee animation');

  const keyframeNames = (c) => [...c.matchAll(/@keyframes\s+([A-Za-z_][\w-]*)/g)].map((m) => m[1]);

  check('styles.css defines at least one @keyframes rule', () => {
    const c = need(css, 'styles.css');
    assert(keyframeNames(c).length > 0, 'no @keyframes rule found in styles.css');
  });

  check('styles.css applies an animation that uses a defined @keyframes name', () => {
    const c = need(css, 'styles.css');
    const names = keyframeNames(c);
    assert(names.length > 0, 'no @keyframes rule found in styles.css');
    const values = [...c.matchAll(/(?<![-\w])animation(?:-name)?\s*:\s*([^;{}]+)/gi)].map((m) => m[1]);
    assert(values.length > 0, 'no animation / animation-name declaration found in styles.css');
    const uses = values.some((v) => /var\(/i.test(v) || names.some((n) => new RegExp(`(?<![\\w-])${escapeRe(n)}(?![\\w-])`).test(v)));
    assert(uses, `animation declaration(s) [${values.slice(0, 3).map((v) => truncate(v, 40)).join('; ')}] do not reference any @keyframes name (${names.join(', ')})`);
  });

  check('styles.css has a prefers-reduced-motion block that disables animations', () => {
    const c = need(css, 'styles.css');
    const m = c.match(/@media[^{]*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)[^{]*\{/i);
    assert(m, 'no @media (prefers-reduced-motion: reduce) block found in styles.css');
    let i = m.index + m[0].length;
    let depth = 1;
    while (i < c.length && depth > 0) {
      if (c[i] === '{') depth++;
      else if (c[i] === '}') depth--;
      i++;
    }
    const body = c.slice(m.index + m[0].length, Math.max(m.index + m[0].length, i - 1));
    assert(/animation[^;{}]*\b(?:none|paused|0(?:\.\d+)?m?s)\b/i.test(body), 'prefers-reduced-motion block does not turn animations off (expected e.g. animation: none or animation-play-state: paused)');
  });

  // ---------------------------------------------------------------- CTA / script
  section('Button and script behaviour');

  check('script.js wires #dates-button (or scrolls to #dates)', () => {
    const j = need(js, 'script.js');
    assert(/dates-button|scrollIntoView|scrollTo\b/.test(j), 'script.js mentions none of: dates-button, scrollIntoView, scrollTo');
  });

  check('script.js passes node --check', () => {
    need(js, 'script.js');
    const res = spawnSync(process.execPath, ['--check', abs('script.js')], { encoding: 'utf8' });
    assert(!res.error, `could not run node --check: ${res.error ? res.error.message : 'unknown error'}`);
    assert(res.status === 0, `syntax error: ${(res.stderr || res.stdout || '').trim().split(/\r?\n/).slice(0, 4).join(' | ') || 'node --check failed'}`);
  });

  // ---------------------------------------------------------------- rabbit assets
  section('Rabbit images and credits');

  for (const rel of RABBIT_FILES) {
    check(`${rel} is a JPEG larger than 10 KB`, () => {
      const p = abs(rel);
      let st;
      try {
        st = fs.statSync(p);
      } catch {
        assert(false, 'file is missing');
      }
      assert(st.isFile(), 'not a regular file');
      assert(st.size > 10 * 1024, `file is ${st.size} bytes (expected > 10240); looks like a placeholder or an error page`);
      let head = Buffer.alloc(0);
      let fd;
      try {
        fd = fs.openSync(p, 'r');
        const buf = Buffer.alloc(3);
        const n = fs.readSync(fd, buf, 0, 3, 0);
        head = buf.subarray(0, n);
      } catch (e) {
        assert(false, `cannot read file: ${e.message}`);
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
      }
      const hex = [...head].map((b) => b.toString(16).padStart(2, '0')).join(' ');
      assert(head.length === 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff, `not a JPEG (first bytes: ${hex || 'none'}, expected ff d8 ff)`);
    });
  }

  const creditsText = readText('assets/rabbits/credits.json');
  let credits = null;
  let creditsError = null;
  if (creditsText !== null) {
    try {
      const parsed = JSON.parse(creditsText);
      if (Array.isArray(parsed)) credits = parsed;
      else if (parsed && Array.isArray(parsed.images)) credits = parsed.images;
      else creditsError = 'top-level JSON is neither an array nor an object with an "images" array';
    } catch (e) {
      creditsError = `invalid JSON: ${e.message}`;
    }
  }

  const needCredits = () => {
    need(creditsText, 'assets/rabbits/credits.json');
    assert(credits !== null, creditsError || 'unexpected credits.json structure');
    return credits;
  };

  check('assets/rabbits/credits.json is valid JSON with 12 entries', () => {
    const list = needCredits();
    assert(list.length === 12, `found ${list.length} entries (expected 12)`);
  });

  check('credits.json entries map to all 12 rabbit files', () => {
    const list = needCredits();
    const names = new Set(RABBIT_FILES.map((f) => path.posix.basename(f)));
    const seen = new Set();
    const problems = [];
    list.forEach((e, i) => {
      const f = e && typeof e.file === 'string' ? e.file.trim().replace(/\\/g, '/') : '';
      const base = path.posix.basename(f);
      if (!names.has(base)) {
        problems.push(`entry ${i}: file "${truncate(f || String(e && e.file), 40)}" is not rabbit-01.jpg..rabbit-12.jpg`);
        return;
      }
      seen.add(base);
    });
    const missing = [...names].filter((n) => !seen.has(n));
    if (missing.length) problems.push(`no entry for: ${missing.join(', ')}`);
    assert(problems.length === 0, problems.slice(0, 4).join('; '));
  });

  check('credits.json entries have image_url (pinimg.com), pinterest_url (pinterest.com) and non-empty alt', () => {
    const list = needCredits();
    const problems = [];
    list.forEach((e, i) => {
      const label = e && typeof e.file === 'string' && e.file.trim() ? e.file.trim() : `entry ${i}`;
      if (!e || typeof e !== 'object') {
        problems.push(`${label}: not an object`);
        return;
      }
      if (typeof e.image_url !== 'string' || !e.image_url.includes('pinimg.com')) problems.push(`${label}: image_url must be a pinimg.com URL`);
      if (typeof e.pinterest_url !== 'string' || !e.pinterest_url.includes('pinterest.com')) problems.push(`${label}: pinterest_url must be a pinterest.com URL`);
      if (typeof e.alt !== 'string' || e.alt.trim() === '') problems.push(`${label}: alt must be a non-empty string`);
    });
    assert(problems.length === 0, `${problems.slice(0, 5).join('; ')}${problems.length > 5 ? ` (+${problems.length - 5} more)` : ''}`);
  });

  // ---------------------------------------------------------------- local references
  section('Local references');

  check('every local href/src in index.html points to an existing file', () => {
    const d = need(doc, 'index.html');
    const missing = [];
    let checked = 0;
    for (const t of tags(d)) {
      for (const attr of ['href', 'src']) {
        if (!t.attrs.has(attr)) continue;
        const raw = t.attrs.get(attr);
        if (isSkippableRef(raw)) continue;
        const rel = localPathFromRef(raw);
        if (rel === null) continue;
        checked++;
        if (!isFile(rel)) missing.push(`<${t.tag} ${attr}="${truncate(raw, 50)}"> -> ${rel}`);
      }
    }
    assert(checked > 0, 'no local href/src references found in index.html (expected e.g. styles.css and script.js)');
    assert(missing.length === 0, `missing local file(s): ${missing.slice(0, 5).join('; ')}${missing.length > 5 ? ` (+${missing.length - 5} more)` : ''}`);
  });

  check('every local url(...) in styles.css points to an existing file', () => {
    const c = need(css, 'styles.css');
    const missing = [];
    for (const raw of collectCssUrls(c)) {
      if (isSkippableRef(raw)) continue;
      const rel = localPathFromRef(raw);
      if (rel === null) continue;
      if (!isFile(rel)) missing.push(`url("${truncate(raw, 50)}") -> ${rel}`);
    }
    assert(missing.length === 0, `missing local file(s): ${missing.slice(0, 5).join('; ')}${missing.length > 5 ? ` (+${missing.length - 5} more)` : ''}`);
  });

  // ---------------------------------------------------------------- README
  section('README.md');

  const readme = readText('README.md');

  check('README credits unslop (heydamir/unslop)', () => {
    const r = need(readme, 'README.md');
    assert(/heydamir\/unslop/i.test(r), 'README does not mention heydamir/unslop');
  });

  check('README mentions the CC BY 4.0 license', () => {
    const r = need(readme, 'README.md');
    assert(/CC[\s-]?BY[\s-]?4\.0/i.test(r), 'README does not mention CC BY 4.0');
  });

  check('README states the live URL https://yomayez.github.io/anna/', () => {
    const r = need(readme, 'README.md');
    assert(r.includes('https://yomayez.github.io/anna/'), 'README does not contain https://yomayez.github.io/anna/ (with trailing slash)');
  });

  check('README explains how to change the main text (main-text in index.html)', () => {
    const r = need(readme, 'README.md');
    assert(r.includes('main-text'), 'README does not mention main-text');
    assert(r.includes('index.html'), 'README does not mention index.html');
  });

  check('README mentions node scripts/verify.mjs', () => {
    const r = need(readme, 'README.md');
    assert(r.includes('node scripts/verify.mjs'), 'README does not contain "node scripts/verify.mjs"');
  });

  // ---------------------------------------------------------------- summary
  console.log('');
  console.log(`${results.pass} passed, ${results.fail} failed, ${results.skip} skipped`);
  if (results.fail > 0 || results.skip > 0) {
    console.log('RESULT: FAIL');
    process.exitCode = 1;
  } else {
    console.log('RESULT: PASS');
  }
}

try {
  main();
} catch (err) {
  console.error(`verify.mjs crashed unexpectedly: ${err && err.stack ? err.stack : err}`);
  process.exitCode = 1;
}
