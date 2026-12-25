import * as vscode from 'vscode';
import { ExecutionResult } from '../runner/outputParser';
import { countsLine, timingsLine } from '../runner/testOutcome';

export class AlchemistOutputChannel {
  private readonly channel: vscode.OutputChannel;
  private readonly version: string;

  constructor(version: string = 'unknown') {
    this.channel = vscode.window.createOutputChannel('ALchemist');
    this.version = version;
    // Log the running extension version once on construction so it's
    // recoverable from the channel even before any test runs. Saves
    // "is this build picking up my fix?" debugging cycles.
    this.channel.appendLine(`ALchemist v${this.version} loaded`);
  }

  displayResult(result: ExecutionResult, fileName: string): void {
    const header = `\u2501\u2501\u2501 ALchemist v${this.version} `;
    const padding = '\u2501'.repeat(Math.max(3, 60 - header.length));
    this.channel.appendLine(header + padding);

    const modeLabel = result.mode === 'scratch' ? 'scratch' : 'test';
    this.channel.appendLine(`  \u25B6 ${fileName} (${modeLabel})`);
    this.channel.appendLine(`  \u23F1 ${result.durationMs}ms`);
    // The runner's own split of the time, of a test run.
    const timings = result.mode === 'test' ? timingsLine(result.timings) : undefined;
    if (timings) { this.channel.appendLine(`  ${timings}`); }
    // What Run Again with Same Seed sends back.
    if (result.seed !== undefined) { this.channel.appendLine(`  Seed ${result.seed}`); }
    this.channel.appendLine('');

    if (result.mode === 'test') {
      this.displayTestResults(result);
    } else {
      this.displayScratchResults(result);
    }

    // Compile errors and runner errors, of a test run as well.
    if (result.stderrOutput.length > 0) {
      this.channel.appendLine('  Errors:');
      for (const err of result.stderrOutput) {
        this.channel.appendLine(`    ${err}`);
      }
      this.channel.appendLine('');
    }

    // Why an app ran no test, for one.
    if (result.warnings?.length) {
      this.channel.appendLine('  Warnings:');
      for (const warning of result.warnings) {
        this.channel.appendLine(`    ${warning}`);
      }
      this.channel.appendLine('');
    }

    if (result.skippedDependencies?.length) {
      this.channel.appendLine('  Dependencies left out, so this result is not complete:');
      for (const d of result.skippedDependencies) {
        this.channel.appendLine(`    ${d.name} ${d.version} (${d.publisher}): ${d.reason}`);
      }
      this.channel.appendLine('');
    }

    if (result.orderHints?.length) {
      this.channel.appendLine('  Order hints:');
      for (const h of result.orderHints) {
        this.channel.appendLine(`    ${h.name}: ${h.orderHint}`);
      }
      this.channel.appendLine('');
    }

    // Coverage summary
    if (result.coverage.length > 0) {
      const totalLines = result.coverage.reduce((sum, e) => sum + e.lines.length, 0);
      const coveredLines = result.coverage.reduce(
        (sum, e) => sum + e.lines.filter((l) => l.hits > 0).length, 0
      );
      const pct = totalLines > 0 ? ((coveredLines / totalLines) * 100).toFixed(1) : '0.0';
      this.channel.appendLine(`  Coverage: ${coveredLines}/${totalLines} statements (${pct}%)`);
    }

    const footer = '━'.repeat(60);
    this.channel.appendLine(footer);
  }

  appendLine(message: string): void {
    this.channel.appendLine(message);
  }

  show(): void {
    this.channel.show(true);
  }

  private displayTestResults(result: ExecutionResult): void {
    for (const test of result.tests) {
      if (test.status === 'passed') {
        const duration = test.durationMs !== undefined ? `${test.durationMs}ms` : '';
        this.channel.appendLine(`  \u2713 ${test.name}${duration ? '           ' + duration : ''}`);
      } else if (test.status === 'failed') {
        this.channel.appendLine(`  \u2717 ${test.name}`);
        if (test.message) {
          this.channel.appendLine(`    \u2192 ${test.message}`);
        }
        if (test.stackTrace) {
          for (const line of test.stackTrace.split('\n')) {
            if (line.trim()) {
              this.channel.appendLine(`      ${line.trim()}`);
            }
          }
        }
      } else {
        this.channel.appendLine(`  \u26A0 ${test.name}`);
        if (test.message) {
          this.channel.appendLine(`    \u2192 ${test.message}`);
        }
      }
    }

    if (result.summary) {
      this.channel.appendLine('');
      this.channel.appendLine(`  Results: ${countsLine(result.summary)}`);
    }

    this.channel.appendLine('');
  }

  private displayScratchResults(result: ExecutionResult): void {
    if (result.unresolvedScopes && result.unresolvedScopes.length > 0) {
      this.channel.appendLine('');
      this.channel.appendLine('Iteration tracking could not resolve these scopes (their loops are not shown):');
      for (const scope of result.unresolvedScopes) {
        this.channel.appendLine(`  ${scope}`);
      }
    }
    if (result.messages.length > 0) {
      this.channel.appendLine('  Messages:');
      for (const msg of result.messages) {
        this.channel.appendLine(`    ${msg}`);
      }
      this.channel.appendLine('');
    }
  }

  dispose(): void {
    this.channel.dispose();
  }
}
