import { t } from "../../i18n.ts";
import { SpookTooOld } from "../too-old.ts";
import { window, Selection } from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { DraftFiles } from "../workspace/draft-files.ts";
import { entityCatalog } from "../home/entities.ts";
import { mergeScene, sceneStates } from "./scene-capture.ts";
import { starter } from "./starter.ts";
import { canCreate } from "./create.ts";

export async function captureScene(
  remote: Remote,
  current: () => Remote | undefined,
  preselected: Set<string>,
  lookup?: DraftFiles["lookup"],
) {
  const editor = window.activeTextEditor;
  const draft = editor && lookup?.(editor.document.uri);
  const target =
    draft?.kind === "scene" && draft.home === remote.home ? editor : undefined;
  const version = target?.document.version;
  const initial = await remote.client.request("get_states");
  if (current() !== remote) return;
  const preview = sceneStates(initial);
  const choices = entityCatalog(initial)
    .filter(({ id }) => id.startsWith("light.") || id.startsWith("switch."))
    .map(({ id, name, state }) => ({
      label: name || id,
      description: id + " · " + state,
      detail:
        Object.entries(preview.get(id) ?? {})
          .filter(([key]) => key !== "state" && key !== "color_mode")
          .map(([key, value]) => key.replaceAll("_", " ") + " " + String(value))
          .join(" · ") || undefined,
      id,
      picked: preselected.has(id),
    }));
  if (!choices.length)
    throw new Error(t("No lights or switches found in this home."));
  choices.sort((a, b) => Number(b.picked) - Number(a.picked));
  const selected = await window.showQuickPick(choices, {
    title: t("Capture scene") + " · " + remote.name,
    placeHolder: t("Choose lights and switches to snapshot in a local draft"),
    canPickMany: true,
    matchOnDescription: true,
  });
  if (!selected?.length || current() !== remote) return;

  // Fetch again after selection. The picker may have been open for minutes.
  const states = sceneStates(await remote.client.request("get_states"));
  if (current() !== remote) return;
  const captured = new Map<string, Record<string, unknown>>();
  const missing: string[] = [];
  for (const { id } of selected) {
    const state = states.get(id);
    if (state) captured.set(id, state);
    else missing.push(id);
  }
  if (!captured.size)
    throw new Error(
      t("None of the selected entities have a current on/off state."),
    );
  if (missing.length)
    void window.showWarningMessage(
      t("Skipped unavailable entities: {0}", missing.join(", ")),
    );
  if (target) {
    const choice = await window.showInformationMessage(
      t("Where should the captured states go?"),
      {
        modal: true,
        detail: t(
          "Updating this scene replaces the selected entries in the editor. Other entities stay in the draft. No devices will change.",
        ),
      },
      { title: t("Update Open Scene"), id: "update" },
      { title: t("New Scene"), id: "create" },
    );
    if (!choice || current() !== remote) return;
    if (choice.id === "update") {
      const doc = target.document;
      if (
        doc.isClosed ||
        doc.version !== version ||
        window.activeTextEditor !== target ||
        lookup?.(doc.uri) !== draft
      )
        throw new Error(t("The scene changed during capture. Try again."));
      const text = doc.getText();
      const updated = mergeScene(text, captured);
      if (
        !(await target.edit((edit) =>
          edit.replace(
            new Selection(doc.positionAt(0), doc.positionAt(text.length)),
            updated,
          ),
        ))
      )
        throw new Error(t("Could not apply the captured states. Try again."));
      return;
    }
  }
  if (!canCreate(remote, "scene")) throw new SpookTooOld(remote, "create");
  const plan = starter("scene");
  return { ...plan, text: mergeScene(plan.text, captured) };
}
