/**
 * envdiff — .env parser
 *
 * A small, dependency-free parser that understands the common dotenv syntax:
 *
 *   # full-line comment
 *   KEY=value
 *   export KEY=value
 *   KEY="double quoted, supports \n \t \" \\ escapes and multiple lines"
 *   KEY='single quoted, taken literally'
 *   KEY=value # inline comment (needs whitespace before the "#")
 *
 * Every entry remembers the line it starts on (1-based) so that later stages
 * can point users at the exact spot without ever printing the value itself.
 * Comments that sit directly above a key (or inline after it) are kept on the
 * entry because `.env.example` files use them for schema annotations.
 */

import { readFileSync } from 'node:fs';

const KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]*$/;
const ESCAPES = { n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' };

/**
 * @typedef {Object} Entry
 * @property {string} key
 * @property {string} value      Parsed value (never log this!)
 * @property {number} line       1-based line where the entry starts
 * @property {number} endLine    1-based line where the entry ends (multiline values)
 * @property {boolean} quoted    Whether the value was wrapped in quotes
 * @property {string[]} comments Comment lines directly above + inline comment
 *
 * @typedef {{ line: number, message: string }} Problem
 */

/**
 * Parse .env source text.
 * Never throws on malformed content: problems are collected and returned.
 *
 * @param {string} source
 * @returns {{ entries: Entry[], errors: Problem[], warnings: Problem[] }}
 */
export function parse(source) {
  const lines = String(source).replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  const entries = [];
  const errors = [];
  const warnings = [];
  const firstSeen = new Map();

  // Comment lines collected since the last blank line / entry.
  let pending = [];
  let i = 0;

  while (i < lines.length) {
    const lineNo = i + 1;
    const text = lines[i].trimStart();

    if (text.trim() === '') {
      pending = []; // a blank line detaches earlier comments from the next key
      i++;
      continue;
    }

    if (text.startsWith('#')) {
      pending.push(text.slice(1).trim());
      i++;
      continue;
    }

    const declaration = text.replace(/^export\s+/, '');
    const eq = declaration.indexOf('=');

    if (eq === -1) {
      errors.push({ line: lineNo, message: 'Expected KEY=VALUE (no "=" found)' });
      pending = [];
      i++;
      continue;
    }

    const key = declaration.slice(0, eq).trim();
    if (!KEY_RE.test(key)) {
      // The text is deliberately not echoed back: it could be part of a secret.
      errors.push({
        line: lineNo,
        message: 'Invalid key name (use letters, digits, "_", "." or "-"; must not start with a digit)',
      });
      pending = [];
      i++;
      continue;
    }

    const result = readValue(lines, i, declaration.slice(eq + 1).trimStart());
    if (result.error) {
      errors.push({ line: lineNo, message: result.error });
      pending = [];
      i++; // resume right after the broken line
      continue;
    }

    const comments = [...pending];
    if (result.comment) comments.push(result.comment);
    pending = [];

    if (firstSeen.has(key)) {
      warnings.push({
        line: lineNo,
        message: `Duplicate key ${key} (first defined on line ${firstSeen.get(key)}); the last one wins`,
      });
    } else {
      firstSeen.set(key, lineNo);
    }

    entries.push({
      key,
      value: result.value,
      line: lineNo,
      endLine: result.endIdx + 1,
      quoted: result.quoted,
      comments,
    });
    i = result.endIdx + 1;
  }

  return { entries, errors, warnings };
}

/** Read and parse a file from disk. Throws the underlying fs error if unreadable. */
export function parseFile(path) {
  return parse(readFileSync(path, 'utf8'));
}

/** Build a key → entry map. If a key is duplicated, the last definition wins. */
export function toMap(entries) {
  const map = new Map();
  for (const entry of entries) map.set(entry.key, entry);
  return map;
}

/**
 * Read the value that starts at `raw` (text after the "=") on line `startIdx`.
 * Quoted values may continue over several lines.
 */
function readValue(lines, startIdx, raw) {
  const quote = raw[0];

  if (quote === '"' || quote === "'") {
    let buf = '';
    let idx = startIdx;
    let text = raw.slice(1);

    for (;;) {
      for (let j = 0; j < text.length; j++) {
        const ch = text[j];

        if (quote === '"' && ch === '\\' && j + 1 < text.length) {
          const next = text[j + 1];
          buf += next in ESCAPES ? ESCAPES[next] : ch + next;
          j++;
          continue;
        }

        if (ch === quote) {
          const after = text.slice(j + 1).trim();
          if (after === '') return { value: buf, quoted: true, comment: '', endIdx: idx };
          if (after.startsWith('#')) {
            return { value: buf, quoted: true, comment: after.slice(1).trim(), endIdx: idx };
          }
          return { error: 'Unexpected characters after closing quote' };
        }

        buf += ch;
      }

      // Reached the end of the line without a closing quote: continue below.
      idx++;
      if (idx >= lines.length) {
        return { error: `Unterminated ${quote} quote (the value starts on this line)` };
      }
      buf += '\n';
      text = lines[idx];
    }
  }

  // Unquoted: an inline comment starts at "#" preceded by whitespace (or at the very start).
  const m = /(^|\s)#/.exec(raw);
  if (m) {
    return {
      value: raw.slice(0, m.index).trim(),
      quoted: false,
      comment: raw.slice(m.index + m[0].length).trim(),
      endIdx: startIdx,
    };
  }
  return { value: raw.trim(), quoted: false, comment: '', endIdx: startIdx };
}
