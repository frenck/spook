import type { DocumentKind } from "../drafts/draft.ts";
import { findLosses, newLosses, type Loss, type LossKind } from "./losses.ts";

export type RoundTripReview = {
  losses: Loss[];
  // One sentence for the prompt itself.
  message: string;
  // The lines involved, for the detail of a modal prompt.
  detail: string;
};

const NAMES: Record<LossKind, [string, string]> = {
  comment: ["comment", "comments"],
  anchor: ["anchor", "anchors"],
  directive: ["YAML directive", "YAML directives"],
};

const LISTED = 5;

// Review only what this publish newly drops. The base is the text that was
// last published or opened: whatever it already lost was either never stored
// or already reviewed, and repeating that on every save teaches people to
// ignore the prompt.
export function reviewRoundTrip(
  submitted: string,
  options: {
    kind: DocumentKind;
    base?: string;
  },
): RoundTripReview | undefined {
  const { kind, base } = options;

  const losses = newLosses(
    findLosses(submitted),
    base === undefined ? [] : findLosses(base),
  );
  return summarize(losses, kind);
}

export function summarize(
  losses: Loss[],
  kind: DocumentKind,
): RoundTripReview | undefined {
  if (!losses.length) return undefined;

  return {
    losses,
    message: `Home Assistant stores this ${kind} without ${count(losses)}.`,
    detail: describe(losses),
  };
}

function count(losses: Loss[]) {
  const parts = (Object.keys(NAMES) as LossKind[]).flatMap((kind) => {
    const total = losses.filter((loss) => loss.kind === kind).length;
    if (!total) return [];

    const [one, many] = NAMES[kind];
    return [total === 1 ? `1 ${one}` : `${total} ${many}`];
  });

  return parts.length > 1
    ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`
    : parts[0];
}

function describe(losses: Loss[]) {
  const lines = losses
    .slice(0, LISTED)
    .map((loss) => `Line ${loss.line + 1}: ${shorten(loss.text)}`);
  if (losses.length > LISTED)
    lines.push(`… and ${losses.length - LISTED} more`);

  lines.push(
    "",
    "They stay in this editor until it is reopened. Values are saved unchanged.",
  );
  return lines.join("\n");
}

function shorten(text: string) {
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}
