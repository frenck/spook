export function accessible(...parts: (string | undefined | false)[]) {
  return { label: parts.filter(Boolean).join(", ").replaceAll(" · ", ", ") };
}
