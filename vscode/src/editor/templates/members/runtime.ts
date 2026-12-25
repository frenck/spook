import { isMap, type YAMLMap } from "yaml";

import { t } from "../../../i18n.ts";
import type { DocumentKind } from "../../drafts/draft.ts";
import { variablesIn } from "../../variables/variable-scope.ts";
import { parseYaml } from "../../yaml/parse.ts";

function member(name: string, detail: string, description: string) {
  return { name, detail: t(detail), description: t(description) };
}

export function runtimeMembers(
  text: string,
  offset: number,
  kind: DocumentKind,
  path: string[],
): ReturnType<typeof member>[] {
  const name = path[0];
  const stateContext =
    path.length === 2 && name === "this" && path[1] === "context";
  if (
    kind === "dashboard" ||
    (!stateContext && path.length !== 1) ||
    !["this", "context", "wait", "repeat"].includes(name)
  )
    return [];

  // Use the same parse for visibility and for the action that supplied the
  // value. Later declarations can still shadow a wait or repeat binding.
  const root = parseYaml(text).contents;
  if (!isMap(root)) return [];
  let owner: YAMLMap | undefined;
  const scope = variablesIn(root, offset, kind, (binding, row) => {
    if (binding === name) owner = row;
  });
  const variable = scope.find((entry) => entry.name === name);
  if (!variable || variable.definition) return [];

  if (name === "context" || stateContext) {
    const fields = [
      member("id", "Context ID", "Unique ID of this context."),
      member(
        "parent_id",
        "Parent context ID",
        "ID of the context that caused this one, or none if unknown.",
      ),
      member(
        "user_id",
        "User ID",
        "ID of the user who initiated this context, or none if no user is known.",
      ),
    ];
    if (!stateContext)
      fields.push(
        member(
          "origin_event",
          "Event",
          "The first event associated with the run context, or none if unavailable.",
        ),
      );
    return fields;
  }

  // Automations and scripts capture State.as_dict(), not a live TemplateState.
  if (name === "this")
    return [
      member(
        "entity_id",
        "Entity ID",
        kind === "automation"
          ? "Entity ID of this automation."
          : kind === "script"
            ? "Entity ID of this script."
            : "Entity ID of this scene.",
      ),
      member(
        "state",
        "State",
        kind === "automation"
          ? "State of this automation when Home Assistant captured it."
          : kind === "script"
            ? "State of this script when Home Assistant captured it."
            : "State of this scene when Home Assistant captured it.",
      ),
      member(
        "attributes",
        "Attributes",
        "State attributes captured with the entity state.",
      ),
      member(
        "last_changed",
        "ISO timestamp",
        "When the state value last changed.",
      ),
      member(
        "last_updated",
        "ISO timestamp",
        "When the state value or attributes last changed.",
      ),
      member(
        "last_reported",
        "ISO timestamp",
        "When Home Assistant last received a state report, even if nothing changed.",
      ),
      member(
        "context",
        "State context",
        "The context associated with this captured state.",
      ),
    ];

  if (!owner) return [];
  if (name === "wait") {
    const fields = [
      member(
        "completed",
        "Boolean",
        "True if the wait completed before timing out.",
      ),
      member(
        "remaining",
        "Seconds",
        "Time left when the wait ended, or none if no timeout was set.",
      ),
    ];
    if (owner.has("wait_for_trigger"))
      fields.push(
        member(
          "trigger",
          "Trigger",
          "The trigger that ended the wait, or none if the wait timed out.",
        ),
      );
    return fields;
  }

  const fields = [
    member("index", "Integer", "The current iteration number, starting at 1."),
    member("first", "Boolean", "True on the first iteration."),
  ];
  if (owner.has("count") || owner.has("for_each"))
    fields.push(member("last", "Boolean", "True on the final iteration."));
  if (owner.has("for_each"))
    fields.push(
      member(
        "item",
        "Current item",
        "The current element of the for_each list. Undefined for a null item.",
      ),
    );
  return fields;
}
