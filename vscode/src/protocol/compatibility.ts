import { t } from "../i18n.ts";
import { mapping } from "./values.ts";
export type Contract = {
  protocol_min: number;
  protocol_max: number;
  homeassistant_min: string;
};

type CompatibilityRequest = {
  type: "spook/editor/compatibility";
  version: string;
  protocol_min: number;
  protocol_max: number;
};

export type CompatibilitySuccess = {
  reason: null;
  version: string;
  protocol: number;
  capabilities: string[];
};

type CompatibilityFailure = {
  minimum?: string;
  reason:
    | "unauthorized"
    | "unknown_command"
    | "error"
    | "invalid_response"
    | "home_assistant_too_old"
    | "client_too_old"
    | "server_too_old"
    | AccessRefusal;
};

// Where VS Code may connect from is a setting of the home, in Spook's panel.
// Signing in again, or another version, changes nothing about it.
type AccessRefusal = "vscode_access_nowhere" | "vscode_access_home_network";

const accessRefusals = new Set<unknown>([
  "vscode_access_nowhere",
  "vscode_access_home_network",
]);

type CompatibilityResult = CompatibilitySuccess | CompatibilityFailure;

export function request(
  version: string,
  contract: Contract,
): CompatibilityRequest {
  return {
    type: "spook/editor/compatibility",
    version,
    protocol_min: contract.protocol_min,
    protocol_max: contract.protocol_max,
  };
}

// Parses YYYY.MM.PATCH[.devN | bN] into [year, month, patch, isPreRelease].
function parseVersion(v: string): [number, number, number, boolean] | null {
  const m = v.match(/^(\d{4})\.(\d{1,2})\.(\d+)(?:\.dev\d+|b\d+)?$/);
  if (
    !m ||
    Number(m[2]) < 1 ||
    Number(m[2]) > 12 ||
    !Number.isSafeInteger(Number(m[3]))
  )
    return null;
  const pre = v.includes(".dev") || /b\d+$/.test(v);
  return [Number(m[1]), Number(m[2]), Number(m[3]), pre];
}

// Returns true when version meets minimum. Pre-releases of the same base do not.
export function meetsMin(version: string, minimum: string): boolean {
  const v = parseVersion(version);
  const m = parseVersion(minimum);
  if (!v || !m) return false;
  for (let i = 0; i < 3; i++) {
    if (v[i] !== m[i]) return (v[i] as number) > (m[i] as number);
  }
  return !v[3]; // pre-release < same-base release
}

export function check(
  homeassistant: string,
  contract: Contract,
  response: unknown,
): CompatibilityResult {
  if (!mapping(response)) return { reason: "invalid_response" };

  if (response["success"] === false) {
    if (!mapping(response["error"])) return { reason: "error" };
    const code = response["error"]["code"];
    if (code === "unauthorized") return { reason: "unauthorized" };
    if (accessRefusals.has(code)) return { reason: code as AccessRefusal };
    // Home Assistant retains Spook's commands across unloads. Both replies
    // need the same entry-state check before deciding whether to retry.
    if (code === "unknown_command" || code === "not_loaded")
      return { reason: "unknown_command" };
    return { reason: "error" };
  }

  if (response["success"] !== true) return { reason: "invalid_response" };

  const result = response["result"];
  if (!mapping(result)) return { reason: "invalid_response" };

  const {
    version,
    protocol_min: low,
    protocol_max: high,
    protocol,
    homeassistant_min: minimum,
    capabilities,
    reason,
  } = result;
  if (
    typeof version !== "string" ||
    !version.trim() ||
    typeof low !== "number" ||
    !Number.isSafeInteger(low) ||
    low < 1 ||
    typeof high !== "number" ||
    !Number.isSafeInteger(high) ||
    high < low ||
    typeof minimum !== "string" ||
    !parseVersion(minimum) ||
    !Array.isArray(capabilities) ||
    !capabilities.every(
      (name): name is string => typeof name === "string" && name.length > 0,
    )
  ) {
    return { reason: "invalid_response" };
  }

  const required = meetsMin(minimum, contract.homeassistant_min)
    ? minimum
    : contract.homeassistant_min;

  // A denial never enables editor operations. Only expose known reasons.
  if (reason !== null) {
    if (
      protocol !== null ||
      (reason !== "home_assistant_too_old" &&
        reason !== "client_too_old" &&
        reason !== "server_too_old")
    ) {
      return { reason: "invalid_response" };
    }
    return reason === "home_assistant_too_old"
      ? { reason, minimum: required }
      : { reason };
  }

  if (
    !meetsMin(homeassistant, contract.homeassistant_min) ||
    !meetsMin(homeassistant, minimum)
  ) {
    return { reason: "home_assistant_too_old", minimum: required };
  }
  const highest = Math.min(high, contract.protocol_max);
  if (highest < Math.max(low, contract.protocol_min) || protocol !== highest) {
    return { reason: "invalid_response" };
  }
  return { reason: null, version, protocol, capabilities };
}

// Only validated version numbers may reach a notification. Connection errors
// can otherwise include server-supplied messages or even credentials.
export class HomeAssistantUpgrade extends Error {
  readonly code = "home_assistant_too_old";
  constructor(installed: string, required: string) {
    super(
      installed.length <= 32 &&
        required.length <= 32 &&
        parseVersion(installed) &&
        parseVersion(required)
        ? t(
            "Home Assistant {0} is installed. Update Home Assistant to {1} or later before updating Spook, then reconnect.",
            installed,
            required,
          )
        : t("Update Home Assistant before using the editor."),
    );
  }
}
