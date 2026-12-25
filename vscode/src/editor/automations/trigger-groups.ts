import { countText, t } from "../../i18n.ts";
import { optionItem } from "../completion/completion-items.ts";
import { type Section, sectionMapping } from "../configuration/sections.ts";
import { compact, type HoverCard } from "../hover/hover-card.ts";
import { mappedTriggerIds, type TriggerId, triggerIds } from "./trigger-ids.ts";

type TriggerGroup = {
  id: string;
  definitions: TriggerId[];
  references: TriggerId[];
};

export function triggerGroups(entries: TriggerId[]) {
  const groups = new Map<string, TriggerGroup>();
  for (const entry of entries) {
    const group = groups.get(entry.id) ?? {
      id: entry.id,
      definitions: [],
      references: [],
    };
    if (entry.role === "definition") group.definitions.push(entry);
    else group.references.push(entry);
    groups.set(entry.id, group);
  }
  return groups;
}

export function triggerProblem(group: TriggerGroup) {
  if (!group.definitions.length)
    return t("No trigger in this automation has the ID “{0}”.", group.id);
  if (group.definitions.every((entry) => entry.disabled))
    return t("All triggers with the ID “{0}” are disabled.", group.id);
}

export function triggerAlternatives(
  groups: ReadonlyMap<string, TriggerGroup>,
  entry: TriggerId,
) {
  const group = groups.get(entry.id);
  if (
    !group ||
    entry.disabled ||
    entry.role !== "reference" ||
    !triggerProblem(group)
  )
    return [];
  return [...groups.values()].filter(
    (candidate) =>
      !entry.conditionIds?.has(candidate.id) &&
      candidate.definitions.some((definition) => !definition.disabled),
  );
}

export function triggerSummary({ definitions }: TriggerGroup) {
  const first = definitions[0];
  const parts: string[] = [];
  const count = definitions.length;
  if (count > 1) parts.push(countText(count, "{0} trigger", "{0} triggers"));
  else if (first?.implicit) parts.push(t("Automatic ID"));
  if (first?.title) parts.push(compact(first.title, 50));
  if (definitions.length && definitions.every((d) => d.disabled))
    parts.push(t("Disabled"));
  return parts.join(" · ");
}

export function triggerOptions(definitions: TriggerId[], quote: string) {
  return [...triggerGroups(definitions).values()].map((group) => {
    const detail = triggerSummary(group);
    return {
      ...optionItem({ value: group.id }, quote),
      detail,
      description:
        group.definitions.length > 1
          ? group.definitions.map((d) => d.title).join(" · ")
          : undefined,
      filterText: [group.id, ...group.definitions.map((d) => d.title)].join(
        " ",
      ),
    };
  });
}

export function triggerCard(group: TriggerGroup): HoverCard {
  const { definitions, references } = group;
  const count = references.length;
  const titles = definitions.slice(0, 3).map((entry) => {
    const label = entry.title || t("Trigger");
    return entry.disabled ? t("{0} (disabled)", label) : label;
  });
  if (definitions.length > titles.length)
    titles.push(t("{0} more", "+" + (definitions.length - titles.length)));
  return {
    kind: "trigger",
    title: group.id,
    value:
      definitions.length > 1
        ? countText(definitions.length, "{0} trigger", "{0} triggers")
        : definitions[0]?.implicit
          ? t("Automatic trigger ID")
          : t("Trigger ID"),
    description: [
      ...titles,
      countText(count, "{0} condition reference", "{0} condition references"),
    ].join(" · "),
  };
}

// Keep group membership local to one automation. Coordinates exposed to
// editor providers are always absolute, including in packages and lists.
export function triggerScope(text: string, start = 0) {
  const entries = (triggerIds(text) ?? []).map((entry) => ({
    ...entry,
    start: entry.start + start,
    end: entry.end + start,
  }));
  return { text, start, entries, groups: triggerGroups(entries) };
}

export function configurationTriggers(sections: readonly Section[]) {
  return sections
    .filter((section) => section.kind === "automation")
    .map((section) => {
      const root = sectionMapping(section);
      if (!root) return triggerScope(section.text, section.start);
      const entries = mappedTriggerIds(root) ?? [];
      return { ...section, entries, groups: triggerGroups(entries) };
    });
}

export function triggerAt(
  scopes: ReturnType<typeof triggerScope>[],
  offset: number,
) {
  const scope = scopes.find(
    ({ text, start }) => start <= offset && offset <= start + text.length,
  );
  if (!scope) return;
  const entry = scope.entries.find(
    (item) => !item.implicit && item.start <= offset && offset <= item.end,
  );
  const group = entry && scope.groups.get(entry.id);
  if (group) return { entry, group, scope };
}
