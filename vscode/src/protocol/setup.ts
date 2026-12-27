import type { EditorClient } from "./client.ts";
import { errorCode, mapping } from "./values.ts";

export type SetupIssue =
  "missing" | "unconfigured" | "inactive" | "disabled" | "outdated";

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

// Only run after Home Assistant reports an unknown compatibility command.
export async function diagnoseSetup(request: EditorClient["request"]) {
  const user = await request<{ is_admin: boolean }>("auth/current_user");
  if (user?.is_admin === false) return "unauthorized";
  if (user?.is_admin !== true) return "invalid_response";

  try {
    const manifest = await request<{ domain: string }>("manifest/get", {
      integration: "spook",
    });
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
    throw new SetupRequired("outdated");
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
