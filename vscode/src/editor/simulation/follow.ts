import type { TextDocumentContentChangeEvent } from "vscode";

import type { AutomationRow } from "../automations/written-automations.ts";
import type { ScenarioModel } from "./model.ts";

type Change = Pick<
  TextDocumentContentChangeEvent,
  "rangeOffset" | "rangeLength" | "text"
>;

// Recognize one automation while the text around and inside it changes. Its
// place in the text comes first, then its ID or name: a formatter or a revert
// replaces the whole text at once.
export function followAutomation(first: AutomationRow, only: boolean) {
  let place: { start: number; end: number } | undefined = first;
  let id = label(first, "id");
  let alias = label(first, "alias");

  function moved(changes: readonly Change[]) {
    // Every offset counts from before the edit. Work from the end backwards.
    const ordered = [...changes].sort((a, b) => b.rangeOffset - a.rangeOffset);
    for (const { rangeOffset: from, rangeLength, text } of ordered) {
      if (!place) return;

      const until = from + rangeLength;
      if (rangeLength && from <= place.start && until >= place.end) {
        place = undefined;
        return;
      }

      // Something typed right behind it can be the next automation.
      if (from >= place.end) continue;

      const shift = text.length - rangeLength;
      let { start } = place;
      if (until <= start) start += shift;
      else if (from <= start) start = from + text.length;
      place = { start, end: until <= place.end ? place.end + shift : from };
    }
  }

  function find(rows: AutomationRow[]) {
    const here = place && nearest(rows, place);
    const same = id ? rows.filter((row) => label(row, "id") === id) : [];
    let found = here;
    if (only) found = rows[0];
    else if (same.length === 1) found = same[0];
    else if (!here && !id && alias) {
      const named = rows.filter((row) => label(row, "alias") === alias);
      if (named.length === 1) found = named[0];
    }
    if (!found) return;

    place = { start: found.start, end: found.end };
    id = label(found, "id");
    alias = label(found, "alias");
    return found.row;
  }

  return { moved, find };
}

function label({ row }: AutomationRow, key: "id" | "alias") {
  const value = row.get(key);
  return typeof value === "string" || typeof value === "number"
    ? String(value).trim() || undefined
    : undefined;
}

function nearest(rows: AutomationRow[], place: { start: number; end: number }) {
  let best: AutomationRow | undefined;
  let most = 0;
  for (const row of rows) {
    const overlap =
      Math.min(row.end, place.end) - Math.max(row.start, place.start);
    if (overlap > most) {
      best = row;
      most = overlap;
    }
  }
  return best;
}

// The chosen moment belongs to a step. Keep it there, at the same distance
// from the start of the step, when earlier steps get longer or shorter.
export function sameMoment(
  before: ScenarioModel,
  after: ScenarioModel,
  retrigger: boolean,
  at: number,
) {
  const old = spans(before, retrigger);
  const next = spans(after, retrigger);
  const span = old.find((entry) => entry.from <= at && at < entry.until);
  if (!span) {
    // The run was over by then. It still is.
    const over = at - (old.at(-1)?.until ?? 0);
    return (next.at(-1)?.until ?? 0) + over;
  }

  const target = next.find((entry) => entry.step === span.step);
  if (!target) return at;

  const length = target.until - target.from;
  const distance = at - span.from;
  return target.from + (distance < length ? distance : length / 2);
}

function spans(model: ScenarioModel, retrigger: boolean) {
  const start = retrigger ? 0 : model.hold;
  const all = model.delays.map(({ step, from, until }) => ({
    step,
    from: start + from,
    until: start + until,
  }));
  // The hold of the trigger comes before step 1.
  if (start) all.unshift({ step: 0, from: 0, until: start });
  return all.filter(({ from, until }) => until > from);
}
