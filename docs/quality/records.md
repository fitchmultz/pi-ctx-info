# Quality records

[Back to development](../development.md) · [Strict Oxlint and Oxfmt Engineering Standard](https://fitchhub.com/standards/oxlint-oxfmt.md) · [Machine-readable exceptions](exceptions.json)

## Adoption record

- **Repository and adopted version:** `fitchmultz/pi-ctx-info`, [Strict Oxlint and Oxfmt Engineering Standard v5.8](https://fitchhub.com/standards/oxlint-oxfmt/v5.8.md), upgraded on branch `chore/oxlint-oxfmt-v5-8`.
- **Supported runtimes and package manager:** Node `>=24.22.3 <25 || >=26.13.1`, npm 12 (`packageManager`: `npm@12.2.0`).
- **Installed toolchain versions:** `oxlint 1.96.0`, `tsrs 7.1.0-beta.tsrs8` (`tsrs-lint` type-aware backend), `oxfmt 0.81.0`, `typescript 7.0.2`, `@types/node 24.19.0`.
- **Installed plugin types:** `@oxlint/plugins 1.96.0` types the native Oxlint JS directive plugin under `checkJs: true`.
- **Policy and directive enforcement:** `npm run lint` runs `scripts/oxlint-suppressions-plugin.mjs`, implementing the v5.8 Section 2.4 native Oxlint JS plugin (`repo-policy/documented-disables`) with `context.sourceCode.getDisableDirectives()` to enforce directive format (rejecting `problems`, blanket or self-targeted directives, and multiline or non-`oxlint-disable-next-line` directives), `QX-*` citations, exact per-site counts, and stale or extra directives against `docs/quality/exceptions.json`. `npm run check:policy` runs `scripts/verify-quality-policy.ts` (using `jsonc-parser 3.3.1` to read either Oxlint config filename with comments and trailing commas) to verify baseline floors, plugin registration, compiler/linter file coverage, and exception-manifest structure and file membership.
- **Configuration files, compiler projects, and source profiles:**
  - `.oxlintrc.json`: Appendix A baseline with the v5.8 Section 6.4 Option 2 `node:test` mapping (`nodeTest`, `nodeIt`, `nodeDescribe`, `nodeSuite` from `"node:test"`) scoped to the test override (`**/*.test.*`, `**/*.spec.*`, `**/__tests__/**`). No `overrides[].plugins` entries repeat root plugins.
  - Production retains `max-params: 4` under Section 9.5. Lint passes at this limit without any parameter-count exceptions.
  - `.oxfmtrc.json`: v5.8 Section 7.1 baseline (`sortPackageJson: true`, `ignorePatterns: ["package-lock.json"]`), preserving `"useTabs": true` as the repository's established style convention.
  - `tsconfig.json`: one TypeScript 7 project (`target: "ES2025"`, `module: "NodeNext"`, `types: ["node"]`, `noEmit: true`, `allowImportingTsExtensions: true`, `verbatimModuleSyntax: true`, `erasableSyntaxOnly: true`, `allowJs: true`, `checkJs: true`, `skipLibCheck: true`) covering `*.ts`, `scripts/*.ts`, and `scripts/*.mjs`. Tests and scripts execute directly via Node native type stripping.
- **Formatter and generator ownership:** `oxfmt` owns formatting for all maintained text (TypeScript, JSON, Markdown, YAML); npm owns `package-lock.json` (excluded via `ignorePatterns`). The repository has no generators or generated output; `.github/readme/*.svg` is a static asset.
- **Acceptance command:** `npm run check:compat` (`scripts/run-checks.ts`), which runs `check:lock`, `check:policy`, `format:check`, `lint`, `check`, and `test` independently and exits non-zero with the count of failing gates.
- **Retired records from v5.1.2:**
  - `QX-001` (aliased `node:test` registrations): retired as an exception and moved into the test override as a v5.8 Section 6.4 Option 2 defined runner mapping; production code retains an empty `allowForKnownSafeCalls` list, and bare `test`/`it`/`describe` and nested `t.test()` remain flagged.
  - `QX-003` (`tsrs` type-aware backend): retired as an exception because v5.8 Section 5.1 adopts `tsrs` as the standard type-aware lint backend.
- **Verification evidence:** verified on branch `chore/oxlint-oxfmt-v5-8` via `oxlint --print-config`, `oxlint --debug=files .`, `npm run check:compat` (all six gates passing under `oxlint 1.96.0`, `tsrs 7.1.0-beta.tsrs8`, `oxfmt 0.81.0`, `typescript 7.0.2`), and `npm pack --dry-run`; see the v5.8 upgrade PR checks for the integrated commit and hosted CI outcomes.

## QX-002: test-harness /ctx handler assertion

- **ID and title:** QX-002 — the shared test harness asserts the registered `/ctx` handler against the narrowed context double once, at the package boundary.
- **Rule, option, or threshold; installed tool versions:** `typescript/no-unsafe-type-assertion`; `oxlint 1.96.0` with `tsrs 7.1.0-beta.tsrs8`.
- **Scope:** exactly one site, `ctxHandler` in `test-harness.ts`; the directive is tagged `QX-002` and enforced against [`QX-002` in exceptions.json](exceptions.json) by `npm run lint` via `repo-policy/documented-disables` (directive format, `QX-*` citation, exact per-site count, and stale or extra directives fail), while `npm run check:policy` verifies manifest structure and file membership.
- **Best reasonable compliant alternative and demonstrated quality cost:** building a full `ExtensionCommandContext` double (dozens of unrelated members) or widening the overlay's contract to all of Pi's context. The double deliberately implements only the members the overlay consumes; any member the overlay uses beyond them is missing on the double and fails closed at runtime. The single assertion encodes that boundary instead of duplicating Pi's entire context surface in tests.
- **Diagnostic and required contract:** `RegisteredCommand["handler"]` takes Pi's full `ExtensionCommandContext`, so narrowing the parameter type to `CtxCommandContext` is a contravariant function assertion that `typescript/no-unsafe-type-assertion` rejects without a directive.
- **Chosen adjustment and why its scope is appropriate:** one single-line `oxlint-disable-next-line` directive at the package seam — not a file-wide or test-wide disable.
- **Structural comparison or unsafe-type evidence:** `CtxCommandContext` is a `Pick`-based structural supertype of `ExtensionCommandContext`, so the assertion narrows the handler to the exact context surface enforced by the runtime test double.
- **Verification commands, relevant tests, and results:** verified under `oxlint 1.96.0` + `tsrs 7.1.0-beta.tsrs8` with `reportUnusedDisableDirectives: "error"` (`npm run lint`, `npm run check:policy`, and `npm test` execute `ctxHandler` across `overlay.test.ts` and `snapshot.test.ts`).
- **Retained protection, lost detection, and established assumptions:** every other type assertion in the repository must be a justified narrowing or guard-based; `reportUnusedDisableDirectives: "error"` ensures the directive is removed if no longer triggered. Assumption: the overlay consumes only `CtxCommandContext` members — extended by design when the overlay reads additional context.
- **Review and revisit trigger:** the overlay consuming a new context member (extend the double and contract together), or Pi changing the command-context contract.
