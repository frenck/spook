import type { Scalar } from "yaml";

export function quoteOf({ type }: Scalar) {
  if (type === "QUOTE_SINGLE") return "'";
  return type === "QUOTE_DOUBLE" ? '"' : "";
}
