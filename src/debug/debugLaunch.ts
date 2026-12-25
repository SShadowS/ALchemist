import * as vscode from 'vscode';
import { ALCHEMIST_DEBUG_TYPE } from './debugAdapterFactory';

/**
 * Launch configuration for a debug session started from the Test Explorer.
 * `testFilter` is the exact v3 test name (`Codeunit<id>.<method>`), or several; `testName` only names the session.
 * An empty `sourcePaths` or `testFilter` is left out, the first so it cannot win over `bundleDir`.
 */
export function buildDebugConfiguration(opts: {
  bundleDir: string;
  sourcePaths?: string[];
  testName?: string;
  testFilter?: string | string[];
}): vscode.DebugConfiguration {
  const name = opts.testName
    ? `ALchemist: Debug ${opts.testName}`
    : 'ALchemist: Debug AL Tests';
  return {
    type: ALCHEMIST_DEBUG_TYPE,
    request: 'launch',
    name,
    bundleDir: opts.bundleDir,
    ...(opts.sourcePaths && opts.sourcePaths.length > 0 ? { sourcePaths: opts.sourcePaths } : {}),
    ...(opts.testFilter?.length ? { testFilter: opts.testFilter } : {}),
  };
}
