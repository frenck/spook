import { commands, window, type ExtensionContext, type Uri } from "vscode";
import { displayName, homeHost, studioHome } from "../../../connection/home.ts";
import type { Remote } from "../../../connection/session.ts";
import { mapping } from "../../../protocol/values.ts";
import type { Draft } from "../../drafts/draft.ts";
import type { ExplorerFile } from "../explorer-model.ts";
import { labelOptions, labelsConfirmed, type Label } from "./label-options.ts";

type Expected = NonNullable<ReturnType<typeof labelOptions>>["expected"];

async function applyLabels(
  remote: Remote,
  expected: Expected,
  labels: Label[],
  address: string,
) {
  const unconfirmed = new Error(
    `Could not confirm the labels for ${expected.entity_id} on ${address}. Refresh that home's Explorer before trying again.`,
  );
  let result: unknown;
  try {
    result = await remote.client.request("spook/editor/change_labels", {
      ...expected,
      labels,
    });
  } catch (error) {
    if (mapping(error) && error.code === "conflict")
      throw new Error(
        "The document or labels changed in Home Assistant. Refresh and choose again.",
      );
    if (
      mapping(error) &&
      [
        "unauthorized",
        "not_editable",
        "negotiation_required",
        "storage_error",
      ].includes(String(error.code))
    )
      throw error;
    throw unconfirmed;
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
        "Connect to a home with a version of Spook that supports label changes.",
      );
      return;
    }
    const node = source && "ref" in source ? source : undefined;
    const uri =
      source && !("ref" in source)
        ? source
        : window.activeTextEditor?.document.uri;
    const draft = !node && uri ? lookup(uri) : undefined;
    const ref = node?.ref ?? draft?.ref;
    if (
      !ref ||
      ref.kind === "dashboard" ||
      (node ? node.remote !== remote : draft?.home !== remote.home)
    ) {
      void window.showInformationMessage(
        "Select a managed automation or script from the connected home.",
      );
      return;
    }

    const id = ref.id;
    const value = await remote.client.request("spook/editor/label_options", {
      entity_id: id,
    });
    if (current() !== remote) return;
    const options = labelOptions(value, id);
    if (
      !options ||
      (draft &&
        (draft.key !== options.expected.key ||
          draft.revision !== options.expected.revision)) ||
      (node?.traceKey && node.traceKey !== options.expected.key)
    )
      throw new Error(
        "This document or its labels changed. Refresh the Explorer or reload the document before changing labels.",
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
        `No labels exist on ${host}. Create one in Home Assistant first.`,
      );
      return;
    }

    const before = new Set(expected.current.map((label) => label.id));
    const choices = available
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .map((label) => ({
        label: displayName(label.name, label.id),
        description: label.id,
        picked: before.has(label.id),
        value: label,
      }));
    const picked = await window.showQuickPick(choices, {
      title: `Change labels · ${id} · ${host}`,
      placeHolder:
        "Select the labels to keep or add. Clear all to remove every label.",
      canPickMany: true,
      matchOnDescription: true,
    });
    if (!picked || !here()) return;
    const selected = picked.map((item) => item.value);
    const after = new Set(selected.map((label) => label.id));
    const changes = choices.flatMap(({ value }) => {
      if (before.has(value.id) === after.has(value.id)) return [];
      return [
        `${after.has(value.id) ? "Add" : "Remove"} ${value.name} (${value.id})`,
      ];
    });
    if (!changes.length) return;
    const address = remote.home === studioHome ? host : remote.home;
    const confirm = "Change Labels";
    const answer = await window.showWarningMessage(
      `Change labels for ${id} on ${remote.name}?`,
      { modal: true, detail: [address, ...changes].join("\n") },
      confirm,
    );
    if (answer !== confirm || !here()) return;
    await applyLabels(remote, expected, selected, address);
    if (here())
      window.setStatusBarMessage(
        `$(check) Updated labels for ${id} · ${host}`,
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
              : "Could not change these labels.",
          );
        }
      },
    ),
  );
}
