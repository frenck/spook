import {
  commands,
  env,
  type ExtensionContext,
  Selection,
  Uri,
  window,
  workspace,
  type WorkspaceFolder,
} from "vscode";

import type { Away } from "../../connection/away.ts";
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
import { mapping } from "../../protocol/values.ts";
import { tellAway } from "../away-notice.ts";
import type { ResolveSource } from "../completion/source.ts";
import { chatEnabled, prepareQuestion } from "../copilot/chat.ts";
import { type DocumentRef, entityReference } from "../drafts/draft.ts";
import { devices } from "../esphome/devices.ts";
import { firmwareNavigation } from "../esphome/navigation.ts";
import type { HomeData } from "../home/home-data.ts";
import { attributeTarget } from "../hover/attribute-link.ts";
import type { ResolveInput } from "../navigation/entities/navigation.ts";
import { registeredScripts } from "../scripts/identities.ts";
import {
  docOfPlace,
  type TargetPlace,
  targetPlace,
} from "../targets/names/place.ts";
import { requireSpook } from "../too-old.ts";
import { registerWatch } from "../watch/watch.ts";
import { documentOwnership } from "../workspace/ownership.ts";
import { pickDocumentEntity, pickEntityUse } from "./document-entities.ts";
import { sourceEntity } from "./entity-at.ts";
import { type Choice, pickEntity } from "./entity-picker.ts";
import { searchHome } from "./home-picker.ts";
import { inspectEntity } from "./inspection/inspector.ts";
import { livePages } from "./inspection/pages.ts";
import { compareTarget, explainTarget } from "./targets/explain.ts";
import { registerEntityDrop } from "./tree/entity-drop.ts";
import {
  registerEntityPaste,
  registerPasteCommand,
} from "./tree/entity-paste.ts";
import { entityTree } from "./tree/entity-tree.ts";
import type { Leaf } from "./tree/inventory.ts";
import { organizeHome } from "./tree/organize.ts";
import { browseXray } from "./xray/browser.ts";
import { connectionLost } from "./xray/connection-lost.ts";
import { registerGraph } from "./xray/graph/panel.ts";
import type { Focus } from "./xray/relationships.ts";

