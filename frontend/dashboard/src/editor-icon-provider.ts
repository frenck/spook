import type { HomeAssistant } from "@spook/shared/hass";

type Request =
  { request_id: string; names: string[] | null } | { not_loaded: true };
const started = Symbol.for("spook.editor-icons");

// Spook is back within seconds after a reload. Somebody can also have turned
// it off, and a tablet on the wall would go on asking for months.
const FIRST_WAIT = 5000;
const LONGEST_WAIT = 5 * 60 * 1000;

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
  let wait = FIRST_WAIT;

  function subscribe() {
    clearTimeout(retry);
    const current = ++generation;
    const retryLater = () => {
      if (current !== generation) return;
      retry = setTimeout(subscribe, wait);
      wait = Math.min(wait * 2, LONGEST_WAIT);
    };
    void connection
      .sendMessagePromise<{ is_admin: boolean }>({ type: "auth/current_user" })
      .then(async (user) => {
        if (!user.is_admin || current !== generation) return;
        await connection.subscribeMessage<Request>(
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
        if (current === generation) wait = FIRST_WAIT;
      })
      .catch((error: unknown) => {
        const code = (error as { code?: string } | null)?.code;
        if (code === "not_loaded" || code === "unknown_command") retryLater();
      });
  }

  connection.addEventListener("ready", () => {
    wait = FIRST_WAIT;
    subscribe();
  });
  subscribe();
}
