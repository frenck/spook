import { isScalar } from "yaml";

export type Problem = {
  start: number;
  end: number;
  code: string;
  message: string;
  replacement?: string;
};

export function literal(node: unknown, text: string) {
  if (
    !isScalar(node) ||
    !node.range ||
    node.tag ||
    node.anchor ||
    typeof node.value !== "string" ||
    !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(node.value)
  )
    return;
  const quote =
    node.type === "QUOTE_SINGLE" || node.type === "QUOTE_DOUBLE" ? 1 : 0;
  const start = node.range[0] + quote;
  const end = node.range[1] - quote;
  if (text.slice(start, end) === node.value)
    return { start, end, value: node.value };
}
