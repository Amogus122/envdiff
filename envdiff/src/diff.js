/**
 * envdiff — compare a target .env against a reference template
 *
 * The report only ever contains key names, line numbers and generic messages.
 * Secret values are never copied into it.
 */

import { toMap } from './parser.js';
import { getKeyMeta, validateValue } from './validator.js';

/** Placeholder shown wherever a value would otherwise appear. */
export function maskValue(value) {
  return value === '' ? '<empty>' : '********';
}

/**
 * @param {{ entries: object[], errors: object[], warnings: object[] }} example Parsed reference file
 * @param {{ entries: object[], errors: object[], warnings: object[] }} target  Parsed target file
 * @param {{ infer?: boolean }} [options]
 */
export function diff(example, target, { infer = true } = {}) {
  const exampleMap = toMap(example.entries);
  const targetMap = toMap(target.entries);

  const missing = []; // in example, not in target
  const extra = []; // in target, not in example
  const empty = []; // in target, but blank
  const invalid = []; // in target, but fails type validation
  const schemaWarnings = []; // problems with the annotations themselves

  for (const [key, ex] of exampleMap) {
    const meta = getKeyMeta(ex, { infer });
    for (const message of meta.issues) schemaWarnings.push({ key, line: ex.line, message });

    const tg = targetMap.get(key);

    if (!tg) {
      if (meta.required) missing.push({ key, line: ex.line });
      continue;
    }

    if (tg.value === '') {
      if (meta.required) empty.push({ key, line: tg.line });
      continue;
    }

    const message = validateValue(meta, tg.value);
    if (message) {
      invalid.push({ key, line: tg.line, type: meta.type, message, value: maskValue(tg.value) });
    }
  }

  for (const [key, tg] of targetMap) {
    if (!exampleMap.has(key)) extra.push({ key, line: tg.line });
  }

  return {
    missing,
    extra,
    empty,
    invalid,
    schemaWarnings,
    parseErrors: { example: example.errors, target: target.errors },
    parseWarnings: { example: example.warnings, target: target.warnings },
  };
}

/**
 * Count errors and warnings. In strict mode, extra keys and empty values
 * are promoted from warnings to errors.
 */
export function summarize(report, strict = false) {
  const parseErrors = report.parseErrors.example.length + report.parseErrors.target.length;
  const parseWarnings = report.parseWarnings.example.length + report.parseWarnings.target.length;
  const soft = report.extra.length + report.empty.length;

  const errors = report.missing.length + report.invalid.length + parseErrors + (strict ? soft : 0);
  const warnings = (strict ? 0 : soft) + report.schemaWarnings.length + parseWarnings;
  return { errors, warnings };
}

/** Exit code for the CLI: 0 = clean, 1 = problems found. */
export function exitCode(report, strict = false) {
  return summarize(report, strict).errors > 0 ? 1 : 0;
}
