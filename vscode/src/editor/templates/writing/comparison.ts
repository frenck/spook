import type { Limits } from "../../target-insertion/entity-first/states.ts";

// A number between its limits, or on the one side of the only limit there is.
export function comparison(number: string, { above, below }: Limits) {
  if (above !== undefined && below !== undefined)
    return `${above} < ${number} < ${below}`;
  if (above !== undefined) return `${number} > ${above}`;
  if (below !== undefined) return `${number} < ${below}`;
}
