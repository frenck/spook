import type { Remote } from "../connection/session.ts";
import type { EditorAPI } from "./automation.ts";
import { displayName } from "../connection/home.ts";

export function automations(states: unknown) {
  if (!Array.isArray(states))
    throw new Error("Home Assistant did not return its states.");
  return states
    .flatMap((state) => {
      const id: unknown = state?.entity_id;
      if (typeof id !== "string" || !/^automation\.[a-z0-9_]+$/.test(id))
        return [];
      return [
        {
          label: displayName(state.attributes?.friendly_name, id),
          description: id,
        },
      ];
    })
    .sort(
      (a, b) =>
        a.label.localeCompare(b.label) ||
        a.description.localeCompare(b.description),
    );
}

// Never infer the write destination from the selected home alone. Tabs can
// outlive the connection that opened them, including across a home switch.
export function editorAPI(
  current: () => Remote | undefined,
  choose: EditorAPI["choose"],
): EditorAPI {
  function requireHome(home: string, capability: string) {
    const active = current();
    if (!active || active.home !== home)
      throw new Error(
        `Connect to ${home} to work on this automation. Your draft is still here.`,
      );
    if (!active.client.result.capabilities.includes(capability))
      throw new Error(
        "Update Spook in Home Assistant and reconnect to edit automations.",
      );
    return active.client;
  }
  return {
    choose,
    open(home, entityId) {
      return requireHome(home, "automation.open").request(
        "spook/editor/open_automation",
        { entity_id: entityId },
      );
    },
    save(home, key, revision, config) {
      return requireHome(home, "automation.save").request(
        "spook/editor/save_automation",
        { key, revision, config },
      );
    },
  };
}
