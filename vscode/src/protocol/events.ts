import type { EditorClient } from "./client.ts";

// Hear about these events of Home Assistant, until the returned function is
// called. Home Assistant can refuse one of them, the others still arrive.
export function listenTo(
  client: Pick<EditorClient, "subscribe">,
  types: readonly string[],
  heard: (type: string, event: unknown) => void,
) {
  let stopped = false;
  const subscriptions = types.map((event_type) =>
    client
      .subscribe("subscribe_events", { event_type }, (event) => {
        // An event can still arrive while Home Assistant confirms the request.
        if (!stopped) heard(event_type, event);
      })
      .catch(() => undefined),
  );

  return () => {
    stopped = true;
    for (const subscription of subscriptions)
      void subscription.then((stop) => stop?.());
  };
}
