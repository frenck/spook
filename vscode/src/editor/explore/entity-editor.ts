import { registeredScripts } from "../scripts/identities.ts";
import { documentOwnership } from "../workspace/ownership.ts";
import { firmwareNavigation } from "../esphome/navigation.ts";
import { devices } from "../esphome/devices.ts";
import { registerWatch } from "../watch/watch.ts";
import { registerGraph } from "./xray/graph/panel.ts";
import type { Focus } from "./xray/relationships.ts";
import { browseXray } from "./xray/browser.ts";
import type { HomeData } from "../home/home-data.ts";
import {
  commands,
  Selection,
  env,
  Uri,
  window,
  type ExtensionContext,
  type WorkspaceFolder,
  workspace,
} from "vscode";
import { browserHome } from "../../connection/browser.ts";
import { entityLink, validLinkId } from "../../connection/entity-link.ts";
import type { Remote } from "../../connection/session.ts";
import type { ResolveSource } from "../completion/source.ts";
import { entityReference, type DocumentRef } from "../drafts/draft.ts";
import { sourceEntity } from "./entity-at.ts";
import type { Leaf } from "./tree/inventory.ts";
import { entityTree } from "./tree/entity-tree.ts";
import { searchHome } from "./home-picker.ts";
import { pickEntity } from "./entity-picker.ts";
import { inspectEntity } from "./inspection/inspector.ts";
import { compareTarget, explainTarget } from "./targets/explain.ts";
import { pickDocumentEntity, pickEntityUse } from "./document-entities.ts";
import {
  registerEntityPaste,
  registerPasteCommand,
} from "./tree/entity-paste.ts";
import { registerEntityDrop } from "./tree/entity-drop.ts";

import type { ResolveInput } from "../navigation/entities/navigation.ts";

