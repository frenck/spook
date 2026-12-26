import { ProgressLocation, window } from "vscode";

import { t } from "../i18n.ts";

// Most homes answer before the person wonders whether something happens.
const patience = 400;

export type ConnectingNotice = { show(): void; hide(): void };

// One notice for the whole way to a home. It goes away while the browser or a
// question has the floor, so only one thing at a time asks for attention.
export function connectingNotice(
  name: string,
  cancel: () => void,
): ConnectingNotice {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let close: (() => void) | undefined;

  return {
    show() {
      if (timer !== undefined || close) return;
      timer = setTimeout(() => {
        timer = undefined;
        void window.withProgress(
          {
            location: ProgressLocation.Notification,
            title: t("Connecting to {0}…", name),
            cancellable: true,
          },
          (_, token) => {
            token.onCancellationRequested(cancel);
            return new Promise<void>((resolve) => {
              close = resolve;
            });
          },
        );
      }, patience);
    },
    hide() {
      clearTimeout(timer);
      timer = undefined;
      close?.();
      close = undefined;
    },
  };
}
