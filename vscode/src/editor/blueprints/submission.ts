import { isScalar, parseDocument } from "yaml";

import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { mapping } from "../../protocol/values.ts";
import { type BlueprintKind, blueprints } from "./catalog.ts";
import { resolvedInputs } from "./visibility.ts";

// Only for first save. An existing instance may intentionally override a
// blueprint default with null.
export async function blueprintInputs(
  remote: Remote,
  kind: BlueprintKind,
  use: unknown,
) {
  if (!mapping(use) || typeof use.path !== "string" || !use.path.trim())
    throw new Error(t("Choose an installed blueprint in use_blueprint.path."));
  const supplied = use.input ?? {};
  if (!mapping(supplied))
    throw new Error(
      t("Use a mapping of input names and values in use_blueprint.input."),
    );

  const installed = await blueprints(remote.client, kind);
  const blueprint = installed.find((item) => item.path === use.path);
  if (!blueprint)
    throw new Error(
      kind === "automation"
        ? t("Choose an automation blueprint installed in this Home Assistant.")
        : t("Choose a script blueprint installed in this Home Assistant."),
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
      t(
        "Fill in the required blueprint inputs before saving — {0}.",
        missing.join(", "),
      ),
    );

  return { ...use, input: Object.fromEntries(values) };
}

// Adoption keeps the user's YAML, including placeholders omitted at creation.
// Keep those defaults only while the same inputs are still absent on the home
// and unchanged in the editor. Typing an explicit null or ~ is an edit.
export function preserveBlueprintDefaults(
  use: unknown,
  saved: unknown,
  original: string | undefined,
  submitted: string,
) {
  if (
    !original ||
    !mapping(use) ||
    !mapping(saved) ||
    typeof use.path !== "string" ||
    use.path !== saved.path ||
    !mapping(use.input)
  )
    return;
  const stored = saved.input ?? {};
  if (!mapping(stored)) return;
  const input = use.input;
  const missing = Object.keys(input).filter(
    (key) => input[key] === null && !Object.hasOwn(stored, key),
  );
  if (!missing.length) return;
  const options = { stringKeys: true, logLevel: "error" } as const;
  const base = parseDocument(original, options);
  if (base.errors.length || base.getIn(["use_blueprint", "path"]) !== use.path)
    return;
  const edited = parseDocument(submitted, options);
  for (const key of missing) {
    const path = ["use_blueprint", "input", key];
    const before = base.getIn(path, true);
    const after = edited.getIn(path, true);
    if (
      isScalar(before) &&
      before.value === null &&
      isScalar(after) &&
      before.source === after.source &&
      before.tag === after.tag
    )
      delete input[key];
  }
}
