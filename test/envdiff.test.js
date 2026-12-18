import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse, toMap } from '../src/parser.js';
import { diff, exitCode, summarize, maskValue } from '../src/diff.js';
import {
  getKeyMeta, validateValue, parseAnnotations, inferType,
} from '../src/validator.js';
import { formatJson, formatText, shouldUseColor } from '../src/format.js';

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'envdiff.js');
const SECRET = 's3cr3t-VALUE-123';

const values = (src) => Object.fromEntries(parse(src).entries.map((e) => [e.key, e.value]));

describe('parser', () => {
  test('parses simple KEY=value pairs', () => {
    assert.deepEqual(values('A=1\nB=two'), { A: '1', B: 'two' });
  });

  test('ignores comments and blank lines', () => {
    const { entries, errors } = parse('# hello\n\n   \nA=1\n  # indented comment\n');
    assert.equal(entries.length, 1);
    assert.equal(errors.length, 0);
  });

  test('supports the export prefix', () => {
    assert.deepEqual(values('export A=1\nexport   B="x"'), { A: '1', B: 'x' });
  });

  test('keeps "=" characters inside the value', () => {
    assert.equal(values('A=b=c==')['A'], 'b=c==');
  });

  test('double quotes: escapes and "#" are handled', () => {
    assert.equal(values('A="line1\\nline2 # not a comment \\"q\\""')['A'], 'line1\nline2 # not a comment "q"');
  });

  test('single quotes are literal', () => {
    assert.equal(values("A='a\\nb # c'")['A'], 'a\\nb # c');
  });

  test('inline comments need whitespace before "#"', () => {
    const v = values('A=value # comment\nURL=http://x.test/#frag\nB=# only comment');
    assert.equal(v.A, 'value');
    assert.equal(v.URL, 'http://x.test/#frag');
    assert.equal(v.B, '');
  });

  test('inline comment after a quoted value', () => {
    const { entries } = parse('A="x y"   # note @type=string');
    assert.equal(entries[0].value, 'x y');
    assert.deepEqual(entries[0].comments, ['note @type=string']);
  });

  test('empty values', () => {
    assert.deepEqual(values('A=\nB=""\nC=\'\''), { A: '', B: '', C: '' });
  });

  test('multiline double-quoted values keep line numbers accurate', () => {
    const { entries, errors } = parse('A="one\ntwo\nthree"\nB=2');
    assert.equal(errors.length, 0);
    assert.equal(entries[0].value, 'one\ntwo\nthree');
    assert.equal(entries[0].line, 1);
    assert.equal(entries[0].endLine, 3);
    assert.equal(entries[1].line, 4);
  });

  test('handles CRLF line endings and a BOM', () => {
    const { entries } = parse('\uFEFFA=1\r\nB=2\r\n');
    assert.deepEqual(entries.map((e) => [e.key, e.value, e.line]), [['A', '1', 1], ['B', '2', 2]]);
  });

  test('reports a missing "=" with its line number and keeps going', () => {
    const { entries, errors } = parse('A=1\nJUSTTEXT\nB=2');
    assert.deepEqual(errors.map((e) => e.line), [2]);
    assert.equal(entries.length, 2);
  });

  test('reports invalid key names without echoing them', () => {
    const { errors } = parse('1BAD=x\nbad key=y');
    assert.equal(errors.length, 2);
    assert.ok(!errors[0].message.includes('1BAD'));
  });

  test('reports unterminated quotes at the line they start on', () => {
    const { errors, entries } = parse(`A="${SECRET}\nB=2`);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].line, 1);
    assert.ok(!errors[0].message.includes(SECRET));
    assert.deepEqual(entries.map((e) => e.key), ['B']); // parsing resumes on the next line
  });

  test('reports characters after a closing quote', () => {
    const { errors } = parse('A="x" y');
    assert.equal(errors.length, 1);
    assert.match(errors[0].message, /after closing quote/);
  });

  test('duplicate keys warn and the last definition wins', () => {
    const { entries, warnings } = parse('A=1\nB=x\nA=2');
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].line, 3);
    assert.equal(toMap(entries).get('A').value, '2');
  });

  test('attaches comments directly above a key; a blank line detaches them', () => {
    const { entries } = parse('# detached\n\n# @type=number\n# second\nA=1\nB=2');
    assert.deepEqual(entries[0].comments, ['@type=number', 'second']);
    assert.deepEqual(entries[1].comments, []);
  });
});

