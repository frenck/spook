import { window, type QuickPickItem } from "vscode";
import { displayName, homeHost } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { newConfig } from "../drafts/create.ts";
import type { HomeData } from "../home/home-data.ts";
import {
  blueprints,
  type BlueprintInput,
  type BlueprintKind,
} from "./catalog.ts";
import { pickInput } from "./pick-input.ts";

type Choice = QuickPickItem &
  ({ action: "edit"; input: BlueprintInput } | { action: "reset" | "create" });

function describe(input: BlueprintInput, set: boolean): Choice {
  const status = set ? "Set" : input.required ? "Required" : "Optional";
  return {
    action: "edit",
    input,
    label: (set ? "$(check) " : "") + input.name,
    description: [input.section, status].filter(Boolean).join(" · "),
    detail: displayName(input.description, "") || undefined,
  };
}

export async function prepareBlueprint(
  remote: Remote,
  kind: BlueprintKind,
  data: HomeData,
  current: () => boolean,
) {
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
  const name = (
    await window.showInputBox({
      title,
      prompt: `Name your ${kind} before choosing inputs.`,
      value: blueprint.name,
      validateInput: (value) =>
        value.trim() && !/\p{Cc}/u.test(value)
          ? undefined
          : "Enter a name on one line.",
    })
  )?.trim();
  if (!name || !current()) return;

  const values = new Map<string, unknown>();
  while (current()) {
    const missing = blueprint.inputs.filter(
      (input) => input.required && !values.has(input.id),
    );
    const choices: Choice[] = blueprint.inputs.map((input) =>
      describe(input, values.has(input.id)),
    );
    if (!missing.length)
      choices.unshift({
        action: "create",
        label: `$(check) Create ${kind} “${displayName(name, kind)}”`,
        detail:
          kind === "automation"
            ? "Starts off. Remove initial_state: false when ready."
            : "Save in Home Assistant and open the script.",
      });
    if (values.size)
      choices.push({ action: "reset", label: "$(discard) Reset an input…" });
    const choice = await window.showQuickPick(choices, {
      title,
      matchOnDescription: true,
      matchOnDetail: true,
      placeHolder: missing.length
        ? `Choose a value for ${missing[0].name}`
        : "Review inputs or create now",
    });
    if (!choice || !current()) return;
    if (choice.action === "create") break;
    if (choice.action === "reset") {
      const reset = await window.showQuickPick(
        blueprint.inputs
          .filter((input) => values.has(input.id))
          .map((input) => ({
            label: input.name,
            description: input.section,
            id: input.id,
          })),
        {
          title,
          placeHolder:
            "Remove a value and use the blueprint default if available",
        },
      );
      if (reset) values.delete(reset.id);
    } else if (choice.action === "edit") {
      const { input } = choice;
      const result = await pickInput(
        input,
        values.get(input.id),
        data,
        current,
      );
      if (result) values.set(input.id, result.value);
    }
  }
  if (!current()) return;
  const fresh = (await blueprints(remote.client, kind)).find(
    (item) => item.path === blueprint.path,
  );
  if (!current()) return;
  if (JSON.stringify(fresh) !== JSON.stringify(blueprint))
    throw new Error("The blueprint changed. Start again to review its inputs.");
  const use_blueprint = {
    path: blueprint.path,
    input: Object.fromEntries(values),
  };
  return { name, config: newConfig(kind, name, { use_blueprint }) };
}
