# ALchemist 1.0: AL Runner v3 only

Date: 2026-12-02. Status: draft, awaiting owner approval.

## Decision

The next major release targets AL Runner v3 (the Rust rewrite) and nothing else.
No v2 compatibility, no fork wire, no v1 fallback. A runner below 3.0.0 is a hard error.

During development the runner is built from source (`cargo build --release -p alrunner-cli`
on upstream `main`). When the runner lacks something a flow needs, we do not drop the flow:
we evaluate an upstream issue first (see "Upstream gaps").

Supersedes `2026-09-10-runner-runtests-captures-iterations.md` (v3 delivers it) and the
runner-facing parts of `2026-04-25-runner-protocol-v2-design.md` and
`2026-09-03-upstream-iterations-consumer-design.md`.

## Verified against a live build

`al-runner 3.0.0-alpha.16 (ac03f7325)`, built from source, probed with a four-test app and an
inline `execute`.

- `serve` answers `{"ready":true}`, streams `test` lines, then a `summary` with `protocolVersion: 2`.
- `runtests` puts `capturedValues` and `loops` on each `test` line. Captures are per execution and
  carry `loop` and `iteration` tags. Nested loops come back as separate instances with
  `parentLoop` and `parentIteration`.
- A capture is `{scopeName, variableName, value, statementId}`. It has no file and no line.
- Statement ids are unique across files in one response and are the ids of `coverage[].statements[]`.
  With `"coverage": "hit"` every capture and loop statement id was present in the coverage.
- `coverage[].file` and `loops[].file` are absolute with forward slashes. For inline `execute`
  the file is a temp path (`.../al-runner-execute-<pid>/Inline.al`).
- `stackFrames` is a list of strings in BC form:
  `"ProbeLib"(CodeUnit 50300).Boom line 2 - ProbeApp by ALchemist version 1.0.0.0`.
  The line is relative to the routine, not the file.
- `execute` returns tagged `messages` (`text, scopeName, statementId, loop, iteration`) on the response.
- `runSelectedOnly: true` with `excludeTestsExact` set to the complement ran exactly one test in 15 ms.
- A failing test is `status: "fail"`; the summary has `notRun`, `flagged`, `errors` (= not run).

Not yet verified live: `affectedOnly`, `cancel` mid-run, `debug --stdio`, multi-app workspaces,
not-run/flagged rows, `<pkg>!/` paths, cold start with Microsoft's apps.

## Upstream gaps

Candidates for AL Runner issues. Each is filed only after the owner agrees.

Filed 2026-12-02 on `aldevtools/BusinessCentral.AL.Runner`: G1 #9983, G2 #9984, G3 #9985, G4 #9986.
Owner decision: wait for the runner on G2 and G3, build no client-side stopgap.

