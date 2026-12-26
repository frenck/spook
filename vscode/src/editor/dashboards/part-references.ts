import { type TextDocument, window } from "vscode";

import { t } from "../../i18n.ts";
import type { CompletionSource } from "../completion/source.ts";
import { dashboardParts, partAt } from "./dashboard-parts.ts";
import { partEntities } from "./part-entities.ts";
import { partLinks } from "./part-links.ts";
import { referenceSource } from "./reference-source.ts";
import { withoutIcons } from "./without-icons.ts";

const kinds = {
  entity: ["symbol-field", "Entity"],
  area: ["map", "Area"],
  device: ["device-desktop", "Device"],
  floor: ["layers", "Floor"],
  label: ["tag", "Label"],
  action: ["run", "Action"],
  navigation: ["link", "Navigation"],
  theme: ["color-mode", "Theme"],
};

function plain(text: string) {
  return withoutIcons(text.replace(/[\p{Cc}\p{Cf}]/gu, " "));
}

export async function chooseReference(
  doc: TextDocument,
  source: CompletionSource,
  offset: number,
  current: () => boolean,
) {
  const { text, data } = source;
  const parsed = referenceSource(text);
  if (!parsed) {
    void window.showInformationMessage(
      t("Check the dashboard YAML before looking for references."),
    );
    return;
  }
  const part = partAt(dashboardParts(text, parsed.root), text, offset);
  const references = [...partEntities(text, parsed), ...partLinks(text, parsed)]
    .filter(
      ({ start, end }) => !part || (start >= part.start && end <= part.end),
    )
    .sort((a, b) => a.start - b.start);
  const scope = part ? plain(part.name) : t("Entire dashboard");
  if (!references.length) {
    void window.showInformationMessage(
      part
        ? t("No recognized references in this {0}.", t(part.kind))
        : t("No recognized references in this dashboard."),
    );
    return;
  }
  // Names are optional. The YAML is enough to navigate when offline.
  const [registry, catalog] = await Promise.all([
    references.some(
      ({ kind }) => !["action", "navigation", "theme"].includes(kind),
    )
      ? data?.targets().catch(() => undefined)
      : undefined,
    references.some(({ kind }) => kind === "action")
      ? data?.actions().catch(() => undefined)
      : undefined,
  ]);
  if (!current()) return;
  const actions = new Map(
    catalog?.actions.map((action) => [action.id, action.name]),
  );
  const items = references.map((reference) => {
    const { kind, value, start } = reference;
    const [icon, type] = kinds[kind];
    const name =
      kind === "action"
        ? actions.get(value)
        : kind === "navigation" || kind === "theme"
          ? undefined
          : registry?.lookup(kind, value)?.name;
    const line = doc.positionAt(start).line + 1;
    return {
      label: "$(" + icon + ") " + plain(name || value),
      description: [
        name && name !== value && plain(value),
        t(type),
        t("Line {0}", line),
      ]
        .filter(Boolean)
        .join(" · "),
      reference,
    };
  });
  const result = await window.showQuickPick(items, {
    title: t("Dashboard References · {0}", scope),
    placeHolder: t("Search by name, ID, type or path to jump to its YAML"),
    matchOnDescription: true,
  });
  return result?.reference;
}
