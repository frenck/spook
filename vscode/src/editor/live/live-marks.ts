import { t } from "../../i18n.ts";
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
  // Text equivalent of the mark, offered on hover where screen readers and
  // keyboard users (Show or Focus Hover) can reach it.
  description: string;
};

export type TemplateMark = {
  start: number;
  end: number;
  value: string;
};

export function liveFeedback(value: unknown): LiveFeedback {
  return value === "all" || value === "off" ? value : "results";
}

export function liveMarks(
  indicators: Indicator[],
  options: LiveMarkOptions,
): { lines: LineMark[]; templates: TemplateMark[] } {
  const lines: LineMark[] = [];
  const templates: TemplateMark[] = [];
  if (options.feedback === "off") return { lines, templates };

  for (const indicator of indicators) {
    const { line, endLine, templateRange, tone, text, kind } = indicator;
    const quiet = options.feedback === "results" && indicator.pending;
    if (kind === "template") {
      if (!templateRange || quiet) continue;
      const [start, end] = templateRange;
      templates.push({ start, end, value: text });
      continue;
    }

    const draft = options.local
      ? t("Draft") + " · "
      : options.file
        ? t("File") + " · "
        : "";
    const description = draft + indicator.description;
    if (tone === "pass" || tone === "fail") {
      lines.push({
        line,
        endLine,
        kind,
        icon: tone,
        rule: indicator.rule,
        condition: indicator.condition,
        label: options.highContrast ? draft + text : undefined,
        color: "quiet",
        highlight: false,
        description,
      });
      continue;
    }

    lines.push({
      line,
      endLine,
      kind,
      label: text && !quiet ? draft + text : undefined,
      rule: indicator.rule,
      color: tone,
      highlight: tone === "flash" && options.reduceMotion === "off",
      description,
    });
  }

  return { lines, templates };
}
