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
/**
 * A field assignment as the field and the value it got (`L.Amount`, 20), for runners that send the field.
 * Any other capture, and a field the runner could not read, as it is: the variable and its value.
 */
export function shownCapture(cv: CapturedValueV2): CapturedValueV2 {
  const name: unknown = (cv.field as { name?: unknown } | null | undefined)?.name;
  if (typeof name !== 'string' || cv.fieldCaptureError !== undefined) { return cv; }
  const field = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `"${name}"`;
  return { ...cv, variableName: `${cv.variableName}.${field}`, value: cv.fieldValue };
}

/** What stands in for a value the runner could not render. */
export const captureErrorText = (error: string) => `<capture error: ${error}>`;

export function v2ToV1Captured(raw: CapturedValueV2): CapturedValueV1 {
  const v2 = shownCapture(raw);
  return {
    scopeName: v2.scopeName,
    sourceFile: v2.alSourceFile ?? v2.objectName ?? '',
    variableName: v2.variableName,
    // A capture error comes with a null value, which is no null of the variable.
    value: v2.captureError != null ? captureErrorText(v2.captureError)
      : typeof v2.value === 'string' ? v2.value : JSON.stringify(v2.value),
    statementId: v2.statementId,
  };
}
