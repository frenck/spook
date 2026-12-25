import { ThemeIcon, TreeItem, TreeItemCollapsibleState } from "vscode";

import { type Away, wasState } from "../../connection/away.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { canCreate } from "../drafts/create.ts";
import type { DocumentKind } from "../drafts/draft.ts";
import { activityText, lastRunText } from "./activity.ts";
import type {
  ExplorerCategory,
  ExplorerFile,
  ExplorerFolder,
} from "./explorer-model.ts";
import type { documentIcons } from "./icons/document-icons.ts";

// Copies of rows that are also somewhere below.
export type Shortcuts = {
  kind: "pinned" | "recent";
  label: string;
  remote: Remote;
  children: ExplorerFile[];
};
// Says what to do about an empty folder.
type Hint = {
  kind: "hint";
  scope: DocumentKind;
  remote: Remote;
  label: string;
  icon: string;
  command: string;
};
export type Root = ExplorerFolder & { hint?: Hint | undefined };
export type Node = Shortcuts | Hint | ExplorerFile | Root | ExplorerCategory;

function areShortcuts(node: Node): node is Shortcuts {
  return "kind" in node && (node.kind === "pinned" || node.kind === "recent");
}

const folderIcons = {
  automation: ["mdi:robot", "zap"],
  script: ["mdi:script-text", "file-code"],
  dashboard: ["mdi:view-dashboard", "dashboard"],
  scene: ["mdi:palette", "symbol-color"],
} as const;

function openInstead(kind: DocumentKind) {
  switch (kind) {
    case "automation":
      return [t("Your automations are in files."), "spook.openAutomation"];
    case "script":
      return [t("Your scripts are in files."), "spook.openScript"];
    case "dashboard":
      return [t("Your dashboards are in files."), "spook.openDashboard"];
    case "scene":
      // Scenes from files are in the folder itself.
      return;
  }
}

function makeFirst(kind: DocumentKind) {
  switch (kind) {
    case "automation":
      return [t("Make your first automation"), "spook.newAutomation"];
    case "script":
      return [t("Make your first script"), "spook.newScript"];
    case "dashboard":
      return [t("Make your first dashboard"), "spook.newDashboard"];
    case "scene":
      return [t("Make your first scene"), "spook.newScene"];
  }
}

// Only for a folder that was read, and that is really empty.
export function emptyHint(folder: ExplorerFolder): Hint | undefined {
  const { kind: scope, remote } = folder;
  if (folder.unavailable || folder.count) return;

  const elsewhere = folder.inFiles ? openInstead(scope) : undefined;
  const suggestion =
    elsewhere ?? (canCreate(remote, scope) ? makeFirst(scope) : undefined);
  if (!suggestion) return;

  const [label, command] = suggestion;
  const icon = elsewhere ? "go-to-file" : "add";
  return { kind: "hint", scope, remote, label, icon, command };
}

// What the whole tree looks like right now.
type Look = {
  generation: number;
  filtered: boolean;
  byLabel: boolean;
  away: Away | undefined;
  resolveIcon: ReturnType<typeof documentIcons>;
};

// Where else a file is: pinned, and whether this row is one of the copies.
type Place = { pinned: boolean; shortcut: Shortcuts["kind"] | undefined };

export async function explorerRow(node: Node, look: Look, place: Place) {
  if ("command" in node) return hintRow(node);
  if ("ref" in node)
    return node.ref.kind === "scene"
      ? sceneRow(node, look, place)
      : documentRow(node, look, place);
  if (areShortcuts(node)) return shortcutsRow(node);
  return node.kind === "category"
    ? categoryRow(node, look)
    : rootRow(node, look);
}

function hintRow(node: Hint) {
  const item = new TreeItem(node.label);
  item.id = node.scope + "/hint";
  item.iconPath = new ThemeIcon(node.icon);
  item.command = { command: node.command, title: node.label };
  return item;
}

function folderItem(label: string, open: boolean) {
  return new TreeItem(
    label,
    open
      ? TreeItemCollapsibleState.Expanded
      : TreeItemCollapsibleState.Collapsed,
  );
}

function shortcutsRow(node: Shortcuts) {
  const item = folderItem(node.label, true);
  item.id = node.kind;
  item.iconPath = new ThemeIcon(node.kind === "pinned" ? "pinned" : "history");
  item.description = String(node.children.length);
  return item;
}

