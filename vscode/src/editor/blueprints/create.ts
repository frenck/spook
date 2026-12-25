import { window } from "vscode";

import { displayName } from "../../connection/home.ts";
import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { inputKey } from "../configuration/blueprints/usage.ts";
import { render } from "../drafts/draft.ts";
import { type BlueprintKind, blueprints } from "./catalog.ts";
import { resolvedInputs } from "./visibility.ts";

export async function prepareBlueprint(
  remote: Remote,
  kind: BlueprintKind,
  current: () => boolean,
): Promise<{ text: string; offset: number; label: string } | undefined> {
  if (!current()) return;
  const title = `${kind === "automation" ? t("New automation") : t("New script")} · ${homeName(remote)}`;
  const installed = await blueprints(remote.client, kind);
  if (!current()) return;
  if (!installed.length) {
    void window.showInformationMessage(
      kind === "automation"
        ? t(
            "No usable automation blueprints were found on {0}.",
            homeName(remote),
          )
        : t("No usable script blueprints were found on {0}.", homeName(remote)),
    );
    return;
  }
  const picked = await window.showQuickPick(
    installed.map((blueprint) => ({
      label: blueprint.name,
      description: blueprint.path,
      detail: displayName(blueprint.description, "") || undefined,
      blueprint,
    })),
    {
      title,
      placeHolder: t("Choose an installed blueprint"),
      matchOnDescription: true,
      matchOnDetail: true,
    },
  );
  if (!picked || !current()) return;
  const { blueprint } = picked;
  const label = blueprint.name.replace(/[\\/:*?"<>|#%]/g, " ").trim();
  const required = resolvedInputs(blueprint.inputs, new Map()).filter(
    (input) => input.required,
  );
  const header = render({
    alias: blueprint.name,
    use_blueprint: { path: blueprint.path },
  });
  if (!required.length)
    return {
      label,
      text: header + "  input: {}\n",
      offset: header.indexOf("\n"),
    };

  const fields = required.map(({ id }) => "    " + inputKey(id) + ": ");
  const prefix = header + "  input:\n";
  return {
    label,
    text: prefix + fields.join("\n") + "\n",
    offset: prefix.length + fields[0].length,
  };
}
