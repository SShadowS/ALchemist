import { CapturedValue as CapturedValueV1 } from '../runner/outputParser';
import { CapturedValue as CapturedValueV2 } from './protocolV2Types';

/**
 * Translate a v2 `CapturedValue` into the legacy v1 shape used by
 * `DecorationManager.applyInlineCapturedValues` and the OutputChannel.
 *
 * v2 emits `objectName` (the AL codeunit/page name); v1 expects
 * `sourceFile` (a relative AL file path, e.g. `src/Calc.Codeunit.al`).
 * The two are different concepts. To make the inline-render file filter
 * work, `sourceFile` is the capture's own `alSourceFile`, else `objectName` (lossy).
 */
export function v2ToV1Captured(v2: CapturedValueV2): CapturedValueV1 {
  return {
    scopeName: v2.scopeName,
    sourceFile: v2.alSourceFile ?? v2.objectName ?? '',
    variableName: v2.variableName,
    value: typeof v2.value === 'string' ? v2.value : JSON.stringify(v2.value),
    statementId: v2.statementId,
  };
}
