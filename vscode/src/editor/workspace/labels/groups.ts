import { compareText } from "../../../i18n.ts";
import type {
  ExplorerCategory,
  ExplorerFile,
  ExplorerFolder,
} from "../explorer-model.ts";

function byName(a: ExplorerFile, b: ExplorerFile) {
  return compareText(a.label, b.label) || compareText(a.ref.id, b.ref.id);
}

// Labels are display names from the ownership catalog. The group is local
// to this view and must never be treated as a Home Assistant category ID.
export function groupByLabel(roots: ExplorerFolder[]): ExplorerFolder[] {
  return roots.map((root) => {
    if (root.kind === "dashboard" || root.kind === "scene") return root;

    const files = new Map<string, ExplorerFile>();
    for (const file of root.children) files.set(file.ref.id, file);
    for (const category of root.categories)
      for (const file of category.children) files.set(file.ref.id, file);

    const groups = new Map<string, ExplorerCategory>();
    const children: ExplorerFile[] = [];
    for (const file of [...files.values()].sort(byName)) {
      const labels = new Set(
        file.labels?.map((label) => label.trim()).filter(Boolean),
      );
      if (!labels.size) children.push({ ...file });
      for (const label of labels) {
        let group = groups.get(label);
        if (!group) {
          group = {
            kind: "category",
            scope: root.kind,
            remote: root.remote,
            id: "label:" + root.kind + ":" + label,
            label,
            children: [],
          };
          groups.set(label, group);
        }
        const entry = { ...file, labelGroup: group.id };
        group.children.push(entry);
      }
    }
    const categories = [...groups.values()].sort((a, b) =>
      compareText(a.label, b.label),
    );
    return { ...root, count: files.size, categories, children };
  });
}
