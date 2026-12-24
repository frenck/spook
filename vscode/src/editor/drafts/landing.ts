import { t } from "../../i18n.ts";
import {
  StatusBarAlignment,
  window,
  type ExtensionContext,
  type TextDocument,
  type Uri,
} from "vscode";
import { validLinkId } from "../../connection/entity-link.ts";
import { displayName, homeHost } from "../../connection/home.ts";
import type { Remote } from "../../connection/session.ts";
import { accessible } from "../accessibility.ts";
import type { Entity } from "../home/entities.ts";
import { entityFeed } from "../home/entity-feed.ts";
import { parseDraft, type DocumentRef, type Draft } from "./draft.ts";
import { shorten } from "./shorten.ts";

export type Landed = {
  doc: TextDocument;
  remote: Remote;
  ref: DocumentRef;
  submitted: string;
  loaded: boolean;
  // Typing can go on while Home Assistant saves.
  newer: boolean;
  // It was not in the home before.
  first?: boolean;
  // The answer got lost, so Spook looked in the home instead.
  checked?: "connected" | "reconnected";
};

// Long enough to read twice, short enough not to be in the way.
const shown = 10_000;

export function savedName(ref: DocumentRef, submitted: string) {
  const config = parseDraft(submitted, ref.kind);
  const name =
    ref.kind === "dashboard"
      ? config.title
      : ref.kind === "scene"
        ? config.name
        : config.alias;
  return displayName(name, ref.id);
}

// Says that a save is in the home, always in the same place: next to where
// the status bar said that it was not there yet.
export function saveLanding(
  context: ExtensionContext,
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
  changed: () => void = () => {},
) {
  const status = window.createStatusBarItem(
    "spook.saved",
    StatusBarAlignment.Left,
    88,
  );
  status.name = t("Spook last save");
  let landed: (Landed & { name: string; home: string }) | undefined;
  let state: string | undefined;
  let stop: (() => void) | undefined;
  let hide: ReturnType<typeof setTimeout> | undefined;

  function clear() {
    clearTimeout(hide);
    landed = state = undefined;
    unfollow();
    status.hide();
    changed();
  }

  function unfollow() {
    stop?.();
    stop = undefined;
  }

  function proof({ checked }: Landed) {
    if (checked === "reconnected")
      return t("Spook checked it after the connection came back.");
    if (checked) return t("Spook checked it in Home Assistant.");
  }

  function outcome({ remote, ref, loaded, newer }: Landed) {
    if (!loaded) return t("Home Assistant did not confirm that it loaded.");
    if (newer) return t("Newer edits are not saved yet.");

    switch (ref.kind) {
      case "automation":
        // Only the connection that saved it can say what it is doing now.
        if (current() !== remote) return;
        if (state === "on") return t("It is on.");
        if (state === "off") return t("It is off.");
        return;
      case "script":
        return t("It is ready to run.");
      case "scene":
        return t("It was not activated.");
      case "dashboard":
        return t("It is ready to view.");
    }
  }

  function display() {
    if (!landed) return;
    const { doc, remote, ref, name, home, loaded, newer, first } = landed;
    const extra = [proof(landed), outcome(landed)];
    const sentence = (name: string, home: string) =>
      [t("Saved {0} to {1}.", name, home), ...extra].filter(Boolean).join(" ");

    status.text =
      (loaded ? "$(check) " : "$(warning) ") +
      sentence(shorten(name, 40), shorten(home, 24));
    // Both work on the editor in front, so only offer them there.
    const inFront =
      !doc.isClosed &&
      window.activeTextEditor?.document === doc &&
      current() === remote;
    const undo = inFront && !newer && lookup(doc.uri)?.hasPrevious;
    // A new dashboard is not in the sidebar. This is the way to it.
    const view = inFront && first && ref.kind === "dashboard";
    const open = t("Open in Home Assistant");
    if (view) status.text += " $(link-external) " + open;
    status.tooltip = [
      sentence(name, `${home} (${homeHost(remote.home)})`),
      undo &&
        t("Select to see the version before this save, and go back to it."),
      view && t("Select to open it in Home Assistant."),
    ]
      .filter(Boolean)
      .join(" ");
    status.command = undo
      ? {
          title: t("Undo Last Save…"),
          command: "spook.restorePrevious",
          arguments: [doc.uri],
        }
      : view
        ? {
            title: open,
            command: "spook.openDashboardExternal",
            arguments: [doc.uri],
          }
        : undefined;
    status.accessibilityInformation = accessible(status.tooltip);
    status.show();
    changed();
  }

  function saysOff(doc: TextDocument) {
    return (
      landed?.doc === doc &&
      landed.loaded &&
      !landed.newer &&
      landed.ref.kind === "automation" &&
      landed.remote === current() &&
      state === "off"
    );
  }

  // Following starts after the save, so an earlier state never counts.
  function follow(save: Landed) {
    const { remote, ref } = save;
    if (
      ref.kind !== "automation" ||
      !save.loaded ||
      save.newer ||
      !validLinkId("entity", ref.id)
    )
      return;
    const states = new Map<string, Entity | undefined>();
    const update = entityFeed([ref.id], states);
    const message = landed;
    void remote.client
      .subscribe("subscribe_entities", { entity_ids: [ref.id] }, (event) => {
        if (landed !== message || !update(event)) return;
        state = states.get(ref.id)?.state;
        display();
      })
      .then(
        (unsubscribe) => {
          if (landed === message) stop = unsubscribe;
          else unsubscribe();
        },
        () => undefined, // The save is still true without a state.
      );
  }

  function show(save: Landed) {
    clear();
    landed = {
      ...save,
      name: savedName(save.ref, save.submitted),
      home: displayName(save.remote.name, homeHost(save.remote.home)),
    };
    display();
    follow(save);
    hide = setTimeout(clear, shown);
  }

  context.subscriptions.push(
    status,
    window.onDidChangeActiveTextEditor(display),
    { dispose: clear },
  );
  return { show, clear, refresh: display, saysOff };
}
