import * as vscode from "vscode";

import { t } from "../../i18n.ts";

export function chatEnabled() {
  return (
    vscode.workspace.isTrusted &&
    !vscode.workspace.getConfiguration("chat").get("disableAIFeatures", false)
  );
}

// The tools an assistant can use here have a setting of their own on top.
export function editorToolsEnabled() {
  return (
    chatEnabled() &&
    vscode.workspace.getConfiguration("spook.ai").get("editorTools", true)
  );
}

// Only fixed prompts, tool names, translated labels and counts belong here.
// Never attach the editor, diagnostic text, log details or a home identifier.
export async function prepareQuestion(...parts: string[]) {
  if (!chatEnabled()) return;
  const query = [
    ...parts,
    t(
      "Explain in chat only. Do not edit files or run actions. Ask for a redacted excerpt if needed.",
    ),
  ]
    .filter(Boolean)
    .join(" · ");
  return stageChat(query);
}

export async function stageChat(query: string) {
  if (!chatEnabled()) return;
  try {
    // Always stage an editable draft. Never retry with the submit form.
    await vscode.commands.executeCommand("workbench.action.chat.open", {
      query,
      isPartialQuery: true,
    });
  } catch {
    await vscode.window.showInputBox({
      title: t("Chat unavailable. Copy this question to your assistant."),
      value: query,
      valueSelection: [0, query.length],
    });
  }
}
