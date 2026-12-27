import {
  commands,
  type ExtensionContext,
  window,
  type WorkspaceFolder,
} from "vscode";

import type { Away } from "../../connection/away.ts";
import { validLinkId } from "../../connection/entity-link.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { mapping, messageOf } from "../../protocol/values.ts";
import type { ResolveSource } from "../completion/source.ts";
import { firmwareNavigation } from "../esphome/navigation.ts";
import type { HomeData } from "../home/home-data.ts";
import { attributeTarget } from "../hover/attribute-link.ts";
import type { ResolveInput } from "../navigation/entities/navigation.ts";
import { targetPlace } from "../targets/names/place.ts";
import { requireSpook } from "../too-old.ts";
import { registerWatch } from "../watch/watch.ts";
import { type DocumentActions, documentCommands } from "./document-commands.ts";
import { copyId, type EditorActions, entityActions } from "./entity-actions.ts";
import { type ChooserActions, EntityChooser } from "./entity-chooser.ts";
import { EntitySelection } from "./entity-selection.ts";
import { livePages } from "./inspection/pages.ts";
import { ShownHome } from "./shown-home.ts";
import { registerEntityDrop } from "./tree/entity-drop.ts";
import {
  registerEntityPaste,
  registerPasteCommand,
} from "./tree/entity-paste.ts";
import { EntityTree } from "./tree/entity-tree.ts";
import { organizeHome } from "./tree/organize.ts";
import { registerGraph } from "./xray/graph/panel.ts";

type Actions = EditorActions &
  ChooserActions &
  DocumentActions & {
    inputEntity?: ResolveInput;
    welcomeVisible?: (visible: boolean) => void;
    linked: (folder: WorkspaceFolder) => boolean;
  };

