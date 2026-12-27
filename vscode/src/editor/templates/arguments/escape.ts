// The surrounding Jinja and YAML delimiters stay in the document. Escape
// the argument for the inner string first, then for the YAML scalar.
export function argumentText(
  value: string,
  quote: string,
  yamlQuote: string | undefined,
): string | undefined {
  if (
    (quote !== "'" && quote !== '"') ||
    /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)
  )
    return;
  const inner = value.replaceAll("\\", "\\\\").replaceAll(quote, "\\" + quote);
  if (yamlQuote === "'") return inner.replaceAll("'", "''");
  if (yamlQuote === '"') return inner.replace(/["\\]/g, "\\$&");
  if (yamlQuote === undefined) {
    // Plain YAML can interpret these as a mapping or comment. Jinja reads
    // the same hex escapes in a block scalar.
    return inner.replaceAll(": ", "\\x3a ").replaceAll(" #", " \\x23");
  }
}