describe('validator', () => {
  test('parseAnnotations reads @name=value pairs', () => {
    assert.deepEqual(parseAnnotations(['@type=number @required=false', 'plain']), {
      type: 'number',
      required: 'false',
    });
  });

  test('explicit annotations are read from comments', () => {
    const [entry] = parse('# @type=integer\n# @required=false\nCOUNT=1').entries;
    const meta = getKeyMeta(entry);
    assert.equal(meta.type, 'integer');
    assert.equal(meta.required, false);
    assert.equal(meta.inferred, false);
  });

  test('inline annotations work too', () => {
    const [entry] = parse('RETRIES=3 # @type=integer').entries;
    assert.equal(getKeyMeta(entry).type, 'integer');
  });

  test('types are inferred from key names', () => {
    assert.equal(inferType('DB_PORT'), 'port');
    assert.equal(inferType('PORT'), 'port');
    assert.equal(inferType('API_URL'), 'url');
    assert.equal(inferType('FEATURE_X_ENABLED'), 'boolean');
    assert.equal(inferType('ADMIN_EMAIL'), 'email');
    assert.equal(inferType('SUPPORT'), null);
    assert.equal(inferType('REPORT'), null); // "PORT" must be a whole word segment
  });

  test('explicit @type beats inference, and --no-infer disables it', () => {
    const [a] = parse('# @type=string\nAPI_URL=x').entries;
    assert.equal(getKeyMeta(a).type, 'string');
    const [b] = parse('API_URL=x').entries;
    assert.equal(getKeyMeta(b, { infer: false }).type, null);
  });

  test('unknown types and empty enums become issues', () => {
    const [a] = parse('# @type=banana\nA=x').entries;
    assert.equal(getKeyMeta(a).issues.length, 1);
    const [b] = parse('# @type=enum()\nB=x').entries;
    assert.equal(getKeyMeta(b).issues.length, 1);
  });

  const ok = (type, value, extra = {}) => validateValue({ type, ...extra }, value) === null;

  test('number / integer', () => {
    assert.ok(ok('number', '3.14') && ok('number', '-1e3') && ok('number', '42'));
    assert.ok(!ok('number', 'abc') && !ok('number', ' '));
    assert.ok(ok('integer', '42') && ok('integer', '-7'));
    assert.ok(!ok('integer', '1.5') && !ok('integer', 'x'));
  });

  test('port', () => {
    assert.ok(ok('port', '1') && ok('port', '3000') && ok('port', '65535'));
    assert.ok(!ok('port', '0') && !ok('port', '65536') && !ok('port', 'http'));
  });

  test('boolean', () => {
    for (const v of ['true', 'FALSE', '1', '0', 'yes', 'No', 'on', 'off']) assert.ok(ok('boolean', v), v);
    assert.ok(!ok('boolean', 'maybe'));
  });

  test('url requires a scheme', () => {
    assert.ok(ok('url', 'https://example.com/path?q=1'));
    assert.ok(ok('url', 'postgres://user:pw@localhost:5432/db'));
    assert.ok(!ok('url', 'example.com'));
    assert.ok(!ok('url', 'localhost:3000'));
    assert.ok(!ok('url', 'not a url'));
  });

  test('email', () => {
    assert.ok(ok('email', 'dev@example.com'));
    assert.ok(!ok('email', 'dev@example') && !ok('email', 'nope'));
  });

  test('enum', () => {
    const meta = { enumValues: ['dev', 'prod'] };
    assert.ok(ok('enum', 'dev', meta));
    assert.ok(!ok('enum', 'staging', meta));
  });

  test('messages never contain the value', () => {
    const msg = validateValue({ type: 'number' }, SECRET);
    assert.ok(msg && !msg.includes(SECRET));
  });
});

