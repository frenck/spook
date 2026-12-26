import { commands, env, Uri, window, workspace } from "vscode";

import { browserHome } from "../../connection/browser.ts";
import {
  type Destination,
  entityLink,
  validLinkId,
} from "../../connection/entity-link.ts";
import { homeName } from "../../connection/home-name.ts";
import { openTab } from "../../connection/integrated-browser.ts";
import { xrayLink } from "../../connection/panel-link.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import { chatEnabled, prepareQuestion } from "../copilot/chat.ts";
import { type DocumentRef, entityReference } from "../drafts/draft.ts";
import { devices } from "../esphome/devices.ts";
import type { HomeData } from "../home/home-data.ts";
import { registeredScripts } from "../scripts/identities.ts";
import { documentOwnership } from "../workspace/ownership.ts";
import { inspectEntity } from "./inspection/inspector.ts";
import type { ShownHome } from "./shown-home.ts";
import type { EntityTree } from "./tree/entity-tree.ts";
import type { Leaf } from "./tree/inventory.ts";
import { browseXray } from "./xray/browser.ts";
import { connectionLost } from "./xray/connection-lost.ts";
import type { registerGraph } from "./xray/graph/panel.ts";
import type { Focus } from "./xray/relationships.ts";

// What the rest of the editor does for an entity.
export type EditorActions = {
  evidence: (
    remote: Remote,
    owner: DocumentRef,
    target: Focus,
    direct?: boolean,
  ) => Promise<void>;
  data: () => HomeData | undefined;
  hasFolders: () => boolean;
  openDefinition: (
    remote: Remote,
    id: string,
    action?: string,
  ) => Promise<void>;
  localReferences: (remote: Remote, id: string) => Promise<void>;
  runs: (remote: Remote, id: string) => Promise<void>;
  references: (remote: Remote, id: string) => Promise<void>;
  open: (remote: Remote, ref: DocumentRef) => Promise<unknown>;
};

export async function copyId(id: string) {
  await env.clipboard.writeText(id);
  window.setStatusBarMessage("$(check) " + t("Copied {0}", id), 2500);
}

