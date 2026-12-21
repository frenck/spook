import { commands, window, workspace } from "vscode";
import { t } from "../i18n.ts";

export function chatEnabled() {
  return (
    workspace.isTrusted &&
    !workspace.getConfiguration("chat").get("disableAIFeatures", false)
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
    await commands.executeCommand("workbench.action.chat.open", {
      query,
      isPartialQuery: true,
    });
  } catch {
    await window.showInputBox({
      title: t("Chat unavailable. Copy this question to your assistant."),
      value: query,
      valueSelection: [0, query.length],
    });
  }
}
