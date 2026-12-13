// The folder of the profile files and how a profile run's files are opened.
import * as fs from 'fs';
import * as vscode from 'vscode';

/** Empties `dir`, or makes it, and returns it. */
export function resetProfileDir(dir: string): string {
  // A file another program holds open must not stop the run: the runner overwrites it by name.
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* kept */ }
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** What `openProfiles` asks of VS Code. */
export interface OpenProfileDeps {
  executeCommand(command: string, ...args: unknown[]): Thenable<unknown>;
  showInformationMessage(message: string, ...items: string[]): Thenable<string | undefined>;
  showWarningMessage(message: string): Thenable<unknown>;
}

/** One profile opens; several give one message with the count; none gives one warning. */
export async function openProfiles(deps: OpenProfileDeps, files: readonly string[]): Promise<void> {
  const profiles = files.filter(f => f.endsWith('.alcpuprofile'));
  if (profiles.length === 0) {
    await deps.showWarningMessage('The run wrote no profile. See the log.');
  } else if (profiles.length === 1) {
    // vscode.open, not showTextDocument: Microsoft's profiler view can take the file.
    await deps.executeCommand('vscode.open', vscode.Uri.file(profiles[0]));
  } else if (await deps.showInformationMessage(`${profiles.length} profiles written, one per app.`, 'Open Folder') === 'Open Folder') {
    await deps.executeCommand('revealFileInOS', vscode.Uri.file(profiles[0]));
  }
}
