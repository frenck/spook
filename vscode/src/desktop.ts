import { homeURL } from "./connection.ts";
import {
  commands,
  env,
  ProgressLocation,
  Uri,
  window,
  type ExtensionContext,
} from "vscode";
import { register } from "./extension.ts";
import { authorize, refresh, revoke, type Session } from "./oauth.ts";

export function activate(context: ExtensionContext) {
  const key = "spook.session";
  const getSession = async (): Promise<
    (Session & { home: string }) | undefined
  > => {
    const value = await context.secrets.get(key);
    return value ? JSON.parse(value) : undefined;
  };

  async function signOut() {
    const saved = await getSession();
    if (!saved) return;
    try {
      await revoke(saved.home, saved);
    } catch {
      void window.showWarningMessage(
        "Signed out locally. Revoke the session in your Home Assistant profile.",
      );
    }
    await context.secrets.delete(key);
  }

  async function signIn(address: string) {
    const home = homeURL(address);
    const saved = await getSession();
    if (saved?.home === home) {
      const token = await refresh(home, saved);
      if (token) return token;
      await context.secrets.delete(key);
    }
    return window.withProgress(
      {
        location: ProgressLocation.Notification,
        title: "Sign in to Home Assistant in your browser",
        cancellable: true,
      },
      async (_, cancel) => {
        const controller = new AbortController();
        const subscription = cancel.onCancellationRequested(() =>
          controller.abort(),
        );
        const timeout = setTimeout(() => controller.abort(), 180000);
        try {
          const login = await authorize(
            home,
            (url) => env.openExternal(Uri.parse(url)),
            controller.signal,
          );
          if (saved && saved.home !== home) await signOut();
          await context.secrets.store(
            key,
            JSON.stringify({ home, ...login.session }),
          );
          return login.accessToken;
        } catch {
          if (!cancel.isCancellationRequested)
            void window.showErrorMessage(
              "Home Assistant sign-in failed or timed out. Try again.",
            );
          return;
        } finally {
          clearTimeout(timeout);
          subscription.dispose();
        }
      },
    );
  }

  register(context, signIn, async () => (await getSession())?.home);
  context.subscriptions.push(
    commands.registerCommand("spook.signOut", async () => {
      await signOut();
      void window.showInformationMessage("Signed out of Spook.");
    }),
  );
}
