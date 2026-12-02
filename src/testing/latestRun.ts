// One run at a time: the runner answers one request at a time and `cancel` stops whichever is in flight.
import * as vscode from 'vscode';

type Start = (token: vscode.CancellationToken) => Promise<void>;
interface Waiting { start: Start; replaceable: boolean; resolve: () => void; reject: (err: unknown) => void; }

export class LatestRun {
  private current?: { cts: vscode.CancellationTokenSource; replaceable: boolean };
  private waiting: Waiting[] = [];

  /**
   * Runs `start` when nothing else runs. A replaceable request cancels a running replaceable run and
   * replaces a waiting one. Settles as `start` does, or resolves unstarted when a newer request replaced it.
   */
  request(start: Start, replaceable: boolean): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (replaceable) {
        this.dropReplaceable();
        if (this.current?.replaceable) { this.current.cts.cancel(); }
      }
      this.waiting.push({ start, replaceable, resolve, reject });
      if (!this.current) { this.next(); }
    });
  }

  /** Cancels the running run and drops the waiting replaceable requests. */
  cancelCurrent(): void {
    this.dropReplaceable();
    this.current?.cts.cancel();
  }

  private dropReplaceable(): void {
    this.waiting = this.waiting.filter(w => {
      if (w.replaceable) { w.resolve(); }
      return !w.replaceable;
    });
  }

  private next(): void {
    const entry = this.waiting.shift();
    if (!entry) { return; }
    const cts = new vscode.CancellationTokenSource();
    this.current = { cts, replaceable: entry.replaceable };
    const ended = () => { cts.dispose(); this.current = undefined; this.next(); };
    (async () => entry.start(cts.token))().then(
      () => { ended(); entry.resolve(); },
      err => { ended(); entry.reject(err); },
    );
  }
}
