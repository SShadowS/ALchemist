# Changelog

## 1.0.0 (2026-12-26)

ALchemist now runs on AL Runner 3 (the Rust rewrite) and nothing else.

### Breaking
- AL Runner 3.0.0-alpha.18 or newer is required, and it is also the newest one tested. AL Runner 2 is not supported any more, and there is no fallback.
- ALchemist no longer installs the runner as a `dotnet tool` on its own. When it finds no AL Runner 3 it asks to download it (11 to 18 MB, from the GitHub release, checksum checked) into the extension's storage. That download goes before a runner on your PATH, such as the `dotnet tool`; `alchemist.alRunnerPath` goes before both. An AL Runner 2 copy earlier on the PATH is skipped, and a runner that is too old gives an error that names the copy and its version.
- `alchemist.dotnetPath` is gone. AL Runner 3 needs no .NET SDK.
- A dependency you only have as a compiled `.app` without source cannot be run against. AL Runner 3 compiles dependencies from source.
- The precision/fallback tier in the status bar is gone, with the tree-sitter index behind it. AL Runner now decides which tests a change affects.
- Settings, nine instead of thirteen:
  - `alchemist.runOnSave` is now `affected`, `all` or `off` (default `affected`) and replaces the old on/off `runOnSave` and `testRunOnSave`. An old `false` still reads as `off`; an old `testRunOnSave` value is not read, so set `runOnSave` again if you used `all`.
  - `alchemist.showInlineValues` replaces `showCapturedValues` and `showInlineMessages`. It covers values, `Message()` output and the marks of failed tests.
  - `alchemist.showScratchCoverage` replaces `showGutterCoverage` and `dimUncoveredLines`. It covers the gutter marks and the dimmed lines of scratch files.
  - `alchemist.showOutputOnError` is gone. The log never opens on its own; open it with `ALchemist: Show Log` or `Show Log` in the status bar menu.
  - `alchemist.scratchProjectAppId` is gone. The app is picked per scratch file, in the lens on its first line.
- The `//alchemist: project` first-line comment does nothing any more, and `Toggle Project Context` is gone. A scratch file that has the comment runs standalone until you pick an app in the lens on its first line; the comment itself is an ordinary comment and can be deleted.
- Commands: the titles have no `ALchemist:` prefix of their own any more; the palette shows the category `ALchemist` in front, so they read the same there. `alchemist.runWiderScope` is now `alchemist.runAll` (`Run All Tests`) and `alchemist.showOutput` is now `alchemist.showLog` (`Show Log`). Keybindings and tasks of your own that name the old ids need the new ones.
- Most commands show in the Command Palette only when they can do something: `Run Now` and `Run All Tests` in an AL file, `Stop Run` while a test run or a scratch run is on, `Focus Test...` and `Clear Results` when there are results, the scratch commands in a scratch file, the iteration commands when a loop ran twice or more.
- Keys: every key works only while the cursor is in an AL editor. `Ctrl+Shift+A N`, `Ctrl+Shift+A R` and `Ctrl+Shift+A C` used to work everywhere, and `Ctrl+Shift+A A` and `Ctrl+Shift+A T` in any editor.
- The launch attribute `program` is gone. Use `bundleDir` or `sourcePaths`; with neither, the workspace folder is debugged.
- A click on the status bar item opens a menu. It used to open the output panel.
- The iteration stepper is the lens above the loop and nothing else. The four status bar items, the `⟳ 3/10` text after the loop line and the links in the hover are gone.
- `Next Iteration` is `Alt+.` and `Previous Iteration` is `Alt+,`, in AL editors. `Ctrl+Shift+A` with Left, Right, Home and End is gone, and so are the `First Iteration` and `Last Iteration` commands: click the counter to go back to all iterations, or pick a row in the table.
- `alchemist.showIterationStepper`, `alchemist.iterationFlashDuration` and `alchemist.iterationHoverDetail` are gone. The lens is always there, and a changed value is highlighted for 600 ms.

