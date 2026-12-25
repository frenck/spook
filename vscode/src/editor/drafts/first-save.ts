import type { Remote } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import { errorCode } from "../../protocol/values.ts";
import { blueprintInputs } from "../blueprints/submission.ts";
import { SpookTooOld } from "../too-old.ts";
import { canCreate, createDocument } from "./create.ts";
import { type Draft, parseDraft } from "./draft.ts";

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
    throw new Error(t("Give this {0} a name in alias before saving.", t(kind)));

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
  if (draft.kind === "scene") {
    const config = parseDraft(text, "scene");
    if (typeof config.name !== "string" || !config.name.trim())
      throw new Error(t("Give this scene a name before saving."));
    const name = config.name.trim();
    return { name, config: { ...config, name } };
  }
  if (draft.kind !== "dashboard")
    return entitySubmission(remote, draft.kind, text);
  const config = parseDraft(text, draft.kind);
  const dashboard = await details?.();
  return dashboard && { ...dashboard, config };
}

// Home Assistant said no, or was never asked. Nothing was made, so the draft
// can be saved again. Any other error leaves that open.
const refusals = [
  "invalid_config",
  "create_conflict",
  "unauthorized",
  "unknown_command",
  "negotiation_required",
  "disconnected",
];
// A dashboard is made first and read back after that. So for a dashboard these
// two can also mean that it is there already.
export const dashboardMayExist = ["not_editable", "storage_error"];

function refused(kind: Draft["kind"], error: unknown) {
  const code = errorCode(error);
  if (code === undefined) return false;
  return (
    refusals.includes(code) ||
    (kind !== "dashboard" && dashboardMayExist.includes(code))
  );
}

type FirstSave = {
  draft: Draft;
  remote: Remote;
  submitted: string;
  current: () => boolean;
  persist: () => Promise<void>;
  details?: () => Promise<DashboardDetails | undefined>;
  beforeWrite?: (draft: Draft) => void;
  // The tab can close and reopen while Home Assistant is busy.
  rejected?: () => Promise<void>;
};

// Unlike a revision-checked save, retrying a create can make a second entity.
// Record the attempt before sending it so a lost reply survives a reload.
export async function firstSave({
  draft,
  remote,
  submitted,
  current,
  persist,
  details,
  beforeWrite,
  rejected = persist,
}: FirstSave) {
  if (!draft.isNew || remote.home !== draft.home)
    throw new Error(t("Connect to the home that owns this new draft."));
  if (draft.revision === "creating")
    throw new Error(
      t(
        "Creation was already attempted. Check Home Assistant before starting another copy.",
      ),
    );
  if (!canCreate(remote, draft.kind)) throw new SpookTooOld(remote, "create");
  const plan = await submission(remote, draft, submitted, details);
  if (!plan) return;
  const { name, config, path } = plan;
  if (!current())
    throw new Error(
      t("The draft or connection changed. Save again to create it."),
    );
  draft.revision = "creating";
  try {
    await persist();
    if (!current())
      throw new Error(
        t("The draft or connection changed. Save again to create it."),
      );
    beforeWrite?.(draft);
  } catch (error) {
    draft.revision = "";
    await persist();
    throw error;
  }
  try {
    return await createDocument(remote, draft.kind, name, config, path);
  } catch (error) {
    if (refused(draft.kind, error)) {
      draft.revision = "";
      await rejected();
    }
    throw error;
  }
}
