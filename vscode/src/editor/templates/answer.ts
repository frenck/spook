import { t } from "../../i18n.ts";
import { isEntityId, mapping } from "../../protocol/values.ts";

// Home Assistant stops a template that takes longer. In seconds.
export const limit = 2;

// How to ask what a template comes out to.
export function renderRequest(
  template: string,
  variables?: Record<string, unknown>,
) {
  return {
    template,
    ...(variables && { variables }),
    strict: true,
    report_errors: true,
    timeout: limit,
  };
}

// What makes the result of a template change.
export type Listeners = {
  all: boolean;
  entities: string[];
  domains: string[];
  time: boolean;
};

export type RenderOutcome =
  | { result: unknown; listeners?: Listeners }
  // Home Assistant says what is wrong with the template.
  | { error: string };

export type Answer =
  | RenderOutcome
  // Home Assistant did not take it, or stopped it.
  | { refused: unknown };

const isDomain = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z0-9_]+$/.test(value);

function listenersOf(value: unknown): Listeners | undefined {
  if (!mapping(value)) return;
  const { all, entities, domains, time } = value;
  if (
    typeof all !== "boolean" ||
    typeof time !== "boolean" ||
    !Array.isArray(entities) ||
    !Array.isArray(domains) ||
    !entities.every(isEntityId) ||
    !domains.every(isDomain)
  )
    return;
  return { all, entities, domains, time };
}

// What an event says. A warning is no answer: the result still comes.
export function answerOf(event: unknown): RenderOutcome | undefined {
  if (!mapping(event)) return;
  if (typeof event.error === "string")
    return event.level === "WARNING" ? undefined : { error: event.error };
  if (!("result" in event)) return;
  const listeners = listenersOf(event.listeners);
  return { result: event.result, ...(listeners && { listeners }) };
}

function few(names: string[], most: number) {
  const rest = names.length - most;
  return (
    names.slice(0, most).join(", ") +
    (rest > 0 ? " " + t("and {0} more", rest) : "")
  );
}

// What a template listens to, in words. With at most so many names in a row.
export function listenerRows(
  { all, entities, domains, time }: Listeners,
  most: number,
) {
  const rows: string[] = [];
  if (all) rows.push(t("All entity states"));
  else {
    if (entities.length) rows.push(t("Entities · {0}", few(entities, most)));
    if (domains.length) rows.push(t("Domains · {0}", few(domains, most)));
  }
  if (time) rows.push(t("Time · every minute"));
  return rows;
}
