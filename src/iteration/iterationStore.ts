import * as path from 'path';
import { IterationData, IterationStep, LoopInfo, LoopChangeEvent } from './types';
import { normalizePath, pathsEqual } from './iterationViewSync';

type ChangeListener = (event: LoopChangeEvent) => void;

export class IterationStore {
  private loops = new Map<string, { info: LoopInfo; steps: IterationStep[] }>();
  private listeners: ChangeListener[] = [];
  /** The loop `setIteration` was last called for. */
  private lastStepped: string | undefined;

  load(iterations: IterationData[], workspacePath: string): void {
    this.loops.clear();
    for (const iter of iterations) {
      const steps: IterationStep[] = iter.steps.map((s) => ({
        iteration: s.iteration,
        // The runner omits empty fields, so every list gets a default.
        capturedValues: new Map((s.capturedValues ?? []).map((cv) => [cv.variableName, cv.value])),
        messages: s.messages ?? [],
        captureRecords: s.capturedValues ?? [],
        messageRecords: s.messageRecords ?? [],
        linesExecuted: new Set(s.linesExecuted ?? []),
      }));

      const info: LoopInfo = {
        loopId: iter.loopId,
        sourceFile: path.resolve(workspacePath, iter.sourceFile),
        loopLine: iter.loopLine,
        loopEndLine: iter.loopEndLine,
        parentLoopId: iter.parentLoopId,
        parentIteration: iter.parentIteration,
        iterationCount: iter.iterationCount,
        unsegmentable: iter.unsegmentable ?? null,
        closedBy: iter.closedBy ?? null,
        // Start in "show all" mode (0) — aggregate values are already displayed by paint().
        // User steps in via keyboard or CodeLens when they want per-iteration view.
        currentIteration: 0,
      };

      this.loops.set(iter.loopId, { info, steps });
    }
    this.fire({ loopId: '', kind: 'loaded' });
  }

  getLoops(): LoopInfo[] {
    return Array.from(this.loops.values()).map((l) => ({ ...l.info }));
  }

  /**
   * One run per loop of the source: what the lenses, the cursor and the editor act on. The runner lists an inner loop
   * once per time it ran; the run of the outer loop's current iteration counts, and with the outer loop at All its first.
   */
  getVisibleLoops(): LoopInfo[] {
    const parentOf = (info: LoopInfo) => (info.parentLoopId === null ? undefined : this.loops.get(info.parentLoopId)?.info);
    // Capped at the number of loops: a parent chain that loops back must not hang.
    const depth = (info: LoopInfo): number => {
      let d = 0;
      for (let p = parentOf(info); p && d < this.loops.size; p = parentOf(p)) { d++; }
      return d;
    };
    const taken = new Set<string>();
    const lines = new Set<string>();
    const visible: LoopInfo[] = [];
    // Outer loops first, in the runner's order within a depth.
    const infos = Array.from(this.loops.values(), l => l.info);
    const depths = new Map(infos.map(i => [i.loopId, depth(i)]));
    for (const info of [...infos].sort((a, b) => depths.get(a.loopId)! - depths.get(b.loopId)!)) {
      const parent = parentOf(info);
      if (parent && (!taken.has(parent.loopId) || (parent.currentIteration > 0 && parent.currentIteration !== info.parentIteration))) { continue; }
      // ponytail: a loop that ran twice in one outer iteration (or twice outside any loop) shows its first run only; the table reaches the others.
      const line = `${normalizePath(info.sourceFile)}:${info.loopLine}`;
      if (lines.has(line)) { continue; }
      lines.add(line);
      taken.add(info.loopId);
      visible.push({ ...info });
    }
    // Back in the runner's order.
    const order = new Map(infos.map((i, n) => [i.loopId, n]));
    return visible.sort((a, b) => order.get(a.loopId)! - order.get(b.loopId)!);
  }

  /** The stepped loop of a file that the editor and the hover show: the one stepped last, also a run only the table reaches. */
  steppedLoop(file: string): LoopInfo | undefined {
    const inFile = (l: LoopInfo) => l.currentIteration > 0 && pathsEqual(l.sourceFile, file);
    const last = this.lastStepped === undefined ? undefined : this.loops.get(this.lastStepped)?.info;
    return last && inFile(last) ? { ...last } : this.getVisibleLoops().find(inFile);
  }

  getLoop(loopId: string): LoopInfo {
    const entry = this.loops.get(loopId);
    if (!entry) throw new Error(`Unknown loopId: ${loopId}`);
    return { ...entry.info };
  }

