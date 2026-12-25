// One run at a time: the runner answers one request at a time and `cancel` stops whichever is in flight.
import * as vscode from 'vscode';

type Start = (token: vscode.CancellationToken) => Promise<void>;
interface Waiting { start: Start; replaceable: boolean; kind: string; resolve: () => void; reject: (err: unknown) => void; }

export class LatestRun {
  private current?: { cts: vscode.CancellationTokenSource; replaceable: boolean; kind: string };
  private waiting: Waiting[] = [];

  /**
   * Runs `start` when nothing else runs. A replaceable request cancels a running replaceable run of its `kind` and
   * replaces a waiting one. Settles as `start` does, or resolves unstarted when a newer request replaced it.
   */
  request(start: Start, replaceable: boolean, kind = 'tests'): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (replaceable) {
        this.dropReplaceable(kind);
        if (this.current?.replaceable && this.current.kind === kind) { this.current.cts.cancel(); }
      }
      this.waiting.push({ start, replaceable, kind, resolve, reject });
      if (!this.current) { this.next(); }
    });
  }

  /** Cancels the running run and drops the waiting replaceable requests. */
  cancelCurrent(): void {
    this.dropReplaceable();
    this.current?.cts.cancel();
  }

  /** Drops the waiting replaceable requests: of one kind, or all. */
  private dropReplaceable(kind?: string): void {
    this.waiting = this.waiting.filter(w => {
      const drop = w.replaceable && (kind === undefined || w.kind === kind);
      if (drop) { w.resolve(); }
      return !drop;
    });
  }

  private next(): void {
    const entry = this.waiting.shift();
    if (!entry) { return; }
    const cts = new vscode.CancellationTokenSource();
    this.current = { cts, replaceable: entry.replaceable, kind: entry.kind };
    const ended = () => { cts.dispose(); this.current = undefined; this.next(); };
    (async () => entry.start(cts.token))().then(
      () => { ended(); entry.resolve(); },
      err => { ended(); entry.reject(err); },
    );
  }
}
