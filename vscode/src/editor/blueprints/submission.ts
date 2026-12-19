import type { Remote } from "../../connection/session.ts";
import { mapping } from "../../protocol/values.ts";
import { parseDraft } from "../drafts/draft.ts";
import { blueprints, type BlueprintKind } from "./catalog.ts";
import { resolvedInputs } from "./visibility.ts";

// Only for first save. An existing instance may intentionally override a
// blueprint default with null.
export async function blueprintSubmission(
  remote: Remote,
  kind: BlueprintKind,
  text: string,
): Promise<{ name: string; config: Record<string, unknown> }> {
  const config = parseDraft(text, kind);
  if (typeof config.alias !== "string" || !config.alias.trim())
    throw new Error(`Give this ${kind} a name in alias before saving.`);
  if (kind === "automation" && config.initial_state !== false)
    throw new Error(
      "Keep initial_state: false for the first save so the automation starts off.",
    );

  const use = config.use_blueprint;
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

  const name = config.alias.trim();
  return {
    name,
    config: {
      ...config,
      alias: name,
      use_blueprint: { ...use, input: Object.fromEntries(values) },
    },
  };
}