// Everything a row, a page, a picker or a command can do with an entity or
// device. Nothing happens anymore once another home is connected.
export function entityActions(
  home: Pick<ShownHome, "current" | "known">,
  tree: EntityTree,
  graph: Pick<ReturnType<typeof registerGraph>, "open">,
  actions: EditorActions,
) {
  const { current } = home;
  const { watched } = tree;

  async function toggleWatch(remote: Remote, id: string) {
    await watched.toggle(id);
    if (remote === home.known() && watched.ids().includes(id))
      await commands.executeCommand("spook.watch.focus");
  }

  async function openInHome(remote: Remote, kind: Destination, id?: string) {
    const allowed = () =>
      remote === current() && (kind !== "device" || workspace.isTrusted);
    if (!allowed() || !validLinkId(kind, id)) return;
    const base = await browserHome(remote.home);
    if (!base || !allowed()) return;
    if ((await openTab(remote, allowed, { kind, id }, base)) || !allowed())
      return;
    if (!(await env.openExternal(Uri.parse(entityLink(base, kind, id)))))
      throw new Error(t("Could not open Home Assistant in your browser."));
  }

  // The app of an ESPHome device, where Home Assistant runs one.
  async function openBuilder(remote: Remote, device: string) {
    if (!workspace.isTrusted || !can(remote, "editor.esphome")) return;
    const slug = (await devices(remote))?.builders.get(device);
    if (remote !== current()) return;
    if (!slug) {
      void window.showInformationMessage(
        t(
          "Home Assistant has no verified Device Builder app for this ESPHome device.",
        ),
      );
      return;
    }

    const base = await browserHome(remote.home);
    if (!base || current() !== remote || !workspace.isTrusted) return;
    const link = new URL("app/" + slug, base).href;
    if (!(await env.openExternal(Uri.parse(link))))
      throw new Error(t("Could not open Device Builder in your browser."));
  }

  function openDashboard(remote: Remote, id: string) {
    return actions.open(remote, { kind: "dashboard", id });
  }

  async function diagram(
    remote: Remote,
    id: string,
    deviceName?: string,
  ): Promise<void> {
    await graph.open({
      remote,
      id,
      kind: deviceName === undefined ? "entity" : "device",
      name: deviceName ?? tree.leaf(id)?.name,
      data: actions.data,
      current: (home) => current() === home,
      inspect,
      dashboard: openDashboard,
      panel: openInPanel,
      source: actions.evidence,
    });
  }

  async function openInPanel(remote: Remote, focus: Focus) {
    try {
      const base = await browserHome(remote.home);
      if (!base || current() !== remote) return;
      if (!(await env.openExternal(Uri.parse(xrayLink(base, focus)))))
        throw new Error(t("Could not open Home Assistant in your browser."));
    } catch (error) {
      if (current() === remote && error instanceof Error)
        void window.showErrorMessage(error.message);
    }
  }

  async function xray(remote: Remote, id: string): Promise<void> {
    if (current() !== remote) return;
    const entity = await browseXray(remote, id, () => current() === remote, {
      data: actions.data(),
      openDashboard: (dashboard) => openDashboard(remote, dashboard),
      explain: chatEnabled()
        ? (counts) =>
            prepareQuestion(
              t(
                "Explain these Home Assistant dependencies and the risks of a change",
              ),
              ...counts,
            )
        : undefined,
      interrupted() {
        if (!current()) connectionLost(remote);
      },
    });
    if (entity && current() === remote) await inspect(remote, entity);
  }

  async function openDefinition(remote: Remote, id: string) {
    const source = tree.leaf(id)?.source;
    if (!source || current() !== remote) return;
    if (source !== "managed") return actions.openDefinition(remote, id);

    if (actions.hasFolders() && workspace.isTrusted) {
      const owners = await documentOwnership(remote);
      if (current() !== remote || !workspace.isTrusted || !actions.hasFolders())
        return;
      if (owners.get(id)?.source === "file") {
        if (id.startsWith("automation."))
          return actions.openDefinition(remote, id);
        const action = registeredScripts(owners).action(id);
        if (!action)
          throw new Error(
            t("Could not identify a unique script key for {0}.", id),
          );
        return actions.openDefinition(remote, id, action);
      }
    }
    return actions.open(remote, entityReference(id));
  }

  // Only facts that say nothing about the home itself go to the chat.
  function explain(id: string, leaf: Leaf) {
    const domain = id.split(".")[0];
    return prepareQuestion(
      t(
        "Explain how to use this type of Home Assistant entity in an automation",
      ),
      /^[a-z][a-z0-9_]{0,48}$/.test(domain) ? t("Domain") + " · " + domain : "",
      leaf.disabled ? t("Disabled") : "",
      leaf.hidden ? t("Hidden") : "",
      leaf.entity?.state === "unavailable" ? t("Unavailable") : "",
    );
  }

  async function inspect(remote: Remote, id?: string, picked?: Leaf) {
    if (!id || current() !== remote) return;
    const leaf = picked ?? tree.leaf(id);
    if (!leaf) {
      void window.showInformationMessage(
        t("{0} is not available on {1}.", id, homeName(remote)),
      );
      return;
    }

    const local = actions.hasFolders();
    const action = await inspectEntity(remote, leaf, {
      current: () => current() === remote,
      pinned: watched.ids().includes(id),
      local,
      canOpen:
        !!leaf.source &&
        local &&
        (leaf.source !== "helper" || leaf.entity?.editable === false),
      copilot: chatEnabled(),
    });
    if (current() !== remote) return;
    switch (action) {
      case "explain":
        return explain(id, leaf);
      case "graph":
        return diagram(remote, id);
      case "xray":
        return xray(remote, id);
      case "openEntity":
        return openInHome(remote, "entity", id);
      case "openDevice":
        return openInHome(remote, "device", leaf.device);
      case "localReferences":
        return actions.localReferences(remote, id);
      case "reveal":
        return tree.reveal(id);
      case "watch":
        return toggleWatch(remote, id);
      case "copy":
        return copyId(id);
      case "references":
        return actions.references(remote, id);
      case "runs":
        return actions.runs(remote, id);
      case "definition":
        return openDefinition(remote, id);
      default:
        return;
    }
  }

  return {
    diagram,
    inspect,
    openBuilder,
    openDefinition,
    openInHome,
    toggleWatch,
    xray,
  };
}
