import type { Address } from "../../connection/home.ts";
import { timely } from "../../pause.ts";
import type { SendToHome } from "../repair-flow.ts";
import { isFlowId, mapping } from "../values.ts";

// Starts a setup, takes the next step in it, or without input ends it.
export type FlowRequest = (
  flowId: string | undefined,
  input: object | undefined,
  signal: AbortSignal,
) => Promise<unknown>;

// The caller decides where the credential goes. A redirect never does.
export function flowRequests(
  base: Address,
  token: () => string | undefined,
  send: SendToHome = (url, init) => fetch(url, init),
): FlowRequest {
  const flows = new URL("api/config/config_entries/flow", base).href;

  return async (flowId, input, signal): Promise<unknown> => {
    const accessToken = token();
    if (!accessToken) throw Error();

    const response = await send(flowId ? flows + "/" + flowId : flows, {
      method: input ? "POST" : "DELETE",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: input && JSON.stringify(input),
      redirect: "error",
      credentials: "omit",
      signal,
    });
    return input && response.ok ? response.json() : undefined;
  };
}

export async function configure(
  request: FlowRequest,
  approve: () => Promise<boolean>,
  signal: AbortSignal,
): Promise<"created" | "cancelled" | "manual"> {
  if (signal.aborted) return "cancelled";
  const post = (flowId: string | undefined, input: object) =>
    request(flowId, input, timely(signal, 15_000));

  let pending: string | undefined;
  try {
    const flow = await post(undefined, { handler: "spook" });
    if (
      !mapping(flow) ||
      flow.handler !== "spook" ||
      !isFlowId(flow.flow_id) ||
      (flow.type !== "form" && flow.type !== "menu")
    )
      return "manual";

    pending = flow.flow_id;
    // A disabled entry offers a menu to enable it. Leave that to the user.
    if (
      flow.type !== "form" ||
      flow.step_id !== "user" ||
      !Array.isArray(flow.data_schema) ||
      flow.data_schema.length ||
      (flow.errors != null &&
        (!mapping(flow.errors) || Object.keys(flow.errors).length))
    )
      return "manual";

    if (signal.aborted) return "cancelled";
    let cancel!: () => void;
    const cancelled = new Promise<false>((resolve) => {
      cancel = () => resolve(false);
    });
    signal.addEventListener("abort", cancel);
    try {
      if (!(await Promise.race([approve(), cancelled])) || signal.aborted)
        return "cancelled";
    } finally {
      signal.removeEventListener("abort", cancel);
    }

    const result = await post(pending, {});
    if (
      !mapping(result) ||
      result.flow_id !== flow.flow_id ||
      result.handler !== "spook" ||
      result.type !== "create_entry" ||
      !mapping(result.result) ||
      result.result.domain !== "spook"
    )
      return "manual";
    pending = undefined;
    return "created";
  } catch {
    return signal.aborted ? "cancelled" : "manual";
  } finally {
    // Cleanup must still work when the connection attempt was cancelled.
    if (pending)
      await request(pending, undefined, AbortSignal.timeout(3000)).catch(
        () => {},
      );
  }
}
