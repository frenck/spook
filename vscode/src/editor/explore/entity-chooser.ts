import { type Uri, window } from "vscode";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { EditorActions, entityActions } from "./entity-actions.ts";
import { type Choice, pickEntity } from "./entity-picker.ts";
import type { EntitySelection } from "./entity-selection.ts";
import { searchHome } from "./home-picker.ts";
import type { EntityTree } from "./tree/entity-tree.ts";
import type { Leaf } from "./tree/inventory.ts";

// What a command without a row does with the entity it ends up with.
type Mode =
  "find" | "search" | "inspect" | "watch" | "xray" | "graph" | "why" | "whyNot";

export type ChooserActions = Pick<
  EditorActions,
  "hasFolders" | "references" | "localReferences"
> & {
  why: (remote: Remote, id: string, leaf?: Leaf) => void;
  whyNot: (remote: Remote, id: string, leaf?: Leaf) => void;
  // The automation in an editor, when that is what it holds.
  automation: (uri: Uri) => string | undefined;
};

// A command without a row is about the entity at the cursor, or one to pick.
export class EntityChooser {
  private readonly current: () => Remote | undefined;
  private readonly tree: EntityTree;
  private readonly selection: EntitySelection;
  private readonly entity: ReturnType<typeof entityActions>;
  private readonly actions: ChooserActions;
  private picking?: AbortController;

  constructor(
    current: () => Remote | undefined,
    tree: EntityTree,
    selection: EntitySelection,
    entity: ReturnType<typeof entityActions>,
    actions: ChooserActions,
  ) {
    this.current = current;
    this.tree = tree;
    this.selection = selection;
    this.entity = entity;
    this.actions = actions;
  }

  cancel() {
    this.picking?.abort();
  }

  async choose(remote: Remote, mode: Mode) {
    const finding = mode === "find" || mode === "search";
    const own =
      mode === "whyNot" && window.activeTextEditor
        ? this.actions.automation(window.activeTextEditor.document.uri)
        : undefined;
    const selected = !finding && (await this.selection.read());
    if (remote !== this.current()) return;
    const catalog = await this.tree.load();
    if (
      !catalog ||
      remote !== this.current() ||
      (selected && !selected.source.current())
    )
      return;

    const found = selected
      ? await this.selection.entity(remote, selected)
      : { id: undefined };
    if (!found) return;
    const id =
      mode === "whyNot" && !found.id?.startsWith("automation.")
        ? own
        : found.id;
    if (id && catalog.entities.has(id)) return this.perform(remote, mode, id);

    const result = await this.pick(remote, mode, catalog.entities);
    if (!result || remote !== this.current()) return;
    if (result.action === "openDevice")
      return this.entity.openInHome(remote, "device", result.device);
    const { leaf, action } = result;
    if (!this.tree.leaf(leaf.id)) return;
    return action
      ? this.openPicked(remote, leaf.id, action)
      : this.perform(remote, mode, leaf.id, leaf);
  }

  // Only one picker at a time. A newer one closes the one before it.
  private async pick(
    remote: Remote,
    mode: Mode,
    entities: ReadonlyMap<string, Leaf>,
  ) {
    this.cancel();
    const controller = (this.picking = new AbortController());
    const { signal } = controller;
    try {
      const result = await this.showPicker(remote, mode, entities, signal);
      if (!signal.aborted) return result;
    } finally {
      if (this.picking === controller) this.picking = undefined;
    }
  }

  private showPicker(
    remote: Remote,
    mode: Mode,
    entities: ReadonlyMap<string, Leaf>,
    signal: AbortSignal,
  ) {
    const home = homeName(remote);
    switch (mode) {
      case "search":
        return searchHome(remote, entities, this.actions.hasFolders(), signal);
      case "find":
        return pickEntity(home, entities.values(), t("Find entity"), signal, {
          remote,
          local: this.actions.hasFolders(),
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

  // The buttons on a row in a picker.
  private openPicked(
    remote: Remote,
    id: string,
    action: NonNullable<Choice["action"]>,
  ) {
    switch (action) {
      case "definition":
        return this.entity.openDefinition(remote, id);
      case "references":
        return this.actions.references(remote, id);
      case "localReferences":
        return this.actions.localReferences(remote, id);
      case "openEntity":
        return this.entity.openInHome(remote, "entity", id);
    }
  }

  private perform(remote: Remote, mode: Mode, id: string, picked?: Leaf) {
    const { entity } = this;
    switch (mode) {
      case "find":
      case "search":
        return entity.inspect(remote, id, picked);
      case "inspect":
        return entity.inspect(remote, id);
      case "watch":
        return entity.toggleWatch(remote, id);
      case "graph":
        return entity.diagram(remote, id);
      case "xray":
        return entity.xray(remote, id);
      case "why":
      case "whyNot":
        return this.actions[mode](remote, id, this.tree.leaf(id));
    }
  }
}
