import { t } from "../../i18n.ts";

// What the person asking pretends: how things are, and what time it is.
export type Pretence = {
  state: (id: string) => boolean;
  attribute: (id: string, name: string) => boolean;
  time: boolean;
};

// A step, condition or script in the answer, with what belongs to it.
export type StepRow = {
  text: string;
  more: string[];
  rows: StepRow[];
  // Where it is in the YAML, as a path of a trace.
  path?: string;
};

export function stepRow(
  first: string,
  ...more: (string | undefined)[]
): StepRow {
  return {
    text: first,
    more: [...new Set(more.filter((one) => !!one) as string[])],
    rows: [],
  };
}

// How it is, or how it is pretended to be.
export function mark(said: string, pretended: boolean) {
  return pretended ? t("{0} (pretended)", said) : said;
}