  /** True when the loop has at least one iteration to step through. An unsegmentable
   * or zero-iteration loop is loaded and listed but not navigable, so navigation must
   * short-circuit instead of throwing on a missing step. */
  isNavigable(loopId: string): boolean {
    const entry = this.loops.get(loopId);
    return entry != null && entry.steps.length > 0;
  }

  getStep(loopId: string, iteration: number): IterationStep {
    const entry = this.loops.get(loopId);
    if (!entry) throw new Error(`Unknown loopId: ${loopId}`);
    const step = entry.steps.find((s) => s.iteration === iteration);
    if (!step) throw new Error(`No step ${iteration} for loop ${loopId}`);
    return {
      ...step,
      capturedValues: new Map(step.capturedValues),
      captureRecords: [...step.captureRecords],
      messageRecords: [...step.messageRecords],
      linesExecuted: new Set(step.linesExecuted),
    };
  }

  getCurrentIteration(loopId: string): number {
    return this.getLoop(loopId).currentIteration;
  }

  setIteration(loopId: string, n: number): IterationStep | undefined {
    const entry = this.loops.get(loopId);
    if (!entry) throw new Error(`Unknown loopId: ${loopId}`);
    // A non-navigable loop (unsegmentable / zero iterations) has no step to select;
    // return undefined without firing a change so consumers never read a missing step.
    if (entry.steps.length === 0) return undefined;
    const clamped = Math.max(1, Math.min(n, entry.info.iterationCount));
    entry.info.currentIteration = clamped;
    this.lastStepped = loopId;
    this.fire({ loopId, kind: 'iteration-changed' });
    return this.getStep(loopId, clamped);
  }

  nextIteration(loopId: string): IterationStep | undefined {
    const current = this.getCurrentIteration(loopId);
    if (current === 0) {
      // From show-all, go to first iteration
      return this.setIteration(loopId, 1);
    }
    const count = this.getLoop(loopId).iterationCount;
    return this.setIteration(loopId, Math.min(current + 1, count));
  }

  prevIteration(loopId: string): IterationStep | undefined {
    const current = this.getCurrentIteration(loopId);
    if (current === 0) {
      // From show-all, go to last iteration
      return this.setIteration(loopId, this.getLoop(loopId).iterationCount);
    }
    return this.setIteration(loopId, Math.max(current - 1, 1));
  }

  showAll(loopId: string): void {
    const entry = this.loops.get(loopId);
    if (!entry) throw new Error(`Unknown loopId: ${loopId}`);
    entry.info.currentIteration = 0;
    this.fire({ loopId, kind: 'show-all' });
  }

  /** Shows a loop at iteration `n` (0: All) with the loops around it at the iterations it ran in. Fires only for what changes. */
  showIteration(loopId: string, n: number): void {
    const chain: Array<{ id: string; n: number }> = [];
    let id: string | null = loopId, at = n;
    // A parent chain that loops back must not hang.
    while (id !== null && !chain.some(c => c.id === id)) {
      const info: LoopInfo | undefined = this.loops.get(id)?.info;
      if (!info) { break; }
      chain.unshift({ id, n: at });
      at = info.parentIteration ?? 0;
      id = info.parentLoopId;
    }
    for (const c of chain) {
      // The loop itself must also be the one stepped last: that one is painted.
      const shown = this.getCurrentIteration(c.id) === c.n && (c.id !== loopId || c.n === 0 || this.lastStepped === c.id);
      if (shown) { continue; }
      if (c.n === 0) { this.showAll(c.id); } else { this.setIteration(c.id, c.n); }
    }
  }

  isShowingAll(loopId: string): boolean {
    return this.getLoop(loopId).currentIteration === 0;
  }

  getNestedLoops(loopId: string, iteration: number): LoopInfo[] {
    return Array.from(this.loops.values())
      .filter((l) => l.info.parentLoopId === loopId && l.info.parentIteration === iteration)
      .map((l) => ({ ...l.info }));
  }

  getChangedValues(loopId: string, iteration: number): string[] {
    if (iteration <= 1) return [];
    const current = this.getStep(loopId, iteration);
    const prev = this.getStep(loopId, iteration - 1);
    const changed: string[] = [];
    for (const [name, value] of current.capturedValues) {
      if (prev.capturedValues.get(name) !== value) {
        changed.push(name);
      }
    }
    return changed;
  }

  onDidChange(listener: ChangeListener): { dispose: () => void } {
    this.listeners.push(listener);
    return {
      dispose: () => {
        const idx = this.listeners.indexOf(listener);
        if (idx >= 0) this.listeners.splice(idx, 1);
      },
    };
  }

  clear(): void {
    this.loops.clear();
    this.fire({ loopId: '', kind: 'cleared' });
  }

  private fire(event: LoopChangeEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }
}
