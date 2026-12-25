import { env, type ExtensionContext, type Uri, window } from "vscode";

import {
  type HandoffConnection,
  type OpenSaved,
  type OpenTemplate,
  redeem,
} from "../../connection/handoff.ts";
import type { Remote } from "../../connection/session.ts";
import { tellTooOld } from "../../editor/open-update.ts";
import { takingItsTime } from "../../editor/taking-its-time.ts";
import { t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";

// Home Assistant forgets a ticket after this long.
const lifetime = 60_000;

export function registerHandoff(
  context: ExtensionContext,
  current: () => Remote | undefined,
  open: OpenSaved,
  openTemplate: OpenTemplate,
  { startup, connect }: HandoffConnection,
) {
  async function connectFirst() {
    const arrived = Date.now();
    // A link can start VS Code, whose own home then connects by itself.
    if (startup) await takingItsTime(startup());
    const remote = current();
    if (remote) return remote;
    // Do not start asking when there is nothing left to open.
    if (Date.now() - arrived < lifetime) return connect();
  }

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
        const remote = current() ?? (await connectFirst());
        if (!remote) {
          void window.showInformationMessage(
            t(
              "VS Code is not connected, so nothing opened. Connect to the same home, then select Open in VS Code in Home Assistant again.",
            ),
          );
          return;
        }
        if (!can(remote, "editor.handoff")) {
          void tellTooOld(remote, "handoff");
          return;
        }
        await redeem(
          remote,
          uri.query.slice(7),
          () => remote === current(),
          open,
          openTemplate,
        );
      },
    }),
  );
}
