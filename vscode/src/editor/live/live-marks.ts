import { locale, t } from "../../i18n.ts";
import type { Indicator } from "./live-draft.ts";

// How much live feedback the editor shows. `results` keeps marks that only say a
// subscription is still connecting or waiting off the line, and in the hover.
// `off` stops observing.
export type LiveFeedback = "all" | "results" | "off";

export type LiveMarkOptions = {
  feedback: LiveFeedback;
  // The buffer holds unsaved or local changes, not what the home runs.
  local: boolean;
  file?: boolean;
  // A made-up home, which says so on every mark.
  practice?: boolean;
  // Auto leaves the OS preference to the workbench, which does not
  // expose the resolved value to extension hosts.
  reduceMotion: "on" | "off" | "auto" | undefined;
  // High contrast themes: spell out what the pass and fail icons mean.
  highContrast: boolean;
};

export type LineMark = {
  line: number;
  endLine: number;
  kind: "trigger" | "condition";
  icon?: "pass" | "fail";
  rule?: string;
  condition?: unknown;
  label?: string;
  color: "quiet" | "flash";
  highlight: boolean;
  // From when this is, once the connection is gone.
  earlier?: string;
  // Text equivalent of the mark, offered on hover where screen readers and
  // keyboard users (Show or Focus Hover) can reach it.
  description: string;
};

type TemplateMark = {
  start: number;
  end: number;
  value: string;
  earlier?: string;
};

export function liveFeedback(value: unknown): LiveFeedback {
  return value === "all" || value === "off" ? value : "results";
}

function moment(date?: Date) {
  if (!date) return;
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(locale, {
    dateStyle: today ? undefined : "medium",
    timeStyle: "short",
  });
}

// What was true then, in words that do not claim it still is.
function wording(indicator: Indicator, earlier?: string) {
  const { tone, kind, text, description } = indicator;
  if (!earlier) return { text, description };
  if (tone === "pass" || tone === "fail") {
    const past =
      tone === "pass"
        ? t("Condition passed at {0}", earlier)
        : t("Condition did not pass at {0}", earlier);
    return { text: past, description: past };
  }
  return indicator.pending
    ? {
        text: "",
        description:
          kind === "trigger" ? t("Not listening now") : t("No live verdict"),
      }
    : { text, description };
}

// Whose text this is about, when it is not what the home runs.
function origin({ practice, local, file }: LiveMarkOptions) {
  if (practice) return t("Practice") + " · ";
  if (local) return t("Draft") + " · ";
  return file ? t("File") + " · " : "";
}

export function liveMarks(
  indicators: Indicator[],
  options: LiveMarkOptions,
): { lines: LineMark[]; templates: TemplateMark[] } {
  const lines: LineMark[] = [];
  const templates: TemplateMark[] = [];
  if (options.feedback === "off") return { lines, templates };

  const from = origin(options);
  for (const indicator of indicators) {
    const { line, endLine, templateRange, tone, kind } = indicator;
    const earlier = moment(indicator.asOf);
    const { text, description: words } = wording(indicator, earlier);
    const quiet = options.feedback === "results" && indicator.pending;
    if (kind === "template") {
      if (!templateRange || quiet || !text) continue;
      const [start, end] = templateRange;
      templates.push({ start, end, value: text, earlier });
      continue;
    }

    const description = from + words;
    if (tone === "pass" || tone === "fail") {
      lines.push({
        line,
        endLine,
        kind,
        icon: tone,
        rule: indicator.rule,
        condition: indicator.condition,
        label: options.highContrast ? from + text : undefined,
        color: "quiet",
        highlight: false,
        earlier,
        description,
      });
      continue;
    }

    lines.push({
      line,
      endLine,
      kind,
      label: text && !quiet ? from + text : undefined,
      rule: indicator.rule,
      color: tone,
      highlight: tone === "flash" && options.reduceMotion === "off",
      earlier,
      description,
    });
  }

  return { lines, templates };
}
