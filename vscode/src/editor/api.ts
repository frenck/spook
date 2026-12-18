import type { Remote } from "../connection/session.ts";
import { documentKind, type DocumentKind, type EditorAPI } from "./draft.ts";
import { displayName } from "../connection/home.ts";

export function documentItems(states: unknown, kind: DocumentKind) {
  if (!Array.isArray(states))
    throw new Error("Home Assistant did not return its states.");
  return states
    .flatMap((state) => {
      const id: unknown = state?.entity_id;
      if (
        typeof id !== "string" ||
        !id.startsWith(kind + ".") ||
        !/^[a-z_]+\.[a-z0-9_]+$/.test(id)
      )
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
        `Connect to ${home} to work on this draft. Your draft is still here.`,
      );
    if (!active.client.result.capabilities.includes(capability))
      throw new Error(
        "Update Spook in Home Assistant and reconnect to edit this document.",
      );
    return active.client;
  }
  return {
    choose,
    open(home, entityId) {
      const kind = documentKind(entityId);
      return requireHome(home, `${kind}.open`).request(
        `spook/editor/open_${kind}`,
        { entity_id: entityId },
      );
    },
    save(home, kind, key, revision, config) {
      return requireHome(home, `${kind}.save`).request(
        `spook/editor/save_${kind}`,
        { key, revision, config },
      );
    },
  };
}
