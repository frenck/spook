// What a script, a blueprint or a macro asks of whatever uses it. The three
// have their own words for it: fields, inputs and arguments.
export type Contract = {
  asks: { name: string; required: boolean }[];
  // A macro that reads varargs or kwargs takes more than it names.
  anyPosition?: boolean;
  anyName?: boolean;
};

// One place that uses it, and what that place gives.
export type Call = {
  names: string[];
  positions: number;
  // Part of what it gives comes from a template, so what is missing is unknown.
  open?: boolean;
};

export type Misfit = {
  reason: "gone" | "missing" | "moved" | "extra";
  name: string;
};

type ChangedCall = { before: Contract; now: Contract; call: Call };

function find({ asks }: Contract, name: string) {
  return asks.findIndex((ask) => ask.name === name);
}

function supplied(contract: Contract, call: Call, name: string) {
  const index = find(contract, name);
  return call.names.includes(name) || (index >= 0 && index < call.positions);
}

// A value by position goes to whatever is in that place now. Only another name
// in the same place is a rename, and then the value still ends up well.
function positional({ before, now, call }: ChangedCall) {
  const result: Misfit[] = [];
  for (let index = 0; index < call.positions; index++) {
    const old = before.asks[index]?.name;
    const next = now.asks[index]?.name;
    if (old === next && old !== undefined) continue;

    if (next === undefined) {
      if (now.anyPosition) continue;
      if (old !== undefined)
        result.push({
          reason: find(now, old) < 0 ? "gone" : "moved",
          name: old,
        });
      else if (before.anyPosition) result.push({ reason: "extra", name: "" });
      continue;
    }

    if (old === undefined) continue;
    if (find(now, old) >= 0) result.push({ reason: "moved", name: old });
    else if (find(before, next) >= 0)
      result.push({ reason: "gone", name: old });
  }
  return result;
}

function named({ before, now, call }: ChangedCall) {
  return call.names
    .filter(
      (name) =>
        find(now, name) < 0 &&
        !now.anyName &&
        (find(before, name) >= 0 || before.anyName),
    )
    .map((name): Misfit => ({ reason: "gone", name }));
}

function missing({ before, now, call }: ChangedCall) {
  if (call.open) return [];
  return now.asks
    .filter(({ name, required }) => {
      if (!required || supplied(now, call, name)) return false;
      const old = before.asks[find(before, name)];
      return !old?.required || supplied(before, call, name);
    })
    .map(({ name }): Misfit => ({ reason: "missing", name }));
}

// What no longer fits because of the change. What did not fit before it is not
// the fault of the change, so that is left out.
export function newMisfits(before: Contract, now: Contract, calls: Call[]) {
  const found = new Map<string, Misfit>();
  for (const call of calls) {
    const changed = { before, now, call };
    for (const misfit of [
      ...positional(changed),
      ...named(changed),
      ...missing(changed),
    ])
      if (!found.has(misfit.name)) found.set(misfit.name, misfit);
  }
  return [...found.values()];
}
