import { type IconPath, ThemeIcon, Uri } from "vscode";

import { homeAssistantLogo } from "../../../home-assistant-logo.ts";
import type { HomeData } from "../../home/home-data.ts";
import { canonicalIcon, iconId } from "../../icons/icon-catalog.ts";
import { iconImage } from "../../icons/icon-drawings.ts";

// VS Code requests siblings together. Resolve their drawings in batches within
// the WebSocket command's limit, sharing the editor's per-home path cache.
export function documentIcons(paths: HomeData["icons"]) {
  const pending = new Map<string, ((icon?: IconPath) => void)[]>();

  async function flush(drawingsOf: NonNullable<typeof paths>) {
    const batch = new Map(pending);
    pending.clear();
    const names = [...batch.keys()];
    for (let offset = 0; offset < names.length; offset += 64) {
      const ids = names.slice(offset, offset + 64);
      // Without a drawing, an item gets the icon of its kind.
      const drawings = await drawingsOf(ids).catch(() => undefined);
      for (const id of ids) {
        const drawing = drawings?.get(id);
        const light = iconImage(drawing, false);
        const dark = iconImage(drawing, true);
        const icon =
          light && dark
            ? { light: Uri.parse(light), dark: Uri.parse(dark) }
            : undefined;
        for (const resolve of batch.get(id) ?? []) resolve(icon);
      }
    }
  }

  return async (name: string, fallback: string): Promise<IconPath> => {
    if (canonicalIcon(name) === "mdi:home-assistant")
      return Uri.parse("data:image/svg+xml;base64," + btoa(homeAssistantLogo));
    if (!paths || !iconId(name)) return new ThemeIcon(fallback);
    const icon = await new Promise<IconPath | undefined>((resolve) => {
      if (!pending.size) queueMicrotask(() => void flush(paths));
      const listeners = pending.get(name);
      if (listeners) listeners.push(resolve);
      else pending.set(name, [resolve]);
    });
    return icon ?? new ThemeIcon(fallback);
  };
}
