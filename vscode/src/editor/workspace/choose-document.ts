import { commands, window } from "vscode";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { newCommand } from "../drafts/create-editor.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import { kindNames } from "../drafts/kinds.ts";
import { takingItsTime } from "../taking-its-time.ts";
import { documentChoices, noneFound } from "./document-picker.ts";
import type { recentDocuments } from "./recent.ts";

// Newer hosts keep the prompt visible while filtering. Older hosts ignore it,
// so keep the title and search placeholder self-contained.
function pickerTexts(kind: DocumentKind | undefined, remote: Remote) {
  const name = kind ? kindNames[kind] : "Item";
  return {
    title: `${t("Open {0}", t(name))} · ${homeName(remote)}`,
    prompt: t(
      "Managed drafts stay local until you choose Save to Home Assistant (Ctrl+S or ⌘S). Linked YAML saves to the workspace.",
    ),
    placeHolder: !kind
      ? t("Search by name, label, category, type, entity ID or dashboard path")
      : kind === "dashboard"
        ? t("Search by title or URL path")
        : t("Search by name, label, category or entity ID"),
  };
}

// Asks which document to open. Choosing a new one starts that instead.
export async function chooseDocument(
  remote: Remote,
  kind: DocumentKind | undefined,
  recent: ReturnType<typeof recentDocuments>,
  current: () => Remote | undefined,
) {
  const { items, missing } = await takingItsTime(
    documentChoices(
      remote,
      kind,
      recent.list(remote.home),
      recent.pins(remote.home),
    ),
  );
  if (current() !== remote) return;
  if (missing.length) {
    void window.showWarningMessage(
      t("Could not list {0} on {1}.", missing.join(", "), homeName(remote)),
    );
    if (!items.length) return;
  }
  if (!items.length) {
    void window.showInformationMessage(noneFound(kind, homeName(remote)));
    return;
  }

  const selected = await window.showQuickPick(items, {
    ...pickerTexts(kind, remote),
    matchOnDescription: true,
    matchOnDetail: true,
  });
  if (!selected || current() !== remote) return;
  const { documentKind, id } = selected;
  if (!id) {
    await commands.executeCommand(newCommand(documentKind));
    return;
  }
  return {
    home: remote.home,
    ref: { kind: documentKind, id },
    file: selected.file,
    generated: selected.generated,
  };
}
