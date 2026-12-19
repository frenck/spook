import { homeURL, studioHome } from "../../connection/home.ts";
import { mapping } from "../values.ts";

export async function configure(
  home: string,
  token: string,
  approve: () => Promise<boolean>,
  signal: AbortSignal,
): Promise<"created" | "cancelled" | "manual"> {
  if (signal.aborted) return "cancelled";
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  };
  async function post(url: string, body: object): Promise<unknown> {
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
    return response.ok ? response.json() : undefined;
  }

  let pending: string | undefined;
  try {
    const base = homeURL(home);
    if (base === studioHome || !token) return "manual";
    const url = new URL("api/config/config_entries/flow", base).href;
    const flow = await post(url, { handler: "spook" });
    if (
      !mapping(flow) ||
      flow.handler !== "spook" ||
      typeof flow.flow_id !== "string" ||
      !/^(?:[a-f0-9]{32}|[0-7][0-9A-HJKMNP-TV-Z]{25})$/.test(flow.flow_id) ||
      (flow.type !== "form" && flow.type !== "menu")
    )
      return "manual";

    pending = url + "/" + flow.flow_id;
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
      await fetch(pending, {
        method: "DELETE",
        headers,
        redirect: "error",
        credentials: "omit",
        signal: AbortSignal.timeout(3000),
      }).catch(() => {});
  }
}
