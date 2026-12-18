/**
 * envdiff — optional type / format validation
 *
 * Rules come from two places:
 *   1. Explicit annotations in comments of the reference file (.env.example):
 *        # @type=number
 *        # @required=false
 *        PORT=3000 # @type=port
 *   2. Conventions inferred from the key name (e.g. *_PORT, *_URL).
 *      An explicit @type always wins; use --no-infer to turn inference off.
 *
 * Validation messages never contain the value being checked.
 */

/** Types that can be used with `@type=`. `enum(a|b|c)` is handled separately. */
export const SUPPORTED_TYPES = ['string', 'number', 'integer', 'port', 'boolean', 'url', 'email'];

const ANNOTATION_RE = /@([A-Za-z_]+)=(\S+)/g;

/** Key-name conventions used when no explicit @type is given. */
const INFERENCE_RULES = [
  [/(^|_)PORT$/, 'port'],
  [/(^|_)(URL|URI)$/, 'url'],
  [/(^|_)(ENABLED|DISABLED)$/, 'boolean'],
  [/(^|_)EMAIL$/, 'email'],
];

/** Extract `@name=value` pairs from comment strings. Names are lower-cased. */
export function parseAnnotations(comments = []) {
  const out = {};
  for (const comment of comments) {
    for (const m of comment.matchAll(ANNOTATION_RE)) {
      out[m[1].toLowerCase()] = m[2];
    }
  }
  return out;
}

/** Guess a type from a key name, or return null. */
export function inferType(key) {
  const upper = key.toUpperCase();
  for (const [re, type] of INFERENCE_RULES) {
    if (re.test(upper)) return type;
  }
  return null;
}

/**
 * Work out the rules that apply to one key of the reference file.
 *
 * @param {{ key: string, comments?: string[] }} entry Entry from the example file
 * @param {{ infer?: boolean }} [options]
 * @returns {{ type: string|null, enumValues: string[]|null, required: boolean,
 *             inferred: boolean, issues: string[] }}
 */
export function getKeyMeta(entry, { infer = true } = {}) {
  const ann = parseAnnotations(entry.comments);
  const issues = [];
  let type = null;
  let enumValues = null;
  let inferred = false;

  if (ann.type !== undefined) {
    const enumMatch = /^enum\((.*)\)$/i.exec(ann.type);
    if (enumMatch) {
      enumValues = enumMatch[1].split('|').map((s) => s.trim()).filter(Boolean);
      if (enumValues.length > 0) type = 'enum';
      else issues.push('@type=enum needs at least one value, e.g. enum(dev|staging|prod)');
    } else if (SUPPORTED_TYPES.includes(ann.type.toLowerCase())) {
      type = ann.type.toLowerCase();
    } else {
      issues.push(
        `Unknown @type=${ann.type} (supported: ${SUPPORTED_TYPES.join(', ')}, enum(a|b))`
      );
    }
  }

  if (type === null && infer) {
    type = inferType(entry.key);
    inferred = type !== null;
  }

  const required = ann.required === undefined ? true : !/^(false|0|no)$/i.test(ann.required);

  return { type, enumValues, required, inferred, issues };
}

const BOOLEAN_RE = /^(true|false|1|0|yes|no|on|off)$/i;
const INTEGER_RE = /^[+-]?\d+$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_RE = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i;

/**
 * Check one value against the rules in `meta`.
 * Returns an error message (without the value) or null when it is fine.
 * Empty values are not checked here; they are reported separately.
 */
export function validateValue(meta, value) {
  switch (meta.type) {
    case 'number':
      return value.trim() !== '' && Number.isFinite(Number(value)) ? null : 'expected a number';
    case 'integer':
      return INTEGER_RE.test(value.trim()) ? null : 'expected an integer';
    case 'port': {
      const v = value.trim();
      return INTEGER_RE.test(v) && Number(v) >= 1 && Number(v) <= 65535
        ? null
        : 'expected a port number (1-65535)';
    }
    case 'boolean':
      return BOOLEAN_RE.test(value.trim()) ? null : 'expected a boolean (true/false, 1/0, yes/no, on/off)';
    case 'url':
      return isUrl(value.trim()) ? null : 'expected a URL including its scheme (e.g. https://...)';
    case 'email':
      return EMAIL_RE.test(value.trim()) ? null : 'expected an email address';
    case 'enum':
      return meta.enumValues.includes(value) ? null : `expected one of: ${meta.enumValues.join(', ')}`;
    default:
      return null; // "string" or no rule
  }
}

function isUrl(value) {
  if (!URL_RE.test(value)) return false;
  try {
    new URL(value);
    return true;
  } catch {
    return false;
  }
}