### Added
- The status bar says `Preparing, a first run can download 520 MB` when the runner's setup takes more than 3 seconds, with a runner that announces its phases (3.0.0-alpha.18). Scratch runs have no phases, so they do not say it.
- `Run Again with Same Seed` (command and status bar menu) repeats the last test run with the seed the runner used, so a test that failed on one draw of Random or one Guid can be replayed. The seed fixes Random per test, Guids, SystemIds and the clock step after a write. It does not fix the work date, the test order or install code. Scratch runs take no seed. The log names the seed of every test run (`Seed 1234`). Every other run draws a new seed, a save too, and `Clear Results` forgets it. A save run of the affected tests is repeated with every test of its apps. I have checked Random and Guids against 3.0.0-alpha.18; the rest of that list is what the runner says about its seed.
- When the runner leaves a dependency out, the log names it with the reason and the status bar tooltip says the result is not complete. A test the runner marks with an order hint shows the hint in its test output. The status bar keeps its counts and colour for such a run.
- `Profile Tests` in the Test Explorer and `Profile Test at Cursor` (command and status bar menu) profile the selected tests through the warm runner. One `.alcpuprofile` file per app goes to the extension's storage, replaces the last ones, and opens right away when the run was of one app. Microsoft's AL extension has a profiler view for the file; without it the file opens as JSON text. A profile run shows no inline values and no coverage.
- Record operations per routine after a profile run: a lens above the routine (`21 record operations in LoopModify`), a hover on its lines that lists them, and `Show Record Operations`, which lists them all, most frequent first, and jumps to the routine. An edit to a file removes its lenses and rows until the next profile run. A workspace on a network share (`\\server\share`) gets them too. The number in the lens counts operations on temporary records as well; the hover and the list mark those `(temporary)` and say that they make no database call on Business Central.
- A field assignment shows the field and the value it got (`L.Amount = 20`), inline, in the hover and as its own column in the iteration table (AL Runner PR 10790).
- Record operations per line, with a runner that lists them (AL Runner PR 10782, merged 2026-12-23, in the edge build, not in 3.0.0-alpha.18): the hover is on the line that made the call, and `Show Record Operations` jumps to that line.
- Limits of profiling: up to 3.0.0-alpha.18 the counts are per routine, not per line; there is no SQL text, because the runner has no SQL; the times are local times, far below Business Central's for record operations, so read the counts; instrumentation can need several GB of memory on a large suite.
- `Show Record Timeline` (command and status bar menu) opens a panel that replays what one test did to its records: a scrubber with one tick per record statement, the record variables of the routine with their loaded and assigned fields, and the tables with new, deleted, rolled back and changed rows. A step or a click on a row shows its line in the editor, where the statement is now if the file was edited since the run, and the open panel follows each new test run. Clear Results empties it. A test with more than 100 steps gets ticks without gaps so that all fit, and a click picks the step by its place along the bar; that part I have not seen on a screen. Limits: a table shows only the rows an event of this test told of, not what it held when the test started; a load tells no field values; `ModifyAll` and `DeleteAll` name no rows; test runs only, not scratch or profile runs.- ALchemist asks the runner for its capabilities and switches each newer feature on by name, not by version.
- A scratch file runs while you type, 0.4 seconds after the last keystroke, without a save. A newer run stops the one that is running. Code that does not compile leaves the last values in place, dimmed. `alchemist.scratchRunOnType` turns it off. While you type, code that does not compile shows `Scratch does not compile yet` in the status bar; `Scratch failed` is for a save and for code that fails when it runs.
- The log and the status bar tooltip show how the runner split the time of a test run: compile, setup, tests, coverage (`Compile 41.2 s (built), setup 0.4 s, tests 1.9 s, total 43.9 s`). These are the runner's own numbers, so a runner that does not send them shows none. Parts under 0.05 seconds are left out, a run of several apps shows the last app's line in the tooltip, and a scratch run has no such line.
- TDD mode (`alchemist.tddMode`, off by default): tests run against stubs for what they call and the app does not declare yet, so a test can fail before its code exists. Test Results lists the stubs under each test that ran one, as the declaration to write. With it on, a misspelled name is a stub too and not a compile error, and switching it makes the next run compile again.
- Two settings for test runs, both off by default. `alchemist.stopAfterFirstFailure`: after a test fails, the later tests of the same codeunit do not run and show as not run; other codeunits still run. `alchemist.testTimeoutSecs`: a time limit per test in whole seconds, where `0` leaves the runner's own 20 seconds; the runner counts the CPU time of the test, not the wall clock. Neither applies to scratch runs.
- Coverage per test: in VS Code 1.96 or newer the Test Coverage view can filter a file's coverage to one test, so you see which tests ran a line.
- When the runner is newer than the newest one this ALchemist was tested with, the log and the status bar tooltip say so. No dialog. It goes by the version number: a build of `main` that still reports the tested version gets no note.
- Compile errors of a test run show in the Problems view, on their file and line, with the source `AL Runner`. The next test run empties the list. The status bar shows the first error and the log has them all. The errors of a scratch file show there too, on the scratch file, and so do the errors of an app with no test codeunit.
- Running a test, a codeunit or a selection from the Test Explorer runs only those tests, not the whole app.
- The runner lists the tests for the Test Explorer, so a `[Test]` that shares its line with something else, or a quoted test name, is found too.
- A failed test is marked at the line that failed, also inside another codeunit, and Test Results opens that line. Each stack frame there is a link to its line.
- Saving a file runs the tests the change can affect (`runOnSave: affected`). When nothing is affected, the last results stay on screen and the log says how many tests were left alone.
- After the first save that runs tests in a workspace, ALchemist asks once: "ALchemist runs the affected tests when you save. Keep it on in this workspace?" `Turn off here` writes `alchemist.runOnSave: off` to the workspace settings. Scratch saves do not ask.
- `Ctrl+Shift+A S` stops the run, while a test run or a scratch run is on.
- One status bar item. It shows the run while it is on, then passed/total for the whole run and the name of the focused test.
- Latest save wins: a newer save stops the running save and runs when it has ended, and of several waiting saves only the latest runs.
- A test the runner did not run and a skipped test show as skipped in the Test Explorer, with the reason in the output of the test. They used to show as errors. A timed-out test still shows as an error.
- Inline values and loop iterations on test runs come straight from the runner, per test.
- The debugger steps: `Step Over`, `Step Into` and `Step Out` work, and debugging one test runs only that test.
- Debug from the Test Explorer takes the whole selection: several tests, a codeunit, and the tests you excluded are left out. It used to debug the first selected item only, and a codeunit ran every test of the app. Not yet tried with several tests against a runner.
- `ALchemist: Stop Run` ends the running test at once and keeps the runner warm. That test shows as not run. The runner is restarted only when a test does not end within 5 seconds, and a message says what that costs: the next run compiles again (about a minute).
- The stop button of Test Results stops a run that a save, `Run Now` or `Run All Tests` started, not only a run started in the Test Explorer.
- Scratch runs show coverage gutters, dimmed lines and a coverage percentage again, from the runner's statement table.
- `ALchemist: Focus Test...` (`Ctrl+Shift+A F`) lists the tests that reached the open file, failing first, and shows the values of the one you pick. It stays until the cursor enters another test.
- A lens on the first line of a scratch file says what it runs against: `Runs standalone` or `Runs against: <app name>`. A click (or `ALchemist: Select Scratch App...`) lists `Standalone` and the apps of the workspace, stores the choice for that file and runs the file again. A new scratch file starts standalone.
- `ALchemist: Open Scratch File...` (`Ctrl+Shift+A O`) lists your scratch files, newest first, with the first line of code and the date each was last changed. With no scratch file it offers `New Scratch File`.
- The status bar menu: Stop (while a run is on), Run Now, Run All Tests, Focus Test, Clear Results, Open Scratch File, Show Log. With no runner it has Open Install Guide and Find AL Runner Again, which looks for the runner again without a window reload.
- After you edit a file, its inline values, messages, hit counts and failure marks are dimmed. The dimming ends when a run of that file's app, or of an app that depends on it, ends without being stopped. A file that had unsaved edits when the run started stays dimmed, because the runner read the file on disk. A scratch file's dimming ends with its own run.

