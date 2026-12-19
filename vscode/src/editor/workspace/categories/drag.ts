import { DataTransferItem, type TreeDragAndDropController } from "vscode";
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
    root.kind !== file.ref.kind ||
    root.remote !== file.remote ||
    !root.remote.client.result.capabilities.includes("editor.change_category")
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
): TreeDragAndDropController<Node> {
  // A cancelled drag must not keep an old tree or its connection alive.
  let pending:
    | {
        handle: string;
        root: WeakRef<ExplorerFolder>;
        file: WeakRef<ExplorerFile>;
      }
    | undefined;

  return {
    dragMimeTypes: [mime],
    dropMimeTypes: [mime],
    handleDrag(nodes, transfer, token) {
      pending = undefined;
      if (token.isCancellationRequested || nodes.length !== 1) return;
      const [file] = nodes;
      if (!("ref" in file)) return;
      const root = roots().find((node) => parent(node, file));
      if (!root) return;
      const handle = crypto.randomUUID();
      pending = { handle, root: new WeakRef(root), file: new WeakRef(file) };
      transfer.set(mime, new DataTransferItem(handle));
    },
    handleDrop(target, transfer, token) {
      if (!pending || transfer.get(mime)?.value !== pending.handle) return;
      const root = pending.root.deref();
      const file = pending.file.deref();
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
      const source = parent(root, file);
      if (!source || source === target) return;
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
