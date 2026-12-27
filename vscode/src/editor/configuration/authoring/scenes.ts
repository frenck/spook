import { isAlias, isMap, isNode, isScalar, isSeq } from "yaml";

import { t } from "../../../i18n.ts";
import { homeReads } from "../../yaml/home-reads.ts";
import { pairOf, primitiveText } from "../../yaml/plain.ts";
import { atKey } from "./cursor.ts";
import type { Analysis, Section } from "./types.ts";

const sceneKeys = {
  name: t("Required. The name Home Assistant displays for this scene."),
  entities: t(
    "Required. Map each entity ID to a state or to a state with attributes.",
  ),
  id: t("A unique ID that lets the scene editor identify this scene."),
  icon: t("The icon shown for the scene, such as mdi:movie."),
  metadata: t("Extra information saved by the Home Assistant scene editor."),
};
const stateKeys = {
  state: 'Required alongside attributes. The state to restore, such as "on".',
};

export function scenes({ node, text }: Section): Analysis {
  const contexts: { target: unknown; keys: Record<string, string> }[] = [];
  const result: Analysis = {
    fields: [],
    issues: [],
    symbols: [],
    suggestions(offset) {
      for (const { target, keys } of contexts) {
        if (atKey(text, offset, target))
          return Object.entries(keys)
            .filter(([key]) => !isMap(target) || !target.has(key))
            .map(([key, description]) => ({
              key,
              description,
              // Everything that uses an anchor would get the same ID.
              isId: key === "id" && !(isNode(target) && target.anchor),
            }));
      }
      return [];
    },
  };

  function describe(target: unknown, keys: Record<string, string>) {
    contexts.push({ target, keys });
    if (!isMap(target)) return;
    for (const { key } of target.items) {
      if (
        !isScalar(key) ||
        !key.range ||
        !Object.hasOwn(keys, String(key.value))
      )
        continue;
      const [start, end] = key.range;
      const label = String(key.value);
      result.fields.push({ start, end, label, description: keys[label] });
    }
  }

  function issue(target: unknown, message: string) {
    if (!isNode(target) || !target.range) return;
    const [start, end] = target.range;
    result.issues.push({ start, end, message });
  }

  function scene(entry: unknown) {
    if (!isNode(entry) || entry.tag || isAlias(entry)) return;
    if (isMap(entry) && entry.has("platform")) {
      if (entry.get("platform") === "homeassistant")
        collect(entry.get("states", true));
      return;
    }
    describe(entry, sceneKeys);
    if (!isMap(entry) || !entry.range || entry.has("<<")) return;
    const keyFor = (field: string) =>
      pairOf(entry, field)?.key ?? entry.items[0]?.key ?? entry;
    const name = entry.get("name", true);
    const label =
      isScalar(name) && !name.tag ? primitiveText(name.value) : undefined;
    if (label !== undefined) {
      const [start, end] = entry.range;
      result.symbols.push({ label, start, end });
    } else if (!isAlias(name) && !name?.tag) {
      issue(keyFor("name"), t("A scene needs a name."));
    }

    const entities = entry.get("entities", true);
    if (isAlias(entities) || entities?.tag) return;
    if (!isMap(entities)) {
      issue(
        keyFor("entities"),
        t("A scene needs an entities mapping of entity IDs to states."),
      );
      return;
    }

    for (const { key, value } of entities.items) {
      if (!isScalar(key) || key.tag || key.value === "<<") continue;
      if (!/^[a-z0-9_]+\.[a-z0-9_]+$/i.test(String(key.value)))
        issue(key, t("Use an entity ID such as light.desk."));
      if (isMap(value) && (value.tag || value.has("<<"))) continue;
      describe(value, stateKeys);
      if (isMap(value)) {
        if (!value.has("state")) {
          issue(key, t("Include state alongside the entity attributes."));
          continue;
        }
      }
      const state = isMap(value) ? value.get("state", true) : value;
      if (!isNode(state) || state.tag || isAlias(state)) continue;
      // A number without quotes gets a message of its own, with a fix.
      if (isScalar(state) && state.type === "PLAIN") {
        const { type } = homeReads(state.source ?? "");
        if (type === "number" || type === "date") continue;
      }
      if (
        !isScalar(state) ||
        !["string", "boolean"].includes(typeof state.value)
      )
        issue(
          state.range?.[0] === state.range?.[1] ? key : state,
          t(
            "Use a string or boolean for the scene state. Quote numeric states.",
          ),
        );
    }
  }

  function collect(value: unknown) {
    if (isSeq(value)) value.items.forEach(scene);
    else scene(value);
  }
  collect(node);
  // A new list item can start just after the previous map's trailing whitespace.
  contexts.reverse();
  return result;
}
