/** Icon sets only the page knows, loaded when an editor asks for them. */
import type { CustomIcon } from "./icon-loader";

type Icons = Record<string, string[] | CustomIcon>;
type Page = Window & {
  customIconsets?: Record<string, (name: string) => Promise<CustomIcon>>;
};

const reserved = new Set(["mdi", "hass", "hassio", "hademo", "spook", "my"]);
const prefixPattern = /^[a-zA-Z0-9_-]{1,64}$/;
const namePattern = /^[a-zA-Z0-9_-]{1,128}$/;

// Keep room for the websocket envelope and allow time for the response
// to reach Spook before it stops waiting for this page.
const budget = 1_900_000;
const timeout = 1600;

export async function editorIcons(names: string[] | null): Promise<Icons> {
  const { customIcons = {}, customIconsets = {} } = window as Page;
  const icons: Icons = {};
  const encoder = new TextEncoder();
  let bytes = 0;
  let count = 0;
  let done = false;
  function add(id: string, value: string[] | CustomIcon) {
    if (done || count >= 20000) return;
    const size = id.length + 4 + encoder.encode(JSON.stringify(value)).length;
    if (bytes + size > budget) return;
    icons[id] = value;
    bytes += size;
    count++;
  }

  async function list(prefix: string) {
    if (reserved.has(prefix.toLowerCase()) || !prefixPattern.test(prefix))
      return;
    const items = await customIcons[prefix]?.getIconList?.();
    if (done || !Array.isArray(items)) return;
    for (const item of items) {
      if (count >= 20000 || bytes >= budget) break;
      if (typeof item?.name !== "string" || !namePattern.test(item.name))
        continue;
      const keywords = Array.isArray(item.keywords)
        ? item.keywords
            .slice(0, 8)
            .filter((word) => typeof word === "string" && word.length <= 64)
        : [];
      add(prefix + ":" + item.name, keywords);
    }
  }

  async function draw(id: string) {
    const [prefix, name, extra] = id.split(":");
    if (
      extra !== undefined ||
      !name ||
      reserved.has(prefix.toLowerCase()) ||
      !prefixPattern.test(prefix) ||
      !namePattern.test(name)
    )
      return;
    const icon = Object.prototype.hasOwnProperty.call(customIcons, prefix)
      ? await customIcons[prefix].getIcon(name)
      : Object.prototype.hasOwnProperty.call(customIconsets, prefix)
        ? await customIconsets[prefix](name)
        : undefined;
    if (!icon || typeof icon.path !== "string" || icon.path.length > 32768)
      return;
    const drawing: CustomIcon = { path: icon.path };
    if (
      typeof icon.secondaryPath === "string" &&
      icon.secondaryPath.length <= 32768
    )
      drawing.secondaryPath = icon.secondaryPath;
    if (typeof icon.viewBox === "string" && icon.viewBox.length <= 128)
      drawing.viewBox = icon.viewBox;
    add(id, drawing);
  }

  const requests =
    names === null
      ? Object.keys(customIcons).map(list)
      : names.slice(0, 64).map(draw);
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    Promise.allSettled(requests),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeout);
    }),
  ]);
  done = true;
  clearTimeout(timer);
  return icons;
}
