import { env, ProgressLocation, type Uri, window } from "vscode";

import type { Access, PendingLogin } from "../../connection/controller.ts";
import { connectionFailure } from "../../connection/diagnosis.ts";
import type { Address, Home } from "../../connection/home.ts";
import { signInTitle } from "../../connection/oauth-callback.ts";
import type { SessionWatch } from "../../connection/session.ts";
import { t } from "../../i18n.ts";
import type { Homes } from "../homes.ts";
import { authorize, refreshNew, revokeNew, type Session } from "../oauth.ts";
import type { SignInAttempt } from "./attempt.ts";

const browserTime = 180_000;

type BrowserSignIn = {
  // Where the person signs in, for which home.
  home: Home;
  address: Address;
  attempt: SignInAttempt;
  signal: AbortSignal;
  // Gets the new sign-in before it is saved.
  stage: (login: PendingLogin) => void;
  homes: Homes;
  watchSaved: (home: string, refreshToken: string) => SessionWatch;
};

export async function signInWithBrowser(asked: BrowserSignIn) {
  const { address, signal } = asked;
  return window.withProgress(
    {
      location: ProgressLocation.Notification,
      title: signInTitle(address),
      cancellable: true,
    },
    async (_, cancel): Promise<Access | undefined> => {
      const controller = new AbortController();
      const subscription = cancel.onCancellationRequested(() =>
        controller.abort(),
      );
      const timeout = setTimeout(() => controller.abort(), browserTime);
      try {
        const login = await authorize(
          address,
          // As a plain text, which VS Code opens as it is. A Uri undoes the
          // encoding of the callback address, and a proxy can refuse that.
          (url) => env.openExternal(url as unknown as Uri),
          AbortSignal.any([controller.signal, signal]),
        );
        const pending = pendingLogin(asked, login.session);
        if (controller.signal.aborted || signal.aborted) {
          pending.discard();
          return;
        }
        asked.stage(pending);
        return { token: login.accessToken, address };
      } catch (error) {
        const message = await connectionFailure(
          error,
          address,
          undefined,
          signal,
          t("Home Assistant sign-in failed or timed out. Try again."),
        );
        if (!cancel.isCancellationRequested && !signal.aborted)
          void window.showErrorMessage(message);
        return;
      } finally {
        clearTimeout(timeout);
        subscription.dispose();
      }
    },
  );
}

// Not saved yet: first the home has to show which one it is.
function pendingLogin(
  { home: { home, name }, address, attempt, homes, watchSaved }: BrowserSignIn,
  session: Session,
): PendingLogin {
  attempt.login = session;
  return {
    async accept() {
      const { http, told } = attempt;
      const { refreshToken } = session;
      await homes.update(
        home,
        {
          ...(name && { name }),
          told,
          ...session,
        },
        address,
      );
      if (http.get(address) === "always")
        await homes.allowHTTP(home, refreshToken, address);
      return watchSaved(home, refreshToken);
    },
    discard() {
      // Without a connection now, it ends by itself after a while.
      if (attempt.login === session)
        void revokeNew(address, session).catch(() => undefined);
    },
    renew: (signal) => refreshNew(address, session, signal),
  };
}