### Changed
- Inline values are easier to read. A statement that ran more than once shows its last value and how many there were (`i = 4  (last of 4)`), not `1 ‥ 4 (×4)` or `2 | 4`. An empty value shows as `(empty)`.
- The hit count of a line is counted in the focused test, as the values are, and reads `ran 28×`, not `×28`. It used to count every test of the run. A line whose value already says the same number shows no count.
- `al-runner serve` starts as soon as the runner is found, when the workspace has an AL app. It used to start at the first run. A workspace with no app starts nothing.
- A selection from the Test Explorer is sent to the runner as the list of the selected tests, not as the tests to leave out.
- A scratch file is sent to AL Runner as inline code, together with the app you picked for it and the apps that one depends on, if any. Nothing is written next to the scratch file.
- `Message()` output of the focused test is shown inline, in its loop steps and in the test's output in Test Results.
- `Save Scratch As...` is now `Move Scratch File to Workspace...`: it writes the file to the place you pick, closes the scratch editor, deletes the scratch copy and opens the new file. It used to leave the scratch copy behind. When the file cannot be written, nothing is closed or deleted.
- `Delete Scratch File` asks first, and unsaved changes in the scratch file no longer raise a save prompt on the way.
- `Message()` output in scratch files is placed by statement, not by matching `Message(` in the source text.
- "Run Wider Scope" is now `Run All Tests`: every test of this app and the apps that depend on it, affected or not.
- The output panel is a log. It never opens on its own, and nothing in it is needed to read a result: that is in the editor, the status bar and the Test Explorer.
- One stepper: the lens above the loop. `Alt+.` and `Alt+,` step it from the keyboard.
- `Run Now` does what a save does: it saves the file if it has changes and runs the affected tests of its app and the apps that depend on it, as one test run. It used to run every test of the app a second way and replay the result into the Test Explorer. In a file outside every app it says "This file is not in an AL app."
- One run at a time. A save never stops or drops a run you started in the Test Explorer: it waits for it.
- While any test run is on, the status bar shows it, also for a run started in the Test Explorer: `Running`, then `12 done` as tests finish. It says Compiling while the runner compiles, also when the next app of a run compiles. A scratch run says it after 3 seconds.
- After a test run the status bar shows passed/total for the whole run, summed over its apps (`41/41`), and the name of the focused test. It used to show the counts of the last app only. The background is red only when a test failed or the run itself failed (`Run failed`, with the first error line as tooltip); skipped and not-run tests no longer turn it red. The tooltip no longer has a coverage percentage.
- A scratch run shows `Scratch 120 ms` or `Scratch failed` in the status bar.
- When a save affects no test, the note also shows in the status bar for 3 seconds, and the last result stays there.
- A save of an AL file outside every app runs nothing, also with `runOnSave: all`.
- No runtime npm dependencies are left (tree-sitter and the XML parser are gone), so the extension is smaller.
- The log keeps every run of a session. It used to be cleared for each app, so a run over several apps showed only the last one.
- With no usable AL Runner the status bar shows `AL Runner missing` with the reason as tooltip. A save no longer raises an error message each time, and a Test Explorer run waits for the runner lookup instead of reporting "not ready yet".
- Inline values are those of one test, the focused one: the test the cursor is in, or else the first failing test that reached the open file, or else the first test that did. They used to be the values of every test of the last run mixed together. Every open AL editor shows the same test.
- Values stay when another run starts. A test's values are replaced when that test runs again, and `ALchemist: Clear Results` removes them all.
- The hover shows the focused test's values for the hovered line, names the test, and lists at most 50. It no longer has a "Statement Coverage" section; coverage is in the Test Explorer.
- A loop's iterations belong to the focused test. They used to be loaded for every test of a run at once.
- The loop lens reads `◀  3 of 10  ▶  Table`, or `◀  All (10)  ▶  Table`. A click on the counter switches between one iteration and all of them. Scratch files get the same lens.
- Stepping a loop changes only the lines of that loop. The lines outside it keep their values, messages and hit counts. Per-iteration gutter marks and dimming are for scratch runs only.
- Moving the cursor no longer resets a stepped loop. A loop goes back to all iterations when another test gets the focus or a new result arrives.
- The hover in a stepped loop shows `Iteration 3 of 10` and that iteration's values for the hovered line, with `(was X)` for a value that changed since the iteration before.
- The iteration table has a column for every variable the loop captured, not only those of the first iteration.
- The status bar tooltip and the output header no longer name a protocol version, and the `Inline: ...` debug lines are gone from the log.
- Error messages say "AL Runner", not "AL.Runner".

### Fixed
- The Test Coverage view shows the covered and uncovered statements of a test run. It showed only the per-file percentages.
- A test is found however many comments, attributes and blank lines stand between `[Test]` and its `procedure`. It used to be lost when the procedure was more than 3 lines below.
- `Delete Scratch File` and `Move Scratch File to Workspace...` also remove the `app.json` an older version wrote next to the scratch file, so the folder goes too.
- Every failed test gets its red mark and message, not only the last one. A failure the runner gives no position for is marked on the test's `procedure` line.
- Results no longer depend on which editor has the focus when a run ends. A result that arrived while another file or panel was active used to be painted into the wrong file, or not at all.
- An editor you open or reveal after a run is painted too.
- Switching inline values off works: with `alchemist.showInlineValues` set to `false` no value is painted. The old `showCapturedValues` was never read.
- A stepped loop places each value and message by the statement that produced it, as the all-iterations view does. It used to look for `:=` and `Message(` in the source text, so a `total += i` line showed nothing, a line with two assignments showed one, and a message could land on the wrong `Message` call.
- `Next Iteration` and `Previous Iteration` step the loop of the file you are in. With loops on the same line number in two files they could step the other file's loop.
- With the same file open in two editors, the highlight of a changed value now ends in both.
- Clicks in the iteration table work: selecting a row, opening a nested loop, going back and "Show all". The panel's content security policy blocked the inline handlers they used.
- A file is a scratch file only when it lies in ALchemist's scratch folder. A workspace path that merely contained `alchemist-scratch` used to be run as a scratch file.
- The runner no longer stops answering in a long session. Nobody read what it writes to stderr, so after some hundred runs the pipe was full and every run hung until the runner was restarted.
- A loop with many iterations no longer freezes the window after the run. Sorting the values into iterations took time with iterations times values: about 6 seconds for a loop of 20000 rounds, on every run. The runner still sends every iteration, so a very large loop still takes its time to arrive.
- An app with no test codeunit no longer turns the status bar to a red `Run failed` when the tests of the other apps ran. The log now prints the runner's warning for that app.
- A stop or a newer save that comes while the run still waits behind another request to the runner now stops it. The run used to start afterwards and run to its end.
- `alchemist.alRunnerPath` is checked the way the runner is started, without a shell. A path with a variable such as `%USERPROFILE%` in it used to pass the check, and then every run hung. It now gives an error that names the path; write the full path.
- A runner that cannot be started fails the run with the error. It used to say Running until you pressed Stop.
- The Test Explorer lists the tests of a workspace with AL files before you open one. The extension used to start only with the first AL file.
- An iteration table that VS Code restores after a reload shows its placeholder also when no AL file is open. The tab used to stay blank.
- Text with letters such as `ø` or `ü` in a message, a value or a file path arrives whole. A letter that fell on the border of two chunks of runner output used to turn into two `�`, and a file with such a path could lose its values and coverage for that run.
- `Profile Test at Cursor` saves a changed file first and then picks the test. It used to pick by the lines of the last saved text, so with unsaved lines above the cursor it could profile another test.
- The Test Explorer follows `.al` files that change outside the editor: a git pull, a branch switch, a file deleted in the Explorer. It used to wait for a save in the editor. A test that still has no item when its result arrives is not shown for that run; the tree is read again when the run ends.
- Inline values, messages, hit counts, failure marks and the loop lens stay with their statements when you add or remove lines after a run. The first edit used to put them back on the line numbers of the run. The hover follows too, and says when the values are from before the last edit. Each test follows the edits since its own run, so a test that a later run left out (an affected run, one test from the Test Explorer, a stopped run) keeps its place. Its text is no longer dimmed once a run of its app completed, though its values are from before the edit. Limits: a line break typed in the middle of a statement keeps the text on the first half, `Next Iteration` and `Previous Iteration` still find the loop by the line numbers of the run, and so does the line number in the iteration table.
- A test gets its loops back after a scratch run. The scratch run took their place, and the lens and `Alt+.` were gone until the cursor visited another test.
- Typing in a scratch file no longer stops a test run. The scratch run waits for a save run, `Run Now` or `Run All Tests` to end; it used to stop them, and the rest of the tests showed as skipped. A scratch run still replaces a scratch run, and a newer save still stops a run that a save, `Run Now` or `Run All Tests` started.
- A change of `alchemist.alRunnerPath` is used without a window reload. The run that is on ends on the old runner, then the new one is started; its first run compiles again. Test runs kept the old runner until a reload, while the debugger already used the new one. A path that does not work gives the error at once.
- Switching `alchemist.showInlineValues`, `alchemist.showHitCounts` or `alchemist.showScratchCoverage` repaints the open editors at once.
- A folder you add to the workspace gets its apps into the Test Explorer, and the apps of a folder you remove go. It used to take a window reload.
- A loop inside a loop gets one lens, not one per time it ran. The lens, `Alt+.`, `Alt+,` and the hover are for the run of the inner loop in the outer loop's current iteration; with the outer loop at all iterations, for its first run. The tooltip of the counter says which outer iteration. An outer iteration that did not reach the inner loop shows no lens for it. The other runs are in the iteration table.
- With an outer and an inner loop both stepped, the hover shows the loop that was stepped last, as the inline values do. It used to show the innermost one.
- A file that two test apps depend on shows the coverage of both in a run of both. The app that ran last used to replace the coverage of the first. The statements are matched by line and column.
- A file you edit while a profile run is on gets no record operation lenses or rows from that run. They used to land on the line numbers from before the edit.
- An `al-runner` in a PATH folder with a letter such as `ø` in its name is found. ALchemist now reads the PATH folders itself and no longer asks `where`, which printed such a path in the console's code page.

