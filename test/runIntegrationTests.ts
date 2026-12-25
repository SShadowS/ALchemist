import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { runTests } from '@vscode/test-electron';

async function main(): Promise<void> {
  // Own profile folder, or VS Code restores a window of an earlier launch: on a folder with .al files
  // the extension activates there (workspaceContains) and takes the controller id the suites create themselves.
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'alch-integration-profile-'));
  try {
    const extensionDevelopmentPath = path.resolve(__dirname, '../../');
    const extensionTestsPath = path.resolve(__dirname, './integration/index');
    await runTests({ extensionDevelopmentPath, extensionTestsPath, launchArgs: [`--user-data-dir=${profile}`] });
  } catch (err) {
    console.error('Integration tests failed:', err);
    process.exitCode = 1;
  } finally {
    // VS Code can hold a handle for a moment after it exits; what stays is left to the temp sweep.
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* left behind */ }
  }
}

void main();
