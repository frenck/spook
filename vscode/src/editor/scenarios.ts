import type { Remote } from "../connection/session.ts";
import { mapping } from "./action-catalog.ts";
import { type Expectation, verdict } from "./dry-expectation.ts";
import { triggerFingerprints } from "./scenario-trigger.ts";

export type ScenarioDomain = "automation" | "script";
export type ScenarioData = {
  name: string;
  assume: Record<string, string>;
  trigger?: string;
  expect: Expectation;
};
export type Scenario = ScenarioData & { id: string; revision: string };
type Operation =
  | { operation: "list" }
  | { operation: "create"; scenario: ScenarioData }
  | ({ scenario_id: string; revision: string } & (
      { operation: "update"; scenario: ScenarioData } | { operation: "delete" }
    ));

const entity = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const uuid = /^[a-f0-9]{32}$/;

function expectation(value: unknown): value is Expectation {
  if (!mapping(value)) return false;
  if (value.no_actions === true) return Object.keys(value).length === 1;
  return (
    typeof value.action === "string" &&
    entity.test(value.action) &&
    Object.keys(value).every((key) =>
      ["action", "data", "target"].includes(key),
    ) &&
    (value.target === undefined ||
      (mapping(value.target) &&
        Object.keys(value.target).length === 1 &&
        typeof value.target.entity_id === "string" &&
        entity.test(value.target.entity_id))) &&
    (value.data === undefined ||
      (mapping(value.data) &&
        Object.entries(value.data).every(
          ([key, v]) =>
            /^[a-z0-9_]+$/.test(key) &&
            (typeof v === "boolean" || Number.isFinite(v)),
        )))
  );
}

function valid(value: unknown, domain: ScenarioDomain): value is Scenario {
  return (
    mapping(value) &&
    typeof value.id === "string" &&
    uuid.test(value.id) &&
    typeof value.revision === "string" &&
    uuid.test(value.revision) &&
    typeof value.name === "string" &&
    !!value.name.trim() &&
    mapping(value.assume) &&
    Object.entries(value.assume).every(
      ([key, state]) => entity.test(key) && typeof state === "string",
    ) &&
    expectation(value.expect) &&
    (domain === "script"
      ? value.trigger === undefined
      : typeof value.trigger === "string" &&
        /^[a-f0-9]{64}$/.test(value.trigger))
  );
}

export async function scenarios(
  remote: Remote,
  domain: ScenarioDomain,
  key: string,
  operation: Operation,
): Promise<Scenario[]> {
  if (!remote.client.result.capabilities.includes("dry.scenarios"))
    throw new Error(
      "Update Spook in Home Assistant and reconnect to use scenarios.",
    );
  let response: unknown;
  try {
    response = await remote.client.request("spook/editor/scenarios", {
      domain,
      item_id: key,
      ...operation,
    });
  } catch (error) {
    if (mapping(error) && error.code === "conflict")
      throw new Error(
        "This scenario changed in Home Assistant. Reopen it before editing.",
      );
    if (operation.operation !== "list")
      throw new Error(
        "Could not confirm the change. Check saved scenarios before trying again.",
      );
    throw error;
  }
  if (
    !mapping(response) ||
    !Array.isArray(response.scenarios) ||
    !response.scenarios.every((item) => valid(item, domain)) ||
    new Set(response.scenarios.map((item) => item.id)).size !==
      response.scenarios.length
  )
    throw new Error("Home Assistant returned invalid scenario data.");
  return response.scenarios;
}

export function listScenarios(
  remote: Remote,
  domain: ScenarioDomain,
  key: string,
) {
  return scenarios(remote, domain, key, { operation: "list" });
}

export async function resolveTrigger(
  config: Record<string, unknown>,
  scenario: Scenario,
) {
  if (!scenario.trigger) return;
  for (const [index, fingerprint] of await triggerFingerprints(config))
    if (fingerprint === scenario.trigger) return index;
  throw new Error(
    "The scenario trigger changed, is disabled or is ambiguous. Review the trigger before saving a new scenario.",
  );
}

export async function runScenario(
  remote: Remote,
  domain: ScenarioDomain,
  entityId: string,
  config: Record<string, unknown>,
  scenario: Scenario,
) {
  if (!entityId.startsWith(domain + ".") || !valid(scenario, domain))
    throw new Error("This scenario does not match the document.");
  const index = await resolveTrigger(config, scenario);
  const answer = await remote.client.request("spook/editor/dry_run", {
    config,
    entity_id: entityId,
    assume: scenario.assume,
    expect: scenario.expect,
    ...(index !== undefined && { trigger: { index } }),
  });
  const result = verdict(mapping(answer) ? answer.expectation : undefined);
  return { status: result.status, message: result.detail, path: result.path };
}