describe('diff', () => {
  const run = (example, target, opts) => diff(parse(example), parse(target), opts);

  test('detects missing, extra and empty keys with line numbers', () => {
    const r = run('A=\nB=\nC=\n', `B=${SECRET}\nC=\nD=${SECRET}\n`);
    assert.deepEqual(r.missing, [{ key: 'A', line: 1 }]);
    assert.deepEqual(r.empty, [{ key: 'C', line: 2 }]);
    assert.deepEqual(r.extra, [{ key: 'D', line: 3 }]);
    assert.equal(r.invalid.length, 0);
  });

  test('@required=false suppresses missing and empty reports', () => {
    const r = run('# @required=false\nA=\n# @required=false\nB=\n', 'B=\n');
    assert.equal(r.missing.length, 0);
    assert.equal(r.empty.length, 0);
  });

  test('optional keys are still validated when set', () => {
    const r = run('# @required=false\n# @type=number\nA=\n', 'A=abc\n');
    assert.equal(r.invalid.length, 1);
  });

  test('flags invalid values by type', () => {
    const r = run('# @type=number\nA=1\nDB_PORT=5432\n', `A=${SECRET}\nDB_PORT=99999\n`);
    assert.deepEqual(r.invalid.map((i) => i.key), ['A', 'DB_PORT']);
    assert.equal(r.invalid[1].line, 2);
  });

  test('empty values are not type-validated', () => {
    const r = run('# @type=number\nA=1\n', 'A=\n');
    assert.equal(r.invalid.length, 0);
    assert.equal(r.empty.length, 1);
  });

  test('schema problems are surfaced as warnings', () => {
    const r = run('# @type=wat\nA=1\n', 'A=1\n');
    assert.equal(r.schemaWarnings.length, 1);
    assert.equal(exitCode(r), 0);
  });

  test('maskValue never reveals the value', () => {
    assert.equal(maskValue(''), '<empty>');
    assert.equal(maskValue(SECRET), '********');
    assert.ok(!maskValue(SECRET).includes('s3cr3t'));
  });

  test('reports never contain secret values (JSON and text)', () => {
    const r = run('# @type=number\nA=1\nB=\nC=\n', `A=${SECRET}\nB=${SECRET}\nX=${SECRET}\n`);
    const meta = { examplePath: '.env.example', targetPath: '.env', strict: true };
    assert.ok(!formatJson(r, meta).includes(SECRET));
    assert.ok(!formatText(r, { ...meta, color: false }).includes(SECRET));
    assert.ok(!JSON.stringify(r).includes(SECRET));
  });

  test('exit codes: extra keys and empty values only fail in strict mode', () => {
    const r = run('A=\nB=\n', 'A=1\nB=\nC=3\n');
    assert.equal(exitCode(r, false), 0);
    assert.equal(exitCode(r, true), 1);
    assert.deepEqual(summarize(r, false), { errors: 0, warnings: 2 });
    assert.deepEqual(summarize(r, true), { errors: 2, warnings: 0 });
  });

  test('missing keys, invalid values and syntax errors always fail', () => {
    assert.equal(exitCode(run('A=\n', '')), 1);
    assert.equal(exitCode(run('# @type=number\nA=\n', 'A=x')), 1);
    assert.equal(exitCode(run('A=\n', 'A=1\nBROKEN')), 1);
  });

  test('--no-infer turns off name-based checks', () => {
    assert.equal(run('PORT=1\n', 'PORT=abc\n').invalid.length, 1);
    assert.equal(run('PORT=1\n', 'PORT=abc\n', { infer: false }).invalid.length, 0);
  });
});

describe('format', () => {
  test('shouldUseColor honors NO_COLOR, FORCE_COLOR, flag and TTY', () => {
    assert.equal(shouldUseColor({ env: {}, isTTY: true }), true);
    assert.equal(shouldUseColor({ env: {}, isTTY: false }), false);
    assert.equal(shouldUseColor({ env: { NO_COLOR: '1' }, isTTY: true }), false);
    assert.equal(shouldUseColor({ env: { FORCE_COLOR: '1' }, isTTY: false }), true);
    assert.equal(shouldUseColor({ env: { NO_COLOR: '1', FORCE_COLOR: '1' }, isTTY: true }), false);
    assert.equal(shouldUseColor({ env: {}, isTTY: true, flag: false }), false);
    assert.equal(shouldUseColor({ env: { TERM: 'dumb' }, isTTY: true }), false);
  });

  test('plain text output has no ANSI codes when color is off', () => {
    const r = diff(parse('A=\n'), parse(''));
    const text = formatText(r, { examplePath: 'e', targetPath: 't', strict: false, color: false });
    assert.ok(!text.includes('\u001b'));
    assert.match(text, /Missing keys/);
  });
});

