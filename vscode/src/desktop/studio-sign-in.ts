import { window, workspace } from "vscode";
import { manualToken } from "../connection/manual-token.ts";

// The browser's loopback interface is not the app container's. Never send
// an OAuth redirect or the Supervisor credential through an ingress URL.
export async function studioSignIn(home: string, signal?: AbortSignal) {
  if (signal?.aborted) return;
  if (!workspace.isTrusted || new URL(home).protocol !== "https:") {
    void window.showErrorMessage(
      "Choose Studio Code Server for this home. Connecting to another home requires a trusted workspace and an HTTPS address.",
    );
    return;
  }
  return manualToken(
    home,
    "Studio Code Server cannot receive desktop browser sign-in callbacks. For the home hosting this app, choose Studio Code Server instead. Only use an access token if you trust this destination.",
    {
      confirmDestination: true,
      current: () => workspace.isTrusted && !signal?.aborted,
    },
  );
}
