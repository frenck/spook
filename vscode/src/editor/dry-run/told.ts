import { t } from "../../i18n.ts";

// What somebody pretends: how things are, and what time it is.
export type Pretended = {
  state: (id: string) => boolean;
  attribute: (id: string, name: string) => boolean;
  time: boolean;
};

export type Told = {
  text: string;
  more: string[];
  rows: Told[];
  // Where it is in the YAML, as a path of a trace.
  path?: string;
};

export function told(first: string, ...more: (string | undefined)[]): Told {
  return {
    text: first,
    more: [...new Set(more.filter((one) => !!one) as string[])],
    rows: [],
  };
}

// How it is, or how somebody pretends it is.
export function mark(said: string, pretended: boolean) {
  return pretended ? t("{0} (pretended)", said) : said;
}
