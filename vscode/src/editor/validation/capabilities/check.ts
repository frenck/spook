import { t } from "../../../i18n.ts";
import { mapping } from "../../../protocol/values.ts";
import { fieldsOf } from "../../completion/action-fields.ts";
import { hasEntityOptions } from "../../completion/entity-options.ts";
import { numberTarget } from "../../completion/number-target.ts";
import type { ValidationSection } from "../../configuration/sections.ts";
import { actionMetadata } from "../../home/action-catalog.ts";
import { whileTyping } from "../../home/cache.ts";
import type { Entity } from "../../home/entities.ts";
import type { HomeData } from "../../home/home-data.ts";
import { entityMatch, fieldMatch } from "../../targets/entity-filter.ts";
import { type Call, collectCalls, type Comparison } from "./calls.ts";
import { optionProblem } from "./options.ts";
import { stateProblems } from "./states.ts";
import { targetMismatch } from "./target.ts";

type Issue = {
  code:
    | "condition.state"
    | "action.target"
    | "action.feature"
    | "action.option"
    | "action.range";
  start: number;
  end: number;
  message: string;
  replacements: string[];
};

function checkFields(
  call: Call,
  services: unknown,
  entities: Entity[],
  issues: Issue[],
) {
  const metadata = fieldsOf(services, call.action);
  for (const { name, start, end, value } of call.fields) {
    const field = metadata.get(name);
    if (!field) continue;
    // Color conversions and zero brightness can work across light modes.
    const filter = field.filter;
    if (
      mapping(filter) &&
      filter.supported_features &&
      entities.every((entity) => fieldMatch(filter, entity) === "no")
    ) {
      const who =
        entities.length === 1 ? entities[0].name || entities[0].id : undefined;
      issues.push({
        code: "action.feature",
        start,
        end,
        replacements: [],
        message: who
          ? t(
              "{0} does not advertise support for “{1}” in {2}.",
              who,
              name,
              call.action,
            )
          : t(
              "None of the selected entities advertise support for “{0}” in {1}.",
              name,
              call.action,
            ),
      });
      continue;
    }
    if (value?.number !== undefined) {
      const range = numberTarget(call.action, name, entities);
      if (range && (value.number < range.min || value.number > range.max)) {
        const subject =
          entities.length === 1 ? entities[0].id : t("all selected entities");
        const unit = range.unit ? " " + range.unit : "";
        issues.push({
          code: "action.range",
          start: value.start,
          end: value.end,
          message: t(
            "Choose a value from {0} to {1}{2} for {3}.",
            range.min,
            range.max,
            unit,
            subject,
          ),
          replacements: [],
        });
      }
      continue;
    }
    if (!value || !hasEntityOptions(call.action, name)) continue;
    const problem = optionProblem(call.action, name, value, entities);
    if (problem)
      issues.push({
        code: "action.option",
        start: value.start,
        end: value.end,
        ...problem,
      });
  }
}

export async function checkCapabilities(
  sections: readonly ValidationSection[],
  data: HomeData,
  cancelled: () => boolean,
  observe?: (entities: Entity[]) => void,
): Promise<Issue[]> {
  if (cancelled()) return [];
  const comparisons: Comparison[] = [];
  const steps = sections
    .filter((section) => section.text.includes("entity_id"))
    .flatMap((section) => collectCalls(section, comparisons));
  if (!steps.length && !comparisons.length) return [];
  const catalog = steps.length
    ? await data.actions().catch(() => undefined)
    : undefined;
  if (cancelled()) return [];
  const selected = steps.filter(({ action }) => {
    const target = actionMetadata(catalog?.services, action)?.target;
    return (
      mapping(target) &&
      target.entity &&
      !target.device &&
      !action.startsWith("homeassistant.")
    );
  });
  if (!selected.length && !comparisons.length) return [];
  const [states, registry] = await Promise.all([
    data.entities(whileTyping),
    data.targets(),
  ]);
  if (cancelled()) return [];
  const byId = new Map<string, Entity | undefined>();
  for (const state of states)
    byId.set(state.id, byId.has(state.id) ? undefined : state);
  const watched = new Set<Entity>();
  const issues: Issue[] = [];
  for (const comparison of comparisons) {
    const entity = byId.get(comparison.id);
    if (!entity || registry?.lookup("entity", entity.id)?.disabled) continue;
    watched.add(entity);
    issues.push(...stateProblems(comparison, entity));
  }
  for (const call of selected) {
    const selector = actionMetadata(catalog?.services, call.action)?.target;
    const entities = new Set<Entity>();
    let complete = true;
    for (const target of call.targets) {
      const state = byId.get(target.id);
      const entry = registry?.lookup("entity", target.id);
      if (
        !state ||
        entry?.disabled ||
        entry?.integrations?.includes("group") ||
        target.id.startsWith("group.")
      ) {
        complete = false;
        continue;
      }
      watched.add(state);
      if (!state.state || ["unknown", "unavailable"].includes(state.state)) {
        complete = false;
        continue;
      }
      if (entityMatch(selector, state, entry) !== "yes") {
        complete = false;
        const message = targetMismatch(call.action, selector, state, entry);
        if (message)
          issues.push({
            code: "action.target",
            start: target.start,
            end: target.end,
            message,
            replacements: [],
          });
      }
      entities.add(state);
    }
    if (complete && entities.size)
      checkFields(call, catalog?.services, [...entities], issues);
  }
  observe?.([...watched]);
  return issues;
}
