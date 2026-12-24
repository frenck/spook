import { countText, listText, t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { display } from "../explore/inspection/attributes.ts";
import { readableKey } from "../home/domain-names.ts";
import { ruleList } from "../live/rule-format.ts";
import { scheduleRule } from "../live/schedule-condition.ts";
import { text, texts } from "../why/facts.ts";
import { condition as plainState } from "../why/question.ts";
import type { Speaker } from "../why/speaker.ts";
import { nodeAt, stepName } from "./config-path.ts";
import {
  type Change,
  type Condition,
  type DoorName,
  type End,
  type Reason,
  type Run,
  type ScriptRun,
  type Step,
  type Value,
  type Verdict,
} from "./facts.ts";
import { lasting, reasonWords, written } from "./words.ts";

// What somebody pretends: how things are, and what time it is.
export type Pretended = {
  state: (id: string) => boolean;
  attribute: (id: string, name: string) => boolean;
  time: boolean;
};

export type Told = {
  text: string;
  more: string[];
  rows: Told[];
  // Where it is in the YAML, as a path of a trace.
  path?: string;
};

type Entity = Verdict & { id: string };

// Called by its name, a script is waited for. Started with this, it is not.
const startsScripts = "script.turn_on";

// How many items of a list are named.
const mostItems = 10;

// Words one walk, step by step.
export function stepWords({
  speak,
  config,
  run,
  entities,
  pretended,
}: {
  speak: Speaker;
  config: Record<string, unknown>;
  run: Run;
  entities: Map<string, DoorName>;
  pretended: Pretended;
}) {
  const nameOf = (path: string) => stepName(config, path, speak.name);
  const words = reasonWords({
    entity: speak.entity,
    state: speak.state,
    step: nameOf,
  });
  const names = (ids: string[]) => listText(ids.map(speak.entity));
  const mark = (said: string, really: boolean) =>
    really ? t("{0} (pretended)", said) : said;

  // What says why, and not what happens. After a wait it is the same for every
  // step, and then reading it once is enough.
  const explanations = new Set<string>();
  function explains(line: string) {
    explanations.add(line);
    return line;
  }

  function told(first: string, ...more: (string | undefined)[]): Told {
    return {
      text: first,
      more: [...new Set(more.filter((one) => !!one) as string[])],
      rows: [],
    };
  }

  // What the walk saw of an entity, at this step or else the closest one around
  // it. In a loop that is the same in every round: what an earlier step changed
  // is not known anymore.
  function stateAt(id: string, path: string) {
    const found = run.lookedAt.filter(
      (look) => look.about === "state" && look.id === id,
    ) as { at: string; state: string }[];
    const [here] = found
      .filter(({ at }) => path === at || path.startsWith(at + "/"))
      .sort((one, other) => other.at.length - one.at.length);
    return (here ?? found[0])?.state ?? entities.get(id)?.state;
  }

  const stateText = (id: string, state: unknown) =>
    mark(speak.state(id, state), pretended.state(id));

  const plain = (id: string, state?: string) =>
    plainState({ id, state, deviceClass: entities.get(id)?.deviceClass });

  function becomes(id: string, state: unknown, targets: string) {
    switch (plain(id, String(state))) {
      case "on":
        return t("Would turn on {0}.", targets);
      case "off":
        return t("Would turn off {0}.", targets);
      case "open":
        return t("Would open {0}.", targets);
      case "closed":
        return t("Would close {0}.", targets);
      case "locked":
        return t("Would lock {0}.", targets);
      case "unlocked":
        return t("Would unlock {0}.", targets);
    }
    return t("Would change {0} to {1}.", targets, speak.state(id, state));
  }

  function isNow(id: string, state: string | undefined) {
    if (state === undefined) return;
    if (pretended.state(id)) return t("Now: {0}.", stateText(id, state));
    switch (plain(id, state)) {
      case "on":
        return t("It is on now.");
      case "off":
        return t("It is off now.");
      case "open":
        return t("It is open now.");
      case "closed":
        return t("It is closed now.");
      case "locked":
        return t("It is locked now.");
      case "unlocked":
        return t("It is unlocked now.");
    }
    return t("Now: {0}.", speak.state(id, state));
  }

  function isAlready(id: string, state: string | undefined) {
    if (state === undefined) return t("Already so: {0}.", speak.entity(id));
    if (!pretended.state(id))
      switch (plain(id, state)) {
        case "on":
          return t("{0} is on already.", speak.entity(id));
        case "off":
          return t("{0} is off already.", speak.entity(id));
        case "open":
          return t("{0} is open already.", speak.entity(id));
        case "closed":
          return t("{0} is closed already.", speak.entity(id));
        case "locked":
          return t("{0} is locked already.", speak.entity(id));
        case "unlocked":
          return t("{0} is unlocked already.", speak.entity(id));
      }
    return t(
      "Nothing changes for {0}. Already so: {1}.",
      speak.entity(id),
      stateText(id, state),
    );
  }

  function attributeText(id: string | undefined, change: Change) {
    const { what, from, to } = change;
    const name = display(what.replaceAll("_", " "), 60);
    const before =
      id !== undefined && pretended.attribute(id, what)
        ? mark(written(from), true)
        : written(from);
    if (from === null || from === undefined)
      return t("{0}: {1}, and it has none now.", name, written(to));
    return t("{0}: from {1} to {2}.", name, before, written(to));
  }

  // The same thing for several entities is one sentence.
  function changedEntities(found: Extract<Entity, { is: "changes" }>[]) {
    const groups = new Map<string, typeof found>();
    for (const entity of found) {
      const state = entity.changes.find(({ what }) => what === "state");
      const key = JSON.stringify(
        state
          ? [plain(entity.id, String(state.to)) ?? "", String(state.to)]
          : [],
      );
      groups.set(key, [...(groups.get(key) ?? []), entity]);
    }

    return [...groups.values()].flatMap((group) => {
      const targets = names(group.map(({ id }) => id));
      const [first] = group;
      const state = first.changes.find(({ what }) => what === "state");
      const lines = [
        state
          ? becomes(first.id, state.to, targets)
          : t("Would change {0}.", targets),
      ];
      for (const { id, changes } of group)
        for (const change of changes) {
          const alone = group.length === 1;
          if (change.what === "state") {
            const before =
              change.from === null ? undefined : String(change.from);
            const now = alone
              ? isNow(id, before)
              : before !== undefined &&
                t("{0}: {1}", speak.entity(id), stateText(id, before)) + ".";
            if (now) lines.push(now);
            continue;
          }
          // Something that is off has no brightness. What it gets is in the
          // data of the action.
          if (state && (change.from ?? undefined) === undefined) continue;

          const line = attributeText(id, change);
          lines.push(alone ? line : speak.entity(id) + " · " + line);
        }
      return lines;
    });
  }

  function entityLines(
    step: Extract<Step, { kind: "call_service" }>,
    action: string,
  ) {
    const { entities: found, path } = step;
    const of = (is: Verdict["is"]) =>
      found.filter((entity) => entity.is === is).map(({ id }) => id);

    const lines = changedEntities(
      found.filter((entity) => entity.is === "changes"),
    );
    const already = of("already");
    if (already.length === 1)
      lines.push(isAlready(already[0], stateAt(already[0], path)));
    else if (already.length) lines.push(t("Already so: {0}.", names(already)));

    const every = of("every_run");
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

    const refuses = of("refuses");
    if (refuses.length)
      lines.push(t("{0} is not accepted by {1}.", action, names(refuses)));
    const passed = of("passed_by");
    if (passed.length)
      lines.push(t("{0} does nothing with {1}.", action, names(passed)));
    const away = of("skipped_unavailable");
    if (away.length)
      lines.push(
        t("Unavailable, so Home Assistant skips it: {0}.", names(away)),
      );
    const missing = of("missing");
    if (missing.length)
      lines.push(t("Not in Home Assistant: {0}.", names(missing)));
    return lines;
  }

  // What a value holds, name by name. A part that is not known says so.
  function valueLines(value: Value | undefined): string[] {
    if (!value) return [];
    if (value.known === "nothing") return [];
    const unknown = value.known === "partly" ? value.unknown : [];
    const lines = mapping(value.value)
      ? Object.entries(value.value).map(([name, held]) => {
          const inside = unknown.filter(({ at }) => at[0] === name);
          if (inside.some(({ at }) => at.length === 1))
            return t("{0}: not known", display(name));
          return inside.length
            ? t("{0}: only partly known", display(name))
            : t("{0}: {1}", display(name), written(held));
        })
      : value.known === "all"
        ? [written(value.value)]
        : [t("Only a part of it is known.")];
    if (value.cut) lines.push(t("The rest is too much to show."));
    return lines;
  }

  function dataLine(value: Value | undefined) {
    if (value?.known === "nothing")
      return t("Its data is not known.") + " " + words(value.why);
    const lines = valueLines(value);
    return lines.length ? t("With {0}", lines.join(" · ")) : undefined;
  }

  function callVerdict(verdict: Verdict, action: string): string[] {
    if (verdict.is === "unknown")
      return [
        t("Would run {0}.", action),
        t("Whether that changes something is not known."),
        explains(words(verdict.why)),
      ];
    if (verdict.is === "already")
      return [t("Would run {0}. Nothing changes: it is so already.", action)];
    if (verdict.is !== "changes") return [t("Would run {0}.", action)];

    const note = verdict.changes.find(({ what }) => what === "notification");
    if (!note)
      return [
        t("Would run {0}.", action),
        ...verdict.changes.map((change) => attributeText(undefined, change)),
      ];
    return note.to === null
      ? [t("Would take away the notification “{0}”.", written(note.from))]
      : [t("Would show the notification “{0}”.", written(note.to))];
  }

  function call(step: Extract<Step, { kind: "call_service" }>): Told {
    if (step.action === undefined)
      return told(t("This step runs an action, and which one is not known."));
    const action = display(step.action);
    if (step.scripts?.length) {
      const only = onlyScript(step);
      if (only) {
        const { text, more } = script(only, step.action);
        return told(text, ...more, dataLine(step.data));
      }
      const ids = step.scripts.map(({ id }) => id);
      const entities = step.entities.filter(({ id }) => !ids.includes(id));
      return told(
        t("Would run {0} for {1}.", action, names(ids)),
        ...entityLines({ ...step, entities }, action),
        dataLine(step.data),
      );
    }
    if (step.verdict) {
      const [first, ...more] = callVerdict(step.verdict, action);
      return told(first, ...more, dataLine(step.data));
    }
    if (!step.entities.length)
      return told(t("This step runs {0}.", action), dataLine(step.data));

    const [first, ...more] = entityLines(step, action);
    return told(first, ...more, dataLine(step.data));
  }

  // The script a step is about, when there is nothing else to say of it.
  function onlyScript({
    scripts = [],
    entities,
  }: Extract<Step, { kind: "call_service" }>) {
    const [only, ...others] = scripts;
    return others.length || entities.some(({ id }) => id !== only?.id)
      ? undefined
      : only;
  }

  function script(called: ScriptRun, action: string | undefined): Told {
    const name = speak.entity(called.id);
    if (!called.runs)
      return told(
        t("Would not start the script {0}.", name),
        words(called.why),
      );
    const turn = called.waits
      ? t("It can be running already. Then it waits until that is done.")
      : undefined;
    return action === startsScripts
      ? told(
          t("Would start the script {0}, and not wait for it.", name),
          t(
            "What it does happens next to the steps after this one. Which of them comes first is not known.",
          ),
          turn,
        )
      : told(t("Would run the script {0}.", name), turn);
  }

  // How a script ends, when that is not at its last step.
  function scriptEnd(end: End): string[] {
    switch (end.how) {
      case "error":
        return [
          t("Here this script would stop with an error."),
          words(end.error),
        ];
      case "cannot_tell":
        return [
          t("From here on Spook does not know what this script does."),
          words(end.why),
        ];
      case "stopped":
        return [words(end.why ?? { code: "ends_this_script", facts: {} })];
      // Its last step says so.
      case "condition_failed":
      case "finished":
        return [];
    }
  }

  function itemsLine(items: Value | undefined) {
    if (!items || items.known === "nothing" || !Array.isArray(items.value))
      return;
    const unknown = items.known === "partly" ? items.unknown : [];
    const listed = items.value.slice(0, mostItems).map((item, index) => {
      const inside = unknown.filter(({ at }) => at[0] === index);
      if (!inside.length) return written(item);
      return inside.some(({ at }) => at.length === 1)
        ? t("not known")
        : t("only partly known");
    });
    const rest = items.value.length - listed.length;
    if (items.cut) listed.push(t("The rest is too much to show."));
    else if (rest) listed.push(t("{0} more", rest));
    return listed.length ? t("The items: {0}", listed.join(" · ")) : undefined;
  }

  function loopText({ by, times }: Loop) {
    if (times === undefined)
      return by === "while"
        ? t("Would repeat this for as long as its conditions pass.")
        : by === "until"
          ? t("Would repeat this until its conditions pass.")
          : t("Would repeat this.");
    if (!times)
      return by === "while"
        ? t("Would skip this, because its conditions do not pass.")
        : t("Would skip this, because it repeats 0 times.");
    switch (by) {
      case "for_each":
        return countText(
          times,
          "Would do this for {0} item.",
          "Would do this for each of {0} items.",
        );
      case "while":
        return countText(
          times,
          "Would repeat this for as long as its conditions pass: {0} time.",
          "Would repeat this for as long as its conditions pass: {0} times.",
        );
      case "until":
        return countText(
          times,
          "Would repeat this until its conditions pass: {0} time.",
          "Would repeat this until its conditions pass: {0} times.",
        );
    }
    return countText(
      times,
      "Would do this {0} time.",
      "Would do this {0} times.",
    );
  }

  function loop(step: Loop): Told {
    const { times, walked } = step;
    return told(
      loopText(step),
      itemsLine(step.items),
      walked && walked !== times
        ? t("It gets to round {0}.", walked)
        : undefined,
    );
  }

  // What several steps do, when they are not told one by one.
  function together(ids: string[], actions: string[]) {
    const lines: string[] = [];
    if (ids.length)
      lines.push(t("Together they would change {0}.", names(ids)));
    if (actions.length)
      lines.push(
        t(
          "Together they would run {0}.",
          listText(actions.map((action) => display(action))),
        ),
      );
    return lines;
  }

  function branch(step: Extract<Step, { kind: "if" | "choose" }>): string {
    switch (step.takes) {
      case "then":
        return t("Its conditions pass, so it does “then”.");
      case "else":
        return t("Its conditions do not pass, so it does “else”.");
      case "default":
        return t("None of its options pass, so it does the default.");
      case "none":
        return step.kind === "if"
          ? t("Its conditions do not pass, so it skips this.")
          : t("None of its options pass, so it skips this.");
      case undefined:
        return step.kind === "if"
          ? t("Whether its conditions pass is not known.")
          : t("Which option it takes is not known.");
    }
    const option = nodeAt(config, `${step.path}/choose/${step.takes}`);
    const alias = mapping(option) && text(option.alias);
    return alias
      ? t("Would take the option “{0}”.", display(alias, 80))
      : t("Would take option {0}.", step.takes + 1);
  }

  function limitText({ timeout, goesOnAfterTimeout }: WaitingStep) {
    if (timeout === undefined) return;
    const most = lasting(timeout);
    return goesOnAfterTimeout === false
      ? t("After {0} it stops waiting, and the run ends.", most)
      : t("After {0} it stops waiting, and the run goes on.", most);
  }

  // The walk does not wait, so what follows is about a home that can be
  // another one by then.
  const meanwhile = () =>
    explains(
      t(
        "What comes after this is with your home as it is now. Things can change while it waits.",
      ),
    );

  function waiting(step: WaitingStep): Told {
    if (step.kind === "delay") {
      if (step.seconds === undefined)
        return told(t("Would wait."), meanwhile());
      return step.seconds
        ? told(t("Would wait {0}.", lasting(step.seconds)), meanwhile())
        : told(t("Would not wait."));
    }
    if (step.waits === false)
      return told(
        step.kind === "wait_template" && step.trueNow
          ? t("Would not wait: its template is true already.")
          : t("Would not wait."),
      );
    const first =
      step.kind === "wait_for_trigger"
        ? t("Would wait for a trigger.")
        : step.waits
          ? t("Would wait until its template is true.")
          : t("Whether it waits is not known.");
    const why = step.kind === "wait_template" && step.why;
    return told(
      first,
      why ? words(why) : undefined,
      limitText(step),
      meanwhile(),
    );
  }

  function body(step: Step): Told {
    switch (step.kind) {
      case "call_service":
        return call(step);
      case "condition":
        return step.checked.length
          ? conditionWords(step.checked[0])
          : told(nameOf(step.path));
      case "repeat":
        return loop(step);
      case "if":
      case "choose":
        return {
          ...told(branch(step)),
          rows: step.checked.map(conditionWords),
        };
      case "delay":
      case "wait_template":
      case "wait_for_trigger":
        return waiting(step);
      case "event":
        return told(
          t("Would fire the event {0}.", display(step.event)),
          dataLine(step.data),
          step.listened &&
            t("Something listens for it, and what that does is not known."),
          ...step.templateErrors.map(words),
        );
      case "variables": {
        const set = valueLines(step.variables);
        return told(
          set.length ? t("Would set {0}.", set.join(" · ")) : nameOf(step.path),
        );
      }
      case "stop":
        return told(
          t("Would stop here."),
          step.message
            ? t("Its message is: “{0}”", written(step.message))
            : undefined,
        );
      case "set_conversation_response": {
        const { response } = step;
        if (response?.known !== "all")
          return told(
            t("Would answer the conversation, with text that is not known."),
            response?.known === "nothing" ? words(response.why) : undefined,
          );
        return told(
          response.value === null
            ? t("Would answer the conversation with nothing.")
            : t(
                "Would answer the conversation: “{0}”",
                written(response.value),
              ),
        );
      }
      case "other":
        return told(nameOf(step.path));
    }
  }

  function wanted(row: Record<string, unknown>, id: string) {
    if (row.condition === "state") {
      const states = texts(row.state);
      if (!states.length) return;
      const choice = ruleList(
        states.map((state) =>
          row.attribute === undefined ? speak.state(id, state) : written(state),
        ),
        "disjunction",
      );
      return row.for === undefined
        ? t("It has to be: {0}.", choice)
        : t("It has to be this for long enough: {0}.", choice);
    }
    if (row.condition !== "numeric_state") return;
    const limit = (value: unknown) =>
      typeof value === "string" && /^[a-z_]+\.[a-z0-9_]+$/.test(value)
        ? speak.entity(value)
        : row.attribute === undefined
          ? speak.measured(id, value)
          : written(value);
    const above = row.above ?? undefined;
    const below = row.below ?? undefined;
    if (above !== undefined && below !== undefined)
      return t(
        "It has to be above {0} and below {1}.",
        limit(above),
        limit(below),
      );
    if (above !== undefined) return t("It has to be above {0}.", limit(above));
    if (below !== undefined) return t("It has to be below {0}.", limit(below));
  }

  // The value of each entity, the way the condition saw it.
  function seen(checked: Condition, row: Record<string, unknown>) {
    const ids = texts(row.entity_id);
    const attribute = text(row.attribute);
    return ids.flatMap((id) => {
      if (
        run.lookedAt.some((look) => look.about === "missing" && look.id === id)
      )
        return [t("Not in Home Assistant: {0}.", speak.entity(id))];
      if (attribute) {
        const looked = run.lookedAt.find(
          (look) =>
            look.about === "attribute" &&
            look.id === id &&
            look.attribute === attribute,
        );
        if (looked?.about !== "attribute") return [];
        const { value } = looked;
        if (value && value.known !== "all") return [];
        const name = speak.entity(id) + " · " + display(attribute, 60);
        const held = value
          ? mark(written(value.value), pretended.attribute(id, attribute))
          : t("(empty)");
        return [t("{0}: {1}", name, held) + "."];
      }
      const state = stateAt(id, checked.path);
      if (state === undefined) return [];
      const shown =
        row.condition === "numeric_state"
          ? mark(speak.measured(id, state), pretended.state(id))
          : stateText(id, state);
      return [t("{0}: {1}", speak.entity(id), shown) + "."];
    });
  }

  // The YAML of a condition in a script or a blueprint is not here. What it saw
  // says most of it, when it looked at one thing.
  function fromWhatItSaw({ kind, path, saw }: Condition) {
    const node: Record<string, unknown> = { condition: kind };
    const [look, ...others] = run.lookedAt.filter(
      ({ at, about }) =>
        at === path && (about === "state" || about === "attribute"),
    );
    if (!look || others.length || !("id" in look)) return node;
    node.entity_id = look.id;
    if (look.about === "attribute") node.attribute = look.attribute;
    // With a duration in it, the state alone is not what it is about.
    const seen = saw?.known === "all" && mapping(saw.value) ? saw.value : {};
    if (seen.duration !== undefined) return node;
    return {
      ...node,
      state: seen.wanted_state,
      above: seen.wanted_state_above,
      below: seen.wanted_state_below,
    };
  }

  function detail(checked: Condition): string[] {
    const { kind, path } = checked;
    const inFile = nodeAt(config, path);
    const node = mapping(inFile) ? inFile : fromWhatItSaw(checked);
    if (kind === "and") return [t("All of these have to pass.")];
    if (kind === "or") return [t("One of these has to pass.")];
    if (kind === "not") return [t("None of these should pass.")];

    const lines = [];
    const alias = text(node.alias);
    if (alias) lines.push(t("It is called “{0}”.", display(alias, 80)));
    if (kind === "template") return lines;
    if (kind === "state" || kind === "numeric_state") {
      const need = wanted(node, texts(node.entity_id)[0] ?? "");
      return [...seen(checked, node), ...(need ? [need] : []), ...lines];
    }

    const clock =
      checked.saw?.known === "all" && mapping(checked.saw.value)
        ? text(checked.saw.value.now_time)
        : undefined;
    if (clock)
      lines.push(
        t("The time is {0}.", mark(clock.slice(0, 5), pretended.time)),
      );
    const rule =
      node === inFile &&
      scheduleRule(
        Object.fromEntries(
          Object.entries(node).filter(
            ([key]) => key !== "alias" && key !== "enabled",
          ),
        ),
      );
    if (rule) lines.push(rule);
    else if (!clock)
      lines.push(
        t("It is a condition of the type {0}.", display(readableKey(kind), 60)),
      );
    return lines;
  }

  function conditionWords(checked: Condition): Told {
    const rows = checked.parts.map(conditionWords);
    const base = { rows, path: checked.path };
    const errors = checked.templateErrors.map(words);
    switch (checked.says) {
      case "yes":
        return {
          ...told(t("Condition passes."), ...detail(checked), ...errors),
          ...base,
        };
      case "no":
        return {
          ...told(
            checked.error
              ? t("Condition does not pass, because it goes wrong.")
              : t("Condition does not pass."),
            checked.error && words(checked.error),
            ...detail(checked),
            ...errors,
          ),
          ...base,
        };
      case "unknown":
        return {
          ...told(
            t("Whether this condition passes is not known."),
            words(checked.why),
          ),
          ...base,
        };
      case "skipped":
        return {
          ...told(
            checked.because === "disabled"
              ? t("Condition is disabled, so it counts as passed.")
              : t("Condition is not looked at: the ones before it decide."),
          ),
          ...base,
        };
    }
  }

  function step(row: Step): Told {
    if (row.disabled)
      return {
        ...told(t("Disabled, so skipped: {0}.", nameOf(row.path))),
        path: row.path,
      };
    const { more, ...rest } = body(row);
    const notes = [
      row.passedOver &&
        t("This step goes wrong, and continue_on_error lets the run go on.") +
          " " +
          words(row.passedOver),
      row.endsSequence && words(row.endsSequence),
      row.note && words(row.note),
    ].filter((note) => !!note) as string[];
    return { ...rest, more: [...more, ...notes], path: row.path };
  }

  return {
    step,
    script,
    scriptEnd,
    onlyScript,
    together,
    condition: conditionWords,
    reason: (reason: Reason) => words(reason),
    isExplanation: (line: string) => explanations.has(line),
    stepName: nameOf,
  };
}

type Loop = Extract<Step, { kind: "repeat" }>;

type WaitingStep = Extract<
  Step,
  { kind: "delay" | "wait_template" | "wait_for_trigger" }
>;
