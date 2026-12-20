type PhraseToken = {
  kind: "list" | "rule";
  name: string;
  start: number;
  end: number;
  closed: boolean;
};

const identifier = /^[\p{L}\p{M}\p{N}_-]+$/u;

// Offsets refer to the original scalar content. Only the name is replaced,
// keeping the surrounding phrase and any slot alias intact.
export function phraseToken(
  text: string,
  offset: number,
): PhraseToken | undefined {
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return;
  for (let i = 0; i < offset; i++) {
    const char = text[i];
    if (char === "\\") {
      i++;
      continue;
    }
    if (char !== "{" && char !== "<") continue;
    if (char === "{" && text[i + 1] === "{") {
      const close = text.indexOf("}}", i + 2);
      if (close < 0) return;
      i = close + 1;
      continue;
    }
    const list = char === "{";
    const closer = list ? "}" : ">";
    let close = -1;
    let depth = 1;
    for (let j = i + 1; j < text.length; j++) {
      if (text[j] === "\\") j++;
      else if (text[j] === char) depth++;
      else if (text[j] === closer && --depth === 0) {
        close = j;
        break;
      }
    }
    if (close >= 0 && close < offset) {
      i = close;
      continue;
    }
    const capture = list && text[i + 1] === "@";
    const start = i + (capture ? 2 : 1);
    const body = text.slice(start, close < 0 ? text.length : close);
    const [name, slot, ...extra] = body.split(":");
    const end = start + name.length;
    if (offset < start || offset > end || (name && !identifier.test(name)))
      return;
    if (
      slot !== undefined &&
      (!list ||
        capture ||
        !name ||
        close < 0 ||
        extra.length ||
        !identifier.test(slot.replace(/^@/, "")) ||
        // Hassil tests inline ranges only when a slot is present.
        /^\p{Nd}+..\p{Nd}+(?:,\p{Nd}+)?$/u.test(name))
    )
      return;
    return {
      kind: list ? "list" : "rule",
      name,
      start,
      end,
      closed: close >= 0,
    };
  }
}
