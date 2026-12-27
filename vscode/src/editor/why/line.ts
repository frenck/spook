import { Range, type TextDocument, window } from "vscode";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { type Draft, parseDraft, render } from "../drafts/draft.ts";
import { sameContent } from "../drafts/merge-plan.ts";
import { around, closestSpan } from "../dry-run/lines.ts";
import { listOf } from "../runs/list-of.ts";
import { recordedRun } from "../runs/trace-data.ts";
import { draftSteps, traceRanges } from "../runs/trace-paths.ts";
import type { Span } from "../yaml/spans.ts";
import type { Fact } from "./facts.ts";
import type { Place } from "./story.ts";

type Config = Record<string, unknown>;
type Kind = "automation" | "script";

function parsed(text: string, kind: Kind) {
  try {
    return parseDraft(text, kind);
  } catch {
    // A draft can be halfway a change.
  }
}

// Home Assistant takes the triggers out of a group of them, one level deep.
function triggersOf(config: Config) {
  return listOf(config.triggers ?? config.trigger).flatMap((trigger) =>
    mapping(trigger) && Object.keys(trigger).join() === "triggers"
      ? listOf(trigger.triggers)
      : [trigger],
  );
}

function sameTrigger(config: Config, path: string, asked: Fact) {
  const trigger = triggersOf(config)[Number(path.split("/")[1])];
  if (!mapping(trigger)) return false;
  if ((trigger.trigger ?? trigger.platform) !== asked.platform) return false;
  return ["entity_id", "to", "from", "above", "below", "at"].every(
    (key) =>
      trigger[key] === undefined ||
      asked[key] === undefined ||
      // A template is not in the answer, only that there is one.
      asked[key] === "(a template)" ||
      JSON.stringify(trigger[key]) === JSON.stringify(asked[key]),
  );
}

// Where the step is in the YAML now, and what to say about that.
export function lineOf(
  text: string,
  original: string,
  kind: Kind,
  place: Pick<Place, "path" | "trigger" | "runId">,
  recorded?: Config,
): { span?: Span; message?: string } {
  const { path } = place;
  const now = parsed(text, kind);
  const saved = parsed(original, kind);
  if ([now, saved, recorded].some((config) => config?.use_blueprint))
    return { message: t("This uses a blueprint, so the step is in there.") };

  const steps = around(path);
  const inPlace = () => closestSpan(traceRanges(text, kind, steps), steps);
  if (place.trigger) {
    const span = now && sameTrigger(now, path, place.trigger) && inPlace();
    return span
      ? { span }
      : { message: t("That trigger is no longer the same one.") };
  }
  if (!recorded)
    return {
      message: t(
        "That run is no longer kept, so Spook cannot tell which step it was.",
      ),
    };

  const span =
    now && sameContent(recorded, now)
      ? inPlace()
      : closestSpan(draftSteps(render(recorded), text, kind, steps), steps);
  const changed = !saved || !sameContent(recorded, saved);
  if (span)
    return {
      span,
      message: changed
        ? t("It was saved after that run. This step is still the same.")
        : undefined,
    };
  if (changed)
    return {
      message: t(
        "It was saved after that run, and that step changed or moved.",
      ),
    };
  return {
    message:
      text === original
        ? t("Spook could not find that step in the YAML.")
        : t("That step changed or moved in your draft."),
  };
}

async function recordedConfig(remote: Remote, kind: Kind, place: Place) {
  const { key, runId } = place;
  if (!key || !runId) return;
  // Without the run lineOf() says that it is no longer kept.
  const value = await remote.client
    .request("trace/get", { domain: kind, item_id: key, run_id: runId })
    .catch(() => undefined);
  return recordedRun(value, kind, key, runId)?.config;
}

// Opens the automation or script the way the Home view does, at the step.
export async function showLine(
  remote: Remote,
  place: Place,
  valid: () => boolean,
  // Gives the draft it opened. For YAML in a file there is none, and it went
  // to the definition there.
  open: (remote: Remote, place: Place) => Promise<TextDocument | undefined>,
  lookup: (doc: TextDocument) => Draft | undefined,
) {
  const kind = place.id.startsWith("script.") ? "script" : "automation";
  const recorded = await recordedConfig(remote, kind, place);
  if (!valid()) return;
  const doc = await open(remote, place);
  const draft = doc && lookup(doc);
  if (!draft || !valid()) return;

  const { span, message } = lineOf(
    doc.getText(),
    draft.original ?? doc.getText(),
    kind,
    place,
    recorded,
  );
  if (span) {
    const start = doc.positionAt(span.start);
    await window.showTextDocument(doc, {
      preview: false,
      selection: new Range(start, start),
    });
  }
  if (message && valid()) void window.showInformationMessage(message);
}
