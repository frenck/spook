import type { Remote } from "../../connection/session.ts";
import { mapping } from "../../protocol/values.ts";
import { blueprints, type BlueprintKind } from "./catalog.ts";
import { resolvedInputs } from "./visibility.ts";

// Only for first save. An existing instance may intentionally override a
// blueprint default with null.
export async function blueprintInputs(
  remote: Remote,
  kind: BlueprintKind,
  use: unknown,
) {
  if (!mapping(use) || typeof use.path !== "string" || !use.path.trim())
    throw new Error("Choose an installed blueprint in use_blueprint.path.");
  const supplied = use.input ?? {};
  if (!mapping(supplied))
    throw new Error(
      "Use a mapping of input names and values in use_blueprint.input.",
    );

  const installed = await blueprints(remote.client, kind);
  const blueprint = installed.find((item) => item.path === use.path);
  if (!blueprint)
    throw new Error(
      `Choose a ${kind} blueprint installed in this Home Assistant.`,
    );

  // Blank YAML placeholders must not mask defaults that control visibility.
  const values = new Map(Object.entries(supplied));
  for (const input of blueprint.inputs)
    if (values.get(input.id) === null) values.delete(input.id);
  const missing = resolvedInputs(blueprint.inputs, values)
    .filter((input) => input.required && !values.has(input.id))
    .map((input) => input.name);
  if (missing.length)
    throw new Error(
      "Fill in the required blueprint inputs before saving — " +
        missing.join(", ") +
        ".",
    );

  return { ...use, input: Object.fromEntries(values) };
}
