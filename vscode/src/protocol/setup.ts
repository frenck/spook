import type { EditorClient } from "./client.ts";
import { errorCode, mapping } from "./values.ts";

export type SetupIssue =
  | "missing"
  | "unconfigured"
  | "inactive"
  | "disabled"
  // From before there was an editor in Spook.
  | "outdated"
  // It runs and is new enough, and still has no editor.
  | "unavailable";

// What a person does in Home Assistant on the way to a Spook that works here.
// This window sees by itself when it is done.
export function isStepThere(issue: SetupIssue) {
  return ["missing", "unconfigured", "outdated"].includes(issue);
}

// The first Spook with an editor. An older one does not know our questions, so
// it cannot say itself that it is too old.
export const firstWithEditor = "6.2.0";

export class SetupRequired extends Error {
  readonly issue: SetupIssue;

  readonly starting: boolean;

  constructor(issue: SetupIssue, starting = false) {
    super("Spook setup required");
    this.issue = issue;
    this.starting = starting;
  }
}

type SpookEntry = { state: string; disabled_by?: unknown; source?: unknown };

function isSpookEntry(entry: unknown): entry is SpookEntry {
  return (
    mapping(entry) &&
    entry.domain === "spook" &&
    typeof entry.state === "string"
  );
}

function hasNoEditorYet(version: unknown) {
  const [, major, minor] = /^(\d+)\.(\d+)\./.exec(String(version)) ?? [];
  if (!major) return false;
  const [firstMajor, firstMinor] = firstWithEditor.split(".").map(Number);
  return (
    Number(major) < firstMajor ||
    (Number(major) === firstMajor && Number(minor) < firstMinor)
  );
}

// Only run after Home Assistant reports an unknown compatibility command.
export async function diagnoseSetup(request: EditorClient["request"]) {
  const user = await request<{ is_admin: boolean }>("auth/current_user");
  if (user?.is_admin === false) return "unauthorized";
  if (user?.is_admin !== true) return "invalid_response";

  let manifest: { domain: string; version?: unknown };
  try {
    manifest = await request("manifest/get", { integration: "spook" });
    if (manifest?.domain !== "spook") return "invalid_response";
  } catch (error) {
    if (errorCode(error) === "not_found") throw new SetupRequired("missing");
    throw error;
  }

  const entries = await request<unknown>("config_entries/get", {
    domain: "spook",
  });
  if (!Array.isArray(entries) || !entries.every(isSpookEntry))
    return "invalid_response";
  if (!entries.length) throw new SetupRequired("unconfigured");
  // Home Assistant sets disabled_by before unloading a running entry and
  // skips both disabled and ignored entries during setup.
  if (
    entries.every(
      (entry) => entry.disabled_by === "user" && entry.source !== "ignore",
    )
  )
    throw new SetupRequired("disabled");
  const enabled = entries.filter(
    (entry) => !entry.disabled_by && entry.source !== "ignore",
  );
  if (enabled.some((entry) => entry.state === "loaded"))
    throw new SetupRequired(
      hasNoEditorYet(manifest.version) ? "outdated" : "unavailable",
    );
  // Home Assistant may accept WebSocket connections before Spook finishes setup.
  const starting = enabled.some((entry) =>
    [
      "not_loaded",
      "setup_in_progress",
      "setup_retry",
      "unload_in_progress",
    ].includes(entry.state),
  );
  throw new SetupRequired("inactive", starting);
}

// What keeps Spook from running, for who has a connection to ask it over.
export async function setupIssue(request: EditorClient["request"]) {
  try {
    await diagnoseSetup(request);
  } catch (error) {
    if (error instanceof SetupRequired) return error;
    throw error;
  }
}

export type SetupHandler = (
  issue: SetupRequired,
  request: EditorClient["request"],
  homeassistant: string,
) => Promise<"retry" | "cancel" | "manual">;

export class SetupHandled extends Error {
  readonly retry: boolean;

  constructor(retry: boolean) {
    super("Setup handled");
    this.retry = retry;
  }
}
