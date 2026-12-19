import type { Remote } from "../../connection/session.ts";
import type { DocumentRef } from "../drafts/draft.ts";
import { documentCatalog, type CatalogDocument } from "./document-picker.ts";

const folders = {
  automation: "Automations",
  script: "Scripts",
  dashboard: "Dashboards",
};

export type ExplorerFile = {
  remote: Remote;
  ref: DocumentRef;
  label: string;
  filename: string;
  icon: string;
  status?: string;
};

export function documentFilename({ kind, id }: DocumentRef) {
  const name =
    kind === "dashboard" ? "dashboard." + id : id.replace(/^automation\./, "");
  return name + ".yaml";
}

function file(
  remote: Remote,
  { kind, id, label, state }: CatalogDocument,
): ExplorerFile {
  const icon =
    state === "Unavailable"
      ? "warning"
      : kind === "dashboard"
        ? "dashboard"
        : kind === "automation"
          ? state === "Disabled"
            ? "circle-slash"
            : "zap"
          : state === "Running"
            ? "play-circle"
            : "file-code";
  return {
    remote,
    ref: { kind, id },
    label,
    filename: documentFilename({ kind, id }),
    icon,
    status: state,
  };
}

export async function explorerFolders(remote: Remote) {
  const { kinds, documents, missing } = await documentCatalog(remote);
  return kinds.map((kind) => ({
    remote,
    kind,
    label: folders[kind],
    unavailable: missing.includes(kind + "s"),
    children: documents
      .filter((doc) => doc.kind === kind)
      .map((doc) => file(remote, doc)),
  }));
}

export type ExplorerFolder = Awaited<
  ReturnType<typeof explorerFolders>
>[number];

type State = { state?: unknown; attributes?: { friendly_name?: unknown } };
export function affectsExplorer(event: unknown) {
  const data = (
    event as {
      data?: { entity_id?: unknown; old_state?: State; new_state?: State };
    }
  )?.data;
  if (
    typeof data?.entity_id !== "string" ||
    !/^(automation|script)\./.test(data.entity_id)
  )
    return false;
  const { old_state: before, new_state: after } = data;
  return (
    !before ||
    !after ||
    before.state !== after.state ||
    before.attributes?.friendly_name !== after.attributes?.friendly_name
  );
}
