import { env, window, type ExtensionContext, type Uri } from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { DocumentRef } from "../../editor/drafts/draft.ts";
import { mapping } from "../../protocol/values.ts";

function destination(value: unknown) {
  if (!mapping(value)) return;
  const { kind, id, key } = value;
  if (
    typeof id !== "string" ||
    typeof key !== "string" ||
    !key.trim() ||
    key.length > 255 ||
    /[\p{Cc}\p{Cf}]/u.test(key)
  )
    return;
  if (kind === "dashboard") {
    if (!/^[a-z0-9_-]{1,255}$/.test(id)) return;
  } else if (kind === "automation" || kind === "script") {
    if (
      id.length > 255 ||
      !id.startsWith(kind + ".") ||
      !/^(automation|script)\.[a-z0-9_]+$/.test(id)
    )
      return;
  } else return;
  const ref: DocumentRef = { kind, id };
  return { ref, key };
}

export function registerHandoff(
  context: ExtensionContext,
  current: () => Remote | undefined,
  open: (remote: Remote, ref: DocumentRef, key: string) => Promise<unknown>,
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
            "Connect to the same Home Assistant in VS Code, then open the saved item again from Home Assistant.",
          );
          return;
        }
        if (!remote.client.result.capabilities.includes("editor.handoff")) {
          void window.showInformationMessage(
            "Update Spook and reconnect to open items from Home Assistant.",
          );
          return;
        }
        try {
          const result = await remote.client.request("spook/editor/redeem", {
            ticket: uri.query.slice(7),
          });
          if (remote !== current()) return;
          const item = destination(result);
          if (item) {
            await open(remote, item.ref, item.key);
            return;
          }
        } catch {
          // An expired link and one meant for another user or home look alike.
        }
        if (remote === current())
          void window.showWarningMessage(
            "Could not open this saved item. Check that you’re connected as the same user on the same home and try again from Home Assistant.",
          );
      },
    }),
  );
}
