import type { EditorClient } from "../../protocol/client.ts";
import { mapping } from "../../protocol/values.ts";
import {
  parseLogs,
  parseRepairs,
  type Repair,
  type LogEntry,
  type Section,
  type Snapshot,
} from "./diagnostics-model.ts";

type Client = Pick<EditorClient, "request">;

function code(error: unknown) {
  return mapping(error) && typeof error.code === "string"
    ? error.code
    : undefined;
}

// The same words for every failure, so the tree can say why a group is empty
// without echoing whatever Home Assistant put in an error message.
function unavailable(subject: string, error: unknown): Section<never> {
  const reasons: Record<string, string> = {
    unknown_command: `${subject} is not available on this home.`,
    unauthorized: `Sign in with an administrator account to see ${subject.toLowerCase()}.`,
    timeout: "Home Assistant did not respond in time.",
    disconnected: "Disconnected from Home Assistant.",
    invalid_response: "Home Assistant returned an unexpected answer.",
  };
  return {
    status: "unavailable",
    reason:
      reasons[code(error) ?? ""] ?? `Could not load ${subject.toLowerCase()}.`,
  };
}

// Titles live in the integration's translations. Without them a repair is
// still listed, under a title made from its key.
async function issueTranslations(
  client: Client,
  language: string,
  domains: string[],
) {
  if (!domains.length) return {};
  try {
    const result = await client.request<{ resources: unknown }>(
      "frontend/get_translations",
      { language, category: "issues", integration: domains },
    );
    return mapping(result?.resources) ? result.resources : {};
  } catch {
    return {};
  }
}

async function loadRepairs(
  client: Client,
  language: string,
): Promise<Section<Repair>> {
  try {
    const result = await client.request<unknown>("repairs/list_issues");
    const domains = new Set<string>();
    if (mapping(result) && Array.isArray(result.issues))
      for (const issue of result.issues)
        if (mapping(issue) && typeof issue.domain === "string")
          domains.add(issue.domain);
    const resources = await issueTranslations(client, language, [...domains]);
    const items = parseRepairs(result, resources);
    if (!items) return unavailable("Repairs", { code: "invalid_response" });
    return { status: "ready", items };
  } catch (error) {
    return unavailable("Repairs", error);
  }
}

async function loadLogs(client: Client): Promise<Section<LogEntry>> {
  try {
    const items = parseLogs(await client.request<unknown>("system_log/list"));
    if (!items) return unavailable("Logs", { code: "invalid_response" });
    return { status: "ready", items };
  } catch (error) {
    return unavailable("Logs", error);
  }
}

// Each half stands alone: a home without the repairs integration still has
// logs, and the other way around. This never rejects.
export async function loadDiagnostics(
  client: Client,
  language = "en",
): Promise<Snapshot> {
  const [repairs, logs] = await Promise.all([
    loadRepairs(client, language),
    loadLogs(client),
  ]);
  return { repairs, logs };
}
