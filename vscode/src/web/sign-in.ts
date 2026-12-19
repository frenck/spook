import {
  env,
  ProgressLocation,
  Uri,
  window,
  type ExtensionContext,
} from "vscode";
import { homeURL } from "../connection/home.ts";
import { callbackFor } from "./callback.ts";
import { manualToken } from "./manual-token.ts";
import {
  authorizeUrl,
  challengeFor,
  exchangeCode,
  parseCallback,
  randomToken,
  refreshAccessToken,
  revokeToken,
} from "./oauth.ts";
import { Cancelled, SignInProblem } from "./problem.ts";

export type SignIn = (address: string) => Promise<string | undefined>;

type Session = { clientId: string; refreshToken: string };

type Pending = {
  state: string;
  resolve: (code: string) => void;
  reject: (reason: unknown) => void;
};

const callbackPath = "/callback";
const waitTime = 180000;

class TimedOut extends SignInProblem {
  constructor() {
    super("timeout", "Home Assistant did not come back in time.");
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
export function registerWebSignIn(context: ExtensionContext): SignIn {
  const sessions = new Map<string, Session>();
  let pending: Pending | undefined;
  let active: AbortController | undefined;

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
              "Home Assistant did not allow the sign-in.",
            ),
          );
        }
      },
    }),
    {
      dispose() {
        active?.abort(new Cancelled());
        for (const [home, session] of sessions) {
          void revokeToken(home, session.refreshToken).catch(() => undefined);
        }
        sessions.clear();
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
      throw new SignInProblem("unavailable", "The browser did not open.");
    }
  }

  async function browserSignIn(home: string, signal: AbortSignal) {
    const crypto = globalThis.crypto;
    if (!crypto?.subtle) {
      throw new SignInProblem(
        "unavailable",
        "This editor page is not a secure context, so it cannot do the sign-in checks.",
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

    // Waiting first: the browser can be back before openExternal returns.
    const code = waitForCode(state, signal);

    try {
      await openInBrowser(
        authorizeUrl(home, { ...callback, state, challenge }),
      );
      const tokens = await exchangeCode(
        home,
        { ...callback, code: await code, verifier },
        { signal },
      );

      return { tokens, clientId: callback.clientId };
    } finally {
      // Not a newer sign-in's wait: the state tells them apart.
      if (pending?.state === state) pending = undefined;
    }
  }

  async function rememberedToken(home: string) {
    const session = sessions.get(home);
    if (!session) return;

    try {
      const token = await refreshAccessToken(home, session);
      if (token) return token;

      // Home Assistant no longer knows it.
      sessions.delete(home);
    } catch {
      // Cannot tell whether the token is still good. Sign in again, which
      // replaces and revokes it.
    }
  }

  function inBrowser(home: string) {
    return window.withProgress(
      {
        location: ProgressLocation.Notification,
        title: "Sign in to Home Assistant in your browser",
        cancellable: true,
      },
      async (_, cancel) => {
        const controller = new AbortController();
        active = controller;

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
          if (active === controller) active = undefined;
        }
      },
    );
  }

  function remember(home: string, session: Session) {
    const previous = sessions.get(home);
    if (previous) {
      void revokeToken(home, previous.refreshToken).catch(() => undefined);
    }
    sessions.set(home, session);
  }

  return async function signIn(address) {
    let home: string;
    try {
      home = homeURL(address);
    } catch {
      void window.showErrorMessage("Enter a valid Home Assistant address.");
      return;
    }

    // The editor page is https, and a browser blocks plain http to anything
    // but this machine.
    const url = new URL(home);
    if (
      url.protocol === "http:" &&
      url.hostname !== "localhost" &&
      url.hostname !== "127.0.0.1"
    ) {
      void window.showErrorMessage(
        "The web editor reaches Home Assistant over HTTPS, or on localhost.",
      );
      return;
    }

    active?.abort(new Cancelled());

    const remembered = await rememberedToken(home);
    if (remembered) return remembered;

    try {
      const { tokens, clientId } = await inBrowser(home);
      remember(home, { clientId, refreshToken: tokens.refreshToken });

      return tokens.accessToken;
    } catch (error) {
      if (error instanceof Cancelled) return;

      const reason =
        error instanceof SignInProblem
          ? error.message
          : "Something went wrong.";

      return manualToken(home, reason);
    }
  };
}
