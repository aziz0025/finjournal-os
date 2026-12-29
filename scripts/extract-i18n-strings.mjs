/* FinJournal OS v13.17.5 — visible-string extractor for i18n coverage.
 *
 * Walks every UI-facing source file (src/**, the Supabase Edge
 * Function sources whose messages/emails reach the user, and
 * index.html) with the Babel parser and collects:
 *   - JSX text nodes,
 *   - string literals and template/concatenation patterns
 *     (dynamic parts become {0}, {1}, … placeholders),
 * excluding contexts that are never displayed: import sources,
 * className/id/href-style attributes, object keys, comparison
 * operands, switch cases, API/storage/table/selector call
 * arguments, style-object values, and similar.
 *
 * isInvariantString() then classifies strings that must stay
 * byte-identical in every language (codes, keys, paths, CSS
 * classes, confirmation words are handled in the dictionary,
 * parser aliases, SVG path data, …). Everything else must have a
 * German entry in src/lib/i18n-de.js and a Persian entry in
 * src/lib/i18n-fa.js (recombined by src/lib/i18n-dictionary.js) —
 * tests/v13170-trilingual.test.js asserts exactly that.
 *
 * CLI: node scripts/extract-i18n-strings.mjs [--missing]
 *   prints every extracted string; --missing prints only strings
 *   without a dictionary entry and without an invariant reason.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '@babel/parser';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const EXCLUDE_ATTRS = new Set([
  'className', 'id', 'name', 'type', 'autoComplete', 'href', 'src', 'role',
  'htmlFor', 'key', 'data-testid', 'inputMode', 'pattern', 'accept',
  'method', 'encType', 'target', 'rel', 'viewBox', 'd', 'fill', 'stroke',
  'transform', 'clipPath', 'gradientUnits', 'x1', 'x2', 'y1', 'y2',
  'offset', 'stopColor', 'aria-hidden', 'aria-current', 'aria-haspopup',
  'aria-expanded', 'aria-selected', 'aria-controls', 'aria-describedby',
  'aria-labelledby', 'tabIndex', 'colSpan', 'rowSpan', 'maxLength', 'min',
  'max', 'step', 'rows', 'cols', 'lang', 'dir', 'value', 'defaultValue',
  'dataKey', 'layout', 'align', 'verticalAlign', 'strokeDasharray',
  'fontSize', 'fontWeight', 'textAnchor', 'dominantBaseline', 'shape',
  'typeKey', 'strokeWidth', 'fillOpacity', 'strokeOpacity', 'opacity',
]);
const EXCLUDE_KEYS = new Set([
  'id', 'key', 'icon', 'module', 'view', 'sub', 'route', 'path', 'url',
  'href', 'src', 'className', 'color', 'fill', 'stroke', 'dataKey',
  'action', 'method', 'mode', 'format', 'system_key', 'default_direction',
  'storage_path', 'bucket', 'table', 'column', 'code', 'error_code',
  // Translation payloads themselves (preset de/fa labels in
  // shopping.js) and preset identity keys are not source UI text.
  'de', 'fa', 'preset_key', 'slug',
  'status_code', 'type_key', 'kind_key', 'font', 'fontFamily', 'ease',
  'transition', 'transform', 'gridTemplateColumns', 'gridTemplateRows',
  'justifyContent', 'alignItems', 'textAlign', 'position', 'display',
  'overflow', 'overflowX', 'overflowY', 'whiteSpace', 'wordBreak',
  'overflowWrap', 'flexDirection', 'flexWrap', 'cursor', 'pointerEvents',
  'userSelect', 'objectFit', 'background', 'backgroundColor', 'border',
  'borderColor', 'borderTop', 'borderBottom', 'borderLeft', 'borderRight',
  'boxShadow', 'outline', 'visibility', 'opacity', 'zIndex', 'width',
  'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'margin',
  'marginTop', 'marginBottom', 'marginLeft', 'marginRight', 'padding',
  'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight', 'top',
  'bottom', 'left', 'right', 'inset', 'gap', 'rowGap', 'columnGap',
  'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'borderRadius',
  'flex', 'flexShrink', 'flexGrow', 'flexBasis', 'alignSelf', 'justifySelf',
  'gridColumn', 'gridRow', 'order', 'aspectRatio', 'resize',
  'verticalAlign', 'textDecoration', 'textTransform', 'listStyle',
  'content', 'animation', 'strokeDasharray', 'strokeWidth',
  'strokeLinecap', 'strokeLinejoin', 'fillOpacity', 'strokeOpacity',
  'stopColor', 'stopOpacity', 'offset', 'clipPath', 'mask', 'filter',
  'storageKey', 'queryKey', 'cacheKey', 'dedupe_key', 'event', 'kind',
  'status', 'role', 'direction', 'currency', 'timezone', 'symbol',
  'timeframe', 'environment', 'order_type', 'session', 'result',
]);
const EXCLUDE_CALLS = new Set([
  'api', 'apiBlob', 'apiUpload', 'fetch', 'getItem', 'setItem',
  'removeItem', 'querySelector', 'querySelectorAll', 'getElementById',
  'addEventListener', 'removeEventListener', 'dispatchEvent', 'includes',
  'startsWith', 'endsWith', 'indexOf', 'lastIndexOf', 'match', 'test',
  'replace', 'split', 'join', 'from', 'table', 'storage', 'channel',
  'on', 'off', 'emit', 'log', 'warn', 'error', 'info', 'debug', 'assert',
  'equal', 'deepEqual', 'ok', 'has', 'get', 'set', 'delete', 'add',
  'createElement', 'setAttribute', 'getAttribute', 'removeAttribute',
  'classList', 'closest', 'matches', 'scrollTo', 'open', 'assign',
  'replaceState', 'pushState', 'setProperty', 'getPropertyValue',
  'toLocaleString', 'toLocaleDateString', 'DateTimeFormat',
  'NumberFormat', 'Collator', 'Segmenter', 'PluralRules',
  'RelativeTimeFormat', 'ListFormat', 'DisplayNames', 'select', 'eq',
  'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'is', 'order', 'limit', 'range',
  'insert', 'update', 'upsert', 'rpc', 'invoke', 'upload', 'download',
  'list', 'remove', 'createSignedUrl', 'getPublicUrl', 'subscribe',
  'signInWithPassword', 'signUp', 'cx', 'cls', 'classNames',
  'getContext', 'measureText', 'createLinearGradient', 'addColorStop',
]);

function calleeName(c) {
  if (!c) return '';
  if (c.type === 'Identifier') return c.name;
  if (c.type === 'MemberExpression') return c.property?.name || c.property?.value || '';
  return '';
}

function patternOf(node) {
  let idx = 0;
  let out = '';
  let hasStr = false;
  function rec(n) {
    if (!n) return false;
    if (n.type === 'StringLiteral') { out += n.value; hasStr = true; return true; }
    if (n.type === 'TemplateLiteral') {
      n.quasis.forEach((q, i) => {
        out += q.value.cooked ?? q.value.raw;
        hasStr = true;
        if (i < n.expressions.length) out += `{${idx++}}`;
      });
      return true;
    }
    if (n.type === 'BinaryExpression' && n.operator === '+') {
      return rec(n.left) && rec(n.right);
    }
    if (n.type === 'NumericLiteral') { out += String(n.value); return true; }
    out += `{${idx++}}`;
    return true;
  }
  if (!rec(node) || !hasStr) return null;
  return out;
}

function contextExcluded(node, parent) {
  if (!parent) return false;
  if (parent.type === 'JSXAttribute' && EXCLUDE_ATTRS.has(parent.name?.name)) return true;
  if (parent.type === 'ObjectProperty' && parent.value === node && !parent.computed
    && EXCLUDE_KEYS.has(parent.key?.name || parent.key?.value)) return true;
  if (parent.type === 'BinaryExpression'
    && ['===', '!==', '==', '!=', '<', '>', '<=', '>=', 'in', 'instanceof'].includes(parent.operator)) return true;
  if (parent.type === 'CallExpression' && parent.arguments?.includes(node)
    && EXCLUDE_CALLS.has(calleeName(parent.callee))) return true;
  if (['ImportDeclaration', 'ExportAllDeclaration'].includes(parent.type)) return true;
  if (parent.type === 'ExportNamedDeclaration' && parent.source === node) return true;
  if (parent.type === 'MemberExpression' && parent.computed && parent.property === node) return true;
  if (parent.type === 'SwitchCase' && parent.test === node) return true;
  return false;
}

function visit(node, parent, file, add) {
  if (!node || typeof node !== 'object') return;
  const type = node.type;
  if (type === 'JSXText') add(node.value, file, 'jsxtext');
  const isConcat = type === 'BinaryExpression' && node.operator === '+';
  const parentIsConcat = parent && parent.type === 'BinaryExpression' && parent.operator === '+';
  if ((isConcat && !parentIsConcat) || type === 'TemplateLiteral') {
    if (!contextExcluded(node, parent)) {
      const p = patternOf(node);
      if (p) add(p, file, type === 'TemplateLiteral' ? 'template' : 'concat');
    }
    if (type === 'TemplateLiteral') {
      node.expressions.forEach((e) => visit(e, node, file, add));
      return;
    }
    const recParts = (n) => {
      if (n.type === 'BinaryExpression' && n.operator === '+') {
        recParts(n.left); recParts(n.right);
      } else if (n.type === 'TemplateLiteral') {
        n.expressions.forEach((e) => visit(e, n, file, add));
      } else if (n.type !== 'StringLiteral') {
        visit(n, node, file, add);
      }
    };
    recParts(node);
    return;
  }
  if (type === 'StringLiteral') {
    let excluded = contextExcluded(node, parent) || parentIsConcat;
    if (parent) {
      if (parent.type === 'ObjectProperty' && parent.key === node && !parent.computed) excluded = true;
      if ((parent.type === 'ObjectMethod' || parent.type === 'ClassMethod')
        && parent.key === node) excluded = true;
      if (parent.type === 'VariableDeclarator'
        && /^(CSS|STYLE|CLASS|SELECTOR|KEY|STORAGE|BUCKET|TABLE|ROUTE|PATH|URL|API)/.test(parent.id?.name || '')) excluded = true;
      if (parent.type === 'AssignmentExpression'
        && parent.left?.type === 'MemberExpression'
        && ['className', 'id', 'href', 'src', 'value'].includes(parent.left.property?.name)) excluded = true;
      // TypeScript type positions are never displayed.
      if (/Type$/.test(parent.type) || parent.type === 'TSLiteralType') excluded = true;
    }
    if (!excluded) add(node.value, file, 'string');
    return;
  }
  for (const k of Object.keys(node)) {
    if (['loc', 'start', 'end', '__clone', 'typeAnnotation'].includes(k)) continue;
    const v = node[k];
    if (Array.isArray(v)) {
      v.forEach((c) => { if (c && typeof c === 'object' && c.type) visit(c, node, file, add); });
    } else if (v && typeof v === 'object' && v.type) {
      visit(v, node, file, add);
    }
  }
}

function walkDir(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkDir(p, out);
    else if (/\.(jsx?|tsx?)$/.test(e.name)) out.push(p);
  }
  return out;
}

export function sourceFiles(root = ROOT) {
  const files = [
    ...walkDir(path.join(root, 'src')),
    ...walkDir(path.join(root, 'supabase/functions')),
  ].filter((f) => !f.endsWith('src/lib/i18n-dictionary.js')
    && !f.endsWith('src/lib/i18n-de.js')
    && !f.endsWith('src/lib/i18n-fa.js')
    // The Persian PDF typeface: font data, no text.
    && !f.endsWith('src/lib/pdf-font-fa.js')
    // Generated verbatim from src/lib/smc.js + signals.js (already scanned).
    && !f.endsWith('supabase/functions/_shared/market-smc.ts'));
  return files.sort();
}

export function extractVisibleStrings(root = ROOT) {
  const found = new Map();
  const add = (s, file, kind) => {
    if (typeof s !== 'string') return;
    const clean = s.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    if (!found.has(clean)) found.set(clean, new Set());
    found.get(clean).add(`${path.relative(root, file)}:${kind}`);
  };
  for (const file of sourceFiles(root)) {
    const code = fs.readFileSync(file, 'utf8');
    const ast = parse(code, {
      sourceType: 'module',
      plugins: ['jsx', 'typescript'],
      errorRecovery: true,
    });
    visit(ast.program, null, file, add);
  }
  // index.html: title, meta description, noscript.
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  for (const m of html.matchAll(/<title>([^<]+)<\/title>|<noscript>([^<]+)<\/noscript>|name="description" content="([^"]+)"/g)) {
    add(m[1] || m[2] || m[3], path.join(root, 'index.html'), 'html');
  }
  return [...found.entries()]
    .map(([s, src]) => ({ s, src: [...src].sort() }))
    .sort((a, b) => a.s.localeCompare(b.s));
}

/* Strings that stay identical in EN/DE/FA by design. Each rule is
 * narrow and named; anything not matching must be translated. */
