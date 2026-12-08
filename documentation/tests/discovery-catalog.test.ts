import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { discoveryDevices } from "../app/utils/discovery.ts";
import { fillDiscoveryCatalog } from "../modules/discovery-catalog.ts";

type Node = string | [string, Record<string, unknown>, ...Node[]];

const CATALOG = new URL(
  "../../custom_components/spook/discovery/catalog/",
  import.meta.url,
);

test("an entry is one row per device, with every way Spook hears it", () => {
  const rows = discoveryDevices([
    {
      domain: "meshtastic",
      name: "Meshtastic",
      device: "Meshtastic radio",
      repository: "meshtastic/home-assistant",
      rules: [
        { protocol: "bluetooth" },
        { protocol: "zeroconf" },
        { protocol: "bluetooth" },
      ],
    },
  ]);

  assert.deepEqual(rows, [
    {
      device: "Meshtastic radio",
      integration: "Meshtastic",
      url: "https://github.com/meshtastic/home-assistant",
      builtIn: false,
      protocols: ["zeroconf", "bluetooth"],
    },
  ]);
});

test("a rule with a device of its own is a row of its own", () => {
  const rows = discoveryDevices([
    {
      domain: "lg_infrared",
      name: "LG Infrared",
      device: "Air conditioner (LG protocol)",
      rules: [
        { protocol: "infrared", device: "Air conditioner (LG protocol)" },
        { protocol: "infrared", device: "LG TV" },
      ],
    },
  ]);

  assert.deepEqual(
    rows.map((row) => [row.device, row.url, row.builtIn]),
    [
      [
        "Air conditioner (LG protocol)",
        "https://www.home-assistant.io/integrations/lg_infrared",
        true,
      ],
      ["LG TV", "https://www.home-assistant.io/integrations/lg_infrared", true],
    ],
  );
});

test("every entry of the catalog is on the page", () => {
  const entries = readdirSync(CATALOG)
    .filter((file) => file.endsWith(".json"))
    .map((file) => JSON.parse(readFileSync(new URL(file, CATALOG), "utf-8")));
  const rows = discoveryDevices(entries);

  assert.ok(entries.length > 0);
  assert.deepEqual(
    new Set(rows.map((row) => row.integration)),
    new Set(entries.map((entry) => entry.name)),
  );
});

test("the devices go to the component, wherever it is on the page", () => {
  const devices = discoveryDevices([]);
  const component: Node = ["discovery-catalog", {}];
  const nodes: Node[] = [
    ["fold", { label: "List" }, ["p", {}, "Hi"], component],
  ];

  fillDiscoveryCatalog(nodes, devices);

  assert.equal(component[1].devices, devices);
});
