import { domainName } from "../home/domain-names.ts";
import type { Leaf } from "./tree/inventory.ts";

const order = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});
const limit = 250;

function fold(value: string) {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
}

export function entitySearch(
  leaves: Iterable<Leaf>,
  reading: (leaf: Leaf) => string,
) {
  // Sort once. Keep aliases and registry paths in the index, but read live
  // state only when a query term isn't covered by that index.
  const rows = Array.from(leaves, (leaf) => {
    const id = fold(leaf.id);
    const name = fold(leaf.name);
    const domain = domainName(leaf.id.split(".")[0], leaf.domainTitles);
    const index = fold(
      [leaf.id, leaf.name, leaf.search, leaf.detail, domain].join(" "),
    );
    return { leaf, id, name, index };
  }).sort((a, b) => order.compare(a.name, b.name) || order.compare(a.id, b.id));

  return (query: string): Leaf[] => {
    const term = fold(query);
    if (!term) return rows.slice(0, limit).map((row) => row.leaf);
    const words = term.split(" ");
    const exact: Leaf[] = [];
    const prefix: Leaf[] = [];
    const other: Leaf[] = [];
    for (const { leaf, id, name, index } of rows) {
      if (id === term || name === term) {
        exact.push(leaf);
        if (exact.length === limit) break;
      } else if (id.startsWith(term) || name.startsWith(term)) {
        if (prefix.length < limit) prefix.push(leaf);
      } else if (other.length < limit) {
        let state: string | undefined;
        if (
          words.every(
            (word) =>
              index.includes(word) ||
              (state ??= fold(reading(leaf))).includes(word),
          )
        )
          other.push(leaf);
      }
    }
    return exact.concat(prefix, other).slice(0, limit);
  };
}