| # | Gap | Evidence | Effect on ALchemist |
|---|---|---|---|
| G5 (#9987) | `execute` takes `code` or `sourcePaths`, not both, and a `sourcePaths` entry must be an app folder | `needs an app.json`; a scratch app that calls the app beside it is refused (`outside the workspace`) unless its `app.json` declares the dependency | Project-aware scratch must generate an `app.json` with a dependency on the chosen app. Works (pinned in `test/contract`). Inline `code` run in the context of `sourcePaths` would remove the generated file. |
| G1 | `execute` refuses `"coverage": "hit"` | `{"error":"`coverage` is true or false"}` | Scratch runs must request the full table. Works, costs more. |
| G2 | `runTests` test lines carry no `Message()` output | `serve.rs:165` copies only `capturedValues`, `loops`, `capturedValuesTruncated`; the tagged `messages` of the capture are dropped | No inline messages on test runs. No workaround. |
| G3 | Stack frames have no file, line or column | `test_line` in `serve.rs` splits the stack text | Failure location and clickable frames need the text parsed and the routine line resolved client-side. |
| G4 | Captures and messages carry no position | `capture.rs` holds `locations` (file, line, column, endLine) per statement and uses it for loops only | Coverage is a hidden prerequisite of inline values, and values cannot paint before the summary. |

G2 and G3 block features. G1 and G4 are cost and latency.

## Design

One result model for `runTests` and `execute`; positions come from one place.

- `src/runner/protocol.ts`: wire types as v3 sends them. Replaces `execution/protocolV2Types.ts`.
- `src/runner/serverProcess.ts`: transport. Spawns `serve`. Terminal lines are `summary`, an object
  with `error`, and the untyped `execute` answer; any other `type` is non-terminal. `dispose` waits
  for the `shutting down` reply before it kills.
- `src/runner/runnerClient.ts`: `runTests`, `execute`, `cancel`, `dispose`, returning `RunResult`.
  The only place a request is built. Replaces `serverExecutionEngine.ts` and `executionEngine.ts`.
- `src/runner/runnerLocator.ts`: setting or `ALCHEMIST_RUNNER_PATH`, then every PATH hit; the first
  whose `--version` first line is `al-runner 3.` wins. Replaces `alRunnerManager.ts`.
- `src/runner/stackFrames.ts`: parses frame text (until G3 lands).
- `StatementIndex` (extends `execution/coverageModel.ts`): `id -> {file, line, column, endLine, scope, hits}`.
  Captures and messages are resolved through it when the response arrives.
- `RunResult`: `kind`, `tests: TestOutcome[]`, `statements`, `messages`, `summary`, `error?`.
- `TestOutcome`: `codeunit`, `method`, `name`, `status` (`passed | failed | notRun | skipped`),
  `flagged`, `clock?`, `message`, `stack`, `durationMs`, `values`, `loops`.
- Test Explorer items are found by `codeunit` + `method`, not by label.

### Deleted

`runner/outputParser.ts` (and `fast-xml-parser`), `execution/captureValueAdapter.ts`, the fork and
shape-detection parts of `execution/upstreamExecuteNormalizer.ts`, the v1 paths in the engine and
`testController.ts`, the `Message()` regex placement in `editor/decorations.ts`, the stepping caveat
in `debug/debugLaunch.ts`, all dotnet install/update code and `alchemist.dotnetPath`, and the tests
and fixtures that cover them.

`routing/`, `symbols/` and the tree-sitter dependencies go only after `affectedOnly` is proven live.

### Built in 1.0

Single-test and selection runs (`runSelectedOnly`), `affectedOnly` on save, `"coverage": "hit"` by
default, not-run/skipped/flagged states, real stepping and per-test debug, `cancel` before kill.

### Deferred

`tdd`, `profile`, `perTestCoverage`, diagnostics from `compilationErrors`, a managed runner download.

## Stages

Each stage leaves a working extension. Each starts with failing tests against recorded v3 output.

0. Record the wire: probe app and responses as contract fixtures; rewrite `test/contract`. Done.
1. Transport: locator, `serve`, line router, shutdown. Done (the files stay in `execution/` until stage 2 moves them).
2. Model and Test Explorer: `RunResult`, `runnerClient`, item lookup, new states, exit codes 7 and 8.
   Done so far: item lookup by codeunit and method, not-run/skipped/timed-out/flagged states
   (`runner/testOutcome.ts`), `"coverage": "hit"`, v1 paths removed from `runTests` and the controller.
   Left: the `RunResult` type and `runnerClient` rename. `ExecutionResult` still carries the result, and
   `execute` still goes through `upstreamExecuteNormalizer`; both change with the positions work in stage 3.
3. Positions: `StatementIndex`, captures, messages, loops, failure locations.
   Done: a capture gets its file from the coverage table (`statementFiles`), loops on test lines become
   iterations, scratch messages are placed by statement (the `Message()` regex is gone), scratch runs as
   a generated app (`prepareScratchApp`). Waiting for the runner: messages on test runs (#9984) and
   failure locations (#9985).
   Changed from the plan: `runTests` asks for `"coverage": true`, not `"hit"`. `"hit"` leaves out the
   statements that did not run, so the Test Explorer would show every file as 100% covered.
4. Debugger: `debug --stdio`, `--test-exact`. Done. Verified live: breakpoint, stack, locals,
   `next`/`stepIn`/`stepOut`, one selected test.
5. Selection and save: `runSelectedOnly`, `affectedOnly`, cancel; then delete routing and symbols.
   Done. Verified live: a selection is the complement in `excludeTestsExact` with `runSelectedOnly`
   (the runner has no list of tests to include); `affectedOnly` ran 0 of 6 when nothing changed and
   4 of 6 after an edit to `ProbeLib`; `cancel` ended a run after the current test (exit 130) and the
   next request reused the compile. The runner refuses a selection together with `affectedOnly`, so a
   save sends `affectedOnly` alone. `routing/`, `symbols/`, the tree-sitter and XML dependencies, the
   old output parsers and the v1/v2 parity suite are deleted.
   Found on the way: scratch runs had no gutters, dimming or coverage percentage on v3. They are now
   derived from the statement table (`lineCoverage`).
6. Settings cleanup, changelog, 1.0.0. Done except the version number: README and changelog are
   written, the changelog entry sits under Unreleased, and the release bumps the version.
   The version gate is now `3.0.0-alpha.16` with pre-release order.
   Not done: the `RunResult` type and the `runnerClient` rename from the design above. `ExecutionResult`
   and `execution/` stay as they are; the rename changes no behavior.

## After the runner fixes (2026-12-03)

Runner `main` at `10dd50ecb` closes #9983, #9984, #9986 and #9987. #9985 is open. Built on them: `Message()` on
test runs, captures that take their own file, scratch files as inline `code` with `sourcePaths`. Scratch still
asks for `"coverage": true`: the gutters and the dimming need the statements that did not run.
Found on the way: a bare statement list with `sourcePaths` runs nothing (#10210).

## Risks

- The version gate cannot tell the published alpha.16 from `main` with the fixes: both say `3.0.0-alpha.16`. On the
  published build a scratch file that runs against an app is refused (`code` with `sourcePaths`), and test runs
  have no messages. Raise the gate to the next alpha when it ships.

- Users with compiled-only dependency apps have no path on v3. The changelog says so.
- The protocol is alpha and refuses unknown request fields: one stale field breaks every run.
- Cold start with Microsoft's apps takes about a minute; it needs visible progress.
- `errors` now means "not run"; every place that shows it must change.
- The version gate is `3.0.0-alpha.16`, the build of `main` this was verified on. Whether the
  published alpha.16 has every field used here is not checked.
- After an `affectedOnly` run the Test Explorer coverage shows only the tests that ran.
