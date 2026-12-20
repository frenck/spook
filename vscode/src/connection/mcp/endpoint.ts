import { meetsMin } from "../../protocol/compatibility.ts";
import { homeURL, IngressAddressError } from "../home.ts";

// The first Home Assistant the documentation of Spook's MCP tools covers.
export const mcpMinimum = "2026.12.1";

export type Skipped =
  "address" | "synthetic" | "internal" | "insecure" | "outdated";

// Hosts that only exist inside the Home Assistant container network. An
// agent running next to the editor cannot reach them.
const internalHosts = new Set(["supervisor", "hassio", "homeassistant"]);
const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

// Where the MCP server of Home Assistant listens, or why we leave it alone.
export function mcpAddress(
  home: string,
  homeassistant: string,
): { url: string } | { skipped: Skipped } {
  let base: URL;
  try {
    base = new URL(homeURL(home));
  } catch (error) {
    if (error instanceof IngressAddressError) return { skipped: "internal" };
    return { skipped: "address" };
  }

  const host = base.hostname;

  // RFC 2606 reserves .invalid. The web editor uses one for its own profile.
  if (host === "invalid" || host.endsWith(".invalid"))
    return { skipped: "synthetic" };

  if (internalHosts.has(host) || host.endsWith(".hass.io"))
    return { skipped: "internal" };

  // Whatever the agent sends over a plain connection can be read on the way.
  if (base.protocol !== "https:" && !loopbackHosts.has(host))
    return { skipped: "insecure" };

  if (!meetsMin(homeassistant, mcpMinimum)) return { skipped: "outdated" };

  return { url: new URL("api/mcp", base).href };
}

// Whether text (an mcp.json file, a settings object) already points at this
// endpoint, or at one of the addresses below it, like /api/mcp/spook.
export function mentionsEndpoint(text: string, endpoint: string): boolean {
  const wanted = new URL(endpoint);
  const path = wanted.pathname.replace(/\/+$/, "");

  for (const [candidate] of text.matchAll(/https?:\/\/[^\s"'\\,)]+/gi)) {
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
