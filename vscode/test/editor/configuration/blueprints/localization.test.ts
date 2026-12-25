import assert from "node:assert/strict";
import test from "node:test";

import { initializeTranslations } from "../../../../src/i18n.ts";

test("selector documentation localizes labels and keeps YAML identifiers", async () => {
  const labels = new Map([
    [
      "Pick an attribute of a specific entity.",
      "Kies een attribuut van een entiteit.",
    ],
    ["Requires {0}.", "Vereist {0}."],
    [
      "Use this entity to populate the available choices.",
      "Gebruik deze entiteit voor de beschikbare keuzes.",
    ],
  ]);
  initializeTranslations("nl", {
    t: (key: string, ...args: string[]) =>
      (labels.get(key) ?? key).replace("{0}", args[0]),
  } as unknown as Parameters<typeof initializeTranslations>[1]);
  const { selectorHelp } =
    await import("../../../../src/editor/configuration/blueprints/selector-help.ts");
  assert.equal(
    selectorHelp().find(({ name }) => name === "attribute")?.description,
    "Kies een attribuut van een entiteit. Vereist entity_id.",
  );
  assert.equal(
    selectorHelp("attribute").find(({ name }) => name === "entity_id")
      ?.description,
    "Gebruik deze entiteit voor de beschikbare keuzes.",
  );
});
