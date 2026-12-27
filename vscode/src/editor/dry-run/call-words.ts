import { listText, t } from "../../i18n.ts";
import { display } from "../explore/inspection/attributes.ts";
import type { NamedEntity } from "../why/facts.ts";
import { condition } from "../why/question.ts";
import type { Speaker } from "../why/speaker.ts";
import type { Change, Reason, Step, Verdict } from "./facts.ts";
import { scriptRow } from "./script-words.ts";
import { stateWords } from "./state-words.ts";
import { mark, type Pretence, type StepRow, stepRow } from "./step-row.ts";
import { dataLine } from "./value-lines.ts";
import { asText, written } from "./words.ts";

export type CallStep = Extract<Step, { kind: "call_service" }>;
type Entity = Verdict & { id: string };
type ChangedEntity = Extract<Entity, { is: "changes" }>;

const stateChange = ({ changes }: ChangedEntity) =>
  changes.find(({ what }) => what === "state");

// The script a step is about, when there is nothing else to say of it.
export function onlyScript({ scripts = [], entities }: CallStep) {
  const [only, ...others] = scripts;
  return others.length || entities.some(({ id }) => id !== only?.id)
    ? undefined
    : only;
}

// Words what an action would do, to which entities.
export function callWords({
  speak,
  entities,
  pretence,
  words,
  explains,
  stateAt,
}: {
  speak: Speaker;
  entities: Map<string, NamedEntity>;
  pretence: Pretence;
  words: (reason: Reason) => string;
  // Marks a line that says why, so it is only read once.
  explains: (line: string) => string;
  stateAt: (id: string, path: string) => string | undefined;
}) {
  const names = (ids: string[]) => listText(ids.map(speak.entity));
  const stateText = (id: string, state: unknown) =>
    mark(speak.state(id, state), pretence.state(id));
  const plain = (id: string, state: string) =>
    stateWords({ id, state, deviceClass: entities.get(id)?.deviceClass });

  function becomes(id: string, state: unknown, targets: string) {
    return (
      plain(id, String(state))?.becomes(targets) ??
      t("Would change {0} to {1}.", targets, speak.state(id, state))
    );
  }

  function isNow(id: string, state: string | undefined) {
    if (state === undefined) return;
    const known = pretence.state(id) ? undefined : plain(id, state);
    return known?.now() ?? t("Now: {0}.", stateText(id, state));
  }

  function isAlready(id: string, state: string | undefined) {
    const name = speak.entity(id);
    if (state === undefined) return t("Already so: {0}.", name);
    const known = pretence.state(id) ? undefined : plain(id, state);
    return (
      known?.already(name) ??
      t("Nothing changes for {0}. Already so: {1}.", name, stateText(id, state))
    );
  }

  function attributeText(id: string | undefined, { what, from, to }: Change) {
    const name = display(what.replaceAll("_", " "), 60);
    if (from === null || from === undefined)
      return t("{0}: {1}, and it has none now.", name, written(to));
    const before = mark(
      written(from),
      id !== undefined && pretence.attribute(id, what),
    );
    return t("{0}: from {1} to {2}.", name, before, written(to));
  }

  // Entities that get the same state share a sentence.
  function sameChange(found: ChangedEntity[]) {
    const groups = new Map<string, ChangedEntity[]>();
    for (const entity of found) {
      const state = stateChange(entity);
      const to = String(state?.to);
      const { deviceClass } = entities.get(entity.id) ?? {};
      const key = state
        ? JSON.stringify([
            condition({ id: entity.id, state: to, deviceClass }),
            to,
          ])
        : "";
      groups.set(key, [...(groups.get(key) ?? []), entity]);
    }
    return [...groups.values()];
  }

  function changedEntities(group: ChangedEntity[]) {
    const targets = names(group.map(({ id }) => id));
    const [first] = group;
    const state = stateChange(first);
    const lines = [
      state
        ? becomes(first.id, state.to, targets)
        : t("Would change {0}.", targets),
    ];
    if (group.length === 1) lines.push(...changeLines(first, !!state));
    else
      for (const entity of group) lines.push(...changeLinesOf(entity, !!state));
    return lines;
  }

  // What is different of one entity, under a sentence about only that one.
  function changeLines({ id, changes }: ChangedEntity, hasState: boolean) {
    return changes.flatMap((change) => {
      if (change.what === "state") return isNow(id, stateBefore(change)) ?? [];
      return skipped(change, hasState) ? [] : attributeText(id, change);
    });
  }

  // The same under a sentence about several, so each line says whose it is.
  function changeLinesOf({ id, changes }: ChangedEntity, hasState: boolean) {
    const name = speak.entity(id);
    return changes.flatMap((change) => {
      if (change.what === "state") {
        const before = stateBefore(change);
        return before === undefined
          ? []
          : t("{0}: {1}", name, stateText(id, before)) + ".";
      }
      return skipped(change, hasState)
        ? []
        : name + " · " + attributeText(id, change);
    });
  }

  const stateBefore = ({ from }: Change) =>
    from === null ? undefined : asText(from);

  // Something that is off has no brightness. What it gets is in the data of the
  // action.
  const skipped = ({ from }: Change, hasState: boolean) =>
    hasState && (from === null || from === undefined);

  function entityLines({ entities: found, path }: CallStep, action: string) {
    const idsThat = (is: Verdict["is"]) =>
      found.filter((entity) => entity.is === is).map(({ id }) => id);

    const lines = sameChange(
      found.filter((entity) => entity.is === "changes"),
    ).flatMap(changedEntities);
    const already = idsThat("already");
    if (already.length === 1)
      lines.push(isAlready(already[0], stateAt(already[0], path)));
    else if (already.length) lines.push(t("Already so: {0}.", names(already)));

    const every = idsThat("every_run");
    if (every.length)
      lines.push(t("Would run {0} for {1}.", action, names(every)));

    // Why it is not known is often the same for all of them.
    const unknown = new Map<string, string[]>();
    for (const entity of found) {
      if (entity.is !== "unknown") continue;
      const why = explains(words(entity.why));
      unknown.set(why, [...(unknown.get(why) ?? []), entity.id]);
    }
    for (const [why, ids] of unknown)
      lines.push(
        t("Would run {0} for {1}.", action, names(ids)),
        t("Whether that changes something is not known."),
        why,
      );

    const refuses = idsThat("refuses");
    if (refuses.length)
      lines.push(t("{0} is not accepted by {1}.", action, names(refuses)));
    const passed = idsThat("passed_by");
    if (passed.length)
      lines.push(t("{0} does nothing with {1}.", action, names(passed)));
    const away = idsThat("skipped_unavailable");
    if (away.length)
      lines.push(
        t("Unavailable, so Home Assistant skips it: {0}.", names(away)),
      );
    const missing = idsThat("missing");
    if (missing.length)
      lines.push(t("Not in Home Assistant: {0}.", names(missing)));
    return lines;
  }

  // An action without entities, like a notification.
  function verdictLines(verdict: Verdict, action: string): string[] {
    const would = t("Would run {0}.", action);
    if (verdict.is === "unknown")
      return [
        would,
        t("Whether that changes something is not known."),
        explains(words(verdict.why)),
      ];
    if (verdict.is === "already")
      return [t("Would run {0}. Nothing changes: it is so already.", action)];
    if (verdict.is !== "changes") return [would];

    const note = verdict.changes.find(({ what }) => what === "notification");
    if (!note)
      return [
        would,
        ...verdict.changes.map((change) => attributeText(undefined, change)),
      ];
    return note.to === null
      ? [t("Would take away the notification “{0}”.", written(note.from))]
      : [t("Would show the notification “{0}”.", written(note.to))];
  }

  return (step: CallStep): StepRow => {
    if (step.action === undefined)
      return stepRow(
        t("This step runs an action, and which one is not known."),
      );
    const action = display(step.action);
    const data = dataLine(step.data, words);
    if (step.scripts?.length) {
      const only = onlyScript(step);
      if (only) {
        const { text, more } = scriptRow(only, step.action, speak, words);
        return stepRow(text, ...more, data);
      }
      const ids = step.scripts.map(({ id }) => id);
      const others = step.entities.filter(({ id }) => !ids.includes(id));
      return stepRow(
        t("Would run {0} for {1}.", action, names(ids)),
        ...entityLines({ ...step, entities: others }, action),
        data,
      );
    }

    if (!step.verdict && !step.entities.length)
      return stepRow(t("This step runs {0}.", action), data);
    const [first, ...more] = step.verdict
      ? verdictLines(step.verdict, action)
      : entityLines(step, action);
    return stepRow(first, ...more, data);
  };
}
