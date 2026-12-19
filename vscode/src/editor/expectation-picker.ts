import { window } from "vscode";
import { fieldsOf } from "./action-fields.ts";
import { mapping } from "./action-catalog.ts";
import type { HomeData } from "./home-data.ts";
import {
  expectedValue,
  type CallExample,
  type Expectation,
  type ExpectedAction,
} from "./dry-expectation.ts";

type Choice = {
  label: string;
  description?: string;
  example?: CallExample;
  mode?: "none" | "remove" | "catalog";
};

export async function chooseExpectation(
  home: HomeData,
  examples: CallExample[],
  previous?: Expectation,
): Promise<Expectation | null | undefined> {
  const options: Choice[] = [
    { label: "No action calls", mode: "none" },
    ...examples.map((example) => ({
      label: example.action,
      description: example.targets.join(", "),
      example,
    })),
    { label: "Choose another action from Home Assistant", mode: "catalog" },
  ];
  if (previous) options.push({ label: "Remove expectation", mode: "remove" });
  const choice = await window.showQuickPick(options, {
    title: "What should happen?",
    matchOnDescription: true,
  });
  if (!choice) return;
  if (choice.mode === "none") return { no_actions: true };
  if (choice.mode === "remove") return null;
  let example = choice.example;
  const { services, actions } = await home.actions();
  if (!example) {
    const action = await window.showQuickPick(
      actions.map(({ id, name }) => ({ label: id, description: name })),
      { title: "Which action should be requested?", matchOnDescription: true },
    );
    if (!action) return;
    example = { action: action.label, targets: [], fields: {} };
  }
  const expect: ExpectedAction = { action: example.action };
  const entities = await home.entities();
  const predicted = new Set(example.targets);
  const target = await window.showQuickPick(
    [
      { label: "Any target", id: undefined },
      ...example.targets.map((id) => ({
        label: id,
        id,
        description: "Predicted target",
      })),
      ...entities
        .filter((entity) => !predicted.has(entity.id))
        .map(({ id, name }) => ({ label: id, id, description: name })),
    ],
    {
      title: "Which entity should the action include?",
      matchOnDescription: true,
    },
  );
  if (!target) return;
  if (target.id) expect.target = { entity_id: target.id };
  const fields = new Set(Object.keys(example.fields));
  for (const [name, field] of fieldsOf(services, example.action)) {
    if (
      mapping(field.selector) &&
      ("number" in field.selector || "boolean" in field.selector)
    )
      fields.add(name);
  }
  if (!fields.size) return expect;
  const selected = await window.showQuickPick(
    [
      { label: "Skip data checks", name: undefined },
      ...Array.from(fields, (name) => ({
        label: name,
        name,
        description: Object.hasOwn(example.fields, name)
          ? "Predicted " + example.fields[name]
          : undefined,
      })),
    ],
    { title: "Which value should Spook check?" },
  );
  if (!selected) return;
  if (!selected.name) return expect;
  const name = selected.name;
  const value = await window.showInputBox({
    title: "Expected " + name,
    prompt: "Enter a number, true or false.",
    value: Object.hasOwn(example.fields, name)
      ? String(example.fields[name])
      : undefined,
    validateInput: (text) =>
      expectedValue(text) === undefined
        ? "Enter a finite number, true or false."
        : undefined,
  });
  if (value === undefined) return;
  const parsed = expectedValue(value);
  if (parsed === undefined) return;
  expect.data = { [name]: parsed };
  return expect;
}
