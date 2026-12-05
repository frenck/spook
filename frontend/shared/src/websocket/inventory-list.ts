/**
 * `spook/inventory/list`: every device and entity, one row each.
 * Administrators only. The same rows `homeassistant.list_devices_and_entities`
 * responds with.
 *
 * Not followed live: ask again for a fresh list.
 */
import type { HomeAssistant } from "../hass";
import { callSpookCommand } from "./command";

/** Where something is: its area and the floor that is on, by ID and name. */
export interface InventoryPlace {
  area_id: string | null;
  area: string | null;
  floor_id: string | null;
  floor: string | null;
}

/** One entity, with or without an entry in the entity registry. */
export interface InventoryEntity extends InventoryPlace {
  entity_id: string;
  name: string | null;
  /** The part of the entity ID before the dot. */
  domain: string;
  /** The integration that provides it. Null without a registry entry. */
  integration: string | null;
  device_id: string | null;
  /** The name of its device. */
  device: string | null;
  /** The names of its labels, sorted. */
  labels: string[];
  /** Like `user` or `integration`, null while enabled. */
  disabled_by: string | null;
  /** Like `user` or `integration`, null while shown. */
  hidden_by: string | null;
  /** Its state, like `unavailable`. Null for a disabled entity: it has none. */
  state: string | null;
}

/** One device, a part of another device included. */
export interface InventoryDevice extends InventoryPlace {
  device_id: string;
  name: string | null;
  manufacturer: string | null;
  model: string | null;
  /** Its firmware version. */
  sw_version: string | null;
  /** The integration it is from. */
  integration: string | null;
  /** The names of its labels, sorted. */
  labels: string[];
  /** Like `user` or `integration`, null while enabled. */
  disabled_by: string | null;
  /** How many entities belong to it, the disabled ones included. */
  entity_count: number;
}

/** What `spook/inventory/list` answers: devices by name, entities by ID. */
export interface Inventory {
  devices: InventoryDevice[];
  entities: InventoryEntity[];
}

export const fetchInventory = (hass: HomeAssistant): Promise<Inventory> =>
  callSpookCommand<Inventory>(hass, "spook/inventory/list");
