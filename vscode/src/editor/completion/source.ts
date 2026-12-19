import type { TextDocument } from "vscode";
import type { DocumentKind } from "../drafts/draft.ts";
import type { HomeData } from "../home/home-data.ts";

// Positions inside one automation or script are relative to its YAML slice.
// Only translate to document coordinates at the VS Code boundary.
export type CompletionSource = {
  text: string;
  start: number;
  kind?: DocumentKind;
  data?: HomeData;
  current: () => boolean;
};

export type ResolveSource = (
  doc: TextDocument,
  offset: number,
) => Promise<CompletionSource | undefined>;

export const yamlSelector = [
  { scheme: "spook" },
  { pattern: "**/*.{yaml,yml}" },
];
