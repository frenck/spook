import { meetsMin } from "../../protocol/compatibility.ts";
import { mapping } from "../../protocol/values.ts";
import { type Address, homeURL, IngressAddressError } from "../home.ts";

// The first Home Assistant the documentation of Spook's MCP tools covers.
export const mcpMinimum = "2026.12.1";

export type SkipReason =
  "address" | "synthetic" | "internal" | "insecure" | "outdated";

// Hosts that only exist inside the Home Assistant container network. An
// agent running next to the editor cannot reach them.
const internalHosts = new Set(["supervisor", "hassio", "homeassistant"]);
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Where the MCP server of Home Assistant listens, or why we leave it alone.
// Spook can go there itself, over the address it is connected to. Then the agent
// needs no way of its own, and the person allowed plain HTTP for it already.
export function mcpAddress(
  address: Address,
  homeassistant: string,
  bySpook = false,
): { url: string } | { skipped: SkipReason } {
  let base: URL;
  try {
    base = new URL(homeURL(address));
  } catch (error) {
    if (error instanceof IngressAddressError) return { skipped: "internal" };
    return { skipped: "address" };
  }

  const host = base.hostname;

  // RFC 2606 reserves .invalid. The web editor uses one for its own profile.
  if (host === "invalid" || host.endsWith(".invalid"))
    return { skipped: "synthetic" };

  if (!bySpook) {
    if (internalHosts.has(host) || host.endsWith(".hass.io"))
      return { skipped: "internal" };

    // Whatever the agent sends over a plain connection can be read on the way.
    if (base.protocol !== "https:" && !loopbackHosts.has(host))
      return { skipped: "insecure" };
  }

  if (!meetsMin(homeassistant, mcpMinimum)) return { skipped: "outdated" };

  return { url: new URL("api/mcp", base).href };
}

// Whether text (an mcp.json file, a settings object) already points at this
// endpoint, or at one of the addresses below it, like /api/mcp/spook.
export function mentionsEndpoint(text: string, endpoint: string): boolean {
  const wanted = new URL(endpoint);
  const path = wanted.pathname.replace(/\/+$/, "");

  let config: unknown;
  try {
    // Match quoted strings first so comment delimiters inside URLs survive.
    const json = text.replace(
      /"(?:[^"\\]|\\.)*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
      (token) => (token.startsWith("/") ? " " : token),
    );
    config = JSON.parse(
      json.replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[}\]])/g, (token) =>
        token === "," ? "" : token,
      ),
    );
  } catch {
    return false;
  }
  if (!mapping(config)) return false;
  const servers = mapping(config.servers)
    ? Object.values(config.servers)
    : [config];
  for (const server of servers) {
    if (
      !mapping(server) ||
      typeof server.url !== "string" ||
      server.enabled === false ||
      server.disabled === true ||
      server.type === "stdio"
    )
      continue;
    const candidate = server.url;
    let found: URL;
    try {
      found = new URL(candidate);
    } catch {
      continue;
    }
    const foundPath = found.pathname.replace(/\/+$/, "");
    if (
      found.origin === wanted.origin &&
      (foundPath === path || foundPath.startsWith(path + "/"))
    )
      return true;
  }
  return false;
}
