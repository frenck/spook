import { t } from "../../i18n.ts";
import type { Speaker } from "../why/speaker.ts";
import { type CallStep, onlyScript } from "./call-words.ts";
import type { End, Run, ScriptRun, Step } from "./facts.ts";
import type { RepeatStep } from "./flow-words.ts";
import { type StepRow, stepRow } from "./step-row.ts";
import type { stepWords } from "./step-words.ts";

type Words = ReturnType<typeof stepWords>;

// A step with what it runs: the rounds of a loop, or the scripts it calls.
type StepNode = { step: Step; rounds: Round[]; scripts: ScriptNode[] };
type Round = { number: number; steps: StepNode[] };
type ScriptNode = { script: ScriptRun; steps: StepNode[] };

// Where a run or a script stops, and what there is to say about it.
type Stops = { at?: string; rounds?: number[]; lines: string[] };

// How many rounds are told before only the ones that stand out are.
const first = 3;

const depth = ({ rounds }: { rounds?: number[] }) => rounds?.length ?? 0;

function sameRounds(one: number[] = [], other: number[] = []) {
  return (
    one.length === other.length &&
    one.every((round, index) => round === other[index])
  );
}

// The steps come one after another. A path says which of them are inside
// another one, and the same path is there again for the next round.
function nest(steps: Step[]): StepNode[] {
  const nested: StepNode[] = [];
  let index = 0;
  while (index < steps.length) {
    const step = steps[index++];
    const start = index;
    const inside =
      step.kind === "repeat"
        ? `${step.path}/repeat/`
        : step.kind === "call_service" && step.scripts
          ? `${step.path}/script.`
          : undefined;
    while (inside && steps[index]?.path.startsWith(inside)) index++;
    const held = steps.slice(start, index);

    nested.push({
      step,
      rounds: step.kind === "repeat" ? roundsOf(held, depth(step)) : [],
      scripts:
        step.kind === "call_service"
          ? (step.scripts ?? []).map((script) => ({
              script,
              steps: nest(
                held.filter(({ path }) =>
                  path.startsWith(`${step.path}/${script.id}/`),
                ),
              ),
            }))
          : [],
    });
  }
  return nested;
}

function roundsOf(steps: Step[], level: number): Round[] {
  const rounds = new Map<number, Step[]>();
  for (const step of steps) {
    const number = step.rounds?.[level] ?? 0;
    rounds.set(number, [...(rounds.get(number) ?? []), step]);
  }
  return [...rounds].map(([number, held]) => ({ number, steps: nest(held) }));
}

// What the steps do, each thing once: which entities become something else,
// which actions do something every time, and for which entities that is not
// known.
export function effects(steps: Step[]) {
  const entities = new Set<string>();
  const actions = new Set<string>();
  const every = new Set<string>();
  const maybe = new Set<string>();
  for (const step of steps) {
    if (step.kind === "event" && !step.disabled) actions.add(step.event);
    // What a script does is in the steps it has.
    if (step.kind !== "call_service" || step.scripts) continue;
    for (const { id, is } of step.entities) {
      if (is === "changes") entities.add(id);
      if (is === "every_run") every.add(id);
      if (is === "unknown") maybe.add(id);
    }
    const { action, verdict } = step;
    if (action === undefined) continue;
    if (
      verdict?.is === "every_run" ||
      verdict?.is === "changes" ||
      step.entities.some(({ is }) => is === "every_run")
    )
      actions.add(action);
  }
  return {
    entities: [...entities],
    actions: [...actions],
    unknown: [...maybe].filter((id) => !entities.has(id) && !every.has(id)),
  };
}

const flat = (nested: StepNode[]): Step[] =>
  nested.flatMap(({ step, rounds, scripts }) => [
    step,
    ...[...rounds, ...scripts].flatMap(({ steps }) => flat(steps)),
  ]);

