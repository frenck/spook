import { StatusBarAlignment, window } from "vscode";

import {
  type HomeWorkspace,
  sameLabel,
} from "../editor/workspace/home-workspace.ts";
import { t } from "../i18n.ts";
import type { SetupIssue } from "../protocol/setup.ts";
import { type Away, awayNotice, awayState } from "./away.ts";
import { type Home, studioHome } from "./home.ts";
import { homeName, nameForSpook } from "./home-name.ts";
import type { Remote } from "./session.ts";

// A home that answers, and what keeps its Spook from running.
// It is kept the way it was chosen, as one address of it can be all there is.
export type Unready = { place: Home; issue: SetupIssue };

// Selecting the status bar starts the way out of each of these.
export function unreadyText({ place, issue }: Unready) {
  const name = nameForSpook(place.home);
  switch (issue) {
    case "missing":
      return {
        state: t("Not Installed"),
        tooltip: t("{0} does not have Spook yet. Select to install it.", name),
        step: t("Install Spook…"),
      };
    case "unconfigured":
      return {
        state: t("Not Set Up"),
        tooltip: t("Spook is installed on {0}. Select to set it up.", name),
        step: t("Set Up Spook…"),
      };
    case "disabled":
      return {
        state: t("Disabled"),
        tooltip: t("Spook is disabled on {0}. Select to enable it.", name),
        step: t("Enable Spook…"),
      };
    case "outdated":
      return {
        state: t("Update Needed"),
        tooltip: t(
          "Spook on {0} is too old for this extension. Select to update it.",
          name,
        ),
        step: t("Update Spook…"),
      };
    // Something to look into in Home Assistant, and not a step on the way.
    case "inactive":
    case "unavailable":
      return;
  }
}

// The status bar is the one place that is always there, so it always says how
// the connection is. Only a person who asked sees something turn.
export function connectionStatus(
  folder: HomeWorkspace | undefined,
  version: string,
) {
  const item = window.createStatusBarItem(
    "spook.connection",
    StatusBarAlignment.Left,
    90,
  );
  item.name = t("Spook connection");
  item.command = "spook.connection";

  function details({ client, home, address }: Remote) {
    return [
      home === studioHome ? "Studio Code Server" : address,
      `Home Assistant ${client.homeassistant} · Spook ${client.result.version} · Extension ${version} · Protocol ${client.result.protocol}`,
    ].join("\n");
  }

  function show(remote?: Remote, away?: Away, unready?: Unready) {
    const reason = unready && unreadyText(unready);
    if (remote) {
      // The icon of VS Code for a remote is right next to this one.
      item.text = remote.starting
        ? `$(home) ${t("{0} is starting", homeName(remote))}`
        : `$(home) ${homeName(remote)}`;
      item.tooltip = details(remote);
    } else if (away) {
      const state = awayState(away);
      const asks = away.state === "unanswered" || away.state === "stopped";
      item.text = away.trying
        ? "$(loading~spin) " + t("Reconnecting to {0}", homeName(away))
        : "$(debug-disconnect) " + (asks ? t("{0}. Try Again", state) : state);
      item.tooltip = [
        away.since === undefined ? state : awayNotice(away),
        t("Select to try again now."),
      ].join("\n");
    } else if (reason) {
      item.text = "$(info) Spook: " + reason.state;
      item.tooltip = reason.tooltip;
    } else {
      item.text = "$(debug-disconnect) Spook: " + t("Disconnected");
      item.tooltip = t("Connect to Home Assistant");
    }

    // VS Code says the name of the home itself in a window of its folder.
    // Keep our own item for local projects and connection failures, and for a
    // home that goes by another name since then: VS Code keeps the first one.
    if (
      folder &&
      remote?.home === folder.home &&
      !remote.starting &&
      sameLabel(folder.root, homeName(remote))
    )
      item.hide();
    else item.show();
  }

  return { item, show };
}