async function categoryRow(
  node: ExplorerCategory,
  { filtered, byLabel, resolveIcon }: Look,
) {
  const item = folderItem(node.label, filtered);
  item.id =
    (filtered ? "filtered/" : "") +
    node.scope +
    (byLabel ? "-label/" + JSON.stringify(node.id) : "-category/" + node.id);
  item.contextValue = byLabel
    ? "spook.labelFolder"
    : `spook.${node.scope}CategoryFolder`;
  item.description = String(node.children.length);
  item.iconPath = node.icon
    ? await resolveIcon(node.icon, "folder")
    : byLabel
      ? new ThemeIcon("tag")
      : ThemeIcon.Folder;
  return item;
}

async function rootRow(node: Root, { filtered, resolveIcon }: Look) {
  const item = folderItem(node.label, filtered || !!node.hint);
  item.id = (filtered ? "filtered/" : "") + node.kind;
  if (node.kind !== "scene" || can(node.remote, "scene.create"))
    item.contextValue = `spook.${node.kind}Folder`;
  item.description = node.unavailable
    ? t("Unavailable · Refresh to retry")
    : node.hint
      ? undefined
      : String(node.count);

  const [icon, fallback] = folderIcons[node.kind];
  item.iconPath = await resolveIcon(icon, fallback);
  return item;
}

async function sceneRow(
  node: ExplorerFile,
  { generation, resolveIcon }: Look,
  { pinned, shortcut }: Place,
) {
  const item = new TreeItem(node.label);
  item.id = (shortcut ? shortcut + "/" : "") + "scene/" + node.ref.id;
  item.description = node.inspect
    ? t("Inspect only")
    : node.sceneFile
      ? t("YAML file")
      : t("Managed");
  if (!node.inspect && !node.sceneFile)
    item.contextValue = pinned
      ? "spook.sceneDocument.pinned"
      : "spook.sceneDocument";
  item.tooltip = node.label + "\n" + node.ref.id;
  item.accessibilityInformation = {
    label: t("{0}, scene, {1}", node.label, node.ref.id),
  };
  item.command = {
    command: "spook.openExplorerFile",
    title: node.inspect ? t("Inspect Scene") : t("Open Scene"),
    arguments: [generation, node.ref],
  };
  item.iconPath = await resolveIcon(node.icon, node.fallback);
  return item;
}

async function documentRow(
  node: ExplorerFile,
  { generation, away, resolveIcon }: Look,
  { pinned, shortcut }: Place,
) {
  const { activity } = node;
  const status = activity
    ? activityText(node.remote, node.ref.kind, activity, !!away)
    : node.status && wasState(node.status, !!away);

  const item = new TreeItem(node.label);
  item.id =
    (shortcut
      ? shortcut + "/"
      : node.labelGroup
        ? "label/" + JSON.stringify(node.labelGroup) + "/"
        : "") +
    node.ref.kind +
    "/" +
    node.ref.id;
  item.contextValue = documentContext(node, pinned, away);
  item.description = node.generated ? t("Generated ↗") : status;
  item.accessibilityInformation = {
    label: [
      node.label,
      t(node.ref.kind),
      status,
      shortcut === "pinned"
        ? t("Pinned shortcut")
        : shortcut === "recent"
          ? t("Recently opened")
          : pinned && t("Pinned"),
      !node.generated && node.filename,
      node.labels?.length && t("Labels") + " · " + node.labels.join(", "),
    ]
      .filter(Boolean)
      .join(", "),
  };
  item.tooltip = [
    node.label,
    node.ref.id,
    !node.generated && node.filename,
    node.status && wasState(node.status, !!away),
    activity && lastRunText(node.remote, activity, !!away),
    node.labels?.join(", "),
  ]
    .filter(Boolean)
    .join(" · ");
  item.command = {
    command: "spook.openExplorerFile",
    title: t("Open {0}", node.label),
    arguments: [generation, node.ref],
  };
  item.iconPath = await resolveIcon(node.icon, node.fallback);
  return item;
}

// The menus in package.json look at this.
function documentContext(
  { ref, activity, generated }: ExplorerFile,
  pinned: boolean,
  away: Away | undefined,
) {
  if (generated) return "spook.generatedDashboard";

  const kind =
    ref.kind === "dashboard" ? "spook.dashboardDocument" : "spook.document";
  // Nobody can turn an automation on or off in a home that is away.
  const canSwitch =
    ref.kind === "automation" &&
    !away &&
    (activity?.state === "on" || activity?.state === "off");
  return (
    kind + (pinned ? ".pinned" : "") + (canSwitch ? "." + activity.state : "")
  );
}
