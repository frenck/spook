import { CancellationTokenSource, window, workspace } from "vscode";

import type { Address } from "../connection/home.ts";
import { manualToken } from "../connection/manual-token.ts";
import { t } from "../i18n.ts";

// The browser's loopback interface is not the app container's. Never send
// an OAuth redirect or the Supervisor credential through an ingress URL.
export async function studioSignIn(address: Address, signal?: AbortSignal) {
  if (signal?.aborted) return;
  if (!workspace.isTrusted || new URL(address).protocol !== "https:") {
    void window.showErrorMessage(
      t(
        "Choose Studio Code Server for this home. Connecting to another home requires a trusted workspace and an HTTPS address.",
      ),
    );
    return;
  }
  const input = new CancellationTokenSource();
  const cancel = () => input.cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    return await manualToken(
      address,
      t(
        "Studio Code Server cannot receive desktop browser sign-in callbacks. For the home hosting this app, choose Studio Code Server instead. Only use an access token if you trust this destination.",
      ),
      {
        confirmDestination: true,
        current: () => workspace.isTrusted && !signal?.aborted,
        cancellation: input.token,
      },
    );
  } finally {
    signal?.removeEventListener("abort", cancel);
    input.dispose();
  }
}
