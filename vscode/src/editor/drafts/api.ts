import { displayName } from "../../connection/home.ts";
import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { compareText, t } from "../../i18n.ts";
import type { Capability } from "../../protocol/capabilities.ts";
import { requireSpook } from "../too-old.ts";
import type { DocumentKind, EditorAPI } from "./draft.ts";

export function documentItems(
  result: unknown,
  kind: DocumentKind,
  dashboardMode: "storage" | "yaml" = "storage",
) {
  if (kind === "dashboard") {
    if (!Array.isArray(result))
      throw new Error(t("Home Assistant did not return its dashboards."));
    return result
      .flatMap((dashboard) => {
        const path: unknown = dashboard?.url_path;
        if (
          dashboard?.mode !== dashboardMode ||
          typeof path !== "string" ||
          !/^[a-z0-9_-]+$/.test(path)
        )
          return [];
        return [
          { label: displayName(dashboard.title, path), description: path },
        ];
      })
      .sort(byName);
  }
  if (!Array.isArray(result))
    throw new Error(t("Home Assistant did not return its states."));
  return result
    .flatMap((state) => {
      const id: unknown = state?.entity_id;
      if (
        typeof id !== "string" ||
        !id.startsWith(kind + ".") ||
        !/^[a-z_]+\.[a-z0-9_]+$/.test(id)
      )
        return [];
      const name = displayName(state.attributes?.friendly_name, id);
      const key = id.slice(kind.length + 1);
      const label =
        kind === "scene" && (name === id || name === key)
          ? key
              .replaceAll("_", " ")
              .trim()
              .replace(/^./, (c) => c.toUpperCase()) || id
          : name;
      return [
        {
          label,
          description: id,
        },
      ];
    })
    .sort(byName);
}

type Item = { label: string; description: string };
function byName(a: Item, b: Item) {
  return (
    compareText(a.label, b.label) || compareText(a.description, b.description)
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
