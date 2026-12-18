#!/usr/bin/env node
/**
 * envdiff CLI
 *
 * Exit codes:
 *   0  no problems
 *   1  problems found (missing keys, invalid values, syntax errors;
 *      with --strict also extra keys and empty values)
 *   2  usage error or a file could not be read
 */

import { readFileSync } from 'node:fs';
import process from 'node:process';
import { parseFile } from '../src/parser.js';
import { diff, exitCode } from '../src/diff.js';
import { formatText, formatJson, shouldUseColor } from '../src/format.js';

const HELP = `envdiff - compare .env files against a template without exposing secrets

Usage:
  envdiff [options]

Options:
  --example <path>   Reference template            (default: .env.example)
  --target <path>    File to check                 (default: .env)
  --strict           Also fail on extra keys and empty values
  --json             Machine-readable output for CI
  --no-infer         Do not infer types from key names (e.g. *_PORT, *_URL)
  --no-color         Disable ANSI colors (NO_COLOR is respected too)
  -h, --help         Show this help
  -v, --version      Show version

Exit codes: 0 ok, 1 problems found, 2 usage or file error

Schema comments in the template:
  # @type=number|integer|port|boolean|url|email|string|enum(a|b|c)
  # @required=false`;

class UsageError extends Error {}

function parseArgv(argv) {
  const opts = {
    example: '.env.example',
    target: '.env',
    strict: false,
    json: false,
    help: false,
    version: false,
    color: undefined,
    infer: true,
  };

  for (let i = 0; i < argv.length; i++) {
    let arg = argv[i];
    let inline;
    if (arg.startsWith('--') && arg.includes('=')) {
      const at = arg.indexOf('=');
      inline = arg.slice(at + 1);
      arg = arg.slice(0, at);
    }

    // Value for options that take one: `--target x` or `--target=x`.
    const value = () => {
      if (inline !== undefined) return inline;
      const next = argv[++i];
      if (next === undefined || next.startsWith('--')) {
        throw new UsageError(`Option ${arg} requires a value`);
      }
      return next;
    };

    switch (arg) {
      case '--example': opts.example = value(); break;
      case '--target': opts.target = value(); break;
      case '--strict': opts.strict = true; break;
      case '--json': opts.json = true; break;
      case '--no-infer': opts.infer = false; break;
      case '--no-color': opts.color = false; break;
      case '-h': case '--help': opts.help = true; break;
      case '-v': case '--version': opts.version = true; break;
      default: throw new UsageError(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function readVersion() {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  return pkg.version;
}

function load(path) {
  try {
    return parseFile(path);
  } catch (err) {
    const reason = err.code === 'ENOENT' ? 'file not found' : err.code === 'EISDIR' ? 'is a directory' : err.message;
    throw new UsageError(`Cannot read ${path}: ${reason}`);
  }
}

function main(argv) {
  let opts;
  try {
    opts = parseArgv(argv);
  } catch (err) {
    process.stderr.write(`envdiff: ${err.message}\nRun "envdiff --help" for usage.\n`);
    return 2;
  }

  if (opts.help) { process.stdout.write(`${HELP}\n`); return 0; }
  if (opts.version) { process.stdout.write(`${readVersion()}\n`); return 0; }

  let example, target;
  try {
    example = load(opts.example);
    target = load(opts.target);
  } catch (err) {
    if (opts.json) {
      process.stdout.write(`${JSON.stringify({ ok: false, error: err.message }, null, 2)}\n`);
    } else {
      process.stderr.write(`envdiff: ${err.message}\n`);
    }
    return 2;
  }

  const report = diff(example, target, { infer: opts.infer });
  const meta = { examplePath: opts.example, targetPath: opts.target, strict: opts.strict };

  if (opts.json) {
    process.stdout.write(`${formatJson(report, meta)}\n`);
  } else {
    const color = shouldUseColor({ env: process.env, isTTY: process.stdout.isTTY, flag: opts.color });
    process.stdout.write(`${formatText(report, { ...meta, color })}\n`);
  }

  return exitCode(report, opts.strict);
}

process.exitCode = main(process.argv.slice(2));
