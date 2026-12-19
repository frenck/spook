import { QuickPickItemKind, window, type QuickPickItem } from "vscode";
import { validLinkId } from "../../../connection/entity-link.ts";
import type { Remote } from "../../../connection/session.ts";
import type { HomeData } from "../../home/home-data.ts";
import { readXray, type Focus, type Relationship } from "./relationships.ts";

type Choice = QuickPickItem & {
  action?: "back" | "inspect";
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
): Promise<string | undefined> {
  if (!validLinkId("entity", id) || !current()) return;
  if (!remote.client.result.capabilities.includes("xray.browse")) {
    void window.showInformationMessage(
      "Update Spook and reconnect to browse X-ray.",
    );
    return;
  }
  const path: (Focus & { label: string })[] = [
    { kind: "entity", id, label: id },
  ];
  while (current()) {
    const focus = path[path.length - 1];
    const { groups, notes } = await readXray(remote, focus, data);
    if (!current()) return;
    const items: Choice[] = [];
    const previous = path.at(-2);
    if (previous)
      items.push({
        label: "$(arrow-left) Back",
        description: previous.label,
        action: "back",
      });
    if (focus.kind === "entity")
      items.push({
        label: "$(inspect) Inspect entity",
        description: focus.id,
        action: "inspect",
      });
    for (const [label, links] of groups) {
      items.push({ label, kind: QuickPickItemKind.Separator });
      for (const link of links) {
        const { target, name, evidence, missing } = link;
        items.push({
          label: `$(${missing ? "warning" : icons[target.kind]}) ${name}`,
          description: [
            name !== target.id && target.id,
            missing && "Missing",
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
      placeHolder:
        notes.join(" ") ||
        (groups.size
          ? "Follow a relationship or search by name, ID or role"
          : "No relationships found"),
      matchOnDescription: true,
    });
    if (!selected || !current()) return;
    if (selected.action === "inspect") return focus.id;
    if (selected.action === "back") {
      path.pop();
      continue;
    }
    if (!selected.link) return;
    const { target, missing } = selected.link;
    if (missing) {
      void window.showInformationMessage(
        "Home Assistant no longer knows " + target.id + ".",
      );
      continue;
    }
    if (target.kind === "dashboard") {
      if (openDashboard) await openDashboard(target.id);
      else void window.showInformationMessage("Dashboard · " + target.id);
      return;
    }
    path.push({ ...target, label: selected.link.name });
  }
  return;
}