type Actions = {
  inputEntity?: ResolveInput;
  evidence: (
    remote: Remote,
    owner: DocumentRef,
    target: Focus,
  ) => Promise<void>;
  original: (uri: Uri) => string | undefined;
  data: () => HomeData | undefined;
  hasFolders: () => boolean;
  linked: (folder: WorkspaceFolder) => boolean;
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

export function registerEntities(
  context: ExtensionContext,
  current: () => Remote | undefined,
  resolve: ResolveSource,
  actions: Actions,
) {
  let picking: AbortController | undefined;
  const graph = registerGraph(context);
  const firmware = firmwareNavigation(current, actions.linked, diagram);
  const tree = entityTree(context);
  const { watched } = tree;
  const watch = registerWatch(
    context,
    current,
    tree,
    resolve,
    actions.hasFolders,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;

  function command(
    name: string,
    run: (remote: Remote, ...args: unknown[]) => Promise<unknown>,
  ) {
    return commands.registerCommand(
      "spook." + name,
      async (...args: unknown[]) => {
        const remote = current();
        if (!remote) return;
        try {
          await run(remote, ...args);
        } catch (error) {
          if (current() === remote)
            void window.showErrorMessage(
              error instanceof Error
                ? error.message
                : "Could not inspect this home.",
            );
        }
      },
    );
  }

  async function copy(id: string) {
    await env.clipboard.writeText(id);
    window.setStatusBarMessage("$(check) Copied " + id, 2500);
  }

  async function toggle(remote: Remote, id: string) {
    await watched.toggle(id);
    if (remote === current() && watched.ids().includes(id))
      await commands.executeCommand("spook.watch.focus");
  }

  async function openInHome(
    remote: Remote,
    kind: "entity" | "device",
    id?: string,
  ) {
    const allowed = () =>
      remote === current() && (kind !== "device" || workspace.isTrusted);
    if (!allowed() || !validLinkId(kind, id)) return;
    const base = await browserHome(remote.home);
    if (!base || !allowed()) return;
    if (!(await env.openExternal(Uri.parse(entityLink(base, kind, id)))))
      throw new Error("Could not open Home Assistant in your browser.");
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
      data: actions.data(),
      current: () => current() === remote,
      inspect: (entity) => inspect(remote, entity),
      dashboard: (dashboard) =>
        actions.open(remote, { kind: "dashboard", id: dashboard }),
      source: (owner, target) => actions.evidence(remote, owner, target),
    });
  }

  async function xray(remote: Remote, id: string): Promise<void> {
    if (current() !== remote) return;
    const entity = await browseXray(
      remote,
      id,
      () => current() === remote,
      actions.data(),
      (dashboard) => actions.open(remote, { kind: "dashboard", id: dashboard }),
    );
    if (entity && current() === remote) await inspect(remote, entity);
  }

  async function openDefinition(remote: Remote, id: string) {
    const source = tree.leaf(id)?.source;
    if (!source || current() !== remote) return;
    if (source === "managed") {
      if (actions.hasFolders() && workspace.isTrusted) {
        const owners = await documentOwnership(remote);
        const owner = owners.get(id);
        if (
          current() !== remote ||
          !workspace.isTrusted ||
          !actions.hasFolders()
        )
          return;
        if (owner?.source === "file") {
          if (id.startsWith("automation."))
            return actions.openDefinition(remote, id);
          const action = registeredScripts(owners).action(id);
          if (!action)
            throw new Error(
              "Could not identify a unique script key for " + id + ".",
            );
          return actions.openDefinition(remote, id, action);
        }
      }
      return actions.open(remote, entityReference(id));
    }
    return actions.openDefinition(remote, id);
  }

  async function inspect(remote: Remote, id?: string, picked?: Leaf) {
    if (!id || current() !== remote) return;
    const leaf = picked ?? tree.leaf(id);
    if (!leaf) {
      void window.showInformationMessage(
        id + " is not available on " + remote.name + ".",
      );
      return;
    }
    const result = await inspectEntity(
      remote,
      leaf,
      () => current() === remote,
      watched.ids().includes(id),
      actions.hasFolders(),
      !!leaf.source &&
        actions.hasFolders() &&
        (leaf.source !== "helper" || leaf.entity?.editable === false),
    );
    if (current() !== remote) return;
    switch (result) {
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
        return toggle(remote, id);
      case "copy":
        return copy(id);
      case "references":
        return actions.references(remote, id);
      case "runs":
        return actions.runs(remote, id);
      case "definition":
        return openDefinition(remote, id);
    }
  }

  async function selection() {
    const editor = window.activeTextEditor;
    if (!editor) return;
    const doc = editor.document;
    const offset = doc.offsetAt(editor.selection.active);
    const source = await resolve(doc, offset);
    if (
      !source?.data ||
      !source.current() ||
      window.activeTextEditor !== editor
    )
      return;
    return {
      source,
      editor,
      uri: doc.uri,
      managed: doc.uri.scheme === "spook",
      offset: offset - source.start,
    };
  }

  async function choose(
    remote: Remote,
    mode: "find" | "search" | "inspect" | "watch" | "xray" | "graph",
  ) {
    const finding = mode === "find" || mode === "search";
    const selected = !finding && (await selection());
    if (remote !== current()) return;
    const catalog = await tree.load();
    if (
      !catalog ||
      remote !== current() ||
      (selected && !selected.source.current())
    )
      return;
    let candidate: string | undefined;
    if (selected) {
      const { source, editor, offset } = selected;
      const doc = editor.document;
      const valid = () =>
        current() === remote &&
        source.current() &&
        window.activeTextEditor === editor &&
        doc.offsetAt(editor.selection.active) === source.start + offset;
      if (!valid()) return;
      if (!source.blueprintInput) candidate = sourceEntity(source, offset);
      candidate ??= await actions.inputEntity?.(
        doc,
        editor.selection.active,
        source,
        valid,
      );
      if (!valid()) return;
    }
    let id =
      candidate && catalog.entities.has(candidate) ? candidate : undefined;
    if (!id) {
      picking?.abort();
      const controller = (picking = new AbortController());
      const result = await (
        mode === "search"
          ? searchHome(
              remote,
              catalog.entities,
              actions.hasFolders(),
              controller.signal,
            )
          : pickEntity(
              remote.name,
              catalog.entities.values(),
              mode === "watch" ? "Toggle watch" : "Find entity",
              controller.signal,
              mode === "find"
                ? { remote, local: actions.hasFolders() }
                : undefined,
            )
      ).finally(() => {
        if (picking === controller) picking = undefined;
      });
      if (!result || controller.signal.aborted || remote !== current()) return;
      if (result.action === "openDevice")
        return openInHome(remote, "device", result.device);
      id = result.leaf.id;
      if (!tree.leaf(id)) return;
      switch (result.action) {
        case "definition":
          return openDefinition(remote, id);
        case "references":
          return actions.references(remote, id);
        case "localReferences":
          return actions.localReferences(remote, id);
        case "openEntity":
          return openInHome(remote, "entity", id);
      }
      if (finding) return inspect(remote, id, result.leaf);
    }
    if (mode === "graph") return diagram(remote, id);
    if (mode === "xray") return xray(remote, id);
    return mode === "watch" ? toggle(remote, id) : inspect(remote, id);
  }

  async function documentEntities(
    remote: Remote,
    mode: "list" | "explain" | "compare",
  ) {
    const selected = await selection();
    if (remote !== current()) return;
    if (!selected)
      throw new Error(
        "Open a managed document or a linked configuration file.",
      );
    const { source, offset } = selected;
    const { text, kind } = selected.source;
    const valid = () =>
      current() === remote &&
      source.current() &&
      (mode === "list" ||
        (window.activeTextEditor === selected.editor &&
          (selected.managed || workspace.isTrusted)));
    if (
      mode !== "list" &&
      (source.templateFlow || (kind !== "automation" && kind !== "script"))
    )
      throw new Error("Place the cursor in an automation or script.");
    if (mode === "compare" && !selected.managed)
      throw new Error(
        "Open a managed automation or script to compare its target with the saved version.",
      );
    if (!valid()) return;
    const catalog = await tree.load();
    if (!catalog || !valid()) return;
    let id: string | undefined;
    if (mode === "compare") {
      const saved = actions.original(selected.uri);
      if (saved === undefined)
        throw new Error("There is no saved version to compare with.");
      id = await compareTarget(
        remote,
        saved,
        text,
        offset,
        () => valid() && actions.original(selected.uri) === saved,
        source.data,
      );
      if (actions.original(selected.uri) !== saved) return;
    } else if (mode === "explain") {
      id = await explainTarget(
        remote,
        text,
        offset,
        valid,
        source.data,
        (start, end) => {
          const { editor } = selected;
          if (!valid() || window.activeTextEditor !== editor) return;
          const doc = editor.document;
          editor.selection = new Selection(
            doc.positionAt(source.start + start),
            doc.positionAt(source.start + end),
          );
          editor.revealRange(editor.selection);
        },
        source.start
          ? selected.editor.document.positionAt(source.start).line
          : 0,
      );
    } else if (source.documentEntities) {
      id = await pickEntityUse(
        source.documentEntities(),
        "file",
        catalog.entities,
      );
    } else if (kind) {
      id = await pickDocumentEntity(text, kind, catalog.entities);
    }
    if (!valid() || !id) return;
    if (!catalog.entities.has(id)) {
      if (!selected.managed) return actions.localReferences(remote, id);
      if (remote.client.result.capabilities.includes("editor.search"))
        return actions.references(remote, id);
    }
    return inspect(remote, id);
  }

  context.subscriptions.push(
    command("showEntities", async () =>
      commands.executeCommand("spook.entities.focus"),
    ),
    command("filterEntities", async () => tree.filter()),
    command("groupEntities", async () => tree.group()),
    command("refreshEntities", async () => tree.reload()),
    command("findHome", (remote) => choose(remote, "search")),
    command("findEntity", (remote) => choose(remote, "find")),
    command("inspectEntity", (remote) => choose(remote, "inspect")),
    command("inspectTreeEntity", async (remote, generation, id) => {
      if (
        typeof generation !== "number" ||
        typeof id !== "string" ||
        !tree.clicked(generation, id)
      )
        return;
      await tree.load();
      return inspect(remote, id);
    }),
    command("toggleWatch", async (remote, node) => {
      if (!node) return choose(remote, "watch");
      const id = tree.selected(node);
      if (id) return toggle(remote, id);
    }),
    command("openFirmware", async (_remote, node) => {
      if (!node) return firmware.open();
      const device = tree.selectedDevice(node);
      if (device) await firmware.open(device.id);
    }),
    command("firmwareImpact", () => firmware.impact()),
    command("openBuilder", async (remote, node) => {
      const device = tree.selectedDevice(node);
      if (!device) return;
      if (
        !workspace.isTrusted ||
        !remote.client.result.capabilities.includes("editor.esphome")
      )
        return;
      const slug = (await devices(remote))?.builders.get(device.id);
      if (remote !== current()) return;
      if (!slug) {
        void window.showInformationMessage(
          "Home Assistant has no verified Device Builder app for this ESPHome device.",
        );
        return;
      }
      const base = await browserHome(remote.home);
      if (
        base &&
        current() === remote &&
        workspace.isTrusted &&
        !(await env.openExternal(Uri.parse(new URL("app/" + slug, base).href)))
      )
        throw new Error("Could not open Device Builder in your browser.");
    }),
    command("xrayGraph", async (remote, node) => {
      if (!node) return choose(remote, "graph");
      const device = tree.selectedDevice(node);
      if (device) return diagram(remote, device.id, device.name);
      const id = tree.selected(node);
      if (id) return diagram(remote, id);
    }),
    command("xray", async (remote, node) => {
      if (!node) return choose(remote, "xray");
      const id = tree.selected(node);
      if (id) return xray(remote, id);
    }),
    command("openEntityDefinition", async (remote, node) => {
      const id = tree.selected(node);
      if (id) return openDefinition(remote, id);
    }),
    command("openDeviceInHome", (remote, node) =>
      openInHome(remote, "device", tree.selectedDevice(node)?.id),
    ),
    command("openTreeEntity", (remote, node) =>
      openInHome(remote, "entity", tree.selected(node)),
    ),
    command("copyEntityId", async (_remote, node) => {
      const id = tree.selected(node);
      if (id) await copy(id);
    }),
    command("documentEntities", (remote) => documentEntities(remote, "list")),
    command("explainTarget", (remote) => documentEntities(remote, "explain")),
    command("compareTarget", (remote) => documentEntities(remote, "compare")),
    registerEntityDrop(current, resolve),
    registerEntityPaste(resolve),
    registerPasteCommand(resolve),
    {
      dispose: () => {
        clearTimeout(timer);
        picking?.abort();
      },
    },
  );
  return {
    selected: tree.selected,
    refreshLinks: watch.refreshLinks,
    nameOf: (id: string) => tree.leaf(id)?.name,
    async addWatch(remote: Remote, id: string) {
      if (current() !== remote) return;
      await watched.add(id);
      if (current() === remote)
        await commands.executeCommand("spook.watch.focus");
    },
    async inspectReference(remote: Remote, id: string) {
      if (current() !== remote) return;
      await tree.load();
      if (current() === remote) await inspect(remote, id);
    },
    connect(remote?: Remote, source?: HomeData) {
      picking?.abort();
      graph.clear();
      tree.connect(remote, source);
      watch.update(remote);
    },
    registryChanged() {
      clearTimeout(timer);
      timer = setTimeout(() => void tree.refresh(), 350);
    },
  };
}
