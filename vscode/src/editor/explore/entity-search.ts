import { compareNames } from "../../i18n.ts";
import { domainName } from "../home/domain-names.ts";
import type { Leaf } from "./tree/inventory.ts";

export const pickerLimit = 250;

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
  }).sort(
    (a, b) =>
      compareNames(a.leaf.name, b.leaf.name) ||
      compareNames(a.leaf.id, b.leaf.id),
  );

  type Row = (typeof rows)[number];
  return (query: string) => {
    const term = fold(query);
    const words = term.split(" ");
    const exact: Row[] = [];
    const prefix: Row[] = [];
    const other: Row[] = [];
    const nearby: Row[] = [];
    let more = false;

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
        if (exact.length === pickerLimit) {
          more = true;
          break;
        }
        exact.push(row);
      } else if (row.id.startsWith(term) || row.name.startsWith(term)) {
        if (prefix.length < pickerLimit) prefix.push(row);
        else {
          more = true;
          if (!term) break;
        }
      } else if (exact.length + prefix.length + other.length < pickerLimit) {
        // Later exact and prefix hits can still displace earlier rows. Once
        // full, no lower-ranked match can enter the live subscription.
        if (matches(row)) other.push(row);
        // Keep scoped searches like "kitchen unavailable" live even when
        // all the kitchen lights are currently online.
        else if (
          words.length > 1 &&
          nearby.length < pickerLimit &&
          oneMissingWord(row.index)
        )
          nearby.push(row);
      } else if (!more) {
        // The list is full. Look on until one match shows there is more.
        more = matches(row);
      }
    }
    // Hold the subscription steady until the query changes. Otherwise an
    // entity leaving the results could never reappear on its next update.
    const found = exact.concat(prefix, other);
    const candidates = found.concat(nearby).slice(0, pickerLimit);
    return {
      more: more || found.length > pickerLimit,
      catalogSize: rows.length,
      follow: candidates.map((row) => row.leaf),
      results: () => candidates.filter(matches).map((row) => row.leaf),
    };
  };
}