const APPROVED_INVARIANTS = new Set([
  'FinJournal OS', 'FJ', 'Supabase', 'Telegram', 'MetaTrader', 'IG',
  'XAUUSD', 'EURUSD', 'BTCUSD', 'GBPUSD', 'US30', 'NAS100', 'Helvetica',
  'Helvetica-Bold', 'Inter', 'English', 'Deutsch', 'فارسی', 'DELETE',
  'RESTORE', 'UTC', 'CET', 'CEST', 'PDF', 'CSV', 'SMTP', 'Resend',
  'Gmail', 'GitHub', 'Supabase Edition', 'Europe/Berlin',
  // IG market-search / name-matching strings (never UI text):
  'EN.D.CL.Month1.IP', 'US Crude', 'Crude Oil', 'oil - us',
]);

export function invariantReason(s) {
  if (APPROVED_INVARIANTS.has(s)) return 'approved proper name / code';
  if (!/[A-Za-zÀ-ÿ]/.test(s)) return 'no letters';
  if (/^[A-Z0-9_./:+\- ]+$/.test(s) && s.split(' ').length <= 3) return 'code / abbreviation';
  if (/^[a-z][a-z0-9_-]*$/.test(s)) return 'single lowercase token (key/enum/parser alias)';
  if (/^[a-z]+([A-Z][a-z]+)+$/.test(s)) return 'camelCase identifier';
  if (/^[a-z0-9]+([._:/-][a-z0-9]+)+$/.test(s)) return 'dotted/slashed key';
  // A leading ". " is a sentence fragment (". Saving and Debt …"),
  // not a path: only ./ ../ .class{ .ext, forms are exempt.
  if (/^(\/|\.\.?\/|\.[a-z][\w-]*(\{|,|\.)|#[a-zA-Z/]|https?:|wss?:|data:|blob:|mailto:)/.test(s)) return 'path / URL / selector';
  if (/^#[0-9a-fA-F]{3,8}$/.test(s)) return 'colour';
  if (/\.(js|jsx|css|json|csv|pdf|png|jpe?g|svg|zip|html|txt|tsv|webmanifest)$/i.test(s)
    && !s.includes(' ')) return 'file name';
  // Real SQL only: UI copy such as "Delete all transactions",
  // "Create your account" or "Select all" is translatable text,
  // never SQL, and must reach the dictionaries.
  if (/^select\s+[\s\S]+\sfrom\s/i.test(s)
    || /^insert\s+into\s/i.test(s)
    || /^update\s+\S+\s+set\s/i.test(s)
    || /^delete\s+from\s/i.test(s)
    || /^(create|alter|drop)\s+(or\s+replace\s+)?(unique\s+)?(table|index|policy|function|trigger|view|schema|type|extension|sequence|role)\b/i.test(s)
    || /^(grant|revoke)\s+[\s\S]+\s(on|to|from)\s/i.test(s)) return 'SQL';
  if (/^[a-z][a-z0-9-]*([ ][a-z][a-z0-9-]*)+$/.test(s)) return 'CSS class list';
  if (/^[MLHVCSQTAZmlhvcsqtaz0-9 .,-]+$/.test(s) && /\d/.test(s)
    && /[MLHVCSQTAZ]/.test(s)) return 'SVG path data';
  if (/^[a-z]{2}-[A-Z]{2}(-u-[a-z-]+)?$/.test(s)) return 'locale code';
  if (/^[a-z]+\/[a-z0-9.+-]+$/i.test(s)) return 'MIME type';
  if (/^&?[a-z_]+=[^ ]*$/.test(s)) return 'query string';
  if (/\\[dwsb]|\[\^|\.\*|\(\?/.test(s)) return 'regular expression';
  if (/^[A-Za-z]+\/[A-Za-z_]+$/.test(s) && s.includes('_')) return 'timezone id';

  if (/^__[a-z]+__$/.test(s)) return 'sentinel value';
  if (/^ustar\u0000$/.test(s)) return 'archive format magic';
  if (/^\?[\w=&-]+$/.test(s)) return 'query string';
  if (/^(\[[\w-]+(="[^"]*")?\]|\.[\w-]+)(,\s*(\[[\w-]+(="[^"]*")?\]|\.[\w-]+))*$/.test(s)) return 'CSS selector';
  if (/^<<\s*\//.test(s)) return 'PDF dictionary';
  if (/^[a-z_]+(,[a-z_]+)+$/.test(s)) return 'column list';
  if (/^[a-z]+\/[a-z0-9.+-]+;\s*charset=/i.test(s)) return 'MIME type with charset';
  if (/^[a-z][a-z0-9_-]*([ ][a-z][a-z0-9_-]*)+$/.test(s)
    && s.includes('_')) return 'CSS class list with underscores';
  if (/^FinJournal OS <[\w.+-]+@[\w.-]+>$/.test(s)) return 'sender identity';
  if (/&&|!==|===/.test(s) && !/[.!?:]$/.test(s.trim())) return 'code fragment in JSX text';
  if (/^<[\w\s="':;.#%(),/-]+>$/.test(s) && s.includes('style=')) return 'HTML template fragment';

  if (/^&[a-z]+;$/.test(s)) return 'HTML entity';
  if (/^\{\d+\} beginbfchar \{\d+\} endbfchar$/.test(s)) return 'PDF syntax';
  if (/^@media print\{@page\{/.test(s) || s === ', persian') return 'CSS';
  if (/^=\?UTF-8\?B\?\{\d+\}\?=$/.test(s) || /^\{\d+\}; charset="utf-8"$/.test(s)) return 'email syntax';
  if (/^%PDF-/.test(s) || /^\[\] [\d.]+ d$/.test(s)) return 'PDF syntax';
  if (s.startsWith('<') && s.includes('>')) {
    const textOnly = s.replace(/<[^>]*>/g, ' ')
      .replace(/\{\d+\}/g, ' ').replace(/FinJournal OS/g, ' ').trim();
    if (!/[A-Za-z]{2,}/.test(textOnly)) return 'HTML template, labels are placeholders';
  }
  // Already-localised Edge Function copy (account emails, Telegram):
  // Persian-script strings and German sentences are translations,
  // not English source. English UI text that merely mentions
  // فارسی/Deutsch still has mostly Latin letters and stays.
  const faChars = (s.match(/[\u0600-\u06FF]/g) || []).length;
  const latinChars = (s.match(/[A-Za-z]/g) || []).length;
  if (faChars > 0 && faChars >= latinChars) return 'already Persian';
  if (/\b(Sie|Ihre|Ihren|Ihrem|und|der|die|das|den|nicht|wurde|werden|können|E-Mail|Kontoanfrage|Testbenachrichtigung)\b/.test(s)
    && /[äöüÄÖÜß]/.test(s)) return 'already German';

  if (/^[a-z][a-z0-9-]*([ ][a-z][a-z0-9-]*)*-\{\d+\}$/.test(s)) return 'CSS class template';
  if (/^\{\d+\}\.[a-z-]+$/.test(s)) return 'preset-key template';
  if (/^[A-Z][a-z]+([A-Z][a-z]+)+$/.test(s)) return 'component / error name';
  if (/^[a-z]+\/$/.test(s)) return 'storage path prefix';
  if (/^[a-z-]+(, [a-z-]+)+$/.test(s)) return 'header list';
  if (/^(card|badge|cal-day|cat-row|drop-zone|filter-btn|heat-cell|statement-preview|table-wrap)\b.*\{\d+\}/.test(s)) return 'CSS class template';
  if (/^input, textarea,/.test(s)) return 'CSS selector';
  if (/^\[aria-selected="true"\], \.section-nav-chip\.active$/.test(s)) return 'CSS selector';
  if (/^\[placeholder\], \[title\], \[aria-label\], \[alt\], \[data-label\], optgroup\[label\]$/.test(s)) return 'CSS selector';
  if (/^\[contenteditable="true"\], \[data-no-translate\], \.no-translate, script, style, code, pre$/.test(s)) return 'CSS selector';
  if (/^\((min|max)-width: \d+px\)( and \(pointer: (fine|coarse)\))?$/.test(s)) return 'CSS media query';
  if (/^\(prefers-reduced-motion: (reduce|no-preference)\)$/.test(s)) return 'CSS media query';
  if (/^[a-z][a-z0-9-]*([ ][a-z][a-z0-9-]*)* (is-)?\{\d+\}$/.test(s)) return 'CSS class template';
  if (/^([a-z][a-z0-9-]* )*[a-z][a-z0-9-]*\{\d+\}(\{\d+\})?$/.test(s)) return 'CSS class template';
  if (/^[a-z][a-z0-9-]*([ ][a-z][a-z0-9-]*)*( ?\{\d+\})+$/.test(s)) return 'CSS class template';
  if (/^[\w./-]+\?url$/.test(s)) return 'bundler import path';
  if (/^rgba?\([\d., ]+\)$/.test(s)) return 'colour';
  if (/^[\d.]+(px)?( [\d.]+(px)?){1,3}$/.test(s)) return 'CSS box value';
  if (/^q [\d.]+ 0 0 [\d.]+ \{\d+\} \{\d+\} cm \/Im\{\d+\} Do Q$/.test(s)) return 'PDF image placement';
  if (/^[\w-]+@[\w.-]+$/.test(s)) return 'email-shaped example';
  if (/^(you@example\.com|000000|••••••••)$/.test(s)) return 'format example';

  // Short dynamic patterns: only genuinely non-linguistic templates
  // are invariant. A pattern containing a real UI word (Hello {0},
  // Page {0} of {1}, {0} deleted.) must have a dictionary entry.
  if (s.includes('{')) {
    const words = s.replace(/\{\d+\}/g, ' ').match(/[A-Za-zÀ-ÿ]+/g) || [];
    const unitWords = new Set(['B', 'h', 'm', 's', 'd', 'l', 'k', 'M', 'R',
      'px', 'obj', 'rg', 'RG', 'Tf', 'Tc', 'Td', 'Tj', 'ET', 'BT', 'cm',
      'Do', 're', 'stream', 'endstream', 'xref', 'trailer', 'Size',
      'Root', 'Info', 'startxref', 'EOF', 'Length', 'Type', 'Catalog',
      'Pages', 'Kids', 'Count', 'Page', 'Parent', 'MediaBox', 'Resources',
      'Font', 'F1', 'F2', 'XObject', 'Subtype', 'Image', 'Width', 'Height',
      'ColorSpace', 'DeviceRGB', 'BitsPerComponent', 'Filter', 'DCTDecode',
      'MAE', 'MFE', 'RR', 'SL', 'TP', 'UTC', 'ISO', 'dd', 'mmm', 'yyyy',
      'HH', 'mm', 'Europe', 'Berlin', 'rotate', 'url']);
    if (words.every((w) => w.length === 1 || unitWords.has(w))) {
      return 'pattern without UI words';
    }
    if (/^(<<|BT |xref |trailer |q \{|rotate\(|url\(#)/.test(s)) return 'PDF / CSS syntax pattern';
    if (/^[a-z][a-z0-9_-]*([ :\/-][a-z0-9_-]+)*[:\/-]\{\d+\}/.test(s)
      && !s.includes(' ')) return 'key / storage pattern';
    if (/^[a-z][a-z0-9-]*\{\d+\}$/.test(s)) return 'CSS class / key pattern';
    if (/^\[\[FJ-[A-Z-]+ \{0\}\]\]$/.test(s)) return 'sentinel pattern';
    if (/^Bearer \{0\}$/.test(s)) return 'auth header pattern';
    if (/^Hallo \{0\},$/.test(s)) return 'already German';
    if (/^[a-z]+_\{0\}$/.test(s)) return 'rate-limit key pattern';
    if (/^(month-btn|month-picker|picker-day) /.test(s)) return 'CSS class template';
    if (/^(from_account_id\.eq\.|host=\{0\} port=|screenshot\.|signed_amount:)/.test(s)) return 'query / parser pattern';
    if (/^\{0\}-(actual|net|planned|to-\{1\})$/.test(s)) return 'chart key / filename pattern';
    if (/^\{0\}(:none|ies)$/.test(s)) return 'key / plural fragment pattern';
  }
  return null;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const entries = extractVisibleStrings();
  if (process.argv.includes('--missing')) {
    const { I18N_ENTRIES } = await import('../src/lib/i18n-dictionary.js');
    const have = new Set(I18N_ENTRIES.map(([en]) => en));
    const missing = entries.filter((e) => !have.has(e.s) && !invariantReason(e.s));
    for (const e of missing) console.log(JSON.stringify(e.s), '\t', e.src.slice(0, 3).join(','));
    console.error(`${missing.length} missing of ${entries.length} extracted`);
    process.exitCode = missing.length ? 1 : 0;
  } else {
    for (const e of entries) {
      console.log(JSON.stringify(e.s), '\t', invariantReason(e.s) || 'TRANSLATE',
        '\t', e.src.slice(0, 3).join(','));
    }
    console.error(`${entries.length} extracted strings`);
  }
}
