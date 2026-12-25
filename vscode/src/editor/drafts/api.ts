import { displayName } from "../../connection/home.ts";
import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { Capability } from "../../protocol/capabilities.ts";
import { mapping, mappings } from "../../protocol/values.ts";
import { readableKey } from "../home/domain-names.ts";
import { requireSpook } from "../too-old.ts";
import type { DocumentKind, EditorAPI } from "./draft.ts";

// The dashboards or the entities of one kind, in the order of Home Assistant.
export function documentItems(
  result: unknown,
  kind: DocumentKind,
  dashboardMode: "storage" | "yaml" = "storage",
) {
  if (kind === "dashboard") return dashboardItems(result, dashboardMode);

  if (!Array.isArray(result))
    throw new Error(t("Home Assistant did not return its states."));
  return mappings(result).flatMap(({ entity_id: id, attributes }) => {
    if (
      typeof id !== "string" ||
      !id.startsWith(kind + ".") ||
      !/^[a-z_]+\.[a-z0-9_]+$/.test(id)
    )
      return [];

    const name = displayName(
      mapping(attributes) ? attributes.friendly_name : undefined,
      id,
    );
    const key = id.slice(kind.length + 1);
    const unnamedScene = kind === "scene" && (name === id || name === key);
    return [
      { label: unnamedScene ? readableKey(key) || id : name, description: id },
    ];
  });
}

function dashboardItems(result: unknown, wantedMode: "storage" | "yaml") {
  if (!Array.isArray(result))
    throw new Error(t("Home Assistant did not return its dashboards."));
  return mappings(result).flatMap(({ mode, title, url_path: path }) =>
    mode === wantedMode &&
    typeof path === "string" &&
    /^[a-z0-9_-]+$/.test(path)
      ? [{ label: displayName(title, path), description: path }]
      : [],
  );
}

// Never infer the write destination from the selected home alone. Tabs can
// outlive the connection that opened them, including across a home switch.
export function editorAPI(
  current: () => Remote | undefined,
  choose: EditorAPI["choose"],
): EditorAPI {
  function requireHome(home: string, capability: Capability) {
    const active = current();
    if (!active || active.home !== home)
      throw new Error(
        t(
          "Connect to {0} to work on this draft. Your draft is still here.",
          homeName(home),
        ),
      );
    requireSpook(active, capability, "edit");
    return active.client;
  }
  return {
    choose,
    open(home, { kind, id }) {
      return requireHome(home, `${kind}.open`).request(
        `spook/editor/open_${kind}`,
        kind === "dashboard" ? { url_path: id } : { entity_id: id },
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
