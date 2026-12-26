import { StatusBarAlignment, window } from "vscode";

import {
  type HomeWorkspace,
  sameLabel,
} from "../editor/workspace/home-workspace.ts";
import { t } from "../i18n.ts";
import { type Away, awayNotice, awayState } from "./away.ts";
import { studioHome } from "./home.ts";
import { homeName } from "./home-name.ts";
import type { Remote } from "./session.ts";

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

  function show(remote?: Remote, away?: Away) {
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
