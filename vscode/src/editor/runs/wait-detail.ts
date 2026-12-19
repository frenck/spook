import { mapping } from "../../protocol/values.ts";
import { elapsedDuration } from "./elapsed.ts";

export function waitDetail(result: unknown): string | undefined {
  if (!mapping(result) || !mapping(result.wait)) return;
  const { completed, remaining } = result.wait;
  if (typeof completed !== "boolean") return;

  // Home Assistant sets timeout only when the wait aborts the script.
  // A continued timeout also leaves zero seconds and completed=false.
  // A template can succeed immediately even with a zero timeout.
  if (
    result.timeout === true &&
    (completed || (remaining !== undefined && remaining !== 0))
  )
    return;
  if (result.timeout === true || (!completed && remaining === 0))
    return "Wait timed out";

  const status = completed ? "Wait completed" : "Waiting when recorded";
  if (remaining === null || remaining === undefined) return status;
  if (typeof remaining !== "number") return;
  const duration = elapsedDuration(remaining * 1000);
  if (duration) return status + " · " + duration + " remaining";
}
