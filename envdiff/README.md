# envdiff

[![CI](https://github.com/Amogus122/envdiff/actions/workflows/ci.yml/badge.svg)](https://github.com/Amogus122/envdiff/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![dependencies: 0](https://img.shields.io/badge/dependencies-0-brightgreen.svg)

Validate and compare `.env` files locally and in CI — **without ever printing a secret value.**

## The problem

Your `.env.example` drifts from reality. Someone adds `STRIPE_KEY`, forgets to update the template, and a teammate (or your staging deploy) fails at runtime with a confusing error. Existing diff tools help, but they happily print values into terminals and CI logs.

`envdiff` compares a real `.env` against a template and reports **key names and line numbers only**.

- Missing keys, extra keys, empty values
- Optional type checks (`number`, `url`, `port`, `boolean`, …)
- Zero dependencies, Node 18+
- CI-friendly exit codes and `--json` output

## Install

```sh
npx envdiff                 # run without installing
npm install -g envdiff      # or install globally
npm install -D envdiff      # or per project
```

## Usage

```sh
envdiff                                        # .env vs .env.example
envdiff --target .env.production               # check another file
envdiff --example config/env.template --target .env.local
envdiff --strict                               # extra keys / empty values fail too
envdiff --json                                 # machine-readable
```

Example output (values are never shown):

```
envdiff · .env vs .env.example

✖ Invalid values (1)
    DB_PORT  .env:4  expected a port number (1-65535) (value hidden)

✖ Missing keys — defined in .env.example, absent from .env (1)
    STRIPE_KEY  .env.example:7

⚠ Extra keys — in .env, not in .env.example (1)
    LEGACY_FLAG  .env:9

2 errors, 1 warning
```

### Options

| Flag | Description |
| --- | --- |
| `--example <path>` | Reference template (default `.env.example`) |
| `--target <path>` | File to check (default `.env`) |
| `--strict` | Extra keys and empty values become errors |
| `--json` | JSON output for CI |
| `--no-infer` | Don't infer types from key names |
| `--no-color` | Disable colors (`NO_COLOR` is also respected) |
| `-h`, `--help` / `-v`, `--version` | Help / version |

### Exit codes

| Code | Meaning |
| --- | --- |
| `0` | No problems (warnings may be present) |
| `1` | Missing keys, invalid values or syntax errors; with `--strict` also extra keys and empty values |
| `2` | Usage error or unreadable file |

## Schema comments

Annotate keys in `.env.example` with `@name=value`, on the line(s) directly above a key (no blank line in between) or inline:

```dotenv
# @type=url
API_URL=https://api.example.com

# @type=integer
# @required=false
MAX_RETRIES=3

LOG_LEVEL=info # @type=enum(debug|info|warn|error)
```

| Annotation | Meaning |
| --- | --- |
| `@type=string` | No validation (also disables inference for that key) |
| `@type=number` / `integer` | Numeric / whole number |
| `@type=port` | Integer 1–65535 |
| `@type=boolean` | `true/false`, `1/0`, `yes/no`, `on/off` |
| `@type=url` | Must include a scheme, e.g. `https://`, `postgres://` |
| `@type=email` | Basic `a@b.c` check |
| `@type=enum(a\|b\|c)` | One of the listed values (no spaces) |
| `@required=false` | Key may be missing or empty |

Without `@type`, the type is **inferred from the key name**: `*_PORT` → port, `*_URL` / `*_URI` → url, `*_ENABLED` / `*_DISABLED` → boolean, `*_EMAIL` → email. Disable with `--no-infer`.

Empty values are reported as "empty", not as type errors.

## Supported `.env` syntax

`# comments`, blank lines, `export KEY=value`, `"double quoted"` values (with `\n \t \" \\` escapes), `'single quoted'` (literal), multiline quoted values, and inline comments (`KEY=value # note`; the `#` needs whitespace before it, so `URL=http://x/#frag` stays intact). Variable interpolation (`${OTHER}`) is intentionally not performed.

## CI integration

```yaml
# .github/workflows/env-check.yml
name: env-check
on: [pull_request]
jobs:
  envdiff:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      # Check the env file your pipeline generates against the template:
      - run: npx envdiff --target .env.ci --strict
```

Parse the JSON in scripts:

```sh
npx envdiff --json | jq '.missing[].key'
```

## Programmatic use

```js
import { parseFile, diff, exitCode } from 'envdiff';

const report = diff(parseFile('.env.example'), parseFile('.env'));
console.log(report.missing, exitCode(report, true));
```

## Security notes

- Reports contain key names, line numbers and generic messages only; there are tests asserting that secret values never appear in text or JSON output.
- Syntax errors never echo the offending text.
- `envdiff` never writes files or makes network requests.

## Contributing

Issues and PRs are welcome.

```sh
git clone https://github.com/Amogus122/envdiff.git
cd envdiff
npm test          # node --test, no install step needed
```

Please keep the project dependency-free, add tests for behavior changes, and make sure output never includes secret values.

## License

[MIT](LICENSE)
