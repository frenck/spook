import { window } from "vscode";
import { displayName, homeHost } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { inputKey } from "../configuration/blueprints/usage.ts";
import { render } from "../drafts/draft.ts";
import { blueprints, type BlueprintKind } from "./catalog.ts";
import { resolvedInputs } from "./visibility.ts";

export async function prepareBlueprint(
  remote: Remote,
  kind: BlueprintKind,
  current: () => boolean,
): Promise<{ text: string; offset: number; label: string } | undefined> {
  if (!current()) return;
  const title = `New ${kind} · ${remote.name} (${homeHost(remote.home)})`;
  const installed = await blueprints(remote.client, kind);
  if (!current()) return;
  if (!installed.length) {
    void window.showInformationMessage(
      `No usable ${kind} blueprints were found on ${remote.name}.`,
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
      placeHolder: "Choose an installed blueprint",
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
    ...(kind === "automation" && { initial_state: false }),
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
