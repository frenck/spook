import { countText, locale, t } from "../../i18n.ts";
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
  comment: ["{0} comment", "{0} comments"],
  anchor: ["{0} anchor", "{0} anchors"],
  directive: ["{0} YAML directive", "{0} YAML directives"],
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
    message: t(
      "Home Assistant stores this {0} without {1}.",
      t(kind),
      count(losses),
    ),
    detail: describe(losses),
  };
}

function count(losses: Loss[]) {
  const parts = (Object.keys(NAMES) as LossKind[]).flatMap((kind) => {
    const total = losses.filter((loss) => loss.kind === kind).length;
    if (!total) return [];

    const [one, many] = NAMES[kind];
    return [countText(total, one, many)];
  });

  return new Intl.ListFormat(locale, { style: "long" }).format(parts);
}

function describe(losses: Loss[]) {
  const lines = losses
    .slice(0, LISTED)
    .map((loss) => t("Line {0}: {1}", loss.line + 1, shorten(loss.text)));
  if (losses.length > LISTED)
    lines.push(t("… and {0} more", losses.length - LISTED));

  lines.push(
    "",
    t(
      "They stay in this editor until it is reopened. Values are saved unchanged.",
    ),
  );
  return lines.join("\n");
}

function shorten(text: string) {
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}
