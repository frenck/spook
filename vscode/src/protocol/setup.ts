import type { EditorClient } from "./client.ts";

export type SetupIssue = "missing" | "unconfigured" | "inactive" | "outdated";

export class SetupRequired extends Error {
  readonly issue: SetupIssue;

  constructor(issue: SetupIssue) {
    super("Spook setup required");
    this.issue = issue;
  }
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
    if (error instanceof Error && "code" in error && error.code === "not_found")
      throw new SetupRequired("missing");
    throw error;
  }

  const entries = await request<unknown>("config_entries/get", {
    domain: "spook",
  });
  if (
    !Array.isArray(entries) ||
    entries.some(
      (entry) => entry?.domain !== "spook" || typeof entry.state !== "string",
    )
  )
    return "invalid_response";
  if (!entries.length) throw new SetupRequired("unconfigured");
  throw new SetupRequired(
    entries.some((entry) => entry.state === "loaded") ? "outdated" : "inactive",
  );
}
