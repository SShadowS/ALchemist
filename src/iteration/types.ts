// src/iteration/types.ts

/** A value one iteration captured, with the statement that captured it. */
export interface CaptureRecord {
  variableName: string;
  value: string;
  scopeName?: string;
  statementId?: number;
}

/** A message one iteration sent, with the statement that sent it. */
export interface MessageRecord {
  text: string;
  scopeName?: string;
  statementId?: number;
}

export interface IterationStepData {
  iteration: number;
  capturedValues: CaptureRecord[];
  messages: string[];
  messageRecords?: MessageRecord[];
  linesExecuted: number[];
  statementsExecuted?: number[];
}

export interface IterationData {
  loopId: string;
  sourceFile: string;
  loopLine: number;
  loopEndLine: number;
  parentLoopId: string | null;
  parentIteration: number | null;
  iterationCount: number;
  steps: IterationStepData[];
  unsegmentable?: string | null;
  closedBy?: string | null;
}

export interface LoopInfo {
  loopId: string;
  sourceFile: string;
  loopLine: number;
  loopEndLine: number;
  parentLoopId: string | null;
  parentIteration: number | null;
  iterationCount: number;
  currentIteration: number; // 1-based when stepping, 0 = "show all"
  unsegmentable?: string | null;
  closedBy?: string | null;
}

export interface IterationStep {
  iteration: number;
  /** The last value per variable name: what the table shows. */
  capturedValues: Map<string, string>;
  messages: string[];
  /** Every value and message with its statement: what the editor places. */
  captureRecords: CaptureRecord[];
  messageRecords: MessageRecord[];
  linesExecuted: Set<number>;
}

export interface LoopChangeEvent {
  loopId: string;
  kind: 'iteration-changed' | 'show-all' | 'loaded' | 'cleared';
}
