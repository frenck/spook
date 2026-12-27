import { EventEmitter } from "node:events";

import type { SecretStorage } from "vscode";

import { type Address, plainLAN } from "../connection/home.ts";
import { allowPlainHTTP } from "../connection/reconnect.ts";
import type { Remote } from "../connection/session.ts";
import { t } from "../i18n.ts";
import { editorError } from "../protocol/client.ts";
import { AuthenticationError } from "../protocol/handshake.ts";
import { repairRequests } from "../protocol/repair-flow.ts";
import {
  addressesOf,
  has,
  type Homes,
  sessionKey,
  stillSaved,
} from "./homes.ts";
import { mcpGrant } from "./oauth.ts";
import { homeFetch } from "./pass.ts";

// Only a verified desktop session may supply MCP access. Keep the saved
// credential out of Remote and remove the binding when its watch ends.
type Grant = NonNullable<Awaited<ReturnType<typeof mcpGrant>>> & {
  invalidate(): void;
};

// Which address it is for. Once that one lets Copilot down, `avoid` leaves it
// alone for as long as this connection lasts.
type McpGrant = Grant & { address: Address; avoid(): void };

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
    grant: (signal: AbortSignal) => Promise<McpGrant | undefined>;
  }
>();

// Looking for a better way must not keep Copilot waiting.
const detour = 5000;

// A URL alone cannot identify the account shown in Connection Details.
// Recheck the watched login even before a keychain change notification arrives.
export function watchedLogin(remote: Remote) {
  return sessions.get(remote)?.current;
}

export async function desktopMcpGrant(remote: Remote, signal: AbortSignal) {
  return sessions.get(remote)?.grant(signal);
}

function forAddress(grant: Grant, address: Address, avoid: () => void) {
  const { accessToken, expiresAt } = grant;
  const invalidate = () => grant.invalidate();
  return { accessToken, expiresAt, invalidate, address, avoid };
}

// Listen before reading so a change during the handshake is not missed.
// All homes share one secret. A rename or an edit to another home is harmless.
export function sessionWatch(
  secrets: Pick<SecretStorage, "onDidChange">,
  homes: Pick<Homes, "get">,
  home: string,
  refreshToken: string,
) {
  const signIn = { home, refreshToken };
  return async (remote: Remote) => {
    let disposed = false;
    const lifetime = new AbortController();
    const listener = secrets.onDidChange(async ({ key }) => {
      if (disposed || key !== sessionKey) return;
      let saved;
      try {
        saved = await stillSaved(homes, signIn);
      } catch {
        // An unavailable keychain does not establish that the login changed.
        return;
      }
      if (disposed) return;
      if (!saved) {
        dispose();
        remote.client.close();
      } else if (!has(saved, remote.address)) comeBack();
    });
    // Another window removed the address of this connection. The home is still
    // saved, so this goes on through another address, like after a drop. What
    // was allowed when this connected says nothing about that one, so this only
    // lets Spook look. The sign-in checks again for every address whether the
    // person has to be asked first.
    function comeBack() {
      dispose();
      allowPlainHTTP(home, true);
      remote.client.drop();
    }
    function dispose() {
      if (disposed) return;
      disposed = true;
      lifetime.abort();
      sessions.delete(remote);
      delete remote.repairRequest;
      listener.dispose();
    }
    async function current(address?: Address) {
      const saved = await stillSaved(homes, signIn, address);
      if (!disposed && remote.home === home) return saved;
    }

    // Every address has a grant of its own, as each has to prove itself.
    function grantFor(address: Address) {
      let cached: Grant | undefined;
      let renewing: Promise<Grant | undefined> | undefined;
      return async function grant(signal: AbortSignal) {
        if (!(await current(address)) || signal.aborted) return;
        if (cached && cached.expiresAt > Date.now()) return cached;
        // Concurrent requests share one exchange. A caller that already
        // started its HTTP request keeps its original Authorization header.
        renewing ??= mcpGrant(homes, signIn, address, lifetime.signal)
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
        if (!(await current(address)) || signal.aborted) return;
        return grant;
      };
    }

    const direct = grantFor(remote.address);
    const others = new Map<Address, typeof direct>();
    const avoided = new Set<Address>();

    // Others on the network can read along on plain HTTP. So Copilot goes over
    // HTTPS when the home has a saved address for that, also when this window
    // does not.
    async function forCopilot(signal: AbortSignal) {
      const saved = await current(remote.address);
      if (!saved || signal.aborted) return;

      const better = plainLAN(new URL(remote.address))
        ? addressesOf(saved).filter((address) => address.startsWith("https:"))
        : [];
      for (const address of better) {
        if (avoided.has(address)) continue;
        const grant = others.get(address) ?? grantFor(address);
        others.set(address, grant);
        const avoid = () => void avoided.add(address);
        const soon = AbortSignal.any([signal, AbortSignal.timeout(detour)]);
        const found = await grant(soon).catch(() => undefined);
        if (signal.aborted) return;
        if (found) return forAddress(found, address, avoid);
        avoid();
      }

      const found = await direct(signal);
      return found && forAddress(found, remote.address, () => undefined);
    }

    try {
      const saved = await current();
      if (!saved)
        throw new AuthenticationError(
          t("The saved Home Assistant sign-in changed."),
        );
      // It was removed while this was connecting, or while a question was open.
      if (!has(saved, remote.address)) {
        comeBack();
        throw editorError("disconnected");
      }
      sessions.set(remote, { current: () => current(), grant: forCopilot });
      remote.repairRequest = repairRequests(remote.address, direct, homeFetch);
      verified.emit("ready", remote);
      return { dispose };
    } catch (error) {
      dispose();
      throw error;
    }
  };
}
