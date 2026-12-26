import { mapping } from "../../protocol/values.ts";
import type { Remote } from "../session.ts";

// Home Assistant sends an initial snapshot and then individual changes.
// Loading the component alone doesn't prove its config entry is enabled.
export function watchMcp(
  remote: Remote,
  changed: (loaded: boolean, inactive: boolean) => void,
) {
  let active = true;
  let stop: (() => void) | undefined;
  let initial = true;
  void remote.client
    .subscribe(
      "config_entries/subscribe",
      { type_filter: ["service"] },
      (event) => {
        if (!active || !Array.isArray(event)) return;
        let loaded: boolean | undefined;
        let installed = false;
        for (const item of event) {
          if (
            !mapping(item) ||
            !mapping(item.entry) ||
            item.entry.domain !== "mcp_server"
          )
            continue;
          installed = item.type !== "removed";
          loaded =
            installed &&
            item.entry.state === "loaded" &&
            !item.entry.disabled_by;
        }
        if (loaded !== undefined || initial)
          changed(loaded ?? false, installed && !loaded);
        initial = false;
      },
    )
    .then(
      (unsubscribe) => {
        if (active) stop = unsubscribe;
        else unsubscribe();
      },
      () => {
        /* Keep the connection's get_config snapshot on older servers. */
      },
    );
  return () => {
    active = false;
    stop?.();
  };
}
