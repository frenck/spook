import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { countChecks } from "../shared/utils/checks.ts";

test("rules and checks from outside both count, code that builds them does not", () => {
  const catalogue = `
_SPOOK_RULES: Final = {
    Part.AUTOMATIONS: {
        "alert_unknown_notifiers": WEIGHT_BROKEN,
        "automation_unknown_icons": WEIGHT_AMISS,
    },
}
_OUTSIDE: Final = (
    Check("low_batteries", Lens.RELIABLE, WEIGHT_AMISS),
    Check(HOME_ASSISTANT_AGE, Lens.UP_TO_DATE, WEIGHT_LOSS),
    Check(
        "scripts_not_loading",
        Lens.CONFIGURATION,
    ),
)
        Check(key, Lens.CONFIGURATION, weight, part=part, spook_rule=True)
`;

  assert.equal(countChecks(catalogue), 5);
});

test("the catalogue of the integration still reads the same way", () => {
  const catalogue = readFileSync(
    new URL(
      "../../custom_components/spook/happiness/catalogue.py",
      import.meta.url,
    ),
    "utf-8",
  );

  // The website says "over 120". Far fewer means the catalogue is written
  // another way now, and the number on the home page is wrong.
  assert.ok(countChecks(catalogue) > 120);
});