export function registerEntities(
  context: ExtensionContext,
  current: () => Remote | undefined,
  resolve: ResolveSource,
  actions: Actions,
) {
  const home = new ShownHome(current);
  const graph = registerGraph(context);
  const tree: EntityTree = new EntityTree(context, {
    visible: actions.welcomeVisible,
    move: (source, destination, cancelled) =>
      organizeHome(tree, current, "move", { source, destination, cancelled }),
    loaded: (catalog) => pages.refresh(catalog),
  });
  const { watched } = tree;
  const entity = entityActions(home, tree, graph, actions);
  const firmware = firmwareNavigation(current, actions.linked, entity.diagram);
  const pages = livePages(current, {
    data: actions.data,
    folders: actions.hasFolders,
    evidence: actions.evidence,
    local: actions.localReferences,
    runs: actions.runs,
    watched: (id) => watched.ids().includes(id),
    watchChanges: tree.watchChanges,
    copy: copyId,
    reveal: (id) => tree.reveal(id),
    definition: entity.openDefinition,
    openInHome: entity.openInHome,
    toggle: entity.toggleWatch,
    graph: entity.diagram,
    device: openDevice,
  });
  context.subscriptions.push(pages);
  const watch = registerWatch(
    context,
    current,
    tree,
    resolve,
    actions.hasFolders,
  );
  const selection = new EntitySelection(current, resolve, actions.inputEntity);
  const chooser = new EntityChooser(current, tree, selection, entity, actions);
  const inDocument = documentCommands(
    current,
    tree,
    selection,
    entity.inspect,
    actions,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function openDevice(remote: Remote, id: string): Promise<void> {
    const catalog = await tree.load();
    if (home.known() !== remote) return;
    const details = catalog?.deviceDetails(id);
    if (details && !pages.device(remote, details.target, details.leaves))
      await home.tellAway();
  }

  function command(
    name: string,
    run: (remote: Remote, ...args: unknown[]) => Promise<unknown>,
    // What only uses the rows on screen also works while the home is away.
    offline = false,
  ) {
    const connection = () => (offline ? home.known() : current());
    return commands.registerCommand(
      "spook." + name,
      async (...args: unknown[]) => {
        const remote = connection();
        if (!remote) return home.tellAway();
        try {
          await run(remote, ...args);
        } catch (error) {
          if (connection() === remote)
            void window.showErrorMessage(
              messageOf(error, t("Could not inspect this home.")),
            );
          else await home.tellAway();
        }
      },
    );
  }

  // From a row in Entities, Watch or Home, from a hover, or from the palette.
  // A row or hover that is no longer there never falls back to the editor.
  async function ask(remote: Remote, mode: "why" | "whyNot", node: unknown) {
    requireSpook(
      remote,
      mode === "why" ? "entity.why" : "automation.why_not",
      mode,
    );
    if (node === undefined) return chooser.choose(remote, mode);
    const file = mapping(node) && mapping(node.ref) ? node.ref.id : undefined;
    const id =
      attributeTarget(node, actions.data()) ?? file ?? tree.selected(node);
    if (!validLinkId("entity", id)) return;
    return actions[mode](remote, id, tree.leaf(id));
  }

  // The arguments of a selected row say which list it was in.
  async function inspectRow(
    remote: Remote,
    generation: unknown,
    id: unknown,
    inWatch: unknown,
  ) {
    if (
      typeof generation !== "number" ||
      typeof id !== "string" ||
      !tree.clicked(generation, id)
    )
      return;
    if (inWatch && home.away) return home.tellAway();
    await tree.load();
    if (inWatch) return entity.inspect(remote, id);
    const leaf = tree.clicked(generation, id);
    if (!leaf || home.known() !== remote) return;
    if (!pages.entity(remote, leaf)) await home.tellAway();
  }

  async function rename(remote: Remote, node: unknown, selected: unknown) {
    if (Array.isArray(selected) && selected.length > 1) return;
    const target = await tree.renameTarget(node);
    if (target && current() === remote)
      await organizeHome(tree, current, "rename", { source: target });
  }

  context.subscriptions.push(
    command("createFloor", () => organizeHome(tree, current, "floor")),
    command("createArea", (_, source) =>
      organizeHome(tree, current, "area", { source }),
    ),
    command("renameRegistryItem", rename),
    command("moveToArea", (_, source) =>
      organizeHome(tree, current, "move", { source }),
    ),
    command("filterEntities", async () => tree.filter(), true),
    command("groupEntities", async () => tree.group(), true),
    command(
      "refreshEntities",
      async () =>
        home.away ? commands.executeCommand("spook.tryAgain") : tree.reload(),
      true,
    ),
    command("findHome", (remote) => chooser.choose(remote, "search")),
    command("findEntity", (remote) => chooser.choose(remote, "find")),
    command("inspectEntity", (remote) => chooser.choose(remote, "inspect")),
    command(
      "inspectTreeDevice",
      async (remote, node) => {
        const device = tree.selectedDevice(node);
        if (device) await openDevice(remote, device.id);
      },
      true,
    ),
    command("inspectTreeEntity", inspectRow, true),
    command(
      "toggleWatch",
      async (remote, node) => {
        if (!node)
          return home.away ? home.tellAway() : chooser.choose(remote, "watch");
        const id = tree.selected(node);
        if (id) return entity.toggleWatch(remote, id);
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
      if (device) await entity.openBuilder(remote, device.id);
    }),
    command("xrayGraph", async (remote, node) => {
      if (!node) return chooser.choose(remote, "graph");
      const device = tree.selectedDevice(node);
      if (device) return entity.diagram(remote, device.id, device.name);
      const id = tree.selected(node);
      if (id) return entity.diagram(remote, id);
    }),
    command("xray", async (remote, node) => {
      if (!node) return chooser.choose(remote, "xray");
      const id = tree.selected(node);
      if (id) return entity.xray(remote, id);
    }),
    command("whyState", (remote, node) => ask(remote, "why", node)),
    command("whyNotRun", (remote, node) => ask(remote, "whyNot", node)),
    command("openEntityDefinition", async (remote, node) => {
      const id = tree.selected(node);
      if (id) return entity.openDefinition(remote, id);
    }),
    command("openDeviceInHome", (remote, node) =>
      entity.openInHome(remote, "device", tree.selectedDevice(node)?.id),
    ),
    command("openTreeEntity", (remote, node) =>
      entity.openInHome(remote, "entity", tree.selected(node)),
    ),
    command(
      "copyEntityId",
      async (_remote, node) => {
        const id = tree.selected(node);
        if (id) await copyId(id);
      },
      true,
    ),
    command("documentEntities", inDocument.listEntities),
    command("explainTarget", (remote, link) =>
      inDocument.explain(remote, targetPlace(link)),
    ),
    command("compareTarget", inDocument.compare),
    registerEntityDrop(current, resolve),
    registerEntityPaste(resolve),
    registerPasteCommand(resolve),
    {
      dispose: () => {
        clearTimeout(timer);
        chooser.cancel();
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
      if (current() === remote) await entity.inspect(remote, id);
    },
    connect(remote?: Remote, source?: HomeData, lost?: Away) {
      chooser.cancel();
      const address = home.connect(remote, lost);
      graph.changeHome(remote, address);
      pages.changeHome(remote, address);
      tree.connect(remote, source, lost);
      watch.update(remote, lost);
    },
    registryChanged() {
      clearTimeout(timer);
      timer = setTimeout(() => void tree.refresh(pages.hasOpen()), 350);
    },
  };
}
