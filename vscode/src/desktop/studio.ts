import { type Address, studioHome } from "../connection/home.ts";
import {
  connectSocket,
  type Remote,
  type StudioConnection,
} from "../connection/session.ts";
import { t } from "../i18n.ts";
import {
  type FlowRequest,
  flowRequests,
} from "../protocol/onboarding/config-flow.ts";
import { mcpProxy } from "./mcp-proxy.ts";
import { desktopSocket } from "./socket.ts";

// App identity and credential availability are separate. A missing token
// does not make the browser share the extension host's loopback interface.
export function studioHost(environment: NodeJS.ProcessEnv) {
  return /^http:\/\/supervisor\/core\/?$/.test(environment.HASS_SERVER ?? "");
}

function credential(environment: NodeJS.ProcessEnv) {
  const { HASS_TOKEN, SUPERVISOR_TOKEN } = environment;
  if (
    !studioHost(environment) ||
    !HASS_TOKEN?.trim() ||
    (SUPERVISOR_TOKEN && HASS_TOKEN !== SUPERVISOR_TOKEN)
  )
    return;
  return HASS_TOKEN;
}

// Only the app host can supply this connection. The workspace, saved profiles,
// discovery results and browser URL settings cannot change its destination.
export function studioConnection(
  environment: NodeJS.ProcessEnv,
  trusted: () => boolean,
): StudioConnection | undefined {
  const token = credential(environment);
  if (!token) return;
  return (opening) => {
    if (!trusted())
      throw new Error(t("Trust this workspace to use Studio Code Server."));
    return connectSocket(
      { home: studioHome, address: studioHome },
      desktopSocket("ws://supervisor/core/websocket"),
      token,
      opening,
    );
  };
}

// The same fixed place as the connection, for what only works over HTTP. The
// Supervisor passes that on for an app.
const overHTTP = "http://supervisor/core/" as Address;

// Copilot runs in the app as well, and a browser is not needed for that. So it
// goes where the editor goes, whatever address somebody has Studio open on.
export function studioMcp(
  environment: NodeJS.ProcessEnv,
  trusted: () => boolean,
) {
  const accessToken = credential(environment);
  if (!accessToken) return;
  const isOwnHome = ({ home }: Remote) => home === studioHome;
  return mcpProxy({
    takes: isOwnHome,
    ready: isOwnHome,
    // There from the start, and it stays the same for as long as the app runs.
    onReady: () => ({ dispose() {} }),
    first: () => overHTTP,
    async grant(remote) {
      if (!trusted() || !isOwnHome(remote)) return;
      const keep = () => undefined;
      return {
        accessToken,
        address: overHTTP,
        invalidate: keep,
        avoid: keep,
      };
    },
  });
}

export function studioFlow(
  environment: NodeJS.ProcessEnv,
  trusted: () => boolean,
): FlowRequest | undefined {
  const token = credential(environment);
  if (!token) return;
  return flowRequests(overHTTP, () => (trusted() ? token : undefined));
}