### Known limits
- ALchemist needs an extension that supplies the language `al`, in practice Microsoft's AL Language extension. It does not check for one: without it nothing runs and no message says why.
- A save run of a Business Central 26 app with Microsoft's System package in `.alpackages` fails in AL Runner 3.0.0-alpha.18. Set `alchemist.runOnSave` to `all` for such an app. Versions 27.0 to 29.1 work.
- AL Runner 3 is in alpha. Its protocol refuses fields it does not know, so a runner newer than the one tested here can break a run until ALchemist catches up. The status bar tooltip says when you run such a runner.

## 0.6.1 (2026-09-08)

### Changed
- Loop iteration tracking is now **active**. 0.6.0 shipped the consumer for the upstream iterations wire, but no published AL.Runner emitted it yet, so tracking stayed dormant. AL.Runner 2.11.0 is the first release carrying it (StefanMaron/BusinessCentral.AL.Runner#2475), so the Iteration Table, stepper, hover, and per-iteration inline values now light up.
- AL.Runner 2.11.0 is now the minimum supported version.

## 0.6.0 (2026-09-03)

### Added
- Inline execution counts (`×N`) on lines that ran more than once, from AL.Runner 2.7.0's per-statement coverage table.
- Per-statement hover breakdown showing each statement's column span and its own hit count.
- Breakpoint debugging of AL tests via AL.Runner's Debug Adapter (`--dap stdio`) — Debug from the Test Explorer or the `ALchemist: Debug AL Tests` launch configuration. Stepping is not yet implemented upstream and behaves like continue.
- Loop iteration tracking now consumes the upstream AL.Runner iterations wire (StefanMaron/BusinessCentral.AL.Runner#2475), retiring the private runner fork. Values, messages, and executed lines are paired per loop iteration, and the Iteration Table, stepper, hover, and inline decorations all read the upstream shape. The wire is merged upstream but is not in a published AL.Runner release yet — until one ships, iteration tracking simply stays inactive and everything else runs normally on AL.Runner 2.7.0 or newer.

### Changed
- Captured values are now placed at exact statement positions from the coverage table. The previous heuristic (statement id as an index into covered lines) is gone; it mis-placed values on multi-statement lines.
- Native coverage details now carry real statement ranges and per-statement counts instead of column-0 positions with line-summed hits.
- AL.Runner 2.7.0 is now the minimum supported version.

### Fixed
- The Iteration Table no longer comes back blank after a window reload or restart. A `WebviewPanelSerializer` rehydrates the restored panel, which now shows a placeholder until the next run repopulates it.

## 0.5.10 (2026-04-30)

### Restored

- **Loop-variable per-iteration values now render inline.** Previously the loop counter `i` in `for i := 1 to 10 do` arrived as a single capture at test scope (final value 10), so inline display showed `i = 10` instead of the v0.3.0 `i = 1 ‥ 10 (×10)` distribution. AL.Runner's `IterationInjector` now emits a per-iteration capture for the loop variable, so it flows through the same compact-form rendering as assignment targets. The smoke test now asserts both the loop variable AND the assignment target populate per-iteration.
- **Nested loops no longer double-count captures.** Previously inner-loop captures appeared in BOTH the inner step and the outer step (snapshot/delta math wasn't stack-aware). The runner's `IterationTracker` now uses per-loop accumulators — each capture lands in exactly one loop's iteration step (the innermost active one). Single-attribution by construction.
- **Mixed-case identifiers now match.** AL is case-insensitive for identifiers; declaration case (e.g., `myint`) may differ from source-text use (e.g., `myInt`). Inline render and stepping flow use case-insensitive lookups against `step.capturedValues` while preserving the runner's original case for display.

### Cross-repo dependency

Requires AL.Runner fork at the Plan E5 cut. Runner-side commits in `AlRunner/Runtime/IterationTracker.cs` (per-loop accumulators), `AlRunner/Runtime/{ValueCapture,MessageCapture}.cs` (route to innermost loop), and `AlRunner/IterationInjector.cs` (loop-variable capture injection with correct `ScopeToObject`-resolved object name). Plan document at `docs/superpowers/plans/2026-04-30-plan-e5-fix-confirmed-gaps.md`. Companion gap-tracking at `Gaps.md` in the AL.Runner fork — the Confirmed section is now empty.

### Architectural note

Plan E5 Group A's per-loop accumulator design supersedes Plan E4's `TestExecutionScope`-based snapshot/delta math: `IterationTracker.FinalizeIteration` no longer reads from the test scope at all; it copies directly from the active loop's own per-iteration accumulator. Same downstream contract (per-iteration captures populate), cleaner state machine, no nested-loop attribution issues.

## 0.5.9 (2026-04-30)

### Restored

- **Iteration stepping now updates inline captured values.** v0.5.7 fixed which editor the stepping flow paints into; v0.5.8 fixed cross-platform path normalization in tests. Neither was enough to make stepping show per-iteration values: `step.capturedValues` was always empty in the v2 wire format because `IterationTracker.FinalizeIteration` (in AL.Runner) sampled the global `ValueCapture.GetCaptures()` aggregate (only populated when `ValueCapture.Enable()` had been called — the legacy v1 `--output-json` path) instead of the per-test scope (`TestExecutionScope.Current.CapturedValues`, which the v2 streaming path always populates). The same architectural bug also affected `step.messages` (parallel `MessageCapture.GetMessages()` aggregate). User-visible symptom: stepping to iteration N updated the indicator but the inline `j = ?` text disappeared because there was nothing to render. The runner now reads from the active scope; per-iteration captures and messages populate end-to-end on both the v1 `--output-json` and v2 `--server` paths (they share the same `IterationTracker.FinalizeIteration` code).

### Tests

- Two new `@vscode/test-electron` integration tests (no mocks, real APIs) drive the iteration-stepping flow through real VS Code APIs:
  - `iterationStepping.itest.ts` — drives `applyIterationView` against a real opened editor and asserts inline contentText.
  - `iterationStepperDecoration.itest.ts` — drives the stepper indicator through `visibleTextEditors`.
  - Every VS Code API call is annotated with its canonical documentation URL (https://code.visualstudio.com/api/...) so future engineers can validate behavior against the spec without guessing.
- Smoke test extended with per-step capture assertions so the symptom can't recur silently.
- Parity suite tightened: per-step variable names are now part of the v1↔v2 projection, so future iteration-related drops surface as parity diffs.

### Cross-repo dependency

Requires AL.Runner fork at the Plan E4 Group A cut. The runner-side fix sits in `AlRunner/Runtime/IterationTracker.cs` (FinalizeIteration reads from `TestExecutionScope.Current.CapturedValues` and `.Messages` instead of the global aggregates). Plan documents at `docs/superpowers/plans/2026-04-30-plan-e4-per-iteration-captures.md`. Companion gap-tracking doc at `Gaps.md` in the AL.Runner fork.

### Known gaps (Gaps.md tracks)

The same audit identified seven additional suspected gaps in AL.Runner that may surface as future symptoms — loop-variable single-capture, cancellation mid-iteration, nested loop attribution, zero-iteration emission, cache-hit iteration leakage, schema/emission edge cases, and variable-name casing. Documented in the AL.Runner fork's `Gaps.md` for future planning.

## 0.5.8 (2026-04-30)

### Fixes

- **`pathsEqual` cross-platform correctness.** The slash-tolerant comparison in `iterationViewSync.ts` and the duplicate one in `iterationCodeLensProvider.ts` relied on `path.normalize` to convert backslashes to forward slashes. That works on Windows (the runtime target) but fails on POSIX, where `path.normalize` treats backslashes as literal path characters. The CI test suite runs on Linux and three Windows-style fixture paths in `iterationViewSync.test.ts` failed there. Manually normalize backslashes to forward slashes BEFORE `path.normalize` so the comparison works on both platforms. Also consolidates the two `pathsEqual` definitions — `iterationCodeLensProvider.ts` now imports the canonical version from `iterationViewSync.ts` (DRY).

### Internal

- v0.5.7 was tagged but the release workflow's Linux CI test run failed on the cross-platform issue above, so v0.5.7 was never published to the Marketplace. v0.5.8 supersedes it. The v0.5.7 git tag remains as a marker of the failed attempt.

## 0.5.7 (2026-04-30, never published)

### Fixes

- **Iteration stepping now updates inline values when dispatched from the Iteration Table panel.** When the user clicked a row in the table webview, `vscode.window.activeTextEditor` was undefined or pointing at an unrelated text editor (the panel is a webview, not a text editor). `onIterationChanged` and `IterationStepperDecoration.refresh` both early-returned on the missing active editor, leaving inline values frozen at the aggregate (last) value while the status bar correctly showed the new iteration. The flow now selects the correct editor by matching `loop.sourceFile` against `vscode.window.visibleTextEditors`, so stepping works regardless of which UI surface (CodeLens, keyboard, webview) dispatched it. Stepper decoration similarly refreshes every visible editor that contains a tracked loop, including in split-pane layouts.

### Tests

- New `iterationViewSync` helper module + 8 unit tests pinning path-equality and editor-selection semantics. The helper is the single source of truth for "which editor does this loop's data belong to?" so the same selector applies everywhere.
- New `IterationStepperDecoration — refresh paints all visible editors` unit test simulates the failure mode (no active editor + 2 visible editors in different files) and asserts decoration calls land on the matching editor and clear on the non-matching one.

### Code-path audit

Every `vscode.window.activeTextEditor` read in `src/` was reviewed. The remaining usages are correct: user-initiated commands (runNow, scratch ops, runWiderScope), save handler (the saved file IS the active editor by definition), result rendering (the user's saved file). Only the iteration-stepping flow had the cross-surface invariant problem.

## 0.5.6 (2026-04-30)

### Fixes

- **`IterationTablePanel` no longer crashes on v2 iteration data with omitted fields.** Plan E3 Group C tightened the AL.Runner v2 wire format to use `WhenWritingNull` serialization — empty `messages`, `linesExecuted`, and `capturedValues` arrays are now omitted from the JSON entirely rather than emitted as `null` or `[]`. `IterationStore.load` passed those undefined values straight through to `IterationStep`, and downstream `IterationTablePanel.updateContent` then crashed reading `step.messages.length`. Coerce all three fields to safe defaults at store load time. The v1 wire format always emitted the arrays, so existing v1 paths are unaffected.

### Tests

- New unit test asserts `IterationStore.load` tolerates the sparse-step shape (only `iteration` field present, all other arrays undefined). Reproduces the exact `TypeError: Cannot read properties of undefined (reading 'map')` that crashed the table panel in user runtime.

## 0.5.5 (2026-04-29)

### Restored from v0.3.0

- **Iteration stepper / table view.** AL.Runner v2's wire format silently dropped the `iterations` summary field when Plan E1/E2 modernized the protocol — `Pipeline.cs` already collected the data for the v1 `--output-json` path, but `Server.cs` never plumbed it through. ALchemist's iteration UI quietly degraded to no-op as a result. Plan E3 Group B (`AL.Runner` upstream) emits the field on the v2 summary with the same shape v1 produced, and Plan E3 Group D (consumer) pins the contract. Iteration Codelens, navigation keybindings, and table panel work again.

- **Compact loop captured-value rendering.** Inline display of loop iterations had collapsed to the last value (`myInt = 56`). Restored the v0.3.0 `myInt = 2 ‥ 56 (×10)` distribution form. 2-3 distinct values join with pipe (`a | b | c`); 4+ use compact-form. Hover continues to expose the full series, capped at 50 captures with a `_N omitted_` suffix to keep the hover legible on real workloads.

### Fixes (cross-repo)

- **AL.Runner emits absolute paths regardless of cwd.** The fork's `Pipeline.cs` previously emitted `Path.GetRelativePath(Directory.GetCurrentDirectory(), file)` for source-file paths. When ALchemist spawned the runner from VS Code's extension host, the cwd was VS Code's install dir and the resulting paths walked up several levels (`../../../../Documents/AL/<...>`). ALchemist's `path.resolve(workspacePath, sourceFile)` then walked to the wrong absolute path and silently dropped every capture. The runner now emits `Path.GetFullPath(file).Replace('\\', '/')`. The v0.5.4 `cwd`-pin workaround in `extension.ts` is removed; `ServerProcess.cwd` remains as a defensive opt-in for diagnostics.

- **`IterationTracker.Reset()` returns the tracker to a known disabled ground state** — defensive contract change. The injection in `Pipeline.cs` is unconditional now (mirrors the established `ValueCaptureInjector` pattern); cached assemblies serve both `iterationTracking=true` and `=false` requests without recompilation.

### Schema

- `protocol-v2.schema.json` documents `coverage[].file` and `capturedValues[].alSourceFile` as absolute fwd-slash paths, defines the new `IterationLoop` type, and adds `iterations` (array, omitted when not requested) to `Summary`. New definitions added for the protocol's `Ready` / `ShutdownAck` handshake lines so AJV validation covers a real runtime session. Sample at `docs/protocol-v2-samples/runtests-iterations.ndjson` captures a known-good wire payload.

### Tests

- New cross-protocol parity suite (`npm run test:parity`) drives a single AL fixture through both v1 (`--output-json`) and v2 (`--server`) producers and asserts UI-relevant equivalence on captures, iterations, coverage, and test statuses. Future protocol changes that drop or rename fields surface here, not in the user's editor weeks later. `npm test` chains unit → integration → parity. Suite skips cleanly when the fork binary or fixture isn't present.
- Smoke test extended to assert iterations populate end-to-end (`iterationCount === 10`, `steps.length === 10` for ALProject4's `for i := 1 to 10` loop) and to assert multi-valued captures arrive at the DecorationManager so the dedup regression can't recur silently.
- Unit tests pin `formatCaptureGroup`'s 0/1/2-3/4+ branches and `applyInlineCapturedValues`'s grouping behavior with concrete content-text regex assertions.

### Why this took several releases

A modernization PR (Plan E1/E2) shipped without a feature-parity audit against the prior release. Subsequent releases (v0.5.1 through v0.5.4) chased visible symptoms — captures missing, paths mismatched, gutter not painting — without surfacing the underlying spec gap. Plan E3 names that gap and locks parity into a test suite so it can't recur silently. The implementation plan is checked in at `docs/superpowers/plans/2026-04-29-plan-e3-protocol-v2-parity.md`.

## 0.5.4 (2026-04-29)

### Fixes

- **Inline captures and gutter coverage now match against absolute paths** (the wire shape AL.Runner `--server` actually emits). `findCoverageForFile` previously matched only relative paths (`entryPath === relativePath`) or a suffix-endsWith comparison that compared backslashes against forward slashes — so absolute fwd-slash paths from `--server` (e.g. `C:/Users/.../CU1.al`) fell through both branches and the function returned undefined. Every render path that uses `findCoverageForFile` (inline captures, gutter SVGs, dim-uncovered) silently no-op'd on v2 results in the user's runtime, even though earlier layer tests passed (they used relative-path fixtures that masked the bug). The matcher now resolves both sides to absolute, normalized, lowercase paths and compares.

### Observability

- The output channel header now stamps the running extension version and protocol version on every result: `━━━ ALchemist v0.5.4 · protocol v2 ━━━━━━...`. A one-time `ALchemist v0.5.4 loaded` line also lands when the channel is created. Saves "is this build picking up my fix?" debug cycles.

### Tests

- Added unit test `v2 applyResults with ABSOLUTE-path coverage + captures (server emits absolute paths) renders inline captures` that uses absolute fwd-slash paths matching the wire shape from `scripts/drive-server.ts`.
- Added integration test through real VS Code APIs (`@vscode/test-electron`) `v2 result with ABSOLUTE-path coverage entries (real --server wire shape) renders inline captures` — same shape, real `Document.lineAt`, real path resolution.
- Added end-to-end smoke test `test/smoke/runtimeSmoke.smoke.ts` that activates the real extension against the local ALProject4 + AL.Runner fork build, drives the engine, and asserts captures + coverageV2 + decoration manager state. Runs via `npm run test:smoke`. Skips when local paths missing.
- Added test seam in `extension.activate()` (`TestHooks` returned only when `ALCHEMIST_TEST_HOOKS=1`) so smoke tests can introspect runtime state without exposing internals to production consumers.

### Why we missed this

Layer tests had been written against fixtures with relative paths (`'src/Foo.al'`). The `--server` protocol emits absolute fwd-slash paths. `findCoverageForFile`'s relative-path branch matched the fixtures; the absolute-path branch (which would have caught this) didn't exist because the test fixtures never exercised it. The new smoke test runs the real engine against the real project, so the next time the wire shape diverges from what consumers expect, it surfaces here.

## 0.5.3 (2026-04-29)

### Fixes

- **Inline captured-value decorations now actually render on v2 results.** v0.5.2 fixed the per-capture `alSourceFile` so the file-path filter in `DecorationManager.applyInlineCapturedValues` matched correctly. But the same method ALSO needed coverage line data to map each capture's `statementId` → editor line — and `applyResults` was passing `result.coverage` (the legacy v1 cobertura-shape array, which is empty for v2 results because v2 routes coverage to `result.coverageV2` instead). Empty coverage → early return → no decorations. The fix translates `coverageV2` → v1 shape on-the-fly inside `applyResults` and passes that to `applyInlineCapturedValues`.

### Tests

- Added regression test `v2 applyResults with coverageV2 + per-capture alSourceFile renders inline captures (regression for the bug we shipped)` that drives `applyResults` with realistic v2 data and asserts `setDecorations` fires on the captured-value decoration type with non-empty ranges. This closes a previously-uncovered seam between layer tests (engine flatten, captureValueAdapter, per-test scope) and end-to-end rendering.

### Why we missed this

Tests existed for each individual layer (engine output shape, capture translation, per-test scope, coverage adapter) but no test exercised the seam where `applyResults` hands a v2 result to `applyInlineCapturedValues`. The implicit assumption — "all layers correct ⇒ rendering correct" — broke at the data-routing seam where v1's `coverage` field stayed empty for v2 callers. The new regression test closes that gap.

## 0.5.2 (2026-04-29)

### Fixes

- **Inline captured-value decorations now render on save-triggered runs.** v0.5.1 threaded `alSourceFile` from the test event into `v2ToV1Captured`, but that field is set only on FAILING tests (via stack-walking). Passing tests left it undefined; the fallback substituted `objectName` (e.g. `"CU1"`) which never matched the editor's file path, so DecorationManager silently dropped every capture. Requires the AL.Runner fork branch `feat/alchemist-protocol-v1` at commit `f2d2bb3` or later — the runner now emits a per-capture `alSourceFile` resolved via `SourceFileMapper.GetFile(objectName)`. The translator prefers the capture's own `alSourceFile`, falls back to the event's, and only as a last resort uses the lossy `objectName`.

### Internal

- `protocolV2Types.CapturedValue` gains optional `alSourceFile?: string`.
- `v2ToV1Captured(v2, fallbackAlSourceFile?)` now resolves `sourceFile` in priority order: per-capture → fallback → objectName.

### Requires

- AL.Runner fork branch `feat/alchemist-protocol-v1` at `f2d2bb3` or later. Older fork builds work but lose inline captured-value rendering on passing tests; failing-test rendering continues to work via the stack-walked `alSourceFile`.

## 0.5.1 (2026-04-29)

### Fixes (closing v0.5.0 known limitations)

- **Save-triggered runs now stream.** Save-on-save and Run Wider Scope both go through `TestController.runTestsForRequest`, gaining live Test Explorer updates, native coverage rendering, and clickable stack frames previously available only on Test-Explorer-initiated runs.
- **Cursor-driven active test.** Moving the cursor into a `[Test]` proc sets that test as the active one in DecorationManager; inline captured-value decorations now show only that test's values. Replaces the v0.5.0 Option A "most-recent streaming test wins" heuristic.
- **Captured values render correctly on the v2 path.** `v2ToV1Captured` now threads each test event's `alSourceFile` into the v1 `sourceFile` slot, so DecorationManager's inline-render file filter matches the editor's AL file path. The previous lossy translation (`objectName → sourceFile`) silently dropped captures from inline rendering.
- **Multi-app `testItems` collision risk eliminated.** The bare-name `testItems` map is gone; TestItem resolution now uses compound `testItemsById` keys scoped to the running app via a transient `currentAppId` field set in the multi-app loop. Multi-app workspaces with same-named tests across apps no longer cross-fire.

### Internal

- New `src/testing/testFinder.ts` — pure helper for cursor → TestItem resolution.
- `TestController.runTestsForRequest(request, token)` — new public API for programmatic runs.
- `TestController.getTestItemsById()` / `getAppTestItem(appId)` — read-only accessors used by the cursor-driven selector and the save-router request builder.
- `v2ToV1Captured(v2, alSourceFile?)` — second arg threads the AL file path; legacy single-arg behavior preserved for backward compat.
- DecorationManager logs a one-time per-session warning when it observes lossy non-`.al` `sourceFile` values (helps diagnose future translation regressions).
- Stale `T9 will…` / `T10 will…` planning placeholders replaced with accurate post-E2.1 documentation.

### Migration

No user action required. v0.5.0 settings continue to work unchanged.

## 0.5.0 (2026-04-29)

### Features

- **AL.Runner protocol v2 streaming** — Test Explorer pass/fail marks now update **as each test completes**, not after the whole run finishes. Live progress via per-test events from a streaming NDJSON consumer (requires AL.Runner with protocol v2; older runners fall back transparently to v1 single-response mode).
- **Clickable stack frames on failures** — Test failures in Test Results now carry structured stack frames (`vscode.TestMessageStackFrame[]`). Each user-code `.al` frame is clickable and jumps directly to the failing line. BC runtime / mock frames are dimmed via DAP-style `presentationHint`.
- **Native VS Code coverage rendering** — Green/red gutter icons + Coverage View panel are now powered by `vscode.TestRun.addCoverage()`. The Run with Coverage profile lights up automatically on protocol v2.
- **Per-test captured-value scoping** — `DecorationManager` now stores values per test. The most-recent streaming test becomes the active test, so its captures are what shows in the editor at the end of a run (Option A heuristic — see Known limitations for the cursor-driven follow-up).
- **Mid-run cancellation** — Click Stop in Test Explorer mid-run; tests-in-flight finish cooperatively, remaining tests are marked skipped, and the AL.Runner daemon stays warm for the next request.
- **Per-test `testFilter`** — Right-click → Run on a single test now narrows the actual execution rather than re-running every test in the codeunit.
- **Status bar protocol version** — Hover the AL.Runner status bar item to see whether you're on protocol v1 (upgrade for live updates) or v2.

### Internal

- New `coverageAdapter` translates AL.Runner `FileCoverage[]` into `vscode.FileCoverage[]` (1-indexed → 0-indexed Position; statement detail returned via `loadDetailedCoverage` callback through a `WeakMap`).
- New `protocolV2Types.ts` with `TestEvent` / `Summary` / `Ack` / `Progress` matching the cross-repo `protocol-v2.schema.json`.
- `ServerProcess.send(payload, onEvent?)` now consumes multi-line streaming responses; the v1 fallback still works on older runners.
- `ServerProcess.cancel()` is a fire-and-forget that fires `{"command":"cancel"}\n` on stdin during in-flight runtests.
- `ServerExecutionEngine` forwards `testFilter` / `coverage` / `cobertura` request fields and surfaces `cancelled` / `protocolVersion` / `coverageV2` on `ExecutionResult`.
- `AlchemistTestController.runTests` is rewritten as a streaming consumer: progressive `run.passed` / `run.failed`, `run.addCoverage` after the final summary, multi-app loop breaks on cancellation, unreported tests marked skipped.
- VS Code engine bumped to `^1.88.0` (for `FileCoverage` / `StatementCoverage` APIs).

### Requires

- **AL.Runner with protocol v2 enabled** for streaming features (currently the fork branch `feat/alchemist-protocol-v1`; upstream PRs in flight). Older AL.Runner installations continue to work transparently in v1 mode (no live streaming, no native coverage UI, no clickable stack frames).

### Known limitations (deferred to a follow-up release)

- **Save-triggered runs use the v1 result-application path.** Live Test Explorer streaming, clickable stack frames, and native coverage UI activate on Test-Explorer-initiated runs only. Save-triggered runs continue to use the synchronous v1 result application — the test results are correct, but no live progress is reported and the inline-render filter on captured values still uses the legacy `sourceFile` path-match.
- **Per-test capturedValues active selection is heuristic.** The most-recent streaming test becomes the active test (Option A); cursor-driven selection — so the displayed captures track which `[Test]` proc your cursor is in via `onDidChangeTextEditorSelection` — lands in a follow-up release.

## 0.4.0 (2026-04-25)

### Features

- **Multi-app workspace support** — ALchemist discovers AL apps (folders with `app.json`) across every workspace folder, not just the first. Works correctly on `.code-workspace` multi-root setups.
- **Test Explorer grouped by app** — Tests appear as App → Codeunit → Procedure. Multiple apps with same-named codeunits no longer collide.
- **Dependency-aware save routing** — Saving a file in a main app runs tests in every app that transitively depends on it (via `app.json` `dependencies`). Save in a test app runs only that app's tests.
- **Scratch-project multi-app selection** — Project-aware scratch files (`//alchemist: project`) in multi-app workspaces prompt for an AL app context on first use; choice persists per scratch file. Explicit override via `alchemist.scratchProjectAppId` setting.
- **Precision-tier test routing** — Tree-sitter-al-backed cross-file symbol/reference index narrows save-triggered test runs to apps containing affected tests. Status bar shows current tier (regex / precision / fallback) and scope.
- **AL.Runner --server execution** — All AL.Runner invocations now go through a long-lived JSON-RPC daemon with per-file rewrite cache + syntax-tree cache. Warm test runs significantly faster than cold one-shot spawns.
- **Confidence-aware fallback** — When the symbol index cannot safely answer (parse errors in saved file, or files awaiting reparse), routing drops to broad-scope fallback automatically. Status bar tooltip surfaces the reason.
- **`Ctrl+Shift+A Shift+R` — Run Wider Scope** — Forces fallback-tier runs for the active file regardless of router confidence.
- **Indexing progress** — Status bar shows `regex (indexing N/M)` during initial workspace scan.

### Fixes

- **Codeunit regex accepts unquoted names** — Discovery previously failed on `codeunit 50000 Name` (bare identifier); now accepts both quoted and unquoted forms.
- **Combined `[Test, HandlerFunctions(...)]` attributes detected** — Tree-sitter grammar handles every AL attribute form by construction.
- **Fallback retry gated on AL compile error** — `executor.ts` previously retried every non-zero exit. Now retries only on exit code 3 with AL.Runner 1.0.12+, or exit 1 with zero tests captured (legacy compatibility).
- **Removed `workspaceFolders[0]` assumption** — Every call site that implicitly assumed a single workspace folder now resolves the owning AL app via `WorkspaceModel`.
- **One-shot AL.Runner spawns eliminated** — Legacy `Executor` class deleted; `ExecutionEngine` + `ServerProcess` fully supersede it.

### Architecture

- 5-layer precision stack (`ParseCache` → `SymbolExtractor` → `SymbolIndex` → `TestRouter` → `ExecutionEngine`) with strict unidirectional dependencies. L4 and L5 are interfaces — when AL.Runner ships native partial-execution, only L4's implementation needs to swap.

### Requires

- AL.Runner **1.0.12+** — required for `--server` mode and differentiated exit codes.

## 0.3.0 (2026-04-17)

### Features

- **Iteration navigation (time-travel)** — Step through loop iterations forward/backward to see how values evolved. Keybindings: `Ctrl+Shift+A →/←` (next/prev), `Home/End` (first/last), `A` (show all), `T` (table panel)
- **CodeLens iteration stepper** — Clickable stepper above every loop shows current iteration and controls
- **Clickable status bar stepper** — Status bar shows active iteration and navigates on click
- **Interactive hover navigation** — Hover loop values to step through iterations via command links
- **WebView iteration table** — Dedicated panel lists all iterations with variables; keyboard nav, sticky headers, accessibility
- **Value change flash** — Values that changed between iterations briefly highlight
- **Nested loop support** — Independent stepping per loop with cursor-aware commands
- **Theme-aware decorations** — Inline colors adapt to light/dark/high-contrast themes via customizable VS Code theme colors (`alchemist.capturedValueForeground`, `alchemist.messageForeground`, `alchemist.errorForeground`, `alchemist.changedValueBackground`)
- **Source file filtering** — Captured values and CodeLens scoped to the active document when multi-file projects run

### Fixes

- **Iteration-aware hover** — Hover shows values for the selected iteration, not aggregate
- **Decoration stepper fallback** — Scratch files without CodeLens still get inline stepper
- **Scoped loop decorations** — Inline values only render within the active loop's line range
- **Debounced decoration refresh** — Reduces flicker when editing
- **Default to show-all after run** — New runs reset iteration view instead of sticking on stale step
- **Listener and timer cleanup** — Fixes leaks on dispose
- **CSP hardening** — WebView content-security-policy tightened
- **Hover cursor and unicode arrows** — Navigation affordances render correctly across themes

### Other

- New settings: `alchemist.showIterationStepper`, `alchemist.iterationFlashDuration`, `alchemist.iterationHoverDetail`
- Integration tests for full iteration flow
- Design specs and implementation plans for iteration navigation and sourceFile tracking

## 0.2.0 (2026-04-11)

### Features

- **Structured JSON output** — Uses AL.Runner's `--output-json` for reliable parsing instead of regex
- **Per-statement variable capture** — Inline variable values via `--capture-values` in all modes
- **Column-precise error placement** — Error decorations point to the exact column, not just the line
- **Single test execution** — Run individual tests from Test Explorer via `--run`
- **Compact loop display** — Loops show `first .. last (xN)` instead of dumping all values
- **Loop hover details** — Hover on compact loop output to see all values
- **Variable hover** — Hover over any variable name to see its captured value

### Fixes

- **Fixed NuGet package name** — Auto-install now uses correct package `msdyn365bc.al.runner`
- **Fixed JSON parsing** — Handle mixed stdout (bare Message text + JSON) without crashing
- **Fixed duplicate hover values** — Show last captured value only, not one per scope
- **Non-blocking activation** — Extension commands register immediately, AL.Runner install runs in background

### Other

- 59 unit tests (up from 28)
- Extracted `buildRunnerArgs` and `distributeMessages` for testability
- Added icon, LICENSE, CHANGELOG for marketplace publishing

## 0.1.0 (2026-04-11)

Initial release.

### Features

- **Scratch pad mode** — Create standalone AL scratch files for quick experiments (`Ctrl+Shift+A N`)
- **Project-aware scratch** — Add `//alchemist: project` to access workspace objects
- **Run on save** — Automatically execute on file save
- **Inline Message output** — `Message()` results appear as ghost text next to the calling line
- **All loop values** — Loop `Message()` calls show all iteration values inline (Quokka-style)
- **Coverage gutters** — Green/gray/red dots in the gutter show execution status
- **Dimmed uncovered lines** — Lines that didn't execute are visually dimmed
- **Inline error display** — Errors appear at the exact source line and column
- **Variable values on hover** — Hover over any variable to see its captured value
- **Test Explorer integration** — Tests appear in VS Code's Test Explorer
- **Single test execution** — Run individual tests via `--run`
- **Output panel** — Formatted results with messages, errors, and coverage
- **Status bar** — Beaker icon shows idle/running/success/failure state
- **Auto-install** — AL.Runner downloaded automatically on first use

### Powered by

[BusinessCentral.AL.Runner](https://github.com/StefanMaron/BusinessCentral.AL.Runner) by Stefan Maron
