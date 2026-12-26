import { CST, Lexer } from "yaml";

import { t } from "../../i18n.ts";

// Home Assistant receives a managed object as plain data and renders it again
// when a person opens it. Values survive that round trip; anything that is not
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

function* losses(text: string) {
  let start = 0,
    line = 0,
    scalar = false;
  for (const token of new Lexer().lex(text.replace(/\r(?!\n)/g, "\n"))) {
    if (!scalar && CONTROL.has(token)) {
      scalar = token === CST.SCALAR;
      continue;
    }
    const kind = scalar ? undefined : lossKind(token);
    if (kind) yield { kind, start, line, text: token.trimEnd() };
    line += lineBreaks(token);
    start += token.length;
    scalar = false;
  }
}

export type ManagedComment = {
  start: number;
  end: number;
  line: number;
  text: string;
};

export function* managedComments(text: string): Generator<ManagedComment> {
  for (const { kind, start, line, text: spelled } of losses(text))
    if (kind === "comment")
      yield { start, end: start + spelled.length, line, text: spelled };
}

export function findLosses(text: string): Loss[] {
  return Array.from(losses(text), ({ kind, line, text }) => ({
    kind,
    line,
    text,
    fingerprint: kind + ":" + normalize(kind, text),
  }));
}

// A comment that can move to a place Home Assistant does keep.
export const noteCode = "roundtrip.note";

const warnings: Record<LossKind, string> = {
  comment: t(
    "Home Assistant discards this comment and the original YAML formatting when you save.",
  ),
  anchor: t("Home Assistant saves the value without this YAML anchor."),
  directive: t("Home Assistant discards this YAML directive when you save."),
};

// The comment preference applies only to diagnostics. Save review still
// checks every loss through findLosses, including newly added comments. The
// parts that say more about a comment themselves come in the order of the text.
export function managedLossWarnings(
  text: string,
  showComments = true,
  elsewhere: { start: number; end: number }[] = [],
) {
  const result = [];
  let next = 0;
  for (const { kind, start, text: token } of losses(text)) {
    if (kind === "comment") {
      if (!showComments) continue;
      while (next < elsewhere.length && elsewhere[next].end <= start) next++;
      if (next < elsewhere.length && elsewhere[next].start <= start) continue;
    }
    result.push({
      start,
      end: start + token.length,
      message: warnings[kind],
      code: "roundtrip." + kind,
    });
  }
  return result;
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
