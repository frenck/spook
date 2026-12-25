import { DataTransferItem, type TreeDragAndDropController } from "vscode";

import { can } from "../../../protocol/capabilities.ts";
import type {
  ExplorerCategory,
  ExplorerFile,
  ExplorerFolder,
} from "../explorer-model.ts";

const mime = "application/vnd.code.tree.spook.home";
type Node = ExplorerFile | ExplorerFolder | ExplorerCategory;
type Destination = { id: string; name: string } | null;

function parent(root: ExplorerFolder, file: ExplorerFile) {
  if (
    root.unavailable ||
    root.kind === "dashboard" ||
    root.kind === "scene" ||
    root.kind !== file.ref.kind ||
    root.remote !== file.remote ||
    !can(root.remote, "editor.change_category")
  )
    return;
  if (root.children.includes(file)) return root;
  return root.categories.find(
    (group) =>
      group.scope === root.kind &&
      group.remote === root.remote &&
      group.children.includes(file),
  );
}

export function categoryDrag(
  roots: () => ExplorerFolder[],
  move: (file: ExplorerFile, destination: Destination) => Promise<void>,
  enabled: () => boolean = () => true,
): TreeDragAndDropController<Node> {
  // A cancelled drag must not keep an old tree or its connection alive.
  let pending:
    | {
        handle: string;
        root: WeakRef<ExplorerFolder>;
        file: WeakRef<ExplorerFile>;
        source: WeakRef<ExplorerFolder | ExplorerCategory>;
      }
    | undefined;

  return {
    dragMimeTypes: [mime],
    dropMimeTypes: [mime],
    handleDrag(nodes, transfer, token) {
      pending = undefined;
      if (!enabled() || token.isCancellationRequested || nodes.length !== 1)
        return;
      const [file] = nodes;
      if (!("ref" in file)) return;
      for (const root of roots()) {
        const source = parent(root, file);
        if (!source) continue;
        const handle = crypto.randomUUID();
        pending = {
          handle,
          root: new WeakRef(root),
          file: new WeakRef(file),
          source: new WeakRef(source),
        };
        transfer.set(mime, new DataTransferItem(handle));
        return;
      }
    },
    handleDrop(target, transfer, token) {
      if (!enabled()) {
        pending = undefined;
        return;
      }
      if (!pending || transfer.get(mime)?.value !== pending.handle) return;
      const root = pending.root.deref();
      const file = pending.file.deref();
      const source = pending.source.deref();
      pending = undefined;
      if (
        token.isCancellationRequested ||
        !target ||
        !root ||
        !file ||
        !roots().includes(root) ||
        "ref" in target ||
        target.remote !== root.remote
      )
        return;
      if (!source || source !== parent(root, file) || source === target) return;
      if (target === root) return move(file, null);
      if (
        target.kind !== "category" ||
        target.scope !== root.kind ||
        !root.categories.includes(target)
      )
        return;
      return move(file, { id: target.id, name: target.label });
    },
  };
}
