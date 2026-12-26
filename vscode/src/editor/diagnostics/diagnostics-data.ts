import { homeAssistantLanguage, t } from "../../i18n.ts";
import type { EditorClient } from "../../protocol/client.ts";
import { errorCode, mapping } from "../../protocol/values.ts";
import {
  type LogEntry,
  parseLogs,
  parseRepairs,
  placeLogs,
  type Repair,
  type Section,
  type Snapshot,
} from "./diagnostics-model.ts";
import { integrationsOf } from "./integrations.ts";

type Client = Pick<EditorClient, "request">;

// The same words for every failure, so the tree can say why a group is empty
// without echoing whatever Home Assistant put in an error message.
function unavailable(subject: string, error: unknown): Section<never> {
  const reasons: Record<string, string> = {
    unknown_command: t("{0} is not available on this home.", subject),
    unauthorized: t(
      "Sign in with an administrator account to see {0}.",
      subject.toLowerCase(),
    ),
    timeout: t("Home Assistant did not respond in time."),
    disconnected: t("Disconnected from Home Assistant."),
    invalid_response: t("Home Assistant returned an unexpected answer."),
  };
  return {
    status: "unavailable",
    reason:
      reasons[errorCode(error) ?? ""] ??
      t("Could not load {0}.", subject.toLowerCase()),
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
      {
        language: homeAssistantLanguage(language),
        category: "issues",
        integration: domains,
      },
    );
    return mapping(result?.resources) ? result.resources : {};
  } catch {
    // A repair without its texts still shows its own name.
    return {};
  }
}

export async function loadRepairs(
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
    if (!items) return unavailable(t("Repairs"), { code: "invalid_response" });
    return { status: "ready", items };
  } catch (error) {
    return unavailable(t("Repairs"), error);
  }
}

// What went wrong, with where it comes from. The home says which integrations
// it has while the list can still be on its way.
export async function entriesOf(client: Client, list: unknown) {
  const ask = integrationsOf(client);
  const items = parseLogs(await list);
  if (!items) return;

  const named = items.flatMap(({ clues }) => [...clues.named.keys()]);
  return placeLogs(items, await ask(named));
}

export async function loadLogs(client: Client): Promise<Section<LogEntry>> {
  try {
    const answer = client.request<unknown>("system_log/list");
    const items = await entriesOf(client, answer);
    if (!items) return unavailable(t("Logs"), { code: "invalid_response" });
    return { status: "ready", items };
  } catch (error) {
    return unavailable(t("Logs"), error);
  }
}

// Each half stands alone: a home without the repairs integration still has
// logs, and the other way around. This never rejects.
export async function loadDiagnostics(
  client: Client,
  language: string,
): Promise<Snapshot> {
  const [repairs, logs] = await Promise.all([
    loadRepairs(client, language),
    loadLogs(client),
  ]);
  return { repairs, logs };
}
