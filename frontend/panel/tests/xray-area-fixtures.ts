/** An area of X-ray, as `spook/xray/area` answers it, for the tests. */
import type {
  XrayArea,
  XrayAreaDevice,
} from "@spook/shared/websocket/xray-area";

export const areaDevice = (
  id: string,
  overrides: Partial<XrayAreaDevice> = {},
): XrayAreaDevice => ({
  id,
  name: id,
  kind: "device",
  integration: "zha",
  hub: null,
  part_of: null,
  same_as: [],
  state: "ok",
  battery: null,
  domain: null,
  integration_name: "Zigbee Home Automation",
  battery_low: false,
  area_inherited: false,
  area_from_whole: false,
  icon: null,
  twin_of: null,
  manufacturer: null,
  model: null,
  entities: [],
  ...overrides,
});

export const areaAnswer = (overrides: Partial<XrayArea> = {}): XrayArea => ({
  area: { id: "living", name: "Living room", floor: "ground", icon: null },
  devices: [],
  entities: [],
  links: [],
  others: {},
  ...overrides,
});
