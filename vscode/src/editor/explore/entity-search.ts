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

  type Row = (typeof rows)[number];
  return (query: string) => {
    const term = fold(query);
    const words = term.split(" ");
    const exact: Row[] = [];
    const prefix: Row[] = [];
    const other: Row[] = [];
    const nearby: Row[] = [];

    function matches({ index, leaf }: Row) {
      let state: string | undefined;
      return words.every(
        (word) =>
          index.includes(word) ||
          (state ??= fold(reading(leaf))).includes(word),
      );
    }

    function oneMissingWord(index: string) {
      let missing = false;
      for (const word of words) {
        if (index.includes(word)) continue;
        if (missing) return false;
        missing = true;
      }
      return missing;
    }

    for (const row of rows) {
      if (row.id === term || row.name === term) {
        exact.push(row);
        if (exact.length === limit) break;
      } else if (row.id.startsWith(term) || row.name.startsWith(term)) {
        if (prefix.length < limit) prefix.push(row);
        if (!term && prefix.length === limit) break;
      } else if (exact.length + prefix.length + other.length < limit) {
        // Later exact and prefix hits can still displace earlier rows. Once
        // full, no lower-ranked match can enter the live subscription.
        if (matches(row)) other.push(row);
        // Keep scoped searches like "kitchen unavailable" live even when
        // all the kitchen lights are currently online.
        else if (
          words.length > 1 &&
          nearby.length < limit &&
          oneMissingWord(row.index)
        )
          nearby.push(row);
      }
    }
    // Hold the subscription steady until the query changes. Otherwise an
    // entity leaving the results could never reappear on its next update.
    const candidates = exact.concat(prefix, other, nearby).slice(0, limit);
    return {
      catalogSize: rows.length,
      follow: candidates.map((row) => row.leaf),
      results: () => candidates.filter(matches).map((row) => row.leaf),
    };
  };
}
