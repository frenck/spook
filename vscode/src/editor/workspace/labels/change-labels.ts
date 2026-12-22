import { compareText, t } from "../../../i18n.ts";
import { commands, window, type ExtensionContext, type Uri } from "vscode";
import { displayName, homeHost, studioHome } from "../../../connection/home.ts";
import type { Remote } from "../../../connection/session.ts";
import type { Draft } from "../../drafts/draft.ts";
import type { ExplorerFile } from "../explorer-model.ts";
import { registryChangeError, registryTarget } from "../registry-change.ts";
import { labelOptions, labelsConfirmed, type Label } from "./label-options.ts";

type Expected = NonNullable<ReturnType<typeof labelOptions>>["expected"];

async function applyLabels(
  remote: Remote,
  expected: Expected,
  labels: Label[],
  address: string,
) {
  const unconfirmed = new Error(
    t(
      "Could not confirm the labels for {0} on {1}. Refresh the home view before trying again.",
      expected.entity_id,
      address,
    ),
  );
  let result: unknown;
  try {
    result = await remote.client.request("spook/editor/change_labels", {
      ...expected,
      labels,
    });
  } catch (error) {
    throw registryChangeError(
      error,
      t(
        "The document or labels changed in Home Assistant. Refresh and choose again.",
      ),
      unconfirmed,
    );
  }
  if (!labelsConfirmed(result, expected.entity_id, labels)) throw unconfirmed;
}

export function registerLabelChange(
  context: ExtensionContext,
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
) {
  async function change(source?: ExplorerFile | Uri) {
    const remote = current();
    if (!remote?.client.result.capabilities.includes("editor.change_labels")) {
      void window.showInformationMessage(
        t(
          "Connect to a home with a version of Spook that supports label changes.",
        ),
      );
      return;
    }
    const target = registryTarget(source, remote, lookup);
    if (!target) return;
    const { node, uri, draft, ref } = target;
    const id = ref.id;
    const value = await remote.client.request("spook/editor/label_options", {
      entity_id: id,
    });
    if (current() !== remote) return;
    const options = labelOptions(value, id);
    if (!options || !target.matches(options.expected))
      throw new Error(
        t(
          "This document or its labels changed. Refresh the home view or reload the document before changing labels.",
        ),
      );
    const { expected, available } = options;
    const here = () =>
      current() === remote &&
      (node
        ? node.ref.id === id
        : uri &&
          lookup(uri) === draft &&
          draft?.ref.id === id &&
          draft.revision === expected.revision);
    if (!here()) return;
    const host = homeHost(remote.home);
    if (!available.length) {
      void window.showInformationMessage(
        t("No labels exist on {0}. Create one in Home Assistant first.", host),
      );
      return;
    }

    const before = new Set(expected.current.map((label) => label.id));
    const choices = available
      .sort((a, b) => compareText(a.name, b.name) || compareText(a.id, b.id))
      .map((label) => ({
        label: displayName(label.name, label.id),
        description: label.id,
        picked: before.has(label.id),
        value: label,
      }));
    const picked = await window.showQuickPick(choices, {
      title: `${t("Change labels")} · ${id} · ${host}`,
      placeHolder: t(
        "Select the labels to keep or add. Clear all to remove every label.",
      ),
      canPickMany: true,
      matchOnDescription: true,
    });
    if (!picked || !here()) return;
    const selected = picked.map((item) => item.value);
    const after = new Set(selected.map((label) => label.id));
    const changes = choices.flatMap(({ value }) => {
      if (before.has(value.id) === after.has(value.id)) return [];
      return [
        `${after.has(value.id) ? "Add" : "Remove"} ${displayName(value.name, value.id)} (${value.id})`,
      ];
    });
    if (!changes.length) return;
    const address = remote.home === studioHome ? host : remote.home;
    const confirm = t("Change Labels");
    const answer = await window.showWarningMessage(
      t("Change labels for {0} on {1}?", id, remote.name),
      { modal: true, detail: [address, ...changes].join("\n") },
      confirm,
    );
    if (!answer || !here()) return;
    await applyLabels(remote, expected, selected, address);
    if (here())
      window.setStatusBarMessage(
        "$(check) " + t("Updated labels for {0}", id) + " · " + host,
        3500,
      );
  }

  context.subscriptions.push(
    commands.registerCommand(
      "spook.changeLabels",
      async (source?: ExplorerFile | Uri) => {
        try {
          await change(source);
        } catch (error) {
          void window.showErrorMessage(
            error instanceof Error
              ? error.message
              : t("Could not change these labels."),
          );
        }
      },
    ),
  );
}
