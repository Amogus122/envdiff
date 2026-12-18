/**
 * envdiff — output formatting (human-readable and JSON)
 */

import { summarize } from './diff.js';

const CODES = { bold: 1, dim: 2, red: 31, green: 32, yellow: 33, cyan: 36 };

/** Returns an object of style functions; they are no-ops when color is disabled. */
export function createStyler(enabled) {
  const wrap = (code) => (text) => (enabled ? `\u001b[${code}m${text}\u001b[0m` : String(text));
  return Object.fromEntries(Object.entries(CODES).map(([name, code]) => [name, wrap(code)]));
}

/**
 * Decide whether to emit ANSI colors.
 * Honors --no-color, NO_COLOR (https://no-color.org), FORCE_COLOR, TERM=dumb and TTY detection.
 */
export function shouldUseColor({ env = {}, isTTY = false, flag } = {}) {
  if (flag === false) return false;
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '' && env.FORCE_COLOR !== '0') return true;
  if (env.TERM === 'dumb') return false;
  return Boolean(isTTY);
}

/** Machine-readable report for CI. Contains key names and line numbers only. */
export function formatJson(report, { examplePath, targetPath, strict }) {
  const { errors, warnings } = summarize(report, strict);
  return JSON.stringify(
    {
      ok: errors === 0,
      strict: Boolean(strict),
      example: examplePath,
      target: targetPath,
      summary: {
        errors,
        warnings,
        missing: report.missing.length,
        extra: report.extra.length,
        empty: report.empty.length,
        invalid: report.invalid.length,
      },
      missing: report.missing,
      extra: report.extra,
      empty: report.empty,
      invalid: report.invalid,
      schemaWarnings: report.schemaWarnings,
      parseErrors: report.parseErrors,
      parseWarnings: report.parseWarnings,
    },
    null,
    2
  );
}

/** Human-readable report. */
export function formatText(report, { examplePath, targetPath, strict, color = false }) {
  const s = createStyler(color);
  const out = [];
  const { errors, warnings } = summarize(report, strict);

  out.push(`${s.bold('envdiff')} ${s.dim('·')} ${targetPath} ${s.dim('vs')} ${examplePath}`, '');

  const softKind = strict ? 'error' : 'warn';

  // Each row is [label, location, note]; the label column is padded for alignment.
  const section = (kind, title, rows) => {
    if (rows.length === 0) return;
    const mark = kind === 'error' ? s.red('✖') : s.yellow('⚠');
    const paint = kind === 'error' ? s.red : s.yellow;
    out.push(`${mark} ${paint(s.bold(`${title} (${rows.length})`))}`);
    const width = Math.max(...rows.map((r) => r[0].length));
    for (const [label, location, note] of rows) {
      const tail = [location && s.dim(location), note].filter(Boolean).join('  ');
      out.push(`    ${s.cyan(label.padEnd(width))}  ${tail}`.trimEnd());
    }
    out.push('');
  };

  section('error', 'Syntax errors', [
    ...report.parseErrors.example.map((p) => [`${examplePath}:${p.line}`, '', p.message]),
    ...report.parseErrors.target.map((p) => [`${targetPath}:${p.line}`, '', p.message]),
  ]);

  section('error', `Missing keys — defined in ${examplePath}, absent from ${targetPath}`,
    report.missing.map((m) => [m.key, `${examplePath}:${m.line}`, '']));

  section('error', 'Invalid values',
    report.invalid.map((v) => [v.key, `${targetPath}:${v.line}`, `${v.message} (value hidden)`]));

  section(softKind, 'Empty values',
    report.empty.map((e) => [e.key, `${targetPath}:${e.line}`, '']));

  section(softKind, `Extra keys — in ${targetPath}, not in ${examplePath}`,
    report.extra.map((x) => [x.key, `${targetPath}:${x.line}`, '']));

  section('warn', 'Schema warnings',
    report.schemaWarnings.map((w) => [w.key, `${examplePath}:${w.line}`, w.message]));

  section('warn', 'Other warnings', [
    ...report.parseWarnings.example.map((p) => [`${examplePath}:${p.line}`, '', p.message]),
    ...report.parseWarnings.target.map((p) => [`${targetPath}:${p.line}`, '', p.message]),
  ]);

  if (errors === 0 && warnings === 0) {
    out.push(`${s.green('✔')} ${targetPath} is in sync with ${examplePath}`);
  } else {
    const e = `${errors} error${errors === 1 ? '' : 's'}`;
    const w = `${warnings} warning${warnings === 1 ? '' : 's'}`;
    out.push(`${errors > 0 ? s.red(e) : e}, ${warnings > 0 ? s.yellow(w) : w}`);
  }

  return out.join('\n');
}
