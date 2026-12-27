import assert from "node:assert/strict";
import test from "node:test";

import { scheduleRule } from "../../../src/editor/live/schedule-condition.ts";
import { scheduleTriggerRule } from "../../../src/editor/live/schedule-trigger.ts";
import { currentScope } from "../../../src/editor/runs/debug/scope.ts";
import { detailLabel } from "../../../src/editor/runs/presentation.ts";
import { initializeTranslations } from "../../../src/i18n.ts";

test("live rules and recorded runs localize display values after activation only", () => {
  const nl: Record<string, string> = {
    "Fires {0} before {1}.": "Wordt {0} vóór {1} geactiveerd.",
    sunrise: "zonsopkomst",
    "Today must be {0}.": "Vandaag moet het {0} zijn.",
    "Value {0} · expected {1}": "Waarde {0} · verwacht {1}",
    "above {0}": "boven {0}",
    "below {0}": "onder {0}",
    "{0} field": "{0} veld",
    "{0} fields": "{0} velden",
  };
  initializeTranslations("nl", {
    t: (key: string, ...args: (string | number)[]) =>
      (nl[key] ?? key).replace(/\{(\d+)\}/g, (_, i) => String(args[i])),
  } as Parameters<typeof initializeTranslations>[1]);
  assert.equal(
    scheduleTriggerRule({ trigger: "sun", event: "sunrise", offset: -120 }),
    "Wordt 2 minuten vóór zonsopkomst geactiveerd.",
  );
  assert.equal(
    scheduleRule({ condition: "time", weekday: ["mon", "fri"] }),
    "Vandaag moet het maandag of vrijdag zijn.",
  );
  assert.equal(
    detailLabel("Value 19.5 · expected above 10 and below 22"),
    "Waarde 19,5 · verwacht boven 10 en onder 22",
  );
  assert.deepEqual(
    currentScope([
      { name: "trigger", value: "1 field" },
      { name: "this", value: "2 fields" },
    ]),
    [
      { name: "trigger", value: "1 veld" },
      { name: "this", value: "2 velden" },
    ],
  );
  assert.equal(currentScope([{ name: "this", value: "2 velden" }]), undefined);
});
