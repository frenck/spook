import { type QuickPickItem, QuickPickItemKind, window } from "vscode";

import { validLinkId } from "../../../connection/entity-link.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { can } from "../../../protocol/capabilities.ts";
import type { HomeData } from "../../home/home-data.ts";
import { tellTooOld } from "../../open-update.ts";
import { pickFrom, type Spot } from "../spot-picker.ts";
import {
  type Focus,
  readXray,
  type Relationship,
  type Side,
} from "./relationships.ts";

type Choice = QuickPickItem & {
  action?: "back" | "inspect" | "explain" | "again";
  link?: Relationship;
  group?: string;
};

// A name can be there twice: something can use what it is used by.
function rowOf({ action, link, group }: Choice) {
  return link ? [group, link.target.kind, link.target.id].join("/") : action!;
}

const icons = {
  entity: "symbol-field",
  device: "circuit-board",
  dashboard: "dashboard",
};

export async function browseXray(
  remote: Remote,
  id: string,
  current: () => boolean,
  data?: HomeData,
  openDashboard?: (id: string) => Promise<unknown>,
  explain?: (summary: string[]) => Promise<void>,
  interrupted?: () => void,
): Promise<string | undefined> {
  if (!validLinkId("entity", id) || !current()) return;
  if (!can(remote, "xray.browse")) {
    void tellTooOld(remote, "xray");
    return;
  }
  const path: (Focus & { label: string; spot?: Spot })[] = [
    { kind: "entity", id, label: id },
  ];
  while (current()) {
    const focus = path[path.length - 1];
    const { uses, usedBy } = await readXray(remote, focus, data);
    if (!current()) {
      interrupted?.();
      return;
    }
    // The same order as the columns of the graph, from left to right.
    const groups = new Map([...uses.groups, ...usedBy.groups]);
    const notes = [...new Set([...uses.notes, ...usedBy.notes])].join(" ");
    const items: Choice[] = [];
    const previous = path.at(-2);
    if (previous)
      items.push({
        label: "$(arrow-left) " + t("Back"),
        description: previous.label,
        action: "back",
      });
    if (focus.kind === "entity")
      items.push({
        label: "$(inspect) " + t("Inspect entity"),
        description: focus.id,
        action: "inspect",
      });
    if (explain && groups.size)
      items.push({
        label: "$(sparkle) " + t("Explain with Copilot…"),
        action: "explain",
      });
    if (notes)
      items.push({
        label: "$(refresh) " + t("Try Again"),
        description: notes,
        action: "again",
      });
    for (const [label, links] of groups) {
      items.push({ label: t(label), kind: QuickPickItemKind.Separator });
      for (const link of links) {
        const { target, name, evidence, missing } = link;
        items.push({
          label: `$(${missing ? "warning" : icons[target.kind]}) ${name}`,
          description: [
            name !== target.id && target.id,
            missing && t("Missing"),
            evidence,
          ]
            .filter(Boolean)
            .join(" · "),
          link,
          group: label,
        });
      }
    }
    const picked = await pickFrom(
      items,
      {
        title: "X-ray · " + focus.label,
        placeholder: placeholder([uses, usedBy], notes),
        matchOnDescription: true,
      },
      rowOf,
      focus.spot,
    );
    if (!picked || !current()) return;
    const { item: selected } = picked;
    focus.spot = picked.spot;
    if (selected.action === "explain" && explain) {
      // These group labels come from the local relationship classifier.
      const counts = Array.from(
        groups,
        ([label, links]) => t(label) + " ×" + links.length,
      );
      const missing = Array.from(groups.values()).reduce(
        (count, rows) => count + rows.filter((row) => row.missing).length,
        0,
      );
      if (missing) counts.push(t("Missing") + " ×" + missing);
      await explain([
        focus.kind === "entity" ? t("Entity") : t("Device"),
        ...counts,
      ]);
      return;
    }
    if (selected.action === "inspect") return focus.id;
    if (selected.action === "again") continue;
    if (selected.action === "back") {
      path.pop();
      continue;
    }
    if (!selected.link) return;
    const { target, missing } = selected.link;
    if (missing) {
      void window.showInformationMessage(
        t("Home Assistant no longer knows {0}.", target.id),
      );
      continue;
    }
    if (target.kind === "dashboard") {
      if (openDashboard) await openDashboard(target.id);
      else
        void window.showInformationMessage(t("Dashboard") + " · " + target.id);
      return;
    }
    path.push({ ...target, label: selected.link.name });
  }
  return;
}

function placeholder(sides: Side[], notes: string) {
  if (sides.some(({ coverage }) => coverage === "failed")) return notes;
  if (sides.some(({ groups }) => groups.size))
    return t("Follow a relationship or search by name, ID or role");
  return sides.every(({ coverage }) => coverage === "read")
    ? t("No relationships found")
    : t("Nothing found in what Spook could read.");
}
