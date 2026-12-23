import { t } from "../../../i18n.ts";
import { QuickPickItemKind, window, type QuickPickItem } from "vscode";
import { validLinkId } from "../../../connection/entity-link.ts";
import type { Remote } from "../../../connection/session.ts";
import type { HomeData } from "../../home/home-data.ts";
import {
  readXray,
  type Coverage,
  type Focus,
  type Relationship,
} from "./relationships.ts";

type Choice = QuickPickItem & {
  action?: "back" | "inspect" | "explain" | "again";
  link?: Relationship;
};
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
  if (!remote.client.result.capabilities.includes("xray.browse")) {
    void window.showInformationMessage(
      t("Update Spook and reconnect to browse X-ray."),
    );
    return;
  }
  const path: (Focus & { label: string })[] = [
    { kind: "entity", id, label: id },
  ];
  while (current()) {
    const focus = path[path.length - 1];
    const { groups, notes, coverage } = await readXray(remote, focus, data);
    if (!current()) {
      interrupted?.();
      return;
    }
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
    if (coverage !== "read")
      items.push({
        label: "$(refresh) " + t("Try Again"),
        description: notes.map((note) => t(note)).join(" "),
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
        });
      }
    }
    const selected = await window.showQuickPick(items, {
      title: "X-ray · " + focus.label,
      placeHolder: placeholder(coverage, notes, groups.size > 0),
      matchOnDescription: true,
    });
    if (!selected || !current()) return;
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

function placeholder(coverage: Coverage, notes: string[], found: boolean) {
  if (coverage === "failed") return notes.map((note) => t(note)).join(" ");
  if (found) return t("Follow a relationship or search by name, ID or role");
  return coverage === "partial"
    ? t("Nothing found in what Spook could read.")
    : t("No relationships found");
}
