import { t } from "../i18n.ts";
import { desktopSocket } from "./socket.ts";
import { studioHome } from "../connection/home.ts";
import { connectSocket, type StudioConnection } from "../connection/session.ts";

// App identity and credential availability are separate. A missing token
// does not make the browser share the extension host's loopback interface.
export function studioHost(environment: NodeJS.ProcessEnv) {
  return /^http:\/\/supervisor\/core\/?$/.test(environment.HASS_SERVER ?? "");
}

// Only the app host can supply this connection. The workspace, saved profiles,
// discovery results and browser URL settings cannot change its destination.
export function studioConnection(
  environment: NodeJS.ProcessEnv,
  trusted: () => boolean,
): StudioConnection | undefined {
  const { HASS_TOKEN, SUPERVISOR_TOKEN } = environment;
  if (
    !studioHost(environment) ||
    !HASS_TOKEN?.trim() ||
    (SUPERVISOR_TOKEN && HASS_TOKEN !== SUPERVISOR_TOKEN)
  )
    return;
  return (version, contract, closed, signal) => {
    if (!trusted())
      throw new Error(t("Trust this workspace to use Studio Code Server."));
    return connectSocket(
      studioHome,
      desktopSocket("ws://supervisor/core/websocket"),
      HASS_TOKEN,
      version,
      contract,
      closed,
      undefined,
      signal,
    );
  };
}
