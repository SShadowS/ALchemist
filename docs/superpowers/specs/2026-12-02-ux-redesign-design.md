# ALchemist 1.0: UX redesign

Date: 2026-12-02. Status: draft, direction accepted by the owner.
Builds on `2026-12-02-runner-v3-only-design.md` (the engine). No runner changes.

## Decision

Fewer surfaces, each with one job. No new panels, no sidebar, no second results tree.
Pass/fail, history, coverage and debug belong to the VS Code Testing UI. ALchemist owns
three things: the run, the focused test, and the iteration.

## Mental model

> ALchemist shows what your code did the last time it ran. A run is a scratch run or a
> test run. In a test run the values you see belong to one test: the focused test.

| Noun | Meaning | Lives in |
|---|---|---|
| Run | One save, one Run Now, or one Test Explorer click. One TestRun, however many apps. | Status bar, Test Explorer |
| Focused test | The one test whose values are painted. Never a union of tests. | Inline text, hover, status bar |
| Iteration | The step of one loop in the focused test (or the scratch run). | CodeLens on the loop |

Rules:

1. One piece of state, one surface.
2. Positions come from statement ids only. A value or message that cannot be placed is not shown inline.
3. Old results look old: after an edit the values of that file dim until the next run ends.
4. ALchemist never opens a panel on its own.
5. Results belong to the run that produced them, not to the editor that is active when it ends.

### Value buckets

A bucket is keyed by the test item id (`test-<app guid>-<codeunit id>-<method>`), never by the
procedure label. A scratch run has one bucket. Each bucket holds the test's captures, its loops,
whether it failed, its message, its declaration (file and `procedure` line) and the statement
index of the app result it came from. Statement ids are unique per runner response only, so a
bucket is always read with its own index.

Buckets survive between runs and are replaced per test when that test runs again. A run where
nothing was affected changes nothing. `Clear Results` empties them all, and they stay empty
until the next run.

A bucket also keeps the failure position the runner sent (file, line, column), when it sent one,
and the app folder its relative paths are resolved against. Capture files are stored absolute.

`×N` hit counts come from the statement table of the app result, which covers every test of that
run, not only the focused one. With a focused test they are read from its bucket's index. With no
focused test they are read from the newest index that knows the file, so a file with coverage and
no captures still shows them.

### Focus order

Recomputed when a run ends, when the cursor moves to another test, and when the active editor changes:

1. The test at the cursor: the nearest `[Test]` declared at or above the cursor line in that file.
   (Test items carry a one-point range today, so "inside the range" only matches column 0 of the
   `[Test]` line. No parser: a helper procedure below a test counts as that test.)
2. Else the test already focused, if it has a bucket.
3. Else the first failing test that reached the active file.
4. Else the first test that reached the active file.

A test "reached a file" when it has a capture there. `Focus Test...` sets the focus by hand;
rule 1 still wins when the cursor enters another test. A cursor move that does not change the
focus repaints nothing.

## Surfaces

| Surface | Shows | When |
|---|---|---|
| Inline text | Values of the focused test or the scratch run, `×N` hit counts, `Message()` text, `✗ message` on a failed test | After a run, in every visible AL editor. Dimmed after an edit to that file. |
| CodeLens on a loop | `◀  3 of 10  ▶  Table` (or `◀  All (10)  ▶  Table`). The counter toggles between the stepped view and All. | The loop ran 2 or more times in the focused test or scratch run. Same lens in scratch files. |
| CodeLens on line 1 of a scratch file | `Runs against: Sales App` or `Runs standalone`. Click picks the app. | Scratch files only. |
| Status bar, one item | See the table below. Click opens the action menu. | Always. |
| Hover | Values of the focused test for the statements on the hovered line of this file; narrowed to the hovered word when it names one of them. Full series for a loop, capped at 50. The header names the test. In a stepped loop: that iteration's values for the line. | Only on a line that has a capture. |
| Iteration table (webview) | As today. Columns are every variable of the loop, not only those of iteration 1. | On `Table`. |
| Log (output channel `ALchemist`) | One block per run and app, runner errors, compile errors, the "nothing affected" line. Appended, never cleared per app. | Only when the user opens it. |
| Test Explorer, Test Results | Pass, fail, skipped, not run, messages, stack text, coverage, debug. The stop button stops save runs too. | Native. |
| Notifications | Runner missing or too old (once per session, never per save). Runner killed after a stuck test, with what it cost. The one-time run-on-save question. | |

