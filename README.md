# ALchemist

Live execution and inline feedback for AL (Business Central), like [Quokka.js](https://quokkajs.com/) but for AL.

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![VS Code](https://img.shields.io/badge/vscode-^1.88.0-blue)](https://code.visualstudio.com/)

| Metric | Value |
|--------|-------|
| Engine | [AL Runner](https://aldev.tools/al-runner/) 3 (one binary, runs AL tests without a service tier) |
| Infrastructure needed | None (no Docker, no BC service tier, no SQL Server, no .NET SDK) |
| Execution time | Milliseconds once the runner is warm |

> **1.0 runs on AL Runner 3 only.** AL Runner 2 and the `dotnet tool` install are gone, and ALchemist no longer installs the runner for you. AL Runner 3 is still in alpha, so expect rough edges. See [Known limits](#known-limits).

## Features

| Feature | Description |
|---------|-------------|
| **Scratch pad** | Create standalone AL scratch files for quick experiments (`ALchemist: New Scratch File`), and find them again with `ALchemist: Open Scratch File...` (`Ctrl+Shift+A O`) |
| **Scratch against an app** | The lens on the first line of a scratch file picks an app of the workspace. The scratch code can then call its tables, codeunits and enums |
| **Compile errors as Problems** | When the apps do not compile, the errors of the test run show in the Problems view, on their file and line. With a runner newer than 3.0.0-alpha.17 so do the errors of a scratch file |
| **Run on save** | Saving a file runs the tests the change can affect. AL Runner works out which ones. One run at a time: a newer save stops the running save and runs when it has ended, and a save never stops a run you started in the Test Explorer. After the first save that runs tests in a workspace, ALchemist asks once whether to keep this on there. `alchemist.runOnSave` changes it later |
| **Inline values** | Captured variable values appear as ghost text at the statement that assigned them. After a test run they are the values of one test: the one your cursor is in, or else the first failing test that reached the open file. Hover a line to see that test's values for it. `ALchemist: Focus Test...` (`Ctrl+Shift+A F`) picks another test that reached the file. After you edit a file its inline text is dimmed until the next run of its app ends |
| **Status bar** | One item. While a run is on it shows `Running`, then how many tests are done, or that the runner is compiling. With a runner newer than 3.0.0-alpha.17 it says Compiling exactly while the runner compiles, else after 3 seconds without a test. After a run it shows passed/total for the whole run and the name of the focused test. It turns red only when a test failed or the run itself failed. A click opens a menu: Stop, Run Now, Run All Tests, Profile Test at Cursor, Show Record Operations (after a profile run), Focus Test, Clear Results, Open Scratch File, Show Log. With no runner the menu has Open Install Guide and Find AL Runner Again |
| **Failure marks** | Every failed test gets a red mark and its message where it failed, or on its `procedure` line when the runner gives no position (3.0.0-alpha.17 gives none). With a position, Test Results opens the failing line and each stack frame is a link |
| **Inline Message output** | `Message()` results appear next to the calling line, for the focused test and for scratch runs |
| **Iteration stepper** | A loop that ran twice or more gets a lens above it: `◀  3 of 10  ▶  Table`. Step with the arrows or `Alt+.` and `Alt+,`. Click the counter to go back to all iterations. While you step, the lines of that loop show the values of one iteration; the rest of the file keeps its values. Hover a line of the loop to see that iteration's values and what they were one iteration before |
| **Iteration table panel** | A panel listing every iteration with every variable the loop captured |
| **Inline hit counts** | A line that ran more than once shows `×N` |
| **Coverage** | Test runs feed VS Code's own coverage view. In VS Code 1.96 or newer it can filter a file to one test, so you see which tests ran a line. Scratch runs get gutter dots and dimmed lines for code that did not run |
| **TDD mode** | With `alchemist.tddMode` on, a test runs against stubs for the procedures it calls and the app does not have yet. Test Results lists each stub as the declaration to write |
| **Test Explorer** | Tests grouped by app and codeunit, with passed, failed, not run, skipped and timed out as separate states. A runner newer than 3.0.0-alpha.17 lists the tests itself, so every `[Test]` procedure is found. With 3.0.0-alpha.17 ALchemist scans the files itself |
| **Run one test** | Running a test, a codeunit or a selection runs only those tests |
| **Live test results** | Marks update as each test finishes |
| **Multi-app workspace** | Finds every AL app in every workspace folder and passes dependencies along from `app.json` |
| **Stop** | `ALchemist: Stop Run` (`Ctrl+Shift+A S`) and the stop button of Test Results stop any run, a save run too, and keep the runner warm. With a runner newer than 3.0.0-alpha.17 the running test ends at once and shows as not run; with 3.0.0-alpha.17 the run stops after the current test. When a test does not end within 5 seconds, `Stop Run` restarts the runner and says so: the next run compiles again (about a minute) |
| **Profile a test** | `Profile Tests` in the Test Explorer or `Profile Test at Cursor` writes a profile you can open in Microsoft's profiler view, and lists the record operations of each routine, see [Profiling](#profiling) |
| **Breakpoint debugging** | Breakpoints, stepping, call stack and locals, see [Debugging](#debugging) |

## Prerequisites

- VS Code 1.88.0 or later.
- AL Runner **3.0.0-alpha.17 or newer** on your PATH, or its path in `alchemist.alRunnerPath`. Get it from <https://aldev.tools/al-runner/>. ALchemist checks `al-runner --version` and tells you which copy it found if it is too old. A runner newer than the newest one ALchemist was tested with (3.0.0-alpha.17) runs, with a note in the log and the status bar tooltip. The check goes by the version number, so a build of `main` that still calls itself 3.0.0-alpha.17 gets no note. An AL Runner 2 `dotnet tool` earlier on the PATH is skipped.

## Installation

Install from the Marketplace, or from a VSIX: `Ctrl+Shift+P` > "Extensions: Install from VSIX..."

## Quick Start

1. Open any folder in VS Code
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
- It runs while you type, 0.4 seconds after the last keystroke, and on save. Code that does not compile leaves the last values in place, dimmed, and the status bar says `Scratch does not compile yet`. With a runner newer than 3.0.0-alpha.17 the errors are in the Problems view, on the scratch file.

## Debugging

Set breakpoints in your AL code, then start a debug session either:

- From the Test Explorer: click **Debug** on a test, or
- Via the **`ALchemist: Debug AL Tests`** launch configuration in `launch.json`.

ALchemist starts `al-runner debug --stdio`. Breakpoints, pause, `Step Over`, `Step Into`, `Step Out`, the call stack and local variables work. Debugging one test from the Test Explorer runs only that test. In `launch.json`, `testFilter` takes a method name or `Codeunit<ID>.<Method>`.

Breakpoint conditions, hit counts and log points are not supported by AL Runner yet. A runner newer than 3.0.0-alpha.17 shows such a breakpoint as unverified, with the reason, and does not stop there; 3.0.0-alpha.17 stops at every hit ([#10246](https://github.com/aldevtools/BusinessCentral.AL.Runner/issues/10246)).

## Profiling

Start it with `Profile Tests` in the Test Explorer (under `Execute Using Profile...`, or the arrow beside Run), or with the command `Profile Test at Cursor`, which is also in the status bar menu. It profiles the tests you selected, through the same warm runner, one run at a time like every other run.

You get one `.alcpuprofile` file per app. A run of one app opens its file right away; a run of several apps says how many files it wrote and offers to open the folder. Microsoft's AL Language extension has a profiler view for this file type (call tree, click to source). I have not tried the file in a window with that extension yet. Without it the file opens as JSON text. The files live in the extension's storage and the next profile run replaces them; copy one elsewhere to keep it.

**Record operations.** After a profile run, a lens above the first statement of each routine that made record operations says how many (`21 record operations in LoopModify`). The hover on the lines of that routine that the runner timed lists them, for example `Modify "Prof Item"` 10, `Next` 10, `FindSet` 1. `Show Record Operations` lists them all, most frequent first, and jumps to the routine. On Business Central each of these is a database call, so this is where to look for loops that hit the database.

Limits:

1. **There is no SQL statement to show.** AL Runner keeps the database in memory and never builds SQL. I show the record operation (`Get`, `FindSet`, `Modify`, `CalcSums` and so on) and the table, exactly as the runner names them.
2. **The counts are per routine, not per line.** The runner writes one entry per operation, table and routine, so I cannot say which line of the routine made a call. I have asked for the line, and for filters, key and loaded fields, in [AL Runner #10781](https://github.com/aldevtools/BusinessCentral.AL.Runner/issues/10781).
3. **No filters, keys or loaded fields.** The runner does not record them.
4. **The times are local times.** The database is in memory, so a record operation costs far less here than on Business Central (AL Runner's profiling manual says 100 to 1000 times; I have not measured it). Read the counts, not the times. `CalcFields` and `CalcSums` scan rows here, where Business Central uses an index.
5. **Instrumentation only.** It records every call path, so a large suite can need several GB of memory. Profile one test or a few, not the whole suite.
6. **Only test codeunits are profiled,** not install code or compiling.
7. **A profile run shows no inline values and no coverage.** The ones from your last normal run stay on screen. On a small app, capturing values made the tests 20 to 60 percent slower, which would spoil the profile.
8. **In Microsoft's profiler view the self time of an instrumentation file is wrong** (Business Central's own files have the same error). The totals are right.
9. **An edit to a file removes its lenses and list rows** until the next profile run. A window reload empties the list. An edit to a caller does not: the counts stay those of the last profile run until you profile again.
10. **A routine of a dependency whose source is not a file in the workspace** is listed without a jump.

Not tried yet: a dependency app, more than one test codeunit per file, non-ASCII paths, `--max-memory`, triggers such as `OnInsert`, and a window that has Microsoft's AL extension installed. It works with AL Runner 3.0.0-alpha.17 and newer. There is no setting for it.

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
| `alchemist.alRunnerPath` | `""` | Path to the AL Runner 3 binary. Empty: the first AL Runner 3 on PATH. |
| `alchemist.runOnSave` | `"affected"` | What saving an AL file runs. `affected`: the tests the change can affect, in the file's app and the apps that depend on it. `all`: every test of every app. `off`: nothing. A scratch file runs on every save unless this is `off`. An old `false` reads as `off`. |
| `alchemist.scratchRunOnType` | `true` | Run a scratch file while you type, 0.4 seconds after the last keystroke. A newer run stops the one that is running. |
| `alchemist.tddMode` | `false` | Run tests against stubs for what they call and the app does not declare yet. A misspelled name then becomes a stub too, not a compile error. Changing it makes the next run compile again (about a minute with Microsoft's apps). |
| `alchemist.showInlineValues` | `true` | Show values, `Message()` output and the marks of failed tests inline. |
| `alchemist.showHitCounts` | `true` | Show `×N` after lines that ran more than once. |
| `alchemist.showScratchCoverage` | `true` | In scratch files, show a gutter mark on each line that ran and dim the lines that did not. |
## Commands

All commands are in the Command Palette under `ALchemist:`. Most show up only when they can do something.

| Command | In the palette | Description |
|---------|----------------|-------------|
| Run Now | In an AL file | Save the file if it has changes, then run what a save runs, also when run on save is off |
| Run All Tests | In an AL file | Run every test of this app and the apps that depend on it, affected or not |
| Stop Run | While a test run is on | Stop the run: at once with a runner newer than 3.0.0-alpha.17, after the current test with 3.0.0-alpha.17 |
| Profile Test at Cursor | In an AL file | Profile the test at the cursor, or every test of the file when the cursor is in none |
| Show Record Operations | After a profile run | List the routines that made record operations, most frequent first, and jump to one |
| Focus Test... | When there are results | Pick the test whose values are shown, from the tests that reached the open file |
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
| `Ctrl+Shift+A S` | Stop Run | A test run that is on |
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

Some features need an AL Runner newer than the published 3.0.0-alpha.17. ALchemist asks the runner what it can do and uses each feature when it is there; an older runner keeps working as before.

These wait on AL Runner, and each has an issue there:

- **A scratch file that does not compile** shows its errors in the Problems view with a runner newer than 3.0.0-alpha.17. With 3.0.0-alpha.17 the log only says "The code does not compile.". ([#10250](https://github.com/aldevtools/BusinessCentral.AL.Runner/issues/10250))
- **An app with no test codeunit that does not compile** reports no errors on a test run with 3.0.0-alpha.17. A newer runner puts them in the Problems view. ([#10252](https://github.com/aldevtools/BusinessCentral.AL.Runner/issues/10252))
- **A failed test** is marked at the line that failed, and its frames in Test Results are links, with a runner newer than 3.0.0-alpha.17. With 3.0.0-alpha.17 the mark is on the test's `procedure` line and the frames are text. ([#9985](https://github.com/aldevtools/BusinessCentral.AL.Runner/issues/9985))
- **A test is missing from the Test Explorer** with 3.0.0-alpha.17 when its `[Test]` shares its line with something else, such as `[Test] // note`, or its name is quoted. Its result is not shown either. A newer runner lists every test. ([#10245](https://github.com/aldevtools/BusinessCentral.AL.Runner/issues/10245))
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
| `src/debug/debugAdapterFactory.ts` | Starts `al-runner debug --stdio` |

---

**Author**: SShadowS
**License**: MIT
