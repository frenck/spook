import assert from "node:assert/strict";
import test from "node:test";

import { dashboardHover } from "../../../src/editor/hover/dashboard-hover.ts";
import { durationHover } from "../../../src/editor/hover/duration.ts";
import { helperCard } from "../../../src/editor/templates/documentation/helpers.ts";
import { initializeTranslations } from "../../../src/i18n.ts";

test("hover documentation follows activation locale and keeps source identifiers and custom descriptions", async () => {
  initializeTranslations("nl", {
    t: (key: string, value: string) => "NL " + key.replace("{0}", value),
  } as Parameters<typeof initializeTranslations>[1]);
  const text = "views:\n  - cards:\n      - type: gauge\n";
  const found = dashboardHover(text, text.indexOf("gauge") + 1);
  assert.ok(found);
  assert.equal(found.card.title, "NL Gauge");
  assert.match(found.card.description ?? "", /^NL Show a numeric/);
  assert.equal(found.card.id, "gauge");
  assert.equal(text.slice(found.start, found.end), "gauge");

  const builtin = helperCard({
    kind: "function",
    name: "states",
    parameters: null,
  });
  assert.equal(builtin?.title, "states");
  assert.match(builtin?.description ?? "", /^NL /);
  const description = "My custom {0} docs";
  assert.equal(
    helperCard({
      kind: "function",
      name: "custom_fn",
      parameters: null,
      description,
    })?.description,
    description,
  );

  const script = "sequence:\n  - delay:\n      minutes: 2";
  const duration = await durationHover(
    script,
    script.indexOf("minutes") + 1,
    "script",
  );
  assert.equal(duration?.title, "NL Duration · minutes");
  assert.match(duration?.description ?? "", /2 minuten/);
});