Failure mark: when the runner gives a source file and line, the mark sits there, in that file,
which may be another file than the test's. When it gives no file or no line (AL Runner #9985), the
mark sits on the test's `procedure` line, which test discovery already knows. Every failed test
gets its mark, not only the focused one.

Compile errors go to the log and the status bar. They are not fed to the Problems panel: the AL
Language extension already reports them.

Dimming of lines that did not run, and the coverage gutter, stay scratch only.

### Status bar states

| State | Text |
|---|---|
| No runner | `$(warning) AL Runner missing` (tooltip: the locator's message) |
| Idle, no results | `$(beaker) ALchemist` |
| Running, under 3 s or after the first test line | `$(sync~spin) Running $(debug-stop)` then `$(sync~spin) 12 done $(debug-stop)` |
| Running, 3 s with no test line | `$(sync~spin) Compiling, a first run can take a minute $(debug-stop)` |
| Stopping | `$(sync~spin) Stopping after the current test` |
| Test result | `$(check) 41/41` or `$(error) 40/42`, then `$(eye) TestPostInvoice` when a test is focused |
| Run failed (compile error, runner error) | `$(error) Run failed` (tooltip: first error line) |
| Scratch result | `$(check) Scratch 120 ms` or `$(warning) Scratch failed` |

Counts are for the whole run, summed over its apps. Red background only when a test failed or
the run failed; skipped and not-run tests are not failures. No protocol version anywhere.

The action menu (quick pick): Stop (first while running), Run Now, Run All Tests, Focus Test...,
Clear Results, Open Scratch File..., Show Log. With no runner: Open Install Guide, Find AL Runner Again.

## Flows

**Save.** Saving an AL file runs the affected tests of its app and the apps that depend on it
(`alchemist.runOnSave`). `Run Now` does exactly what a save does, through the same controller
path, so there is one TestRun and no replayed copy. A dirty file is saved first. Outside any app:
"This file is not in an AL app." A newer save cancels the running one and runs when it has ended;
of several waiting saves only the latest runs.

One run at a time, whatever started it: the runner answers one request at a time and `cancel`
stops whichever is in flight, so every run goes through one gate in the test controller. A save,
`Run Now` and `Run All Tests` are replaceable: a newer one cancels a running replaceable run and
replaces a waiting one. A Test Explorer run is never cancelled or dropped by a save; a save that
arrives during one waits for it to end.

**Stale values.** An edit dims the inline text of that file (the text color of each value becomes
`disabledForeground`). The dimming ends when a run that started after the edit, and that included
the file's app, ends without being cancelled. This includes a run where nothing was affected.

**First save in a workspace.** The run happens, and one question is asked once per workspace:
"ALchemist runs the affected tests when you save. Keep it on in this workspace?" `Keep on` /
`Turn off here` (writes `alchemist.runOnSave: off` to the workspace).

**No runner.** One notification at activation. Saves say nothing. `Run Now` shows the reason once.
A Test Explorer run waits for the runner lookup instead of saying "not ready yet".

**Stop.** `Stop Run`, the menu, and the Test Results stop button all cancel through the run's own
token. The runner ends after the current test and stays warm. After 5 seconds the runner is killed:
"The test did not stop. AL Runner was restarted, so the next run compiles again (about a minute)."

**Iterations.** `Alt+.` and `Alt+,` step the loop at the cursor in the active file. Stepping
changes only the lines of that loop, and places values and messages by statement id, as the All
view does. Cursor moves do not reset it. A focus change loads the new test's loops and starts at All.

**Scratch.** `New Scratch File` opens a standalone scratch file. The line-1 lens picks an app; the
choice is stored per file. `Open Scratch File...` lists the existing ones. `Move Scratch File to
Workspace...` moves the file and removes the scratch copy. Scratch runs on save.

## Commands

All with `"category": "ALchemist"`. Palette entries carry a `when`.

| Id | Title | Palette `when` |
|---|---|---|
| `alchemist.runNow` | Run Now | `editorLangId == al` |
| `alchemist.runAll` | Run All Tests (this app and the apps that depend on it) | `editorLangId == al` |
| `alchemist.stopRun` | Stop Run | `alchemist.running` |
| `alchemist.focusTest` | Focus Test... | `alchemist.hasResults` |
| `alchemist.clearDecorations` | Clear Results | `alchemist.hasResults` |
| `alchemist.showLog` | Show Log | always |
| `alchemist.newScratchFile` | New Scratch File | always |
| `alchemist.openScratchFile` | Open Scratch File... | always |
| `alchemist.selectScratchApp` | Select Scratch App... | `alchemist.isScratchFile` |
| `alchemist.saveScratchAs` | Move Scratch File to Workspace... | `alchemist.isScratchFile` |
| `alchemist.deleteScratchFile` | Delete Scratch File (asks first) | `alchemist.isScratchFile` |
| `alchemist.iterationNext` | Next Iteration | `alchemist.hasIterationData` |
| `alchemist.iterationPrev` | Previous Iteration | `alchemist.hasIterationData` |
| `alchemist.iterationShowAll` | Show All Iterations | `alchemist.hasIterationData` |
| `alchemist.iterationTable` | Open Iteration Table | `alchemist.hasIterationData` |
| `alchemist.showMenu` | (status bar click) | never |

Renamed: `runWiderScope` to `runAll`, `showOutput` to `showLog`.

## Settings

| Setting | Default | Replaces |
|---|---|---|
| `alchemist.alRunnerPath` | `""` | unchanged |
| `alchemist.runOnSave` | `"affected"` (`affected`, `all`, `off`) | `runOnSave` (boolean) and `testRunOnSave`. An old `false` reads as `off`. Scratch files always run on save unless `off`. |
| `alchemist.showInlineValues` | `true` | `showCapturedValues` (was never read) and `showInlineMessages`: values, messages and failure marks |
| `alchemist.showHitCounts` | `true` | unchanged |
| `alchemist.showScratchCoverage` | `true` | `showGutterCoverage` and `dimUncoveredLines`, scratch only |

Five settings instead of thirteen.

## Keybindings

Every binding has `when: editorTextFocus && editorLangId == al`, plus the extra clause shown.

| Key | Command | Extra `when` |
|---|---|---|
| `Ctrl+Shift+A R` | Run Now | |
| `Ctrl+Shift+A Shift+R` | Run All Tests | |
| `Ctrl+Shift+A S` | Stop Run | `alchemist.running` |
| `Ctrl+Shift+A F` | Focus Test... | `alchemist.hasResults` |
| `Ctrl+Shift+A C` | Clear Results | |
| `Ctrl+Shift+A N` | New Scratch File | |
| `Ctrl+Shift+A O` | Open Scratch File... | |
| `Alt+.` | Next Iteration | `alchemist.hasIterationData` |
| `Alt+,` | Previous Iteration | `alchemist.hasIterationData` |
| `Ctrl+Shift+A A` | Show All Iterations | `alchemist.hasIterationData` |
| `Ctrl+Shift+A T` | Open Iteration Table | `alchemist.hasIterationData` |

Key check:

- `Alt+.` and `Alt+,` are one stroke and repeat when held. Period and comma are unshifted keys on
  a Danish keyboard. The VS Code default keybindings reference
  (code.visualstudio.com/docs/reference/default-keybindings) lists only `Ctrl+Alt+.`; neither
  bare key is bound.
- `Alt+N` / `Alt+P` were rejected: `Alt+P` is VS Code's "Toggle Preserve Case" in find, bound
  while the editor has focus (from the VS Code source, not on the reference page).
- Bracket keys need AltGr on Danish and German layouts, so they are out.
- `Ctrl+Shift+A` is "Toggle Block Comment" on Linux (reference page). With the `when` clause the
  chord prefix shadows it in AL editors only. Linux users rebind one of the two.
- Not checked: the AL Language extension's own keymap. Check in the Keyboard Shortcuts editor of
  the dev host before release.

## Deleted

- Settings: `showCapturedValues`, `showInlineMessages`, `showGutterCoverage`, `dimUncoveredLines`,
  `testRunOnSave`, `showOutputOnError`, `showIterationStepper`, `iterationFlashDuration` (fixed
  600 ms), `iterationHoverDetail`, `scratchProjectAppId`.
- Commands: `toggleProjectContext`, `iterationFirst`, `iterationLast`.
- Keys: `Ctrl+Shift+A` with Left, Right, Home, End.
- The launch attribute `program`.
- The status bar iteration stepper (four items), the `⟳ 3/10` ghost text (`IterationStepperDecoration`),
  the hover navigation links, the "Statement Coverage" section of the hover.
- The `:=` and `Message(` regexes of the iteration view, and the fork branch of `upstreamExecuteNormalizer`.
- The union bucket (`__legacy__`), buckets keyed by procedure label, hover matching by variable name.
- `updateFromResult` (the replayed TestRun) and the direct `engine.runTests` call of Run Now.
- The "protocol v1 (upgrade...)" tooltip, the "protocol v2" header, the `Inline: ... painted=` lines,
  the capture-filter and statement-table diagnostics.
- The `//alchemist: project` first-line comment.
- Auto-opening the output panel.

## Waits on the runner

| Need | Issue | Until then |
|---|---|---|
| `Message()` output on test runs | #9984 | Landed on runner `main` 2026-12-03. Built: inline for the focused test, in its loop steps, in Test Results. |
| Stack frames with file and line | #9985 | Failure mark on the test's `procedure` line. No stack-text parsing. |
| Positions on captures in the test line | #9986 | Landed. A capture takes its own file. Values still paint when the app's summary arrives, not per test: placement reads the statement table. |
| `execute` with `code` and `sourcePaths` | #9987 | Landed. Scratch files run as inline code; no generated `app.json`. A bare statement list with `sourcePaths` runs nothing (#10210); ALchemist sends whole objects. |
| Progress events during a cold compile | not filed | Time-based status text after 3 s without a test line. |
| Cancel inside a test | none | Cancel ends after the current test; kill after 5 s, and the message says what it costs. |

## Not in this redesign

- Run-as-you-type for standalone scratch. An inline `execute` reports its file as a temp path
  (`.../al-runner-execute-<pid>/Inline.al`), so every position needs a second mapping; `execute`
  has no cancel; and each keystroke that does not compile is an error state. Not small, not safe.
- A separate coverage run profile, continuous-run profile, runner picker, walkthrough.
- Debug of a multi-selection (the first item is debugged, as today).

## Order of work

1. Stop misreporting (dead setting, protocol texts, toasts, output clearing and auto-open, table CSP, `isScratchFile`, debug lines).
2. One run path (Run Now through the controller, the run's own token, one run at a time, latest save wins, stop message).
   Before the focused test: buckets are filled by the controller only, so Run Now must go through it first.
3. Focused test (buckets by item id, focus order, every visible editor painted from the buckets, hover by file and statement, failure mark).
4. One stepper (lens only, statement-id placement, cursor moves, one-stroke keys).
5. One status bar item with the focused test's name, the action menu, `Focus Test...`, stale dimming, Clear stays cleared.
6. Rename pass (settings, commands, `when` clauses, the run-on-save question, README, changelog).
7. Scratch (app lens, Open Scratch File, move on save-as).

The unit suite never calls `activate()`. Every behavior that needs a test lives in an exported
function or a class that takes its dependencies, not in a closure inside `activate()`.
`npm run test-compile` also compiles `test/integration` and `test/smoke`, so a step that removes
an API updates those files in the same step.
