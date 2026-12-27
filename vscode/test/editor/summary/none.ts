import type { SummaryAbove } from "../../../src/editor/summary/above.ts";

// For tests about something else than the lines above a difference.
export const noSummary: SummaryAbove = { prepare: async () => () => {} };
