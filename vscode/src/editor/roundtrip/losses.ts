import { Lexer } from "yaml";

// Home Assistant receives a managed object as plain data and renders it again
// when anyone opens it. Values survive that round trip; anything that is not
// data does not. Quoting, block styles and indentation are not counted: they
// change the spelling only, and warning about them would be pure noise.
export type LossKind = "comment" | "anchor" | "directive";

export type Loss = {
  kind: LossKind;
  // Zero-based, to match VS Code positions.
  line: number;
  text: string;
  // Whitespace and position do not matter, so moving or re-indenting a comment
  // never turns it into a new loss.
  fingerprint: string;
};

// The lexer marks structure with control characters that are not in the source.
const CONTROL = new Set(["\x02", "\x18", "\x1f"]);

export function findLosses(text: string): Loss[] {
  const losses: Loss[] = [];
  let line = 0;

  for (const token of new Lexer().lex(text)) {
    if (CONTROL.has(token)) continue;

    const kind = lossKind(token);
    if (kind) {
      const spelled = token.trim();
      losses.push({
        kind,
        line,
        text: spelled,
        fingerprint: `${kind}:${normalize(kind, spelled)}`,
      });
    }

    line += lineBreaks(token);
  }

  return losses;
}

function lossKind(token: string): LossKind | undefined {
  switch (token[0]) {
    case "#":
      return "comment";
    case "&":
      return "anchor";
    case "%":
      return "directive";
    default:
      return undefined;
  }
}

function normalize(kind: LossKind, spelled: string) {
  const content = kind === "comment" ? spelled.slice(1) : spelled;
  return content.trim().replace(/\s+/g, " ");
}

function lineBreaks(token: string) {
  let count = 0;
  for (let index = 0; index < token.length; index++) {
    if (token[index] === "\n") count++;
    // A lone carriage return still ends a line in YAML.
    else if (token[index] === "\r" && token[index + 1] !== "\n") count++;
  }
  return count;
}

// What the submitted text loses that the base did not already lose. Counted as
// a multiset: a second copy of an existing comment is still something new.
export function newLosses(submitted: Loss[], base: Loss[] = []) {
  const known = new Map<string, number>();
  for (const loss of base)
    known.set(loss.fingerprint, (known.get(loss.fingerprint) ?? 0) + 1);

  return submitted.filter((loss) => {
    const remaining = known.get(loss.fingerprint) ?? 0;
    if (!remaining) return true;

    known.set(loss.fingerprint, remaining - 1);
    return false;
  });
}
