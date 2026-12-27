import type { Span } from "../../yaml/spans.ts";
export type Section = {
  domain: string;
  node: unknown;
  text: string;
  named?: string;
};

export type KeySuggestion = {
  key: string;
  description: string;
  // Its value is an ID that nobody has to think of.
  isId?: boolean;
};

export type Analysis = {
  symbols: (Span & { label: string; detail?: string })[];
  issues: (Span & { message: string; replacement?: string })[];
  fields: (Span & { label: string; description: string })[];
  values?: (offset: number) =>
    | (Span & {
        key: string;
        quote: string;
        items: { label: string; insert: string }[];
      })
    | undefined;
  suggestions: (offset: number) => KeySuggestion[];
};
