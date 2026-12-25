// The question to download AL Runner when none is found, and the download behind it.
import * as vscode from 'vscode';
import { RunnerAsset } from './runnerDownload';
import { MIN_AL_RUNNER_VERSION, NEWEST_TESTED_AL_RUNNER_VERSION } from './runnerLocator';

const GUIDE = 'Open Install Guide';

export class RunnerOffer {
  private running: Promise<void> | undefined;
  private reason = 'AL Runner was not found.';

  constructor(private readonly host: {
    /** The file for this platform; undefined when there is none. */
    asset: RunnerAsset | undefined;
    /** The runner path the user set. It goes before a download, so then none is offered. */
    configuredPath: () => string;
    download: (signal: AbortSignal, onPercent: (percent: number) => void) => Promise<unknown>;
    /** Looks the runner up again; whether one was found. */
    find: () => Promise<boolean>;
    openGuide: () => void;
  }) {}

  /** No usable runner: asks to download it. `reason` is the locator's message. */
  async show(reason: string): Promise<void> {
    this.reason = reason;
    if (this.running) { return; }
    // No guard for an open toast: VS Code hides one under the bell unanswered, and replaces it by an equal one.
    const pick = await (this.canDownload()
      ? vscode.window.showWarningMessage(
        `ALchemist needs AL Runner ${MIN_AL_RUNNER_VERSION} or newer to run your code. Download it from GitHub (${this.host.asset!.megabytes} MB)? `
        + 'The first run can then download about 520 MB of Business Central files.', 'Download', GUIDE)
      : vscode.window.showErrorMessage(reason, GUIDE));
    if (pick === GUIDE) { this.host.openGuide(); }
    if (pick === 'Download') { await this.download(); }
  }

  /** Downloads the runner and starts to use it. A second call waits for the first. */
  download(): Promise<void> {
    if (!this.canDownload()) { return this.show(this.reason); }
    this.running ??= this.run().finally(() => { this.running = undefined; });
    return this.running;
  }

  private canDownload(): boolean {
    return !!this.host.asset && !this.host.configuredPath();
  }

  private async run(): Promise<void> {
    for (;;) {
      const abort = new AbortController();
      try {
        await vscode.window.withProgress(
          { location: vscode.ProgressLocation.Notification, title: `Downloading AL Runner ${NEWEST_TESTED_AL_RUNNER_VERSION}`, cancellable: true },
          async (progress, token) => {
            const sub = token.onCancellationRequested(() => abort.abort());
            let last = 0;
            try {
              await this.host.download(abort.signal, (percent) => {
                progress.report({ increment: percent - last, message: `${Math.floor(percent)} %` });
                last = percent;
              });
            } finally {
              sub.dispose();
            }
          },
        );
        break;
      } catch (err: any) {
        if (abort.signal.aborted) { return; }
        const pick = await vscode.window.showErrorMessage(
          `AL Runner could not be downloaded: ${err.cause?.message ?? err.message}`, 'Try Again', GUIDE);
        if (pick === GUIDE) { this.host.openGuide(); }
        if (pick !== 'Try Again') { return; }
      }
    }
    if (await this.host.find()) {
      void vscode.window.showInformationMessage(`AL Runner ${NEWEST_TESTED_AL_RUNNER_VERSION} is ready.`);
    }
  }
}
