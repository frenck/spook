import { readdirSync, readFileSync } from "node:fs";
import { defineNuxtModule } from "@nuxt/kit";

import {
  type CatalogEntry,
  type DiscoveryDevice,
  discoveryDevices,
} from "../app/utils/discovery.ts";

type Node = string | [string, Record<string, unknown>, ...Node[]];

// Every device Spook discovers is one JSON file here, reviewed by hand. The
// page lists what is in it, so there is no second list to keep in step.
const CATALOG = new URL(
  "../../custom_components/spook/discovery/catalog/",
  import.meta.url,
);

/** Hand the devices to every `::discovery-catalog` on a page. */
export function fillDiscoveryCatalog(
  nodes: Node[],
  devices: DiscoveryDevice[],
): void {
  for (const node of nodes) {
    if (typeof node === "string") {
      continue;
    }

    const [tag, props, ...children] = node;
    if (tag === "discovery-catalog") {
      props.devices = devices;
      continue;
    }

    fillDiscoveryCatalog(children, devices);
  }
}

function readCatalog(): CatalogEntry[] {
  return readdirSync(CATALOG)
    .filter((file) => file.endsWith(".json"))
    .map((file) => JSON.parse(readFileSync(new URL(file, CATALOG), "utf-8")));
}

/**
 * The devices Spook discovers, read from its catalog when the site builds,
 * for the table on `/discovery`.
 *
 * Put on the parsed page itself, as a prop of `::discovery-catalog`, so the
 * page and its Markdown copy for AI agents show the same rows.
 */
export default defineNuxtModule({
  meta: { name: "discovery-catalog" },
  setup(_options, nuxt) {
    const devices = discoveryDevices(readCatalog());

    nuxt.hook("content:file:afterParse", ({ content }) => {
      const body = content.body as { type?: string; value?: Node[] };
      if (body?.type !== "minimark" || !body.value) {
        return;
      }

      fillDiscoveryCatalog(body.value, devices);
    });
  },
});