describe('cli', () => {
  const sandbox = (example, target) => {
    const dir = mkdtempSync(join(tmpdir(), 'envdiff-'));
    if (example !== null) writeFileSync(join(dir, '.env.example'), example);
    if (target !== null) writeFileSync(join(dir, '.env'), target);
    return dir;
  };

  const run = (dir, args = [], env = {}) => {
    const base = { ...process.env };
    delete base.NO_COLOR;
    delete base.FORCE_COLOR;
    return spawnSync(process.execPath, [BIN, ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...base, ...env },
    });
  };

  test('exits 0 when files match', () => {
    const dir = sandbox('A=\nB=\n', `A=${SECRET}\nB=2\n`);
    try {
      const r = run(dir);
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /in sync/);
    } finally { rmSync(dir, { recursive: true }); }
  });

  test('exits 1 on missing keys, names them, and hides values', () => {
    const dir = sandbox('A=\nB=\n', `A=${SECRET}\n`);
    try {
      const r = run(dir);
      assert.equal(r.status, 1);
      assert.match(r.stdout, /Missing keys/);
      assert.match(r.stdout, /\bB\b/);
      assert.ok(!r.stdout.includes(SECRET) && !r.stderr.includes(SECRET));
    } finally { rmSync(dir, { recursive: true }); }
  });

  test('--strict fails on extra keys; default does not', () => {
    const dir = sandbox('A=\n', 'A=1\nEXTRA=2\n');
    try {
      assert.equal(run(dir).status, 0);
      assert.equal(run(dir, ['--strict']).status, 1);
    } finally { rmSync(dir, { recursive: true }); }
  });

  test('--json prints parseable output', () => {
    const dir = sandbox('A=\nB=\n', `A=${SECRET}\nC=1\n`);
    try {
      const r = run(dir, ['--json']);
      const data = JSON.parse(r.stdout);
      assert.equal(r.status, 1);
      assert.equal(data.ok, false);
      assert.deepEqual(data.missing, [{ key: 'B', line: 2 }]);
      assert.deepEqual(data.extra, [{ key: 'C', line: 2 }]);
      assert.ok(!r.stdout.includes(SECRET));
    } finally { rmSync(dir, { recursive: true }); }
  });

  test('--example and --target (also with "=") select files', () => {
    const dir = sandbox(null, null);
    writeFileSync(join(dir, 'tpl'), 'A=\n');
    writeFileSync(join(dir, 'prod'), 'A=1\n');
    try {
      assert.equal(run(dir, ['--example', 'tpl', '--target=prod']).status, 0);
    } finally { rmSync(dir, { recursive: true }); }
  });

  test('exits 2 when a file is missing', () => {
    const dir = sandbox('A=\n', null);
    try {
      const r = run(dir);
      assert.equal(r.status, 2);
      assert.match(r.stderr, /Cannot read \.env: file not found/);
      const j = run(dir, ['--json']);
      assert.equal(j.status, 2);
      assert.equal(JSON.parse(j.stdout).ok, false);
    } finally { rmSync(dir, { recursive: true }); }
  });

  test('exits 2 on unknown options or a missing value', () => {
    const dir = sandbox('A=\n', 'A=1\n');
    try {
      assert.equal(run(dir, ['--wat']).status, 2);
      assert.equal(run(dir, ['--target']).status, 2);
    } finally { rmSync(dir, { recursive: true }); }
  });

  test('--help and --version', () => {
    const dir = sandbox(null, null);
    try {
      const h = run(dir, ['--help']);
      assert.equal(h.status, 0);
      assert.match(h.stdout, /Usage:/);
      const v = run(dir, ['--version']);
      assert.equal(v.status, 0);
      assert.match(v.stdout.trim(), /^\d+\.\d+\.\d+$/);
    } finally { rmSync(dir, { recursive: true }); }
  });

  test('colors: off with NO_COLOR, on with FORCE_COLOR', () => {
    const dir = sandbox('A=\n', '');
    try {
      assert.ok(!run(dir, [], { NO_COLOR: '1', FORCE_COLOR: '1' }).stdout.includes('\u001b'));
      assert.ok(run(dir, [], { FORCE_COLOR: '1' }).stdout.includes('\u001b['));
      assert.ok(!run(dir, ['--no-color'], { FORCE_COLOR: '1' }).stdout.includes('\u001b'));
    } finally { rmSync(dir, { recursive: true }); }
  });
});
