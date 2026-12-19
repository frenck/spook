import { studioHome } from "../connection/home.ts";
import { connectSocket, type StudioConnection } from "../connection/session.ts";

// Only the app host can supply this connection. The workspace, saved profiles,
// discovery results and browser URL settings cannot change its destination.
export function studioConnection(
  environment: NodeJS.ProcessEnv,
  trusted: () => boolean,
): StudioConnection | undefined {
  const { HASS_SERVER, HASS_TOKEN, SUPERVISOR_TOKEN } = environment;
  if (
    !/^http:\/\/supervisor\/core\/?$/.test(HASS_SERVER ?? "") ||
    !HASS_TOKEN?.trim() ||
    (SUPERVISOR_TOKEN && HASS_TOKEN !== SUPERVISOR_TOKEN)
  )
    return;
  return (version, contract, closed) => {
    if (!trusted())
      throw new Error("Trust this workspace to use Studio Code Server.");
    return connectSocket(
      studioHome,
      new WebSocket("ws://supervisor/core/websocket"),
      HASS_TOKEN,
      version,
      contract,
      closed,
    );
  };
}
