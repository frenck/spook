import type { Remote } from "../../connection/session.ts";
import { blueprintSubmission } from "../blueprints/submission.ts";
import { createDocument } from "./create.ts";
import type { Draft } from "./draft.ts";

// Unlike a revision-checked save, retrying a create can make a second entity.
// Record the attempt before sending it so a lost reply survives a reload.
export async function firstSave(
  draft: Draft,
  remote: Remote,
  submitted: string,
  current: () => boolean,
  persist: () => Promise<void>,
) {
  if (!draft.isNew || draft.kind === "dashboard" || remote.home !== draft.home)
    throw new Error("Connect to the home that owns this new draft.");
  if (draft.revision === "creating")
    throw new Error(
      "Creation was already attempted. Check Home Assistant before starting another copy.",
    );
  const { name, config } = await blueprintSubmission(
    remote,
    draft.kind,
    submitted,
  );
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
    return await createDocument(remote, draft.kind, name, config);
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
