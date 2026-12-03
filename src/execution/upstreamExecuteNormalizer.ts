// Turns an `execute` response into what the editor, the table and the log read.
// The runner sends per-test `loops[]`, and flat `capturedValues` and `messages`
// records tagged with `loop` and `iteration`. Runs on the raw response.
import { CapturedValue as CapturedValueV1 } from '../runner/outputParser';
import { CapturedValue, UpstreamLoop, UpstreamMessage } from './protocolV2Types';
import { v2ToV1Captured } from './captureValueAdapter';
import { IterationData } from '../iteration/types';

/** 'upstream': the response carries loops. 'none': iteration tracking was off. */
export type ExecuteShape = 'upstream' | 'none';

export interface NormalizedExecute {
  shape: ExecuteShape;
  iterations: IterationData[];
  /** Aggregate legacy projection for show-all hover / inline capture rendering. */
  capturedValues: CapturedValueV1[];
  /** Aggregate legacy text projection for OutputChannel / inline messages. */
  messages: string[];
  /** Retained upstream message records so exact placement (statementId) is possible later. */
  structuredMessages: UpstreamMessage[];
  /** Bundle scopes whose loops could not be tracked (upstream); surfaced as a diagnostic. */
  unresolvedScopes: string[];
}

/** Canonical value rendering. Never equates a capture error with a genuine null. */
export function toDisplayValue(cv: Pick<CapturedValue, 'value' | 'captureError'>): string {
  if (cv.captureError != null) return `<capture error: ${cv.captureError}>`;
  const v = cv.value;
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v) ?? '';
  } catch {
    return Object.prototype.toString.call(v);
  }
}

/** One loop as the store takes it: the flat series filtered on this loop's id and each iteration's index. */
export function adaptUpstreamLoop(
  loop: UpstreamLoop,
  caps: CapturedValue[],
  msgs: UpstreamMessage[],
): IterationData {
  const steps = (loop.iterations ?? []).map((it) => {
    const own = msgs.filter((m) => m.loop === loop.id && m.iteration === it.index);
    return {
      iteration: it.index,
      // The tags decide, not the scope: a callee's capture with this loop's tag belongs here.
      capturedValues: caps
        .filter((cv) => cv.loop === loop.id && cv.iteration === it.index)
        .map((cv) => ({
          variableName: cv.variableName,
          value: toDisplayValue(cv),
          scopeName: cv.scopeName,
          statementId: cv.statementId,
        })),
      messages: own.map((m) => m.text),
      messageRecords: own.map((m) => ({ text: m.text, scopeName: m.scopeName, statementId: m.statementId })),
      linesExecuted: it.lines ?? [],
      statementsExecuted: it.statements ?? [],
    };
  });

  return {
    loopId: String(loop.id),
    sourceFile: loop.file,
    loopLine: loop.line,
    loopEndLine: loop.endLine,
    parentLoopId: loop.parentLoop != null ? String(loop.parentLoop) : null,
    parentIteration: loop.parentIteration ?? null,
    iterationCount: loop.iterationCount ?? 0,
    unsegmentable: loop.unsegmentable ?? null,
    closedBy: loop.closedBy ?? null,
    steps,
  };
}

function isUpstreamTest(t: any): boolean {
  return t != null && Array.isArray(t.loops);
}

/** The text of a message, sent as a string or as a record. */
function messageText(m: any): string {
  return typeof m === 'string' ? m : (m?.text ?? '');
}

export function normalizeExecuteResponse(response: any): NormalizedExecute {
  const rawTests: any[] = Array.isArray(response?.tests) ? response.tests : [];
  const upstreamTests = rawTests.filter(isUpstreamTest);

  if (upstreamTests.length > 0) {
    const structuredMessages: UpstreamMessage[] = Array.isArray(response?.messages)
      ? response.messages.filter((m: any) => m != null && typeof m === 'object')
      : [];
    const iterations = upstreamTests.flatMap((t) =>
      (t.loops as UpstreamLoop[]).map((l) =>
        adaptUpstreamLoop(l, (t.capturedValues ?? []) as CapturedValue[], structuredMessages),
      ),
    );
    const capturedValues = upstreamTests.flatMap((t) =>
      ((t.capturedValues ?? []) as CapturedValue[]).map((cv) => ({
        ...v2ToV1Captured(cv, t.alSourceFile),
        value: toDisplayValue(cv), // canonical: null vs captureError vs number/bool
      })),
    );
    const messages = (Array.isArray(response?.messages) ? response.messages : []).map(messageText);
    const unresolvedScopes = upstreamTests.flatMap((t) =>
      Array.isArray(t.unresolvedScopes) ? (t.unresolvedScopes as string[]) : [],
    );
    return { shape: 'upstream', iterations, capturedValues, messages, structuredMessages, unresolvedScopes };
  }

  return {
    shape: 'none',
    iterations: [],
    capturedValues: (response?.capturedValues ?? []) as CapturedValueV1[],
    messages: (Array.isArray(response?.messages) ? response.messages : []).map(messageText),
    structuredMessages: [],
    unresolvedScopes: [],
  };
}
