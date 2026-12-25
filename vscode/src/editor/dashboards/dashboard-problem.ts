import { isScalar } from "yaml";

import { textRange } from "../yaml/text-range.ts";

export type Problem = {
  start: number;
  end: number;
  code: string;
  message: string;
  replacement?: string;
};

// A name that somebody wrote right here, and where it is.
export function literal(node: unknown, text: string) {
  if (
    !isScalar(node) ||
    node.tag ||
    node.anchor ||
    typeof node.value !== "string" ||
    !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(node.value)
  )
    return;
  const range = textRange(text, node);
  if (range) return { ...range, value: node.value };
}
