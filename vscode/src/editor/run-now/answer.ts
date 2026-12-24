import type { Remote } from "../../connection/session.ts";
import { mapping } from "../../protocol/values.ts";
import type { Kind } from "../dry-run/facts.ts";

// What came of one request to run something. `unknown` is everything that is
// not sure: no answer, half an answer, or one this extension cannot read.
export type Outcome =
  | { started: "no"; because: string }
  | { started: "unknown" }
  | {
      started: "yes";
      running: boolean;
      // Not there when Home Assistant keeps none of it, or none was found.
      run?: { id: string; start: number };
      keepsRuns: boolean;
    };

function outcome(value: unknown): Outcome {
  if (!mapping(value)) return { started: "unknown" };
  if (value.started === false)
    return {
      started: "no",
      because: typeof value.because === "string" ? value.because : "",
    };
  if (value.started !== true) return { started: "unknown" };

  const { run_id: id, start } = value;
  const at = typeof start === "string" ? Date.parse(start) : NaN;
  return {
    started: "yes",
    running: value.running === true,
    run:
      typeof id === "string" && id && Number.isFinite(at)
        ? { id, start: at }
        : undefined,
    keepsRuns: value.keeps_runs !== false,
  };
}

// Sent once, and never again from here. Even an error is no proof that it did
// not run: a connection that drops fails everything that was on its way, with
// the reason of something else.
export async function runOnce(
  { client }: Remote,
  item: {
    kind: Kind;
    key: string;
    revision: string;
    loaded?: true;
    variables?: Record<string, unknown>;
  },
): Promise<Outcome> {
  try {
    return outcome(await client.request("spook/editor/run_now", item));
  } catch {
    return { started: "unknown" };
  }
}
