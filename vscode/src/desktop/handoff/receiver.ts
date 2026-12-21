import { t } from "../../i18n.ts";
import { env, window, type ExtensionContext, type Uri } from "vscode";
import type { Remote } from "../../connection/session.ts";
import { redeem, type OpenSaved } from "../../connection/handoff.ts";

export function registerHandoff(
  context: ExtensionContext,
  current: () => Remote | undefined,
  open: OpenSaved,
) {
  context.subscriptions.push(
    window.registerUriHandler({
      async handleUri(uri: Uri) {
        if (
          uri.scheme !== env.uriScheme ||
          uri.authority !== context.extension.id ||
          uri.path !== "/open" ||
          uri.fragment ||
          !/^ticket=[a-f0-9]{48}$/.test(uri.query)
        )
          return;
        // The URI never chooses an address, a credential or a document.
        const remote = current();
        if (!remote) {
          void window.showInformationMessage(
            t(
              "Connect to the same Home Assistant in VS Code, then open the saved item again from Home Assistant.",
            ),
          );
          return;
        }
        if (!remote.client.result.capabilities.includes("editor.handoff")) {
          void window.showInformationMessage(
            t("Update Spook and reconnect to open items from Home Assistant."),
          );
          return;
        }
        await redeem(
          remote,
          uri.query.slice(7),
          () => remote === current(),
          open,
        );
      },
    }),
  );
}
