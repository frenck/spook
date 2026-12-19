import type { Remote } from "../../connection/session.ts";
import { blueprintInputs } from "../blueprints/submission.ts";
import { canCreate, createDocument } from "./create.ts";
import { parseDraft, type Draft } from "./draft.ts";

type DashboardDetails = { name: string; path: string };
type Submission = {
  name: string;
  config: Record<string, unknown>;
  path?: string;
};

export async function entitySubmission(
  remote: Remote,
  kind: "automation" | "script",
  text: string,
): Promise<Submission> {
  const config = parseDraft(text, kind);
  if (typeof config.alias !== "string" || !config.alias.trim())
    throw new Error(`Give this ${kind} a name in alias before saving.`);
  if (kind === "automation" && config.initial_state !== false)
    throw new Error(
      "Keep initial_state: false for the first save so the automation starts off.",
    );

  if (Object.hasOwn(config, "use_blueprint"))
    config.use_blueprint = await blueprintInputs(
      remote,
      kind,
      config.use_blueprint,
    );
  const name = config.alias.trim();
  return { name, config: { ...config, alias: name } };
}

async function submission(
  remote: Remote,
  draft: Draft,
  text: string,
  details?: () => Promise<DashboardDetails | undefined>,
): Promise<Submission | undefined> {
  if (draft.kind !== "dashboard")
    return entitySubmission(remote, draft.kind, text);
  const config = parseDraft(text, draft.kind);
  const dashboard = await details?.();
  return dashboard && { ...dashboard, config };
}

// Unlike a revision-checked save, retrying a create can make a second entity.
// Record the attempt before sending it so a lost reply survives a reload.
export async function firstSave(
  draft: Draft,
  remote: Remote,
  submitted: string,
  current: () => boolean,
  persist: () => Promise<void>,
  details?: () => Promise<DashboardDetails | undefined>,
) {
  if (!draft.isNew || remote.home !== draft.home)
    throw new Error("Connect to the home that owns this new draft.");
  if (draft.revision === "creating")
    throw new Error(
      "Creation was already attempted. Check Home Assistant before starting another copy.",
    );
  if (!canCreate(remote, draft.kind))
    throw new Error("Update Spook and reconnect to create this document.");
  const plan = await submission(remote, draft, submitted, details);
  if (!plan) return;
  const { name, config, path } = plan;
  if (!current())
    throw new Error(
      "The draft or connection changed. Save again to create it.",
    );
  draft.revision = "creating";
  try {
    await persist();
    if (!current())
      throw new Error(
        "The draft or connection changed. Save again to create it.",
      );
  } catch (error) {
    draft.revision = "";
    await persist();
    throw error;
  }
  try {
    return await createDocument(remote, draft.kind, name, config, path);
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      [
        "invalid_config",
        "create_conflict",
        "unauthorized",
        "unknown_command",
        "negotiation_required",
      ].includes(String(error.code))
    ) {
      draft.revision = "";
      await persist();
    }
    throw error;
  }
}
