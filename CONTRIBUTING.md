# Contributing

Thanks for contributing to Nowlert CE.

Contributions should keep implementation, tests, documentation, and release
behavior aligned.

## Branch model

`development` is the cumulative integration branch for active CE work.

- Start normal feature/fix work from the current `development` branch.
- Open pull requests back to `development` unless maintainers explicitly request
  another target.
- `stage` is an environment approval pointer and should be advanced by the Stage
  promotion workflow, not by ordinary feature pull requests.
- `main` holds what was last released: right before a release, `stage` is
  merged into `main`. Do not use `main` as the default target for active
  feature development, and never merge `main` into `development`.

## Getting started

1. Fork the repository or create a permitted working branch.
2. Update local refs and branch from `development`.
3. Make one focused change.
4. Add/update tests.
5. Update relevant current documentation for user-visible behavior.
6. Run the local validation suite.
7. Open a pull request targeting `development`.

Example:

```bash
git fetch origin
git switch development
git pull --ff-only origin development
git switch -c feature/my-change
```

## Validation

Install development dependencies and run:

```bash
python -m pip install -r requirements-dev.txt
python -m pytest -q
python tools/validate_current_documentation.py
```

Changes to the WebUI scripts (`src/webui/*.js`) also run the Node checks CI
runs. ESLint (version pinned in `tests/webui/eslint/package-lock.json`) reports
every name a script uses that is not defined, so a missing helper fails CI
instead of throwing a ReferenceError in the browser:

```bash
node --test tests/webui/*.mjs
npm ci --prefix tests/webui/eslint --ignore-scripts --no-audit --no-fund
tests/webui/eslint/node_modules/.bin/eslint --config tests/webui/eslint/eslint.config.mjs --max-warnings 0 "src/webui/*.js"
node --test tests/webui/eslint/self_test.mjs
```

Each script is checked as its own classic script with the browser globals.
The WebUI scripts share their top-level declarations, so
`tests/webui/eslint/eslint.config.mjs` lists, per declaring file, exactly the
top-level names other scripts use (`SHARED_GLOBALS`). When a script starts
using a top-level name of another script, ESLint reports
`'<name>' is not defined`: add the name under the file that declares it. Never
list a name no WebUI script declares; define it or fix the call instead.
`self_test.mjs` fails when a listed name is no longer declared at the top level
of its file, when the list holds a name nobody needs, and when the check stops
catching an undefined identifier (`tests/webui/eslint/fixtures/`). Inline
`/* global */` and `eslint-disable` comments are ignored and fail the check.

Window properties with everyday names (`status`, `name`, `event`, `top`,
`length`, `close`, `location`, `history` and the rest of
`CONFUSING_BROWSER_GLOBALS`) are not allowed as bare names, so a missing local
with one of those names fails instead of silently reading the window property.
Write `window.status` when you mean the browser property.

The self-test also checks load order. The browser runs the deferred scripts in
the order of `src/webui/index.html`'s tags, then the tags
`src/webui/service.py` adds. A shared name used while a script loads (at its
top level or inside an immediately invoked function) must come from a script
loaded earlier. Names used inside other functions, such as event handlers and
renderers, are not order-checked. Those normally run after every script has
loaded, but a function that a script calls while it loads is not followed.
Keep load-time work to declarations, and start real work from an event or from
a function another script calls later.

If the change affects container/runtime behavior, also build the image locally
or rely on the repository CI Docker build before merge.

## Coding style

- Follow the established Python style and PEP 8 conventions.
- Keep functions focused and bounded.
- Preserve security/ownership/error boundaries.
- Write meaningful commit messages.
- Prefer small, independently testable pull requests.
- Do not weaken secret redaction or credential handling to simplify tests.

## Documentation

User-visible behavior changes should update the matching current guide under
`docs/` and, when appropriate, README/Docker Hub/release notes.

UI screenshots must come from the candidate being documented and must not expose
credentials, API/setup tokens, private URLs, email addresses, or personal data.

Historical release notes and acceptance checklists are version records; do not
rewrite old files to describe new behavior.

Keep temporary implementation plans and agent working notes local. The
`docs/superpowers/` workspace is ignored by Git. Publish durable operator guides,
architecture explanations and sanitized validation evidence in the documentation
index instead. Remove superseded screenshots when no guide references them.

## Reporting issues

Include:

- Nowlert version;
- image tag/digest when available;
- deployment type;
- Python/Docker versions when relevant;
- steps to reproduce;
- expected behavior;
- actual behavior; and
- sanitized logs/evidence.

Never paste credential values, destination webhook URLs, setup tokens, or
private secrets into an issue.

## Feature requests

Check for an existing issue first. New work should define an independently
testable outcome, compatibility/security boundary, and expected validation
level.

## Release integrity

Development, Stage, main, release tags, and stable images are bound to explicit
source commits/digests. Do not bypass promotion checks or rebuild a release
image from a tag after Stage approval.

See [docs/deployment.md](docs/deployment.md) for the release flow.
