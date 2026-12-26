import type { Diagnostic } from "vscode";

// What a warning says is not there, named the way Spook's panel names it. Only
// a warning that means the same as a rule of the panel says so here.
export const finds = [
  "entity",
  "device",
  "area",
  "floor",
  "label",
  "action",
  "state",
  "attribute",
  "trigger_id",
] as const;
export type Finds = (typeof finds)[number];
// The panel names a state with its entity. In the text the two are apart, so
// then this says what to look for there.
export type Missing = { finds: Finds; id: string; written?: string[] };

const said = new WeakMap<Diagnostic, Missing>();

export function sayMissing(item: Diagnostic, missing: Missing) {
  said.set(item, missing);
  return item;
}

export const missingIn = (item: Diagnostic) => said.get(item);
