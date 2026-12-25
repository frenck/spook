import { EventEmitter } from "node:events";

import type { SecretStorage } from "vscode";

import type { Remote } from "../connection/session.ts";
import { t } from "../i18n.ts";
import { AuthenticationError } from "../protocol/handshake.ts";
import { repairRequests } from "../protocol/repair-flow.ts";
import { type Homes, sessionKey } from "./homes.ts";
import { mcpGrant } from "./oauth.ts";

// Only a verified desktop session may supply MCP access. Keep the saved
// credential out of Remote and remove the binding when its watch ends.
type Grant = NonNullable<Awaited<ReturnType<typeof mcpGrant>>> & {
  invalidate(): void;
};
const verified = new EventEmitter<{ ready: [Remote] }>();
export function onMcpReady(listener: (remote: Remote) => void) {
  verified.on("ready", listener);
  return {
    dispose: () => {
      verified.off("ready", listener);
    },
  };
}
export function mcpReady(remote: Remote) {
  return sessions.has(remote);
}

const sessions = new WeakMap<
  Remote,
  {
    current: () => ReturnType<Homes["get"]>;
    grant: (signal: AbortSignal) => Promise<Grant | undefined>;
  }
>();

// A URL alone cannot identify the account shown in Connection Details.
// Recheck the watched login even before a keychain change notification arrives.
export function watchedLogin(remote: Remote) {
  return sessions.get(remote)?.current;
}

export async function desktopMcpGrant(remote: Remote, signal: AbortSignal) {
  return sessions.get(remote)?.grant(signal);
}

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
    const lifetime = new AbortController();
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
      lifetime.abort();
      sessions.delete(remote);
      delete remote.repairRequest;
      listener.dispose();
    }
    async function current() {
      const saved = await homes.get(home);
      if (
        !disposed &&
        remote.home === home &&
        saved?.refreshToken === refreshToken
      )
        return saved;
    }
    try {
      if (!(await current()))
        throw new AuthenticationError(
          t("The saved Home Assistant sign-in changed."),
        );
      let cached: Grant | undefined;
      let renewing: Promise<Grant | undefined> | undefined;
      async function grant(signal: AbortSignal) {
        const saved = await current();
        if (!saved || signal.aborted) return;
        if (cached && cached.expiresAt > Date.now()) return cached;
        // Concurrent requests share one exchange. A caller that already
        // started its HTTP request keeps its original Authorization header.
        renewing ??= mcpGrant(remote.address, saved, lifetime.signal)
          .then((grant) => {
            if (!grant) return;
            const remaining = grant.expiresAt - Date.now();
            if (remaining <= 1000) return;
            cached = {
              accessToken: grant.accessToken,
              invalidate() {
                // A late 401 must not evict a newer grant.
                if (cached === this) cached = undefined;
              },
              expiresAt: grant.expiresAt - Math.min(60000, remaining / 10),
            };
            return cached;
          })
          .finally(() => {
            renewing = undefined;
          });
        // Cancelling one caller must not cancel the shared token exchange.
        const exchange = renewing;
        const grant = await new Promise<Grant | undefined>(
          (resolve, reject) => {
            const cancel = () => resolve(undefined);
            signal.addEventListener("abort", cancel, { once: true });
            exchange
              .then(resolve, reject)
              .finally(() => signal.removeEventListener("abort", cancel));
          },
        );
        if (!grant) return;
        if (!(await current()) || signal.aborted) return;
        return grant;
      }
      sessions.set(remote, { current, grant });
      remote.repairRequest = repairRequests(remote.address, grant);
      verified.emit("ready", remote);
      return { dispose };
    } catch (error) {
      dispose();
      throw error;
    }
  };
}
