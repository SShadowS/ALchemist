# Spec — extend `captureValues` and `iterationTracking` to `runtests`

Upstream change for **StefanMaron/BusinessCentral.AL.Runner**. Completes #1640
(`captureValues`) and #2056 / PR #2475 (`iterationTracking`), both of which
landed `execute`-only.

## Problem

`runtests` cannot report captured values or loop iterations. Verified against
released **2.11.0**: a `runtests` request with `captureValues: true,
iterationTracking: true` returns `capturedValues: 0` and no `loops`, while
`coverage` on the same run returns a full statement table.

Upstream `docs/server-mode.md` states it outright:

```
"captureValues": false,       // execute only — see #1640
"coverage": false,            // runTests + execute
"perTestCoverage": false,     // runTests + execute
```
plus `iterationTracking: true` (#2056, `execute` only).

Consequence for consumers: inline captured values and loop-iteration stepping
work for scratch/`execute` runs but are silently absent for test runs. The flags
are accepted and ignored, so a caller cannot tell the difference from the wire.

## Why the distinction exists

It is incidental scope, not design. The instrumentation is already execution-mode
agnostic and already fires under `runtests`:

- `AlCoverageTracker.OnStmtHit` → `AlIterationTracker.OnStmtHit` (guarded by `Enabled`)
- `AlValueCapture.OnStmtHit` / `OnScopeExit`
- `AlMessageCapture.OnMessage`

`coverage` working under `runtests` proves the `StmtHit` hook is live there — and
that is the *same* hook the iteration tracker taps. What is missing is only the
enable / collect / attach wiring: `HandleServerRunTests` configures
`AlCoverageTracker` but never touches `AlValueCapture` or `AlIterationTracker`.
All of that logic currently lives in `HandleServerExecute` +
`RunFirstCodeunitOnRun`.

## What already exists (no change needed)

| Thing | Status |
|---|---|
| Wire schema | `ServerProtocol.cs:36` documents per-test `capturedValues\|omitted, iterations\|omitted` |
| Data model | `TestResult` already has `CapturedValues` (TestExecutor.cs:99), `Loops` (:114), `CaptureTags`, `UnresolvedScopes` |
| Per-test window | `AlCoverageTracker.BeginTest("{Codeunit}.{Method}")` / `EndTest()`, called **unconditionally** by `TestExecutor.RunOne` (:1514 / :1615) |
| Loop-id uniqueness | `ConfigureResponse()` zeroes `_idBase`; `Collect()` advances it |
| Segmenter / syntax index / write-sets | mode-agnostic, built in #2475 |

The key enabler: `BeginTest` is already always called, and the same
`"{Codeunit}.{Method}"` key is what `TestEvent` puts on the wire as `name`, so
per-test attribution needs no new id mapping.

## Design

Adopt **per-test granularity**, matching the wire (both fields are per-test):
reset the trackers at the start of each test body, collect at the end, attach to
that test's `TestResult`.

Loop ids stay unique across the whole response for free — `Collect()` advances
`_idBase`, which `ConfigureResponse()` zeroes once per request. This is the same
invariant `execute` relies on per bundle; here it simply advances per test.

Execution outside a test window (install triggers, ctor failures, seed runs) is
naturally discarded by reset-per-test, matching the deliberate non-attribution
`AlCoverageTracker` already documents for `_currentTestKey == null`.

## Implementation

### 1. `HandleServerRunTests` (Program.cs, from :6205)

Mirror the existing coverage block:

```csharp
AlRunner.Infrastructure.AlValueCapture.Enabled     = req.CaptureValues == true;
AlRunner.Infrastructure.AlIterationTracker.Enabled = req.IterationTracking == true;
AlRunner.Infrastructure.AlIterationTracker.ConfigureResponse();   // zero _idBase once per request

// Syntax facts for captureValues (write sets) and iterationTracking (loops).
// Verbatim copy of HandleServerExecute:6629-6634 — it keys only on sourcePaths,
// which this handler already has, so nothing execute-specific carries over.
if (req.CaptureValues == true || req.IterationTracking == true)
    AlRunner.Infrastructure.AlScopeSyntaxResolver.Configure(
        AlRunner.Infrastructure.AlMemberSyntaxIndex.Build(sourcePaths),
        AlRunner.Infrastructure.AlCoverageSourceMap.Build(sourcePaths, relativeTo: null));
else
    AlRunner.Infrastructure.AlScopeSyntaxResolver.Clear();
```

In the existing `finally` (:6570-ish), reset both flags to `false` alongside
`AlCoverageTracker.Enabled` / `PerTestEnabled`, for the same warm-server
leak reason already documented there.

### 2. `TestExecutor.RunOne` (TestExecutor.cs, ~:1510-1615)

Extend the existing per-test bracket:

- At the `BeginTest` call (:1514): `AlValueCapture.Reset()` and
  `AlIterationTracker.Reset()`. Both are cheap no-ops when disabled
  (`Reset()` leaves the segmenter null when `Enabled` is false).
- Add memoized collectors mirroring `RunFirstCodeunitOnRun` (Program.cs
  :6896-6907): `Captured()`, `Loops()`, `CaptureTags()`, `UnresolvedScopes()`,
  each returning `null` when its flag is off so fields stay omitted.
- Pass them to **all five** `TestResult` constructions in `RunOne`:
  :1531, :1544 (Error), :1554 (Pass), :1566 (Fail), :1580 (Error).

Leave the out-of-body results untouched (`:767`, `:831`, `:857` — ctor error,
skipped, ctor error); they have no test body and must stay null.

### 3. Messages (design point to settle in review)

`execute` emits response-level `messages` tagged with `loop`/`iteration` via
`AlIterationTracker.ResponseMessageTags`. For `runtests`, per-test messages are
the natural shape. Options: add `Messages` to `TestResult`, or keep them
response-level and tag with the test key. Recommend per-test, consistent with
`capturedValues`. Note this interacts with BC's UI-handler rule: a `[Test]`
calling `Message()` without a `[MessageHandler]` throws
`NavNCLMissingUIHandlerException`, so most real tests will route messages
through handlers.

## Testing

- **Unit** — per-test partitioning: two tests in one codeunit, each with its own
  loop; assert captures/loops attach to the right test and loop ids do not collide.
- **Server** — `runtests` with `captureValues`/`iterationTracking` on a bundle
  whose test body has a `for` loop: assert `tests[].capturedValues` tagged with
  `loop`/`iteration` and `tests[].loops[].iterations[]` 1-based.
- **Negative** — flags off ⇒ fields omitted; statements executed outside a test
  window are not attributed.
- **Warm server** — two sequential `runtests` requests must not leak state
  (the reason `Reset()` exists rather than just `Enabled = true`).
- **Regression** — `coverage` / `perTestCoverage` output unchanged.

## Scope

**In:** `captureValues` + `iterationTracking` on `runtests`; per-test attribution;
docs update removing "execute only".

**Out:** changes to `execute` behaviour; wire schema changes; new request flags;
`affectedOnly` interaction beyond leaving it working.

## Risks

- **Cost when enabled.** Per-test reset/collect adds work proportional to
  statements executed. Both flags stay opt-in and default false, so the default
  `runtests` path is unchanged.
- **Single-slot assumption.** Per-test state relies on "exactly one test body runs
  at a time", already documented and relied on by `AlCoverageTracker._currentTestKey`
  and `AlCurrentStatement`. No new assumption introduced.
- **Bundle-level syntax resolution — checked, not a risk.** `AlScopeSyntaxResolver`
  is configured only in `HandleServerExecute` (:6629-6634), but that block keys
  solely on `sourcePaths` and costs one parse per request. `HandleServerRunTests`
  has the same input, so it is a verbatim copy rather than new work.
- **Extra parse per request.** `AlMemberSyntaxIndex.Build` + `AlCoverageSourceMap.Build`
  add one source parse when either flag is on — the same cost `execute` already
  pays, and skipped entirely when both flags are off.

## Consumer impact (ALchemist)

Closes the gap where test runs silently lose inline values and iteration
stepping. ALchemist already requests both flags on `runTests`, so no client
change is required — the features light up once the runner reports them. It also
lets `test/smoke/runtimeSmoke.smoke.ts` assert per-test captures and iterations
against a released runner instead of the retired fork.
