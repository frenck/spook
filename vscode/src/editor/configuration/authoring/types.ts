export type Section = {
  domain: string;
  node: unknown;
  text: string;
  named?: string;
};

type Span = { start: number; end: number };
export type Analysis = {
  symbols: (Span & { label: string; detail?: string })[];
  issues: (Span & { message: string })[];
  fields: (Span & { label: string; description: string })[];
  suggestions: (offset: number) => { key: string; description: string }[];
};
