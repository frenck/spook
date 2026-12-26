// Thousands of made up changes from the page. A longer run goes past the loader
// of Home Assistant as well: see `script/dashboard_change_agreement.py`, which
// sets both of these.
import assert from "node:assert/strict";
import { openSync, writeSync } from "node:fs";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import { Refusal } from "../../../../src/editor/dashboards/live-preview/refusal.ts";
import { draftVersions } from "../../../../src/editor/dashboards/live-preview/versions.ts";
import type { Edit } from "../../../../src/editor/yaml/spans.ts";
import { applyEdits } from "../../../../src/editor/yaml/spans.ts";
import {
  asShown,
  at,
  loaded,
  madeUpDashboard,
  madeUpStep,
  notesIn,
  randomFrom,
  type Step,
  take,
} from "./made-up.ts";

const count = Number(process.env.SPOOK_DASHBOARD_CHANGES ?? 3000);
const first = Number(process.env.SPOOK_DASHBOARD_SEED ?? 1);
const out = process.env.SPOOK_DASHBOARD_CASES;

const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

// Only what somebody deleted takes comments along: the ones in it, and right
// above it. So those are next to each other, with nothing left in between.
function lostNotes(before: string, after: string) {
  const left = new Set(notesIn(after));
  const all = notesIn(before);
  const lost = all.filter((note) => !left.has(note));
  const from = all.indexOf(lost[0]);
  const isOne = lost.every((note, index) => all[from + index] === note);
  return { lost, isOne };
}

// What every comment is about: the text before it, or the line below it.
function subjects(text: string) {
  const lines = text.split(/\r?\n/);
  const found = new Map<string, string>();
  for (const [index, line] of lines.entries()) {
    const note = notesIn(line)[0];
    if (!note) continue;
    const own = line.slice(0, line.indexOf(note));
    const below = lines.slice(index + 1).find((next) => !/^\s*#/.test(next));
    const isAbove = !own.trim() || own.trim() === "-";
    const subject = isAbove ? (below ?? "") : own;
    // Of a list only the name: what is in it can change.
    found.set(
      note,
      subject
        .trim()
        .replace(/^- +/, "")
        .replace(/^(views|sections|cards|badges):.*/, "$1"),
    );
  }
  return found;
}

function typed(text: string, random: (below: number) => number) {
  const kind = random(4);
  if (kind === 0) return `# typed\n${text}`;
  if (kind === 1) return text.replace(/title: View (\d)/, "icon: View $1");
  if (kind === 2) return text.replace(/title: View (\d)/, "title: Other $1");
  return text.replace(/\btype: map\b(?![,}])/, "type: map # typed");
}

// An alias can end up without its anchor. Home Assistant takes none of that.
function loads(text: string) {
  try {
    return !!loaded(text);
  } catch {
    return false;
  }
}

function editBetween(before: string, after: string): Edit {
  let start = 0;
  while (start < before.length && before[start] === after[start]) start++;
  let same = 0;
  while (
    same < Math.min(before.length, after.length) - start &&
    before.at(-1 - same) === after.at(-1 - same)
  )
    same++;
  return {
    start,
    end: before.length - same,
    text: after.slice(start, after.length - same),
  };
}

test(`${count} made up changes lose nothing`, () => {
  const file = out ? openSync(out, "w") : undefined;
  const reasons: Record<string, number> = {};
  let [tried, accepted, undone, strayed] = [0, 0, 0, 0];

  for (let seed = first; seed < first + count; seed++) {
    const random = randomFrom(seed);
    const { text, allowed } = madeUpDashboard(random);
    if (!loads(text)) continue;
    const versions = draftVersions(true);
    if (allowed) versions.allow();
    const version = versions.add(text);
    const step = madeUpStep(random, plain(version.shown.root.value));
    if (!step) continue;
    const shown = plain(version.shown.root.value);
    const config = take(shown, step);
    if (isDeepStrictEqual(shown, config)) continue;

    // One in five meets a text that somebody typed in meanwhile.
    const isNewer = !random(5);
    const now = isNewer ? typed(text, random) : text;
    tried++;
    if (now !== text) versions.typed([editBetween(text, now)]);

    const about = () =>
      `seed ${seed}\n${JSON.stringify(step)}\n${now}\n=====\n${result}`;
    let result = "";
    let edits: Edit[];
    try {
      edits = versions.change(version.number, config, now);
    } catch (error) {
      assert.ok(error instanceof Refusal, `${error}\n${about()}`);
      const name = `${step.do}: ${error.reason}`;
      reasons[name] = (reasons[name] ?? 0) + 1;
      continue;
    }
    accepted++;
    result = applyEdits(now, edits);
    if (file !== undefined)
      writeSync(
        file,
        JSON.stringify({ seed, page: text, before: now, after: result, step }) +
          "\n",
      );

    assert.doesNotThrow(() => loaded(result), about());
    // Somebody copied what was on the page, and not what it is by now.
    const done: Step =
      step.do === "copy"
        ? {
            do: "add",
            list: step.to,
            at: step.at,
            value: at(asShown(loaded(text)), [...step.list, step.index]),
          }
        : step;
    let wanted: unknown;
    assert.doesNotThrow(
      () => (wanted = plain(take(asShown(loaded(now)), done))),
      about(),
    );
    assert.deepEqual(asShown(loaded(result)), wanted, about());
    assert.doesNotMatch(result, /spook-draft-part/, about());
    const { lost, isOne } = lostNotes(now, result);
    if (step.do === "delete" || step.do === "unset") assert.ok(isOne, about());
    else assert.deepEqual(lost, [], about());

    // One that moved and changed at once can be taken for another one that
    // changed. Its comment is still there then, next to that.
    if (step.do === "copy" || (step.do === "move" && !step.also)) {
      const about = subjects(result);
      // The sign of a last text says it when there is no line break after it.
      const sign = (line = "") => line.replace(/([|>])[-+]?(?= #|$)/, "$1");
      for (const [note, subject] of subjects(now))
        if (sign(about.get(note)) !== sign(subject)) strayed++;
    }

    // And back again, after a comment somewhere.
    if (isNewer) continue;
    versions.typed([...edits].reverse());
    versions.changed(version.number, now, edits, result);
    versions.add(result);
    const commented = `# typed\n${result}`;
    versions.typed([{ start: 0, end: 0, text: "# typed\n" }]);
    const last = versions.add(commented);
    const back = versions.change(
      last.number,
      version.shown.root.value,
      commented,
    );
    assert.equal(applyEdits(commented, back), `# typed\n${text}`, about());
    undone++;
  }

  if (out || first > 1 || count !== 3000)
    console.log(
      JSON.stringify({ tried, accepted, undone, strayed, refused: reasons }),
    );
  // A comment that goes along with a card that looks a lot like its own is
  // hard to rule out. It does have to be rare.
  assert.ok(strayed <= accepted / 1000, `${strayed} comments went elsewhere`);
  // Refusing everything loses nothing either.
  assert.ok(accepted > tried * 0.7, JSON.stringify({ tried, reasons }));
});
