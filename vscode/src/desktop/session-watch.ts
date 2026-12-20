import type { SecretStorage } from "vscode";
import type { Remote } from "../connection/session.ts";
import { AuthenticationError } from "../protocol/handshake.ts";
import { sessionKey, type Homes } from "./homes.ts";

// Listen before reading so a change during the handshake is not missed.
// All homes share one secret. A rename or an edit to another home is harmless.
export function sessionWatch(
  secrets: Pick<SecretStorage, "onDidChange">,
  homes: Pick<Homes, "get">,
  home: string,
  refreshToken: string,
) {
  return async (remote: Remote) => {
    let disposed = false;
    const listener = secrets.onDidChange(async ({ key }) => {
      if (disposed || key !== sessionKey) return;
      let saved;
      try {
        saved = await homes.get(home);
      } catch {
        // An unavailable keychain does not establish that the login changed.
        return;
      }
      if (!disposed && saved?.refreshToken !== refreshToken) {
        dispose();
        remote.client.close();
      }
    });
    function dispose() {
      if (disposed) return;
      disposed = true;
      listener.dispose();
    }
    try {
      if ((await homes.get(home))?.refreshToken !== refreshToken || disposed)
        throw new AuthenticationError(
          "The saved Home Assistant sign-in changed.",
        );
      return { dispose };
    } catch (error) {
      dispose();
      throw error;
    }
  };
}
