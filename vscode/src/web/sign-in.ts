import { parseCallback } from "../connection/oauth-callback.ts";
import { t } from "../i18n.ts";
import {
  env,
  ProgressLocation,
  Uri,
  window,
  type ExtensionContext,
} from "vscode";
import type { PendingLogin } from "../connection/controller.ts";
import {
  homeURL,
  plainLAN,
  type Address,
  type Home,
} from "../connection/home.ts";
import { callbackFor } from "./callback.ts";
import { manualToken } from "../connection/manual-token.ts";
import {
  authorizeUrl,
  challengeFor,
  exchangeCode,
  randomToken,
  refreshAccessToken,
} from "./oauth.ts";
import { Cancelled, SignInProblem } from "./problem.ts";

import { WebSessions } from "./sessions.ts";

type Pending = {
  state: string;
  resolve: (code: string) => void;
  reject: (reason: unknown) => void;
};

const callbackPath = "/callback";
const waitTime = 180000;

class TimedOut extends SignInProblem {
  constructor() {
    super("timeout", t("Home Assistant did not come back in time."));
  }
}

// Sign-in for the editor in a browser (vscode.dev and friends), where there is
// no loopback server to call back to. The editor turns a callback address of
// this extension into one the browser can open, and hands what arrives there
// to the uri handler below.
//
// Nothing is saved. The refresh token stays in memory so a reconnect can get a
// new access token without asking again, and is revoked when the extension
// stops. Closing the tab skips that, so a stale entry can remain in the
// Home Assistant profile until it is deleted there.
export function registerWebSignIn(context: ExtensionContext) {
  const sessions = new WebSessions();
  let pending: Pending | undefined;
  let staged: PendingLogin | undefined;
  let active: AbortController | undefined;
  let disposed = false;

  // An extension gets one uri handler for its whole life, so it lives here.
  context.subscriptions.push(
    window.registerUriHandler({
      handleUri(uri) {
        const attempt = pending;
        if (!attempt || uri.path !== callbackPath) return;

        const result = parseCallback(uri.query, attempt.state);
        if (!result) return;

        // One callback per sign-in. A replay finds nothing waiting.
        pending = undefined;
        if ("code" in result) {
          attempt.resolve(result.code);
        } else {
          attempt.reject(
            new SignInProblem(
              "denied",
              t("Home Assistant did not allow the sign-in."),
            ),
          );
        }
      },
    }),
    {
      dispose() {
        disposed = true;
        active?.abort(new Cancelled());
        staged?.discard();
        sessions.dispose();
      },
    },
  );

  function waitForCode(state: string, signal: AbortSignal) {
    const code = new Promise<string>((resolve, reject) => {
      const attempt: Pending = { state, resolve, reject };
      pending = attempt;

      signal.addEventListener(
        "abort",
        () => {
          if (pending === attempt) pending = undefined;
          reject(signal.reason);
        },
        { once: true },
      );
      if (signal.aborted) reject(signal.reason);
    });

    // The caller may fail before it awaits this. That is not an unhandled error.
    code.catch(() => undefined);

    return code;
  }

  async function openInBrowser(url: string) {
    // The query holds a callback address with its own "&". A Uri would
    // re-encode it and split it, while the editor opens a plain string as is.
    const opened = await env.openExternal(url as unknown as Uri);
    if (!opened) {
      throw new SignInProblem("unavailable", t("The browser did not open."));
    }
  }

  async function browserSignIn(home: Address, signal: AbortSignal) {
    const crypto = globalThis.crypto;
    if (!crypto?.subtle) {
      throw new SignInProblem(
        "unavailable",
        t(
          "This editor page is not a secure context, so it cannot do the sign-in checks.",
        ),
      );
    }

    // Never cache this address, the editor can invalidate it.
    const target = Uri.parse(
      `${env.uriScheme}://${context.extension.id}${callbackPath}`,
    );
    const resolved = await env.asExternalUri(target);
    const callback = callbackFor(resolved.toString(true), context.extension.id);
    signal.throwIfAborted();

    const state = randomToken(crypto);
    const verifier = randomToken(crypto);
    const challenge = await challengeFor(crypto, verifier);
    signal.throwIfAborted();

    // Waiting first: the browser can be back before openExternal returns.
    const code = waitForCode(state, signal);

    try {
      await openInBrowser(
        authorizeUrl(home, { ...callback, state, challenge }),
      );
      const grant = await code;
      signal.throwIfAborted();
      const tokens = await exchangeCode(
        home,
        { ...callback, code: grant, verifier },
        { signal },
      );

      return { tokens, clientId: callback.clientId };
    } finally {
      // Not a newer sign-in's wait: the state tells them apart.
      if (pending?.state === state) pending = undefined;
    }
  }

  function inBrowser(home: Address, controller: AbortController) {
    return window.withProgress(
      {
        location: ProgressLocation.Notification,
        title: t("Sign in to Home Assistant in your browser"),
        cancellable: true,
      },
      async (_, cancel) => {
        controller.signal.throwIfAborted();
        const timer = setTimeout(
          () => controller.abort(new TimedOut()),
          waitTime,
        );
        const subscription = cancel.onCancellationRequested(() =>
          controller.abort(new Cancelled()),
        );

        try {
          return await browserSignIn(home, controller.signal);
        } finally {
          clearTimeout(timer);
          subscription.dispose();
        }
      },
    );
  }

  async function signIn(
    requested: Home,
    signal?: AbortSignal,
    stage?: (session: PendingLogin) => void,
  ) {
    if (disposed || signal?.aborted) return;
    let home: Address;
    try {
      home = homeURL(requested.home);
    } catch {
      void window.showErrorMessage(t("Enter a valid Home Assistant address."));
      return;
    }

    // The editor page is https, and a browser blocks plain http to anything
    // but this machine.
    if (plainLAN(new URL(home))) {
      void window.showErrorMessage(
        t("The web editor reaches Home Assistant over HTTPS, or on localhost."),
      );
      return;
    }

    active?.abort(new Cancelled());
    staged?.discard();
    const controller = new AbortController();
    active = controller;
    const cancel = () => controller.abort(new Cancelled());
    const current = () =>
      active === controller && !disposed && !signal?.aborted;
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      // A removed session cancels this attempt. Only an unknown or expired
      // refresh token should start an interactive sign-in.
      const session = sessions.signal(home);
      const remembered = await sessions.refresh(home, controller.signal);
      if (controller.signal.aborted || session?.aborted) return;
      if (remembered) return remembered;

      let login;
      try {
        login = await inBrowser(home, controller);
      } catch (error) {
        const reason = controller.signal.reason ?? error;
        if (reason instanceof Cancelled || !current()) return;
        const token = await manualToken(
          home,
          t("Sign-in in the browser did not work. ") +
            (reason instanceof SignInProblem
              ? reason.message
              : t("Something went wrong.")),
          { confirmDestination: false, current },
        );
        return current() ? token : undefined;
      }
      const { tokens, clientId } = login;
      const { refreshToken } = tokens;
      if (controller.signal.aborted || !current()) {
        sessions.discard(home, refreshToken);
        return;
      }
      if (!stage) {
        sessions.remember(home, { clientId, refreshToken });
        return tokens.accessToken;
      }

      // Keep the new credentials out of the tab's sessions until the
      // connection has verified the account. Only one decision can win.
      function finish() {
        if (staged !== candidate) return false;
        staged = undefined;
        signal?.removeEventListener("abort", candidate.discard);
        return true;
      }
      const candidate: PendingLogin = {
        async accept() {
          if (disposed || signal?.aborted || sessions.signal(home))
            return candidate.discard();
          if (finish()) {
            sessions.remember(home, { clientId, refreshToken });
            return sessions.repairWatch(home);
          }
        },
        discard() {
          if (finish()) sessions.discard(home, refreshToken);
        },
        renew: (signal) =>
          refreshAccessToken(home, { clientId, refreshToken }, { signal }),
      };
      staged = candidate;
      signal?.addEventListener("abort", candidate.discard, { once: true });
      try {
        stage(candidate);
      } catch (error) {
        candidate.discard();
        throw error;
      }
      if (current()) return tokens.accessToken;
    } finally {
      signal?.removeEventListener("abort", cancel);
      if (active === controller) active = undefined;
    }
  }
  return { signIn, sessions };
}
