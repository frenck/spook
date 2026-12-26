import type { Uri } from "vscode";
import { isMap, isScalar, parseDocument } from "yaml";

import { displayName } from "../../../connection/home.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import {
  overlayFiles,
  savedFiles,
  type SearchFile,
} from "../../search/home-search.ts";
import type { DraftFiles } from "../../workspace/draft-files.ts";
import { documentFilename } from "../../workspace/explorer-model.ts";
import type { TargetReference } from "../target-references.ts";
import { type Change, type Input, planChanges } from "./plan.ts";

export type Candidate = Input & {
  label: string;
  description: string;
  current: () => boolean;
  uri: Uri;
  managed?: SearchFile;
};

export type Proposal = Candidate & { changes: Change[] };

function draftName(file: SearchFile) {
  const { contents } = parseDocument(file.text, {
    prettyErrors: false,
  });
  const name =
    isMap(contents) &&
    contents.get(file.ref.kind === "dashboard" ? "title" : "alias", true);
  return isScalar(name) && !name.tag ? displayName(name.value, "") : "";
}

export async function managedFiles(
  remote: Remote,
  id: string,
  sources: {
    openFiles: (home: string) => SearchFile[];
    files: Pick<DraftFiles, "referenceUri">;
  },
  { current, cancelled }: Record<"current" | "cancelled", () => boolean>,
) {
  const saved = await savedFiles(remote, id);
  const files: Candidate[] = [];
  if (!cancelled()) {
    for (const file of overlayFiles(
      saved.files,
      sources.openFiles(remote.home),
    )) {
      if (cancelled()) break;
      if (!file.text.includes(id)) continue;
      const name = draftName(file);
      files.push({
        uri: await sources.files.referenceUri(remote.home, file.ref, file.key),
        label: name || documentFilename(file.ref),
        description: t(file.ref.kind) + " · " + file.ref.id,
        managed: file,
        kind: file.ref.kind,
        text: file.text,
        current,
      });
    }
  }
  return { files, skipped: 0, truncated: saved.truncated };
}

export async function proposals(
  candidates: Candidate[],
  ref: TargetReference,
  replacement: string,
  cancelled: () => boolean,
) {
  const files: Proposal[] = [];
  let skipped = 0;
  let remaining = 1000;
  for (const [index, file] of candidates.entries()) {
    if (index && index % 10 === 0)
      await new Promise((resolve) => setTimeout(resolve, 0));
    if (cancelled()) return;
    if (!file.text.includes(ref.id)) continue;
    if (!file.current() || !remaining) {
      skipped++;
      continue;
    }
    const changes = planChanges(file, ref, replacement);
    if (!changes || changes.length > remaining) skipped++;
    else if (changes.length) {
      files.push({ ...file, changes });
      remaining -= changes.length;
    }
  }
  return { files, skipped };
}
