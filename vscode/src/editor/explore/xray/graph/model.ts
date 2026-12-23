import type { Coverage, SideName } from "../relationships.ts";

export type GraphRow = {
  key: string;
  name: string;
  id: string;
  evidence: string;
  kind: "entity" | "device" | "dashboard";
  missing: boolean;
  source?: boolean;
};

export type GraphSide = {
  groups: { label: string; rows: GraphRow[] }[];
  notes: string[];
  coverage: Coverage;
  retry: boolean;
};

// How somebody left a page, for when they come back to it.
export type GraphView = { query: string; scroll: number; key?: string };

export type GraphModel = Record<SideName, GraphSide> & {
  title: string;
  subtitle: string;
  back: boolean;
  inspect: boolean;
  // Spook's own panel can show the same item.
  panel: boolean;
  view?: GraphView;
};