// What kind of thing the steps do, whatever they do it with. A round for the
// next lamp is no surprise. One that takes another branch, or goes wrong, is.
function shapeOf(steps: StepNode[]) {
  const shapes = flat(steps).map((step) => [
    step.path,
    step.disabled,
    step.passedOver?.code,
    step.endsSequence?.code,
    "takes" in step && step.takes,
    "waits" in step && step.waits,
    step.kind === "call_service" && [
      step.action,
      step.verdict?.is,
      ...new Set(step.entities.map(({ is }) => is).sort()),
      ...(step.scripts ?? []).map((script) =>
        script.runs ? script.end.how : script.why.code,
      ),
    ],
  ]);
  return JSON.stringify([
    ...new Set(shapes.map((shape) => JSON.stringify(shape))),
  ]);
}

// Tells a run: a loop and a script with their steps below them, and where it
// ends, if that is not simply at the last step.
export function runRows(
  run: Run,
  words: Words,
  speak: Speaker,
  ended: string[],
): StepRow[] {
  // The entities in a sentence are only placeholders, so what is the same is
  // what reads the same.
  const readable = (line: string) => JSON.stringify(speak.say(line));
  const reading = (rows: StepRow[]): string =>
    JSON.stringify(
      rows.map(({ text, more, rows: inside }) => [
        [text, ...more].map(readable),
        reading(inside),
      ]),
    );
  const linesOf = (rows: StepRow[]): string[] =>
    rows.flatMap(({ text, more, rows: inside }) => [
      ...[text, ...more].map(readable),
      ...linesOf(inside),
    ]);

  // Why it stops is often what the step before it says already.
  function stopRow({ at, lines }: Stops, before: StepRow[]): StepRow {
    const said = new Set(linesOf(before));
    const [text, ...more] = lines;
    return {
      text,
      more: more.filter((line) => !said.has(readable(line))),
      rows: [],
      path: at,
    };
  }

  function tellSteps(steps: StepNode[], stops?: Stops): StepRow[] {
    const last = steps.at(-1);
    // The walk could not take the step it stops at, unless it is the last one.
    const isLast =
      stops?.at !== undefined &&
      last !== undefined &&
      (stops.at === last.step.path ||
        stops.at.startsWith(last.step.path + "/")) &&
      sameRounds(last.step.rounds, stops.rounds?.slice(0, depth(last.step)));
    const rows = steps.map((nested) =>
      tellStep(nested, isLast && nested === last ? stops : undefined),
    );
    return stops && !isLast ? [...rows, stopRow(stops, [])] : rows;
  }

  function tellStep(nested: StepNode, stops?: Stops): StepRow {
    const { step, scripts } = nested;
    if (step.kind === "repeat") return tellLoop(step, nested.rounds, stops);
    const row = words.step(step);
    if (step.kind !== "call_service" || !scripts.length)
      return stops ? stopsAt(row, stops) : row;

    // Inside one of the scripts, or at the step that calls them.
    const inside = (id: string) =>
      stops?.at?.startsWith(`${step.path}/${id}/`) ? stops : undefined;
    const rows = onlyScript(step)
      ? tellScript(scripts[0], step, inside(scripts[0].script.id)).rows
      : scripts.map((called) =>
          tellScript(called, step, inside(called.script.id)),
        );
    const whole = { ...row, rows };
    return stops && !scripts.some(({ script }) => inside(script.id))
      ? stopsAt(whole, stops)
      : whole;
  }

  function stopsAt(row: StepRow, stops: Stops): StepRow {
    const stop = stopRow(stops, [row]);
    return row.rows.length
      ? { ...row, rows: [...row.rows, stop] }
      : { ...row, more: [...row.more, stop.text, ...stop.more] };
  }

  function tellScript(
    { script, steps }: ScriptNode,
    { path, action }: CallStep,
    stops?: Stops,
  ): StepRow {
    const row = { ...words.script(script, action), path };
    if (stops || !script.runs) return { ...row, rows: tellSteps(steps, stops) };

    const { end } = script;
    const lines = isEndOfRun(end) ? [] : words.scriptEnd(end);
    if (!lines.length || end.how === "finished")
      return { ...row, rows: tellSteps(steps) };
    const own = { at: end.at, rounds: end.rounds, lines };
    // It stops before its first step.
    if (!steps.length && end.at === path)
      return { ...row, rows: [stopRow(own, [row])] };
    return { ...row, rows: tellSteps(steps, own) };
  }

  function isEndOfRun(end: End) {
    return (
      end.how !== "finished" &&
      run.end.how === end.how &&
      run.end.at === end.at &&
      sameRounds(run.end.rounds, end.rounds)
    );
  }

  function tellLoop(step: RepeatStep, found: Round[], stops?: Stops): StepRow {
    const row = words.step(step);
    const atLoop = stops?.at === step.path;
    const cut = run.limits.includes("steps_cut") && holdsLast(found);
    // The last one there is can miss some of its steps.
    const rounds = cut && found.length > 1 ? found.slice(0, -1) : [...found];
    const stopsIn = atLoop ? undefined : stops?.rounds?.[depth(step)];
    if (stopsIn !== undefined && !rounds.some((one) => one.number === stopsIn))
      rounds.push({ number: stopsIn, steps: [] });

    const groups = grouped(rounds, (one) =>
      tellSteps(one.steps, one.number === stopsIn ? stops : undefined),
    );
    const [only, ...others] = groups;
    const alike = only && !others.length && !cut;
    const rows = alike
      ? only.rows
      : shown(groups).map((part) =>
          part.length === 1 ? groupRow(part[0]) : restRow(part),
        );
    if (cut) rows.push(stepRow(t("The rest is too much to show.")));

    // What it checked last is only about the end of the loop when it got there.
    if (step.times !== undefined || atLoop) rows.push(...checks(step));
    const more =
      alike && only.to > only.from
        ? [...row.more, t("Every round does the same.")]
        : row.more;
    const whole = { ...row, more, rows };
    return stops && stopsIn === undefined ? stopsAt(whole, stops) : whole;
  }

  function holdsLast(rounds: Round[]) {
    return (
      flat(rounds.flatMap(({ steps }) => steps)).at(-1) === run.steps.at(-1)
    );
  }

  type Group = Round & {
    from: number;
    to: number;
    rows: StepRow[];
    isNew: boolean;
  };

  // Rounds after each other that read the same are told once.
  function grouped(
    rounds: Round[],
    tell: (round: Round) => StepRow[],
  ): Group[] {
    const groups: Group[] = [];
    const shapes = new Set<string>();
    let before: string | undefined;
    for (const round of rounds) {
      const rows = tell(round);
      const now = reading(rows);
      const last = groups.at(-1);
      if (last && now === before && last.to === round.number - 1) {
        last.to = round.number;
        last.steps = [...last.steps, ...round.steps];
        continue;
      }
      before = now;
      const shape = shapeOf(round.steps);
      const { number } = round;
      groups.push({
        ...round,
        from: number,
        to: number,
        rows,
        isNew: !shapes.has(shape),
      });
      shapes.add(shape);
    }
    return groups;
  }

  // The first ones, the last one, and each that is the first of its kind. The
  // others are together in the place where they are.
  function shown(groups: Group[]): Group[][] {
    const parts: Group[][] = [];
    let together: Group[] | undefined;
    groups.forEach((group, index) => {
      const apart = index < first || index === groups.length - 1 || group.isNew;
      if (!apart && together) {
        together.push(group);
        return;
      }
      const part = [group];
      parts.push(part);
      together = apart ? undefined : part;
    });
    return parts;
  }

  function groupRow({ from, to, rows }: Group): StepRow {
    const text =
      from === to
        ? t("In round {0}:", from)
        : t("In rounds {0} to {1}, the same every time:", from, to);
    return { ...stepRow(text), rows };
  }

  function restRow(groups: Group[]): StepRow {
    const { entities, actions } = effects(
      flat(groups.flatMap(({ steps }) => steps)),
    );
    const last = groups[groups.length - 1];
    return stepRow(
      t(
        "Rounds {0} to {1} do the same kind of thing, and are not shown one by one.",
        groups[0].from,
        last.to,
      ),
      ...words.together(entities, actions),
    );
  }

  function checks({ walked, checked }: RepeatStep): StepRow[] {
    const conditions = checked.map(words.condition);
    if (!conditions.length || !walked) return conditions;
    const text = t("After that it checks whether to go round again.");
    return [{ ...stepRow(text), rows: conditions }];
  }

  const { end } = run;
  const [line] = ended;
  return tellSteps(
    nest(run.steps),
    line === undefined || end.how === "finished"
      ? undefined
      : { at: end.at, rounds: end.rounds, lines: ended },
  );
}
