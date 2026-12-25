import { type Address, studioHome } from "../connection/home.ts";
import { timely } from "../pause.ts";
import { isFlowId } from "./values.ts";

type Grant = { accessToken: string; invalidate(): void };
export type RepairRequest = (
  flowId: string | undefined,
  input: Record<string, unknown> | undefined,
  signal: AbortSignal,
) => Promise<unknown>;

export function repairRequests(
  address: Address,
  grant: (signal: AbortSignal) => Promise<Grant | undefined>,
): RepairRequest {
  return async (flowId, input, abort): Promise<unknown> => {
    if (
      address === studioHome ||
      (flowId !== undefined && !isFlowId(flowId)) ||
      (!flowId && !input)
    )
      throw Error();
    const signal = timely(abort, 15_000);
    const auth = await grant(signal);
    if (!auth || signal.aborted) throw Error();
    const url = new URL(
      "api/repairs/issues/fix" + (flowId ? "/" + flowId : ""),
      address,
    );
    // A submission may have changed the home even if its response was lost.
    // Never replay it automatically.
    const response = await fetch(url, {
      method: input ? "POST" : "DELETE",
      redirect: "error",
      credentials: "omit",
      signal,
      headers: {
        Authorization: "Bearer " + auth.accessToken,
        "Content-Type": "application/json",
      },
      body: input ? JSON.stringify(input) : undefined,
    });
    if (response.status === 401) auth.invalidate();
    if (!response.ok) throw Error();
    if (input) return response.json();
  };
}
