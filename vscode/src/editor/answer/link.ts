import { MarkdownString } from "vscode";

// A question in a hover, that asks it with a command. Only that one can run.
export function askLink(
  icon: string,
  question: string,
  command: string,
  args: unknown[],
) {
  const query = encodeURIComponent(JSON.stringify(args));
  const content = new MarkdownString(`$(${icon}) [`, true)
    .appendText(question)
    .appendMarkdown(`](command:${command}?${query})`);
  content.isTrusted = { enabledCommands: [command] };
  return content;
}
