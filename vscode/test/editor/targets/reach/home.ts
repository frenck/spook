import { homeData } from "../../../../src/editor/home/home-data.ts";

type Row = Record<string, unknown> & { id: string };

// A small house. The attic is on no floor, and has only lights that are off
// for good.
export const house = {
  floors: [{ id: "ground" }, { id: "cellar", name: "Cellar" }],
  areas: [
    { id: "living_room", name: "Living room", floor_id: "ground" },
    { id: "kitchen", name: "Kitchen", floor_id: "ground", labels: ["cosy"] },
    { id: "attic", name: "Attic" },
    { id: "shed", name: "Shed" },
  ],
  devices: [
    { id: "strip", name: "Power strip", area_id: "living_room" },
    // A part of the strip that hangs somewhere else.
    { id: "plug", name: "Plug", parent_id: "strip", area_id: "kitchen" },
    { id: "lamp", name: "Lamp", area_id: "living_room", labels: ["evening"] },
  ],
  labels: [
    { id: "evening", name: "Evening" },
    { id: "cosy" },
    { id: "unused" },
  ],
  entities: [
    { id: "light.lamp", name: "Lamp", device_id: "lamp", labels: ["evening"] },
    { id: "light.lamp_ring", name: "Ring", device_id: "lamp" },
    {
      id: "light.lamp_status",
      device_id: "lamp",
      category: "config",
      labels: ["cosy"],
    },
    { id: "light.lamp_test", device_id: "lamp", hidden: true },
    // Its device is in the living room, this one is not.
    { id: "light.lamp_remote", device_id: "lamp", area_id: "kitchen" },
    { id: "switch.strip", device_id: "strip" },
    { id: "switch.plug", device_id: "plug" },
    { id: "sensor.strip_power", device_id: "strip" },
    {
      id: "binary_sensor.lamp_battery",
      device_id: "lamp",
      category: "diagnostic",
    },
    { id: "binary_sensor.motion", area_id: "living_room" },
    { id: "binary_sensor.door", area_id: "kitchen" },
    {
      id: "light.all",
      name: "All lights",
      area_id: "living_room",
      integrations: ["group"],
    },
    { id: "light.attic", area_id: "attic", disabled: true },
  ] as Row[],
};

const light = { entity: [{ domain: ["light"] }] };
const services = {
  light: {
    turn_on: { target: light, fields: {} },
    turn_off: { target: light, fields: {} },
  },
  switch: { turn_off: { target: { entity: [{ domain: ["switch"] }] } } },
  homeassistant: { turn_off: { target: null }, restart: { fields: {} } },
  cover: {
    open_cover_tilt: {
      target: { entity: [{ domain: ["cover"], supported_features: [16] }] },
    },
  },
  custom: { quiet: {}, by_device: { target: { device: [{ model: "X" }] } } },
};

const platforms = {
  "motion.detected": {
    target: { entity: [{ domain: ["binary_sensor"], device_class: "motion" }] },
  },
  "battery.became_low": {
    target: {
      entity: [{ domain: ["binary_sensor"], device_class: ["battery"] }],
      primary_entities_only: false,
    },
  },
};

const states = [
  ["light.lamp", {}],
  ["light.all", { entity_id: ["light.lamp", "light.lamp_ring"] }],
  ["binary_sensor.motion", { device_class: "motion" }],
  ["binary_sensor.door", { device_class: "door" }],
  ["binary_sensor.lamp_battery", { device_class: "battery" }],
].map(([entity_id, attributes]) => ({ entity_id, state: "off", attributes }));

export function home(registry: object = house) {
  const requests: string[] = [];
  const answers: Record<string, unknown> = {
    "spook/editor/target_registry": registry,
    get_services: services,
    get_states: states,
    "frontend/get_translations": { resources: {} },
  };
  const data = homeData(
    {
      async request<T>(type: string) {
        requests.push(type);
        if (!(type in answers)) throw new Error("No " + type);
        return structuredClone(answers[type]) as T;
      },
      async subscribe(type: string, _: object, listen: (e: unknown) => void) {
        if (type.endsWith("_platforms/subscribe")) listen(platforms);
        return () => {};
      },
    } as Parameters<typeof homeData>[0],
    ["target.registry"],
  );
  return { data, requests, answers };
}
