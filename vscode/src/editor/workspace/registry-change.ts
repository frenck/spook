import { type Uri, window } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { Capability } from "../../protocol/capabilities.ts";
import { errorCode, mapping } from "../../protocol/values.ts";
import type { Draft } from "../drafts/draft.ts";
import { type Feature, requireSpook } from "../too-old.ts";
import type { ExplorerFile } from "./explorer-model.ts";

// The icon, the labels and the category of an item are in the registry of Home
// Assistant, and not in its YAML. All three change in the same way.

// What the command is about: a row of the sidebar, or the draft in the editor.
// Tells it when that is nothing Home Assistant can change this of.
export function registryTarget(
  source: ExplorerFile | Uri | undefined,
  remote: Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
  capability: Capability,
  feature: Feature,
) {
  if (!remote) {
    void window.showInformationMessage(t("Connect to Home Assistant first."));
    return;
  }
  requireSpook(remote, capability, feature);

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
      t("Select a managed automation or script from the connected home."),
    );
    return;
  }

  // Explorer entries may have a storage key but no draft revision.
  function matches(expected: { key: string; revision: string }) {
    return draft
      ? draft.key === expected.key && draft.revision === expected.revision
      : !node?.traceKey || node.traceKey === expected.key;
  }
  return { remote, id: ref.id, kind: ref.kind, node, uri, draft, matches };
}

const isFilled = (value: unknown): value is string =>
  typeof value === "string" && !!value.trim();

// Which item Home Assistant answered about. It gets the same back with a
// change, and refuses that when the item changed in the meantime.
export function registryEntry(value: unknown, id: string) {
  if (!mapping(value) || value.entity_id !== id) return;
  const { key, registry_id, revision } = value;
  if (!isFilled(key) || !isFilled(registry_id) || !isFilled(revision)) return;
  return { entity_id: id, key, registry_id, revision };
}

type Entry = NonNullable<ReturnType<typeof registryEntry>>;

export async function changeRegistry(
  { client }: Remote,
  command: string,
  fields: Entry & Record<string, unknown>,
  texts: { conflict: string; unconfirmed: string },
  isDone: (answer: Record<string, unknown>) => boolean,
) {
  let answer: unknown;
  try {
    answer = await client.request(command, fields);
  } catch (error) {
    switch (errorCode(error)) {
      case "conflict":
        throw new Error(texts.conflict);
      case "unauthorized":
      case "not_editable":
      case "negotiation_required":
      case "storage_error":
        throw error;
      default:
        throw new Error(texts.unconfirmed);
    }
  }
  if (
    !mapping(answer) ||
    answer.entity_id !== fields.entity_id ||
    !isDone(answer)
  )
    throw new Error(texts.unconfirmed);
}
