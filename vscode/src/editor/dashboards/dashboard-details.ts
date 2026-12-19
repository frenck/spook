import { window } from "vscode";
import { homeHost } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { dashboardPath } from "../drafts/create.ts";

// The dashboard registry holds these fields separately from Lovelace YAML.
export async function dashboardDetails(
  remote: Remote,
  suggestion: string,
  current: () => boolean,
) {
  const title = `New dashboard · ${remote.name} (${homeHost(remote.home)})`;
  const name = (
    await window.showInputBox({
      title: title + " (1 of 2)",
      value: suggestion,
      prompt:
        "Name this dashboard. Only administrators can access it until you change its settings.",
      validateInput: (value) =>
        value.trim() && !/\p{Cc}/u.test(value)
          ? undefined
          : "Enter a name on one line.",
    })
  )?.trim();
  if (!name || !current()) return;
  const path = await window.showInputBox({
    title: title + " (2 of 2)",
    prompt: `Create “${name}” at this URL path. It stays out of the sidebar.`,
    value: dashboardPath(name),
    validateInput: (value) =>
      /^[a-z0-9_-]+-[a-z0-9_-]+$/.test(value)
        ? undefined
        : "Use lowercase letters, digits or underscores with a hyphen between two parts.",
  });
  return path && current() ? { name, path } : undefined;
}
