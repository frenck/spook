import { Selection, type TextDocument, window } from "vscode";

import { t } from "../../i18n.ts";
import type { HomeData } from "../home/home-data.ts";
import { fieldProblems, schemasFor } from "../validation/input-problems.ts";
import type { Draft } from "./draft.ts";

type Submission = {
  doc: TextDocument;
  draft: Draft;
  text: string;
  data: HomeData | undefined;
  valid: () => boolean;
  check: () => void;
};

// Says whether to go on. The person can also choose to look at the first field.
export async function confirmFields({
  doc,
  draft,
  text,
  data,
  valid,
  check,
}: Submission) {
  if (
    draft.kind === "scene" ||
    !(data?.supportsSchemas || data?.supportsPlatforms)
  )
    return true;

  const fields = await fieldProblems(text, schemasFor(data), () => !valid());
  check();
  if (!fields.length) return true;

  const lines = fields
    .slice(0, 5)
    .map(({ start, message }) =>
      t("Line {0} · {1}", doc.positionAt(start).line + 1, message),
    );
  if (fields.length > lines.length)
    lines.push(t("And {0} more.", fields.length - lines.length));
  const choice = await window.showWarningMessage(
    t("This draft contains fields the connected home rejects."),
    { modal: true, detail: lines.join("\n") },
    { title: t("Review"), id: "review" },
    { title: t("Save Anyway"), id: "save" },
  );
  if (!choice) return false;
  check();
  if (choice.id !== "review") return choice.id === "save";

  const editor = await window.showTextDocument(doc, { preview: false });
  check();
  const { start, end } = fields[0];
  editor.selection = new Selection(doc.positionAt(start), doc.positionAt(end));
  editor.revealRange(editor.selection);
  return false;
}
