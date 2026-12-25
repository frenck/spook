import { type Uri, window } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { errorCode } from "../../protocol/values.ts";
import type { Draft } from "../drafts/draft.ts";
import type { ExplorerFile } from "./explorer-model.ts";

export function registryTarget(
  source: ExplorerFile | Uri | undefined,
  remote: Remote,
  lookup: (uri: Uri) => Draft | undefined,
) {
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
  return { node, uri, draft, ref, matches };
}

export function registryChangeError(
  error: unknown,
  conflict: string,
  unconfirmed: Error,
) {
  switch (errorCode(error)) {
    case "conflict":
      return new Error(conflict);
    case "unauthorized":
    case "not_editable":
    case "negotiation_required":
    case "storage_error":
      return error;
    default:
      return unconfirmed;
  }
}
