import { fakeRemote } from "../../home.ts";

export type Call = {
  type: string;
  fields?: Record<string, unknown>;
};

type Reply = (call: Call) => unknown;

export function codedError(code: string) {
  return Object.assign(new Error(`failed: ${code}`), { code });
}

// A home that records every request and answers from `reply`.
export function recordingHome(
  reply: Reply = () => ({}),
  home = "https://home.example/",
) {
  const calls: Call[] = [];
  const remote = fakeRemote({
    home,
    name: "Home",
    async request(type: string, fields?: Record<string, unknown>) {
      const call = { type, fields };
      calls.push(call);
      return reply(call);
    },
    async subscribe() {
      throw new Error("Unexpected subscription");
    },
    client: { homeassistant: "2026.12.2" },
  });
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
