# ALchemist

Live execution and inline feedback for AL (Business Central), like [Quokka.js](https://quokkajs.com/) but for AL.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![VS Code](https://img.shields.io/badge/vscode-^1.88.0-blue)](https://code.visualstudio.com/)

| Metric | Value |
|--------|-------|
| Engine | [AL Runner](https://aldev.tools/al-runner/) 3 (one binary, runs AL tests without a service tier) |
| Infrastructure needed | None (no Docker, no BC service tier, no SQL Server, no .NET SDK) |
| Execution time | Milliseconds once the runner is warm |

> **1.0 runs on AL Runner 3 only.** AL Runner 2 is not supported any more. ALchemist offers to download the runner when it finds none. AL Runner 3 is still in alpha, so expect rough edges. See [Known limits](#known-limits).

## Features

| Feature | Description |
|---------|-------------|
| **Scratch pad** | Create standalone AL scratch files for quick experiments (`ALchemist: New Scratch File`), and find them again with `ALchemist: Open Scratch File...` (`Ctrl+Shift+A O`) |
| **Scratch against an app** | The lens on the first line of a scratch file picks an app of the workspace. The scratch code can then call its tables, codeunits and enums |
| **Compile errors as Problems** | When the apps do not compile, the errors of the test run show in the Problems view, on their file and line. So do the errors of a scratch file |
| **Run on save** | Saving a file runs the tests the change can affect. AL Runner works out which ones. One run at a time: a newer save stops the running save and runs when it has ended, and a save never stops a run you started in the Test Explorer. After the first save that runs tests in a workspace, ALchemist asks once whether to keep this on there. `alchemist.runOnSave` changes it later |
| **Inline values** | Captured variable values appear as ghost text at the statement that assigned them. After a test run they are the values of one test: the one your cursor is in, or else the first failing test that reached the open file. A statement that ran more than once shows its last value and how many there were, `i = 4  (last of 4)`; an empty value shows as `(empty)`. A record variable shows its primary key (`L = H1, 2`); with a runner that sends the assigned field (AL Runner PR 10790, in 3.0.0-alpha.18), a field assignment shows the field and its value, `L.Amount = 20`. Hover a line to see all of that test's values for it. `ALchemist: Focus Test...` (`Ctrl+Shift+A F`) picks another test that reached the file. After you edit a file its inline text is dimmed until the next run of its app ends. A test run reads the files on disk, so a file that had unsaved edits when the run started stays dimmed: save it and run again |
| **Status bar** | One item. While a run is on it shows `Running`, then how many tests are done, or that the runner is compiling. After a run it shows passed/total for the whole run and the name of the focused test. Its tooltip and the log say how the runner split the time of a test run: compile, setup, tests, coverage. These are the runner's own numbers, and with several apps in one run the tooltip has the last app's. When the runner leaves a dependency out, the tooltip says how many and the log names each with the runner's reason; the counts and the colour stay as they are, so read the tooltip before you trust a green run. A test the runner marks with an order hint shows the hint in its test output and in the log. It turns red only when a test failed or the run itself failed. A click opens a menu: Stop, Run Now, Run All Tests, Profile Test at Cursor, Show Record Operations (after a profile run), Run Again with Same Seed (after a test run that named a seed), Focus Test, Show Record Timeline, Clear Results, Open Scratch File, Show Log. When a first run is downloading it says `Preparing, a first run can download 520 MB`. With no runner the menu has Download AL Runner, Open Install Guide and Find AL Runner Again |
| **Failure marks** | Every failed test gets a red mark and its message where it failed, or on its `procedure` line when the runner gives no position. With a position, Test Results opens the failing line and each stack frame is a link |
| **Inline Message output** | `Message()` results appear next to the calling line, for the focused test and for scratch runs |
| **Iteration stepper** | A loop that ran twice or more gets a lens above it: `◀  3 of 10  ▶  Table`. Step with the arrows or `Alt+.` and `Alt+,`. Click the counter to go back to all iterations. While you step, the lines of that loop show the values of one iteration; the rest of the file keeps its values. Hover a line of the loop to see that iteration's values and what they were one iteration before |
| **Iteration table panel** | A panel listing every iteration with every variable the loop captured |
| **Inline hit counts** | A line that ran more than once shows `ran N×`, counted in the same test as the values. A line whose value already says that number (`last of N`) shows no count. When the runner sent no counts per test, the count is for the whole run and says `ran N× in all tests` |
| **Coverage** | Test runs feed VS Code's own coverage view. In VS Code 1.96 or newer it can filter a file to one test, so you see which tests ran a line. Scratch runs get gutter dots and dimmed lines for code that did not run |
| **TDD mode** | With `alchemist.tddMode` on, a test runs against stubs for the procedures it calls and the app does not have yet. Test Results lists each stub as the declaration to write |
| **Test Explorer** | Tests grouped by app and codeunit. A test the runner did not run and a skipped test both show as skipped, with the reason in the output of the test, because VS Code has no state of its own for a test that was not run. A timed-out test shows as an error. The runner lists the tests, so every `[Test]` procedure is found |
| **Run one test** | Running a test, a codeunit or a selection runs only those tests |
| **Live test results** | Marks update as each test finishes |
| **Multi-app workspace** | Finds every AL app in every workspace folder and passes dependencies along from `app.json` |
| **Stop** | `ALchemist: Stop Run` (`Ctrl+Shift+A S`) and the stop button of Test Results stop any run, a save run and a scratch run too, and keep the runner warm. The running test ends at once and shows as not run. When a test does not end within 5 seconds, `Stop Run` restarts the runner and says so: the next run compiles again (about a minute) |
| **Run again with the same seed** | `Run Again with Same Seed` repeats the last test run with the seed the runner used, so a test that failed on one draw of Random or one Guid can be replayed. The seed fixes Random per test, Guids, SystemIds and the clock step after a write. It does not fix the work date, the test order or install code. Scratch runs take no seed. The log names the seed of every test run. Every other run draws a new seed, a save too, so run it again before you save; a save run of the affected tests is repeated with every test of its apps |
| **Profile a test** | `Profile Tests` in the Test Explorer or `Profile Test at Cursor` writes a profile you can open in Microsoft's profiler view, and lists the record operations of each routine, see [Profiling](#profiling) |
| **Record timeline** | `Show Record Timeline` opens a panel that replays what one test did to its records, statement by statement: what each record variable holds and which rows each table has. See [Record timeline](#record-timeline) |
| **Breakpoint debugging** | Breakpoints, stepping, call stack and locals, see [Debugging](#debugging) |

## Prerequisites

- VS Code 1.88.0 or later.
- Microsoft's [AL Language extension](https://marketplace.visualstudio.com/items?itemName=ms-dynamics-smb.al) (`ms-dynamics-smb.al`), or another extension that makes `.al` files the language `al`. ALchemist does not define that language itself and does not install the extension for you. Without it a scratch file opens as plain text and nothing happens: no run on save, no keys, no lenses, and no message that says why. Check the language in the lower right corner of the window: it has to say `AL`.
- AL Runner **3.0.0-alpha.18 or newer**. ALchemist asks to download it when it finds none, see [Getting AL Runner](#getting-al-runner). ALchemist checks `al-runner --version` and tells you which copy it found if it is too old. A runner newer than the newest one ALchemist was tested with (3.0.0-alpha.18) runs, with a note in the log and the status bar tooltip. The check goes by the version number, so a build of `main` that still calls itself 3.0.0-alpha.18 gets no note. An AL Runner 2 `dotnet tool` earlier on the PATH is skipped.

## Installation

Install from the Marketplace, or from a VSIX: `Ctrl+Shift+P` > "Extensions: Install from VSIX..."

### Getting AL Runner

When ALchemist finds no usable AL Runner it asks at start and on `Run Now` or `Run All Tests` (a save stays quiet): click **Download** and it gets AL Runner 3.0.0-alpha.18 from the GitHub release (11 to 18 MB), checks its checksum and keeps it in the extension's own storage. Your PATH is not changed. `Download AL Runner` in the status bar menu does the same.

There are two ways to get the runner, for two different uses:

| | For | What you get |
|---|---|---|
| **GitHub binary** (the Download button) | ALchemist | The exact version ALchemist was tested with. ALchemist uses new runner features as soon as they are out, so this is the one to use here. Needs no .NET SDK |
| **`dotnet tool`** | Your terminal and pipelines | The newest numbered alpha as the command `al-runner`: `dotnet tool install --global MSDyn365BC.AL.Runner --prerelease`. Needs the .NET SDK 8 or newer. Without `--prerelease` you get AL Runner 2, which ALchemist does not use |

You can have both. ALchemist uses the first AL Runner 3 it finds, in this order: `alchemist.alRunnerPath`, its own download, your PATH, the folder of the runner's install script. So a `dotnet tool` copy is used only when you have not clicked Download, and ALchemist has not been tested with it. For your own build or the nightly `edge` build, set `alchemist.alRunnerPath`. mise and the install script are in the [install guide](https://aldev.tools/al-runner/getting-started/).

There is no build for Intel Macs or Windows on ARM.

**The first run can download about 520 MB.** AL Runner fetches Business Central's own files and demo data once, for an app that names a `platform` in its `app.json`, and keeps them in `~/.cache/al-runtime` (about 860 MB on disk for a small app I tried). After 3 seconds the status bar says `Preparing, a first run can download 520 MB`. The runner does not report how far it is, so there is no percentage.

## Quick Start

1. Open any folder in VS Code, with the AL Language extension installed (see [Prerequisites](#prerequisites))
2. Run `ALchemist: New Scratch File` from the Command Palette (`Ctrl+Shift+A N` when you are in an AL file)
3. Write AL code in the scratch file
4. Save (`Ctrl+S`), results appear inline

```al
codeunit 50000 Scratch
{
    trigger OnRun()
    var
        i: Integer;
        total: Integer;
    begin
        for i := 1 to 10 do
            total += i;
        Message('Total: %1', total);   // --> Total: 55
    end;
}
```

### Scratch files

- A new scratch file runs standalone. The lens on its first line says so: `Runs standalone`. Click it to pick an app of the workspace; the lens then reads `Runs against: <app name>` and the scratch code can call that app's objects. The choice is kept per scratch file. When the app is no longer in the workspace, the file runs standalone again.
- Scratch files are kept in ALchemist's own storage, outside your workspace. `ALchemist: Open Scratch File...` (`Ctrl+Shift+A O`, or the status bar menu) lists them, newest first.
- `ALchemist: Move Scratch File to Workspace...` writes the file where you pick, removes the scratch copy and opens the new file.
- `ALchemist: Delete Scratch File` asks first.
- A scratch file is sent to AL Runner as inline code. Nothing is written next to it.
- It runs while you type, 0.4 seconds after the last keystroke, and on save. Code that does not compile leaves the last values in place, dimmed, and the status bar says `Scratch does not compile yet`. The errors are in the Problems view, on the scratch file.

## Debugging

Set breakpoints in your AL code, then start a debug session either:

- From the Test Explorer: click **Debug** on a test, a codeunit or an app, or select several tests and choose **Debug Tests**, or
- Via the **`ALchemist: Debug AL Tests`** launch configuration in `launch.json`.

ALchemist starts `al-runner debug --stdio`. Breakpoints, pause, `Step Over`, `Step Into`, `Step Out`, the call stack and local variables work. A debug session from the Test Explorer is filtered to the tests you selected, without the ones you excluded: each goes to AL Runner as one `--test-exact` option. I have unit tests for the options, and have not yet tried a session of several tests against a runner. In `launch.json`, `testFilter` takes one method name or `Codeunit<ID>.<Method>`.

Breakpoint conditions, hit counts and log points are not supported by AL Runner yet. Such a breakpoint shows as unverified, with the reason, and the debugger does not stop there ([#10246](https://github.com/aldevtools/BusinessCentral.AL.Runner/issues/10246)).

## Profiling

Start it with `Profile Tests` in the Test Explorer (under `Execute Using Profile...`, or the arrow beside Run), or with the command `Profile Test at Cursor`, which is also in the status bar menu. It profiles the tests you selected, through the same warm runner, one run at a time like every other run.

You get one `.alcpuprofile` file per app. A run of one app opens its file right away; a run of several apps says how many files it wrote and offers to open the folder. Microsoft's AL Language extension has a profiler view for this file type (call tree, click to source). I have not tried the file in that view yet. In a window where the extension is switched off the file opens as JSON text. The files live in the extension's storage and the next profile run replaces them; copy one elsewhere to keep it.

**Record operations.** After a profile run, a lens above the first statement of each routine that made record operations says how many (`21 record operations in LoopModify`). The hover on the lines of that routine that the runner timed lists them, for example `Modify "Prof Item"` 10, `Next` 10, `FindSet` 1. `Show Record Operations` lists them all, most frequent first, and jumps to the routine. On Business Central each of these is a database call, except those on a temporary record, so this is where to look for loops that hit the database. The runner names an operation on a temporary record with `(temporary)` after the table.

Limits:

1. **There is no SQL statement to show.** AL Runner keeps the database in memory and never builds SQL. I show the record operation (`Get`, `FindSet`, `Modify`, `CalcSums` and so on) and the table, exactly as the runner names them.
2. **The counts are per routine, not per line, on the released runner.** 3.0.0-alpha.18 writes one entry per operation, table and routine, so I cannot say which line of the routine made a call. I asked for the line in [AL Runner #10781](https://github.com/aldevtools/BusinessCentral.AL.Runner/issues/10781), and [PR 10782](https://github.com/aldevtools/BusinessCentral.AL.Runner/pull/10782) adds it (merged 2026-12-23, in the edge build, not in 3.0.0-alpha.18). With a runner that has it, the hover is on the line that made the call and lists only that line's operations, and `Show Record Operations` jumps to the line. I tried this on one profile from a build of that draft, not on a release. Filters, key and loaded fields are in that list too; I do not show them yet. A `Next` of `until r.Next() = 0` is listed at the `repeat` line in that build.
3. **No filters, keys or loaded fields.** Up to 3.0.0-alpha.18 the runner does not write them. A runner with PR 10782 does (see limit 2), and there it is ALchemist that does not show them yet.
4. **The times are local times.** The database is in memory, so a record operation costs far less here than on Business Central (AL Runner's profiling manual says 100 to 1000 times; I have not measured it). Read the counts, not the times. `CalcFields` and `CalcSums` scan rows here, where Business Central uses an index.
5. **Instrumentation only.** It records every call path, so a large suite can need several GB of memory. Profile one test or a few, not the whole suite.
6. **Only test codeunits are profiled,** not install code or compiling.
7. **A profile run shows no inline values and no coverage.** The ones from your last normal run stay on screen. On a small app, capturing values made the tests 20 to 60 percent slower, which would spoil the profile.
8. **In Microsoft's profiler view the self time of an instrumentation file is wrong** (Business Central's own files have the same error). The totals are right.
9. **The number in the lens counts operations on temporary records too.** Those make no database call on Business Central. The hover and the list show them as `(temporary)`, so subtract them yourself. Up to 3.0.0-alpha.18 the profile gives me that mark only as part of the operation's name, and I do not take names apart. A runner with PR 10782 sends it as a field of its own per line (see limit 2); I read it there for the `(temporary)` mark and do not subtract it from the lens number yet.
10. **An edit to a file removes its lenses and list rows** until the next profile run. A window reload empties the list. An edit to a caller does not: the counts stay those of the last profile run until you profile again.
11. **A routine of a dependency whose source is not a file in the workspace** is listed without a jump.

Not tried yet: a dependency app, more than one test codeunit per file, non-ASCII paths, `--max-memory`, triggers such as `OnInsert`, and a window that has Microsoft's AL extension installed. There is no setting for it.

## Record timeline

`Show Record Timeline` (Command Palette or status bar menu, once there are results) opens a panel beside the editor for one test of the last run: the test the cursor is in, else the first failing test, else the focused test.
The panel is the data side; the code stays in the editor.

- **Scrubber.** One tick per record statement of the test, in the order they ran: a field assignment, a load (`Get`, `Find`, `Next`), a write (`Insert`, `Modify`, `Delete`, `Rename`, `ModifyAll`, `DeleteAll`), a commit or a rollback. Step with the buttons, Left and Right, Home and End, or Space for Play. Each step shows its line in the editor, where that statement is now if you edited the file since the run. A step in a loop also moves that loop's lens and inline values to the same iteration, when the editor shows the values of the same test. A test with more than 100 steps gets thinner ticks without gaps, so all of them fit; a click or a drag picks the step by its place along the bar.
- **Record variables.** One box per record variable of the routine the step is in: the row it holds, the fields it loaded, and the fields assigned but not written yet, with the old value struck. A variable whose row was written by something else since it loaded says so.
- **Tables.** One box per table, with the rows the events told of: new rows, deleted rows struck, rows a rollback took back, changed cells with their first value struck, and which variable loaded each row. A click on a row shows the line of its last event.

While the panel is open it follows each new test run and shows the same test again.

**What it cannot do:**

1. **A table does not start empty.** Rows stay between the tests of a codeunit, and the runner does not send what a table holds when a test starts. I show only the rows an event of this test told of.
2. **A load tells the key, not the field values.** A cell no event told is a `?` until a write tells it.
3. **`ModifyAll`, `DeleteAll` and a truncate name no rows.** The table gets a note that its rows are not all known.
4. **A load in a compound `until` condition has no variable name,** and a `Next` that finds nothing has no key. The runner leaves them out, so the step says less.
5. **Test runs only.** A scratch run and a profile run show nothing here.
6. **Two routines of the same name share their variable boxes,** and all temporary variables of one table share one table box.
7. **The test runner's own rows are left out** (the runner marks them), and a long list can be cut by the runner; the panel says which kind was cut.
8. **A window reload closes the panel's content.** Run the test and open it again.
9. **A step whose line you deleted since the run moves nothing in the editor.** The panel still shows the step. I have not looked at the scrubber of a test with thousands of steps on a screen; the ticks are then thinner than a pixel.
9. **No setting.** I ask for the events on every run that captures values. I have not measured what that costs on a large suite.
10. **Not looked at in VS Code yet.** I checked the page in a browser and that the panel opens in VS Code with the events of a real run. Its colours in the VS Code themes and the jump to the line are covered by unit tests only.

## How it works

```
  Save .al file
       |
       v
  ALchemist (TypeScript)
       |
       |  one JSON line per request on stdin
       v
  al-runner serve   (stays running, keeps the compiled apps in memory)
       |
       |  one "test" line per finished test, then a "summary"
       v
  ALchemist renders:
    - Inline values, messages, errors
    - Coverage
    - Log, status bar
    - Test Explorer items
```

## Configuration

| Setting | Default | Description |
|---------|---------|-------------|
| `alchemist.alRunnerPath` | `""` | Path to the AL Runner 3 binary. Empty: the one ALchemist downloaded, else the first AL Runner 3 on PATH. A change needs no reload: the new runner starts when the running run has ended, and its first run compiles again. |
| `alchemist.runOnSave` | `"affected"` | What saving an AL file runs. `affected`: the tests the change can affect, in the file's app and the apps that depend on it. `all`: every test of every app. `off`: nothing. A scratch file runs on every save unless this is `off`. An old `false` reads as `off`. |
| `alchemist.scratchRunOnType` | `true` | Run a scratch file while you type, 0.4 seconds after the last keystroke. A newer run stops the one that is running. |
| `alchemist.tddMode` | `false` | Run tests against stubs for what they call and the app does not declare yet. A misspelled name then becomes a stub too, not a compile error. Changing it makes the next run compile again (about a minute with Microsoft's apps). |
| `alchemist.stopAfterFirstFailure` | `false` | After a test fails, the later tests of the same codeunit do not run and show as not run. Other codeunits still run. |
| `alchemist.testTimeoutSecs` | `0` | Time limit per test in whole seconds. `0` leaves the runner's own limit (20 seconds). The runner counts the CPU time of the test, not the wall clock, so a test that waits can take longer than the limit. |
| `alchemist.showInlineValues` | `true` | Show values, `Message()` output and the marks of failed tests inline. |
| `alchemist.showHitCounts` | `true` | Show `ran N×` after lines that ran more than once. |
| `alchemist.showScratchCoverage` | `true` | In scratch files, show a gutter mark on each line that ran and dim the lines that did not. |

### Colours

The inline texts use theme colours, so you set them in `workbench.colorCustomizations`, per theme if you like:

```json
"workbench.colorCustomizations": {
  "alchemist.capturedValueForeground": "#e8b84a",
  "alchemist.inlineBackground": "#8080802e"
}
```

| Colour | What it paints |
|--------|----------------|
| `alchemist.capturedValueForeground` | Captured values. Green by default. |
| `alchemist.messageForeground` | `Message()` output. |
| `alchemist.errorForeground` | Failure text. |
| `alchemist.hitCountForeground` | `ran N×`. |
| `alchemist.inlineBackground` | The background behind every inline text. |
| `alchemist.changedValueBackground` | The flash of a value that changed between iterations. |

## Commands

All commands are in the Command Palette under `ALchemist:`. Most show up only when they can do something.

| Command | In the palette | Description |
|---------|----------------|-------------|
| Run Now | In an AL file | Save the file if it has changes, then run what a save runs, also when run on save is off |
| Run All Tests | In an AL file | Run every test of this app and the apps that depend on it, affected or not |
| Stop Run | While a run is on | Stop the run at once |
| Profile Test at Cursor | In an AL file | Profile the test at the cursor, or every test of the file when the cursor is in none |
| Show Record Operations | After a profile run | List the routines that made record operations, most frequent first, and jump to one |
| Run Again with Same Seed | After a test run that named a seed | Repeat the last test run with the seed the runner used for each app |
| Focus Test... | When there are results | Pick the test whose values are shown, from the tests that reached the open file |
| Show Record Timeline | When there are results | Open the record timeline of the test at the cursor, or else of the first failing test |
| Clear Results | When there are results | Remove every inline value, mark and loop. They stay gone until the next run |
| Show Log | Always | Open the ALchemist log. It never opens on its own |
| New Scratch File | Always | Create a new AL scratch file |
| Open Scratch File... | Always | Pick one of your scratch files, newest first |
| Select Scratch App... | In a scratch file | Pick the app the scratch file runs against, or Standalone |
| Move Scratch File to Workspace... | In a scratch file | Write the scratch file to a place you pick and remove the scratch copy |
| Delete Scratch File | In a scratch file | Delete the active scratch file. Asks first |
| Next Iteration | When a loop ran twice or more | Step the loop at the cursor to its next iteration |
| Previous Iteration | When a loop ran twice or more | Step the loop at the cursor to its previous iteration |
| Show All Iterations | When a loop ran twice or more | Go back to the values of all iterations |
| Open Iteration Table | When a loop ran twice or more | Open the iteration table panel |

## Keybindings

Every key works only while the cursor is in an AL editor, so none of them is taken from other languages. `Ctrl+Shift+A` is a chord: press it, let go, then press the second key.

| Key | Command | Also needs |
|-----|---------|------------|
| `Ctrl+Shift+A R` | Run Now | |
| `Ctrl+Shift+A Shift+R` | Run All Tests | |
| `Ctrl+Shift+A S` | Stop Run | A run that is on |
| `Ctrl+Shift+A F` | Focus Test... | Results |
| `Ctrl+Shift+A C` | Clear Results | |
| `Ctrl+Shift+A N` | New Scratch File | |
| `Ctrl+Shift+A O` | Open Scratch File... | |
| `Alt+.` | Next Iteration | A loop that ran twice or more |
| `Alt+,` | Previous Iteration | A loop that ran twice or more |
| `Ctrl+Shift+A A` | Show All Iterations | A loop that ran twice or more |
| `Ctrl+Shift+A T` | Open Iteration Table | A loop that ran twice or more |

On Linux `Ctrl+Shift+A` is also "Toggle Block Comment". In AL editors the chord wins, so rebind one of the two there.

## Known limits

- **Business Central 26: a save run fails** with `the run panicked (a runtime bug): table 'Table Metadata' has no field 23` when Microsoft's System package is in `.alpackages`. It is a bug in AL Runner 3.0.0-alpha.18. Set `alchemist.runOnSave` to `all`, then a save runs every test and works. I tried System packages from 27.0 to 29.1, and those work.
- **Microsoft's AL extension has its own test runner.** The run-all button of the Test Explorer starts that one too, and it asks for a server password. Turn it off with Microsoft's setting `al.disableTestRunning`. Saves and ALchemist's own commands start only ALchemist.
- **Dependencies need source.** An app you only have as a compiled `.app` without source cannot be run against.
- **The first run after a runner update is slow** when your app depends on Microsoft's apps: AL Runner compiles them once (about a minute) and caches the result.
- **After a save that runs only some tests**, the Test Explorer coverage shows that run only.

## Key Files

| File | Purpose |
|------|---------|
| `src/extension.ts` | Extension entry point, wires all components |
| `src/runner/runnerLocator.ts` | Finds an AL Runner 3 binary and checks its version |
| `src/execution/serverProcess.ts` | Starts `al-runner serve` and routes its JSON lines |
| `src/execution/serverExecutionEngine.ts` | Builds the requests and reads the results |
| `src/execution/coverageModel.ts` | Statement positions: where a value, a message or a hit count goes |
| `src/editor/decorations.ts` | Inline text, gutter icons, dimming, captured values |
| `src/scratch/scratchManager.ts` | Scratch file lifecycle and the generated scratch app |
| `src/scratch/scratchAppLens.ts` | The first-line lens of a scratch file and its app pick |
| `src/testing/testDiscovery.ts` | Scans `.al` files for `[Test]` procedures, and maps the runner's list of tests to the tree |
| `src/testing/testController.ts` | VS Code Test Explorer integration |
| `src/profile/profileFiles.ts` | Empties the profile folder and opens the profile files a run wrote |
| `src/profile/profileReader.ts` | Reads a profile: the record operations of each routine, counted as the runner wrote them |
| `src/profile/recordOps.ts` | Keeps the record operations; their lens, hover and list |
| `src/records/recordReplay.ts` | Replays the record events of a test: the rows and variables after each step |
| `src/records/recordTimelineView.ts` | Renders a step of the record timeline as HTML |
| `src/records/recordTimelinePanel.ts` | The record timeline panel and its jump to the code line |
| `src/debug/debugAdapterFactory.ts` | Starts `al-runner debug --stdio` |

---

**Author**: SShadowS
**License**: MIT
