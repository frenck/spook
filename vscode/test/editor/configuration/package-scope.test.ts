import assert from "node:assert/strict";
import test from "node:test";

import { sections } from "../../../src/editor/configuration/sections.ts";
import { configurationOutline } from "../../../src/editor/navigation/configuration-outline.ts";
import { configurationIndex } from "../../../src/editor/navigation/configuration-symbols.ts";
const packageMap = `hall:
  automation entry:
    - alias: Welcome
      triggers: []
      actions: []
  script:
    lights:
      sequence: []
`;
for (const [domain, source] of [
  ["packages", packageMap],
  ["homeassistant", "packages:\n" + packageMap.replace(/^./gm, "  $&")],
]) {
  test(
    domain + " projects package automations and scripts with original offsets",
    () => {
      const items = sections(source, domain);
      assert.deepEqual(
        items.map((item) => item.kind),
        ["automation", "script"],
      );
      assert.equal(
        source.indexOf("Welcome"),
        items[0].start + items[0].text.indexOf("Welcome"),
      );
      const index = configurationIndex(source, domain, "included.yaml", false);
      assert.deepEqual(
        index.symbols.map((item) => item.kind),
        ["automation", "script"],
      );
      const outline = configurationOutline(source, domain);
      const group = domain === "packages" ? outline[0] : outline[0].children[0];
      assert.equal(group.name, "hall");
      assert.equal(group.children[0].children[0].name, "Welcome");
    },
  );
}
