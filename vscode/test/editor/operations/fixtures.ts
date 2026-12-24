import type { Remote } from "../../../src/connection/session.ts";
import type { Address } from "../../../src/connection/home.ts";

export interface Call {
  type: string;
  fields?: Record<string, unknown>;
}

type Reply = (call: Call) => unknown;

export function codedError(code: string) {
  return Object.assign(new Error(`failed: ${code}`), { code });
}

// A home that records every request and answers from `reply`.
export function fakeRemote(
  reply: Reply = () => ({}),
  home = "https://home.example/",
) {
  const calls: Call[] = [];
  const remote: Remote = {
    home,
    address: home as Address,
    name: "Home",
    client: {
      homeassistant: "2026.12.2",
      result: { reason: null, version: "6.1.3", protocol: 1, capabilities: [] },
      async request<T>(type: string, fields?: Record<string, unknown>) {
        const call = { type, fields };
        calls.push(call);
        return (await reply(call)) as T;
      },
      async subscribe() {
        throw new Error("Unexpected subscription");
      },
      close() {},
    },
  };
  return { remote, calls };
}

export const services = {
  automation: { reload: { fields: {} } },
  script: { reload: { fields: {} } },
  homeassistant: {
    reload_all: {},
    reload_core_config: {},
    reload_custom_templates: {},
    reload_config_entry: {
      fields: { entry_id: { required: true } },
    },
    restart: {},
    check_config: {},
    stop: {},
  },
};
