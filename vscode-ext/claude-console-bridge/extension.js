// Control Cabin bridge — runs in the VS Code server's extension host (Node), next to
// the console. Talks to the console over unix sockets in CLAUDE_CONSOLE_BRIDGE (a 0700
// folder the console created):
//   console.sock        the console's endpoint: /register /focus /unregister /selection
//   win-<pid>-<n>.sock  this window's endpoint: /open {path, line}
// No network port, no token: the folder's permissions are the access control.
'use strict';
const vscode = require('vscode');
const http = require('http');
const fs = require('fs');
const path = require('path');

const dir = process.env.CLAUDE_CONSOLE_BRIDGE;
let server = null;
let sock = null;

function post(route, body) {
  return new Promise((resolve) => {
    if (!dir) return resolve(null);
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request(
      { socketPath: path.join(dir, 'console.sock'), path: route, method: 'POST', headers: { 'content-type': 'application/json', 'content-length': data.length } },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      },
    );
    req.on('error', () => resolve(null));
    req.setTimeout(5000, () => req.destroy());
    req.end(data);
  });
}

const folders = () => (vscode.workspace.workspaceFolders || []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);

async function openAt(file, line) {
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  const n = Math.max(0, Math.min(doc.lineCount - 1, (Number(line) || 1) - 1));
  const at = new vscode.Range(n, 0, n, 0);
  const editor = await vscode.window.showTextDocument(doc, { preview: false, selection: at });
  editor.revealRange(at, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
}

/**
 * The console's clean layout in this browser's own VS Code profile — explorer and
 * editor, no AI chat (Claude lives in the console), no activity bar, no Restricted Mode,
 * no welcome page. The server presets most of it as Machine settings, but those only
 * apply once the editor has connected; these hold from the first paint. Once per version
 * of this list, so a later change made by hand inside VS Code is kept.
 */
const LAYOUT = [
  ['security.workspace.trust', 'enabled', false],
  ['workbench', 'startupEditor', 'none'],
  ['chat', 'disableAIFeatures', true],
  ['chat', 'commandCenter.enabled', false],
  ['workbench', 'secondarySideBar.defaultVisibility', 'hidden'],
  ['workbench', 'activityBar.location', 'hidden'],
  ['window', 'commandCenter', false],
  ['workbench', 'layoutControl.enabled', false],
  ['editor', 'minimap.enabled', false],
];

async function applyLayoutOnce(context) {
  if (context.globalState.get('claudeConsole.layout.v2')) return;
  const G = vscode.ConfigurationTarget.Global;
  for (const [section, key, value] of LAYOUT) {
    try {
      await vscode.workspace.getConfiguration(section).update(key, value, G);
    } catch {
      /* a setting this build does not know — the rest still applies */
    }
  }
  // the chat view may already be open from before: close it
  try {
    await vscode.commands.executeCommand('workbench.action.closeAuxiliaryBar');
  } catch {}
  await context.globalState.update('claudeConsole.layout.v2', true);
}

async function askClaude() {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.uri.scheme !== 'file') {
    vscode.window.showInformationMessage('Open a file (and select some lines) to send it to Claude.');
    return;
  }
  const sel = editor.selection;
  const startLine = sel.start.line + 1;
  const endLine = sel.isEmpty ? startLine : sel.end.line + (sel.end.character === 0 && sel.end.line > sel.start.line ? 0 : 1);
  const text = sel.isEmpty ? '' : editor.document.getText(sel).slice(0, 20000);
  const status = await post('/selection', { path: editor.document.uri.fsPath, startLine, endLine, text, language: editor.document.languageId });
  if (status === 200) vscode.window.setStatusBarMessage('Sent to Control Cabin', 2500);
  else vscode.window.showWarningMessage('Control Cabin is not reachable from here.');
}

function activate(context) {
  context.subscriptions.push(vscode.commands.registerCommand('claudeConsole.askClaude', askClaude));
  // left side: the right fills up (line/column, encoding, language…) and pushes items out of view
  const button = vscode.window.createStatusBarItem('claudeConsole.ask', vscode.StatusBarAlignment.Left, 10000);
  button.name = 'Ask Claude';
  button.text = '$(comment-discussion) Ask Claude';
  button.tooltip = 'Send the selection (or this line) to the chat in Control Cabin';
  button.command = 'claudeConsole.askClaude';
  button.show();
  context.subscriptions.push(button);
  if (!dir) return;
  void applyLayoutOnce(context);

  sock = path.join(dir, `win-${process.pid}-${Math.random().toString(36).slice(2, 8)}.sock`);
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', async () => {
      try {
        if (req.method === 'POST' && req.url === '/open') {
          const { path: file, line } = JSON.parse(raw || '{}');
          await openAt(String(file), line);
          res.writeHead(200).end('{}');
        } else res.writeHead(404).end();
      } catch (e) {
        res.writeHead(500).end(JSON.stringify({ error: String((e && e.message) || e) }));
      }
    });
  });
  server.listen(sock, () => {
    try {
      fs.chmodSync(sock, 0o600);
    } catch {}
    void post('/register', { sock, folders: folders(), focused: vscode.window.state.focused });
  });
  context.subscriptions.push(
    vscode.window.onDidChangeWindowState((s) => s.focused && void post('/focus', { sock })),
    vscode.workspace.onDidChangeWorkspaceFolders(() => void post('/register', { sock, folders: folders(), focused: vscode.window.state.focused })),
  );
}

async function deactivate() {
  if (sock) await post('/unregister', { sock });
  try {
    server && server.close();
  } catch {}
  try {
    sock && fs.unlinkSync(sock);
  } catch {}
}

module.exports = { activate, deactivate };
