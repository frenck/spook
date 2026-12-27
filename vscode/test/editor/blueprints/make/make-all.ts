import { text as read } from "node:stream/consumers";

import type { BlueprintKind } from "../../../../src/editor/blueprints/catalog.ts";
import { makeBlueprint } from "../../../../src/editor/blueprints/make/blueprint.ts";
import {
  canBeInput,
  candidatesIn,
} from "../../../../src/editor/blueprints/make/candidates.ts";
import {
  type Details,
  suggestedInputs,
  takenNames,
} from "../../../../src/editor/blueprints/make/inputs.ts";
import {
  doesTheSame,
  filledIn,
} from "../../../../src/editor/blueprints/make/proof.ts";
import {
  outdented,
  sourceOf,
} from "../../../../src/editor/blueprints/make/source.ts";
import { useEdit } from "../../../../src/editor/blueprints/make/use.ts";
import { sections } from "../../../../src/editor/configuration/sections.ts";
import { render } from "../../../../src/editor/drafts/draft.ts";

// Makes a blueprint of everything it gets, with everything ticked. This is the
// half of `script/blueprint_agreement.py` that runs in the extension.
type Task = {
  kind: BlueprintKind;
  // The values of a draft, the text of a file, or a file with several in it.
  config?: Record<string, unknown>;
  text?: string;
  file?: string;
};

// A home that knows every ID, so nothing is left out for not being there.
const knowsAll: Details = {
  has: () => true,
  name: () => undefined,
  deviceClass: () => undefined,
  unit: () => undefined,
  integration: () => undefined,
  entityKind: () => undefined,
};

function made(kind: BlueprintKind, written: string, inFile: boolean) {
  const before = inFile ? outdented(written) : written;
  const source = sourceOf(kind, before, inFile);
  if ("problem" in source) return { kind, before, problem: source.problem };

  const home = inFile ? knowsAll : undefined;
  const candidates = candidatesIn(source, home).filter(canBeInput);
  if (!candidates.length) return { kind, before, problem: "Nothing to tick" };
  const inputs = suggestedInputs(candidates, takenNames(source), home);
  const blueprint = makeBlueprint(source, { name: "Everything" }, inputs, home);
  if (!blueprint) return { kind, before, failed: "No blueprint" };

  const filled = filledIn(source, blueprint);
  const path = "my_blueprints/everything.yaml";
  const edit = useEdit(written, source, path, blueprint);
  return {
    kind,
    before,
    blueprint: blueprint.text,
    after:
      edit &&
      outdented(
        written.slice(0, edit.start) + edit.text + written.slice(edit.end),
      ),
    proven: !!filled && doesTheSame(source, blueprint, filled),
    left: blueprint.left.map(({ line }) => line),
    things: candidates
      .filter(({ kind }) => kind === "entity" || kind === "device")
      .map(({ value }) => value),
  };
}

function* results({ kind, config, text, file }: Task) {
  if (config) yield made(kind, render(config), false);
  if (text !== undefined) yield made(kind, text, true);
  if (file !== undefined)
    for (const domain of ["automation", "script", undefined])
      for (const section of sections(file, domain))
        // Something else in the documentation can look like one from far away.
        if (/^\s*(?:actions?|sequence)[ \t]*:/m.test(section.text))
          yield made(section.kind, section.text, true);
}

const tasks = JSON.parse(await read(process.stdin)) as Task[];
const answers = tasks.map((task) => {
  try {
    return [...results(task)];
  } catch (error) {
    const failed = String((error as Error).stack);
    return [{ kind: task.kind, before: task.text, failed }];
  }
});
process.stdout.write(JSON.stringify(answers));
