import {
  createCommands,
  deleteCommands,
  openCommands,
  saveCommands,
} from "./requests.ts";
import { mapping } from "./values.ts";

const filled = (value: unknown) => typeof value === "string" && !!value;

function reloaded({ loaded, load_error }: Record<string, unknown>) {
  return (
    typeof loaded === "boolean" &&
    (load_error === null || typeof load_error === "string")
  );
}

function deleted(value: Record<string, unknown>) {
  return value.deleted === true && reloaded(value);
}

function saved(value: Record<string, unknown>) {
  return filled(value.revision) && reloaded(value);
}

function created(type: string, value: Record<string, unknown>) {
  const { key, entity_id: id } = value;
  if (!filled(key) || !saved(value)) return false;

  return (
    id === null ||
    (typeof id === "string" &&
      /^(automation|script|scene)\.[a-z0-9_]+$/.test(id) &&
      type.endsWith("_" + id.split(".")[0]))
  );
}

function opened({ revision, key, ownership, config }: Record<string, unknown>) {
  return (
    filled(revision) &&
    filled(key) &&
    ownership === "managed" &&
    mapping(config)
  );
}

// Whether this is an answer to this request at all. What only reads something
// is checked where it is used.
export function validResult(type: string, value: unknown) {
  if (deleteCommands.has(type)) return mapping(value) && deleted(value);
  if (saveCommands.has(type)) return mapping(value) && saved(value);
  // A new dashboard comes back the way an open one does.
  if (openCommands.has(type) || type === "spook/editor/create_dashboard")
    return mapping(value) && opened(value);
  if (createCommands.has(type)) return mapping(value) && created(type, value);

  if (type === "get_states") return Array.isArray(value);
  return value !== undefined;
}