type Actions = {
  inputEntity?: ResolveInput;
  welcomeVisible?: (visible: boolean) => void;
  evidence: (
    remote: Remote,
    owner: DocumentRef,
    target: Focus,
    direct?: boolean,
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
  why: (remote: Remote, id: string, leaf?: Leaf) => void;
  whyNot: (remote: Remote, id: string, leaf?: Leaf) => void;
  // The automation in an editor, when that is what it holds.
  automation: (uri: Uri) => string | undefined;
};

// What the commands without a row do with the entity they end up with.
type Mode =
  "find" | "search" | "inspect" | "watch" | "xray" | "graph" | "why" | "whyNot";

export function registerEntities(
  context: ExtensionContext,
  current: () => Remote | undefined,
  resolve: ResolveSource,
  actions: Actions,
) {
  let picking: AbortController | undefined;
  // While the home is away, this is still the connection that filled the views.
  let shown: Remote | undefined;
  let away: Away | undefined;
  const known = () => current() ?? shown;
  const graph = registerGraph(context);
  const firmware = firmwareNavigation(current, actions.linked, diagram);
  const tree = entityTree(
    context,
    actions.welcomeVisible,
    async (source, target, cancelled) => {
      await organizeHome(tree, current, "move", source, target, cancelled);
    },
    (catalog) => pages.refresh(catalog),
  );
  const pages = livePages(
    current,
    {
      definition: openDefinition,
      reveal: (id: string) => tree.reveal(id),
      runs: actions.runs,
      local: actions.localReferences,
      folders: actions.hasFolders,
    },
    openInHome,
    copy,
    actions.evidence,
    {
      data: actions.data,
      watchChanges: tree.watchChanges,
      watched: (id: string) => tree.watched.ids().includes(id),
      toggle,
      graph: diagram,
      device: openDevice,
    },
  );
  async function openDevice(remote: Remote, id: string): Promise<void> {
    const catalog = await tree.load();
    if (known() !== remote) return;
    const details = catalog?.deviceDetails(id);
    if (
      details &&
      !pages.device(remote, details.target, details.leaves) &&
      away
    )
      await tellAway(away);
  }
  context.subscriptions.push(pages);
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
    // What only uses the rows on screen also works while the home is away.
    offline = false,
  ) {
    return commands.registerCommand(
      "spook." + name,
      async (...args: unknown[]) => {
        const remote = offline ? known() : current();
        if (!remote) return away && tellAway(away);
        try {
          await run(remote, ...args);
        } catch (error) {
          if (current() === remote || (offline && known() === remote))
            void window.showErrorMessage(
              error instanceof Error
                ? error.message
                : t("Could not inspect this home."),
            );
          else if (away) await tellAway(away);
        }
      },
    );
  }

  async function copy(id: string) {
    await env.clipboard.writeText(id);
    window.setStatusBarMessage("$(check) " + t("Copied {0}", id), 2500);
  }

  async function toggle(remote: Remote, id: string) {
    await watched.toggle(id);
    if (remote === known() && watched.ids().includes(id))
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
      dashboard: (home, dashboard) =>
        actions.open(home, { kind: "dashboard", id: dashboard }),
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
    const entity = await browseXray(
      remote,
      id,
      () => current() === remote,
      actions.data(),
      (dashboard) => actions.open(remote, { kind: "dashboard", id: dashboard }),
      chatEnabled()
        ? (counts) =>
            prepareQuestion(
              t(
                "Explain these Home Assistant dependencies and the risks of a change",
              ),
              ...counts,
            )
        : undefined,
      () => {
        if (!current()) connectionLost(remote);
      },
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
              t("Could not identify a unique script key for {0}.", id),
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
        t("{0} is not available on {1}.", id, homeName(remote)),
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
      chatEnabled(),
    );
    if (current() !== remote) return;
    switch (result) {
      case "explain": {
        const domain = id.split(".")[0];
        return prepareQuestion(
          t(
            "Explain how to use this type of Home Assistant entity in an automation",
          ),
          /^[a-z][a-z0-9_]{0,48}$/.test(domain)
            ? t("Domain") + " · " + domain
            : "",
          leaf.disabled ? t("Disabled") : "",
          leaf.hidden ? t("Hidden") : "",
          leaf.entity?.state === "unavailable" ? t("Unavailable") : "",
        );
      }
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
      default:
        return;
    }
  }

  // A link in a hover is about the line it is on, wherever the cursor is. When
  // that text is gone, the link is about nothing.
  async function follow(link: TargetPlace) {
    const editors = window.visibleTextEditors;
    const doc = docOfPlace(
      link,
      editors.map(({ document }) => document),
    );
    const editor = editors.find(({ document }) => document === doc);
    return (
      editor && window.showTextDocument(editor.document, editor.viewColumn)
    );
  }

  async function selection(link?: TargetPlace) {
    const editor = link ? await follow(link) : window.activeTextEditor;
    if (!editor) return;
    const doc = editor.document;
    const offset = link?.offset ?? doc.offsetAt(editor.selection.active);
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

  // The entity the cursor is on, without an ID when there is none there.
  // Nothing at all when the editor changed while this was looked up.
  async function entityAtCursor(
    remote: Remote,
    {
      source,
      editor,
      offset,
    }: NonNullable<Awaited<ReturnType<typeof selection>>>,
  ) {
    const doc = editor.document;
    const valid = () =>
      current() === remote &&
      source.current() &&
      window.activeTextEditor === editor &&
      doc.offsetAt(editor.selection.active) === source.start + offset;
    if (!valid()) return;

    const written = source.blueprintInput
      ? undefined
      : sourceEntity(source, offset);
    const id =
      written ??
      (await actions.inputEntity?.(
        doc,
        editor.selection.active,
        source,
        valid,
      ));
    if (valid()) return { id };
  }

  function showPicker(
    remote: Remote,
    mode: Mode,
    entities: ReadonlyMap<string, Leaf>,
    signal: AbortSignal,
  ) {
    const home = homeName(remote);
    switch (mode) {
      case "search":
        return searchHome(remote, entities, actions.hasFolders(), signal);
      case "find":
        return pickEntity(home, entities.values(), t("Find entity"), signal, {
          remote,
          local: actions.hasFolders(),
        });
      case "watch":
        return pickEntity(
          home,
          entities.values(),
          t("Watch or stop watching an entity"),
          signal,
        );
      case "whyNot":
        return pickEntity(
          home,
          [...entities.values()].filter((leaf) =>
            leaf.id.startsWith("automation."),
          ),
          t("Choose an automation"),
          signal,
        );
      default:
        return pickEntity(home, entities.values(), t("Find entity"), signal);
    }
  }

  // Only one picker at a time. A newer one closes the one before it.
  async function pick(
    remote: Remote,
    mode: Mode,
    entities: ReadonlyMap<string, Leaf>,
  ) {
    picking?.abort();
    const controller = (picking = new AbortController());
    const { signal } = controller;
    const result = await showPicker(remote, mode, entities, signal).finally(
      () => {
        if (picking === controller) picking = undefined;
      },
    );
    if (!signal.aborted) return result;
  }

  // The buttons on a row in a picker.
  function openPicked(
    remote: Remote,
    id: string,
    action: NonNullable<Choice["action"]>,
  ) {
    switch (action) {
      case "definition":
        return openDefinition(remote, id);
      case "references":
        return actions.references(remote, id);
      case "localReferences":
        return actions.localReferences(remote, id);
      case "openEntity":
        return openInHome(remote, "entity", id);
    }
  }

  function perform(remote: Remote, mode: Mode, id: string, picked?: Leaf) {
    switch (mode) {
      case "find":
      case "search":
        return inspect(remote, id, picked);
      case "inspect":
        return inspect(remote, id);
      case "watch":
        return toggle(remote, id);
      case "graph":
        return diagram(remote, id);
      case "xray":
        return xray(remote, id);
      case "why":
      case "whyNot":
        return actions[mode](remote, id, tree.leaf(id));
    }
  }

  // A command without a row: about the entity at the cursor, or one to pick.
  async function choose(remote: Remote, mode: Mode) {
    const finding = mode === "find" || mode === "search";
    const own =
      mode === "whyNot" && window.activeTextEditor
        ? actions.automation(window.activeTextEditor.document.uri)
        : undefined;
    const selected = !finding && (await selection());
    if (remote !== current()) return;
    const catalog = await tree.load();
    if (
      !catalog ||
      remote !== current() ||
      (selected && !selected.source.current())
    )
      return;

    const found = selected
      ? await entityAtCursor(remote, selected)
      : { id: undefined };
    if (!found) return;
    const id =
      mode === "whyNot" && !found.id?.startsWith("automation.")
        ? own
        : found.id;
    if (id && catalog.entities.has(id)) return perform(remote, mode, id);

    const result = await pick(remote, mode, catalog.entities);
    if (!result || remote !== current()) return;
    if (result.action === "openDevice")
      return openInHome(remote, "device", result.device);
    const { leaf, action } = result;
    if (!tree.leaf(leaf.id)) return;
    return action
      ? openPicked(remote, leaf.id, action)
      : perform(remote, mode, leaf.id, leaf);
  }

  // From a row in Entities, Watch or Home, from a hover, or from the palette.
  // A row or hover that is no longer there never falls back to the editor.
  async function ask(remote: Remote, mode: "why" | "whyNot", node: unknown) {
    requireSpook(
      remote,
      mode === "why" ? "entity.why" : "automation.why_not",
      mode,
    );
    if (node === undefined) return choose(remote, mode);
    const file = mapping(node) && mapping(node.ref) ? node.ref.id : undefined;
    const id =
      attributeTarget(node, actions.data()) ?? file ?? tree.selected(node);
    if (!validLinkId("entity", id)) return;
    return actions[mode](remote, id, tree.leaf(id));
  }

  async function documentEntities(
    remote: Remote,
    mode: "list" | "explain" | "compare",
    link?: TargetPlace,
  ) {
    const selected = await selection(link);
    if (remote !== current() || (link && !selected)) return;
    if (!selected)
      throw new Error(
        t("Open an item from Home or a linked configuration file."),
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
      throw new Error(t("Place the cursor in an automation or script."));
    if (mode === "compare" && !selected.managed)
      throw new Error(
        t(
          "Open a managed automation or script to compare its target with the saved version.",
        ),
      );
    if (!valid()) return;
    const catalog = await tree.load();
    if (!catalog || !valid()) return;
    let id: string | undefined;
    if (mode === "compare") {
      const saved = actions.original(selected.uri);
      if (saved === undefined)
        throw new Error(t("There is no saved version to compare with."));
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
    command("createFloor", () => organizeHome(tree, current, "floor")),
    command("createArea", (_, node) =>
      organizeHome(tree, current, "area", node),
    ),
    command("renameRegistryItem", async (remote, node, selected) => {
      if (Array.isArray(selected) && selected.length > 1) return;
      const target = await tree.renameTarget(node);
      if (target && current() === remote)
        await organizeHome(tree, current, "rename", target);
    }),
    command("moveToArea", (_, node) =>
      organizeHome(tree, current, "move", node),
    ),
    command("filterEntities", async () => tree.filter(), true),
    command("groupEntities", async () => tree.group(), true),
    command(
      "refreshEntities",
      async () =>
        away ? commands.executeCommand("spook.tryAgain") : tree.reload(),
      true,
    ),
    command("findHome", (remote) => choose(remote, "search")),
    command("findEntity", (remote) => choose(remote, "find")),
    command("inspectEntity", (remote) => choose(remote, "inspect")),
    command(
      "inspectTreeDevice",
      async (remote, node) => {
        const device = tree.selectedDevice(node);
        if (device) await openDevice(remote, device.id);
      },
      true,
    ),
    command(
      "inspectTreeEntity",
      async (remote, generation, id, watch) => {
        if (
          typeof generation !== "number" ||
          typeof id !== "string" ||
          !tree.clicked(generation, id)
        )
          return;
        if (watch && away) return tellAway(away);
        await tree.load();
        if (watch) return inspect(remote, id);
        const leaf = tree.clicked(generation, id);
        if (!leaf || known() !== remote) return;
        if (!pages.entity(remote, leaf) && away) await tellAway(away);
      },
      true,
    ),
    command(
      "toggleWatch",
      async (remote, node) => {
        if (!node) return away ? tellAway(away) : choose(remote, "watch");
        const id = tree.selected(node);
        if (id) return toggle(remote, id);
      },
      true,
    ),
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
          t(
            "Home Assistant has no verified Device Builder app for this ESPHome device.",
          ),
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
        throw new Error(t("Could not open Device Builder in your browser."));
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
    command("whyState", (remote, node) => ask(remote, "why", node)),
    command("whyNotRun", (remote, node) => ask(remote, "whyNot", node)),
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
    command(
      "copyEntityId",
      async (_remote, node) => {
        const id = tree.selected(node);
        if (id) await copy(id);
      },
      true,
    ),
    command("documentEntities", (remote) => documentEntities(remote, "list")),
    command("explainTarget", (remote, link) =>
      documentEntities(remote, "explain", targetPlace(link)),
    ),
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
    sceneMembers(node: unknown) {
      const value = tree.location(node);
      if (value?.kind === "entity") return [value.id];
      if (value?.kind === "device")
        return value.members
          .filter((entry) => entry.kind === "entity")
          .map((entry) => entry.id);
    },
    refreshLinks: watch.refreshLinks,
    nameOf: (id: string) => tree.leaf(id)?.name,
    leaves: async () => (await tree.load())?.entities.values() ?? [],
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
    connect(remote?: Remote, source?: HomeData, lost?: Away) {
      picking?.abort();
      const home = (remote ?? lost)?.home;
      away = lost;
      if (remote || shown?.home !== home) shown = remote;

      graph.changeHome(remote, home);
      pages.changeHome(remote, home);
      tree.connect(remote, source, lost);
      watch.update(remote, lost);
    },
    registryChanged() {
      clearTimeout(timer);
      timer = setTimeout(() => void tree.refresh(pages.hasOpen()), 350);
    },
  };
}
