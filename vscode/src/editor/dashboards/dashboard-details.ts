import { t } from "../../i18n.ts";
import { window } from "vscode";
import { homeHost } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { suggestedPath } from "../drafts/create.ts";

// The dashboard registry holds these fields separately from Lovelace YAML.
export async function dashboardDetails(
  remote: Remote,
  suggestion: string,
  current: () => boolean,
) {
  const title = t(
    "New dashboard · {0} ({1})",
    remote.name,
    homeHost(remote.home),
  );
  const name = (
    await window.showInputBox({
      title: t("{0} (1 of 2)", title),
      value: suggestion,
      prompt: t(
        "Name this dashboard. Only administrators can access it until you change its settings.",
      ),
      validateInput: (value) =>
        value.trim() && !/\p{Cc}/u.test(value)
          ? undefined
          : t("Enter a name on one line."),
    })
  )?.trim();
  if (!name || !current()) return;
  const suggested = await suggestedPath(remote, name);
  if (!current()) return;
  const path = await window.showInputBox({
    title: t("{0} (2 of 2)", title),
    prompt: t(
      "Create “{0}” at this URL path. It stays out of the sidebar.",
      name,
    ),
    value: suggested,
    validateInput: (value) =>
      /^[a-z0-9_-]+-[a-z0-9_-]+$/.test(value)
        ? undefined
        : t(
            "Use lowercase letters, digits or underscores with a hyphen between two parts.",
          ),
  });
  return path && current() ? { name, path } : undefined;
}
