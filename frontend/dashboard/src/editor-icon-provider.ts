import type { HomeAssistant } from "@spook/shared/hass";

type Request =
  { request_id: string; names: string[] | null } | { not_loaded: true };
const started = Symbol.for("spook.editor-icons");

type Connection = HomeAssistant["connection"] & {
  [started]?: boolean;
  sendMessagePromise<T>(message: {
    type: string;
    [key: string]: unknown;
  }): Promise<T>;
};

/** One provider per page, even if a dashboard loads the bundle twice. */
export function startIconProvider(page: HomeAssistant["connection"]) {
  const connection = page as Connection;
  if (connection[started]) return;
  connection[started] = true;
  let generation = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;

  function subscribe() {
    clearTimeout(retry);
    const current = ++generation;
    const retryLater = () => {
      if (current === generation) retry = setTimeout(subscribe, 5000);
    };
    void connection
      .sendMessagePromise<{ is_admin: boolean }>({ type: "auth/current_user" })
      .then((user) => {
        if (!user.is_admin || current !== generation) return;
        return connection.subscribeMessage<Request>(
          (event) => {
            if (current !== generation) return;
            if ("not_loaded" in event) {
              retryLater();
              return;
            }
            import("./editor-icons")
              .then(async ({ editorIcons }) => {
                const icons = await editorIcons(event.names);
                if (current === generation && connection.connected !== false) {
                  await connection.sendMessagePromise({
                    type: "spook/editor/icon_response",
                    request_id: event.request_id,
                    icons,
                  });
                }
              })
              .catch(() => {
                // The editor can still use the sets Spook serves directly.
              });
          },
          { type: "spook/editor/icon_provider" },
          { resubscribe: false },
        );
      })
      .catch((error: unknown) => {
        const code = (error as { code?: string } | null)?.code;
        if (code === "not_loaded" || code === "unknown_command") retryLater();
      });
  }

  connection.addEventListener("ready", subscribe);
  subscribe();
}
