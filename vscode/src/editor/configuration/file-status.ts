import type { LanguageStatusItem } from "vscode";

import { homeName, nameForSpook } from "../../connection/home-name.ts";
import { type Unready, unreadyText } from "../../connection/status-bar.ts";
import { listText, t } from "../../i18n.ts";
import { blueprintDomain } from "./paths.ts";
import type { ConfigurationSource } from "./workspace.ts";

// What Spook checks in this file besides its syntax and includes.
function areaCheck({ data, path }: ConfigurationSource) {
  if (blueprintDomain(path)) return t("blueprint inputs");
  const area = data.area(path)?.split(":")[0];
  if (!area || area === "automation" || area === "script") return;
  if (area === "dashboard") {
    const isDashboardFile = data
      .dashboardRoutes()
      .some(
        (route) => route.file === path && route.start === 0 && route.end === 0,
      );
    return isDashboardFile ? t("dashboard navigation and gestures") : undefined;
  }
  if (area.startsWith("customize")) return t("customization");
  switch (area) {
    case "root":
    case "package":
    case "packages":
      return t("supported configuration sections");
    case "homeassistant":
      return t("customization and packages");
    case "frontend":
      return t("themes");
    case "sentences":
      return t("custom sentences");
    case "themes":
      return t("theme structure");
    default:
      return t("{0} structure", area.replaceAll("_", " "));
  }
}

export function localChecks(source: ConfigurationSource, flows: string[]) {
  const own = areaCheck(source);
  return t(
    "Local checks cover {0}.",
    listText([
      t("YAML syntax"),
      t("includes"),
      ...(own ? [own] : []),
      ...[...new Set(flows)].map((kind) => t("{0} steps", t(kind))),
    ]),
  );
}

// What the folder of a file has to do with a home.
type FolderState = {
  // The configuration folder of the home itself, opened through Spook.
  mounted: boolean;
  // The home the folder is linked to.
  home?: string;
  // Whether VS Code is connected to that home now.
  active: boolean;
  // Whether Spook checks the targets in this file with that home.
  targets: boolean;
  // A home that answers, but has no Spook running.
  unready?: Unready;
};

export function folderStatus(folder: FolderState): Pick<
  LanguageStatusItem,
  "text" | "command"
> & {
  connection: string;
} {
  const state = linkStatus(folder);
  if (!folder.mounted) return state;
  return {
    text: "$(remote) Spook · " + t("Remote YAML"),
    connection: folder.home
      ? state.connection
      : t("These files are on the home itself."),
    command: undefined,
  };
}

function linkStatus({ home, active, targets, unready }: FolderState) {
  if (!home)
    return {
      text: "$(file-code) Spook · " + t("Local YAML"),
      connection: t("Link this folder to use suggestions from Home Assistant."),
      command: { command: "spook.linkConfiguration", title: t("Link Folder…") },
    };

  // Nothing is wrong with the link, so this says what the status bar says.
  const reason = unready?.place.home === home && unreadyText(unready);
  if (reason)
    return {
      text: "$(info) Spook · " + reason.state,
      connection: t(
        "{0} needs Spook to give you suggestions.",
        nameForSpook(home),
      ),
      command: { command: "spook.connection", title: reason.step },
    };

  if (!active)
    return {
      text: "$(debug-pause) Spook · " + t("Link paused"),
      connection: t("Connect to {0} to resume suggestions.", homeName(home)),
      command: {
        command: "spook.resumeConfiguration",
        title: t("Connect to Linked Home…"),
      },
    };
  return {
    text: "$(link) Spook · " + t("Linked"),
    connection: t(
      targets
        ? "Suggestions and target checks from {0}"
        : "Suggestions from {0}",
      homeName(home),
    ),
    command: {
      command: "spook.unlinkConfiguration",
      title: t("Unlink Folder…"),
    },
  };
}
