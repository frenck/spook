export type GraphRow = {
  key: string;
  name: string;
  id: string;
  evidence: string;
  kind: "entity" | "device" | "dashboard";
  missing: boolean;
  source?: boolean;
};

export type GraphModel = {
  title: string;
  subtitle: string;
  notes: string[];
  back: boolean;
  inspect: boolean;
  groups: { label: string; rows: GraphRow[] }[];
};
