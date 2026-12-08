/**
 * The devices Spook discovers, as the table on `/discovery` shows them.
 *
 * Read from Spook's discovery catalog when the site builds, by
 * `modules/discovery-catalog.ts`: one JSON file per integration, reviewed by
 * hand. This turns those into rows.
 */

// How Spook hears a device, in the order the page explains them. Each is the
// anchor of its heading under "How Spook listens".
export const DISCOVERY_PROTOCOLS = [
  "zeroconf",
  "ssdp",
  "bluetooth",
  "dhcp",
  "apps",
  "infrared",
] as const;

export type DiscoveryProtocol = (typeof DISCOVERY_PROTOCOLS)[number];

export interface CatalogEntry {
  domain: string;
  name: string;
  device: string;
  // Left out for an integration built into Home Assistant.
  repository?: string;
  rules: { protocol: DiscoveryProtocol; device?: string }[];
}

export interface DiscoveryDevice {
  device: string;
  integration: string;
  url: string;
  // An integration built into Home Assistant, not one from the Marketplace.
  builtIn: boolean;
  protocols: DiscoveryProtocol[];
}

/**
 * One row per device an entry finds, with every way Spook hears it.
 *
 * Most entries find one device. A rule can name a device of its own: LG
 * Infrared finds an air conditioner with one rule and a TV with another.
 */
export function discoveryDevices(entries: CatalogEntry[]): DiscoveryDevice[] {
  const rows = new Map<string, DiscoveryDevice>();

  for (const entry of entries) {
    for (const rule of entry.rules) {
      const device = rule.device ?? entry.device;
      const key = `${entry.domain}\n${device}`;

      const row = rows.get(key) ?? {
        device,
        integration: entry.name,
        url: entry.repository
          ? `https://github.com/${entry.repository}`
          : `https://www.home-assistant.io/integrations/${entry.domain}`,
        builtIn: !entry.repository,
        protocols: [],
      };

      if (!row.protocols.includes(rule.protocol)) {
        row.protocols.push(rule.protocol);
      }
      rows.set(key, row);
    }
  }

  for (const row of rows.values()) {
    row.protocols.sort(
      (a, b) => DISCOVERY_PROTOCOLS.indexOf(a) - DISCOVERY_PROTOCOLS.indexOf(b),
    );
  }

  return [...rows.values()].sort(
    (a, b) =>
      a.device.localeCompare(b.device, "en", { sensitivity: "base" }) ||
      a.integration.localeCompare(b.integration, "en", {
        sensitivity: "base",
      }),
  );
}
