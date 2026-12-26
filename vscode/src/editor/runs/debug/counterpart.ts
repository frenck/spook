import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { can } from "../../../protocol/capabilities.ts";
import { editorError } from "../../../protocol/client.ts";
import type { Flow } from "../../navigation/script-calls.ts";
import { readItemList } from "../../workspace/item-list.ts";

// The one definition around the cursor, and whether its ID says which one it is.
export function definitionAt(
  symbols: readonly Flow[],
  path: string,
  offset: number,
  line: number,
) {
  const candidates = symbols.filter(
    (item) =>
      item.path === path &&
      (item.start <= offset || item.from.line === line + 1) &&
      offset <= item.end,
  );
  const [found] = candidates;
  if (candidates.length !== 1) return { problem: "none" } as const;
  const { kind, id } = found;
  if (!id) return { problem: "no_id", found } as const;
  if (
    symbols.some(
      (item) => item !== found && item.kind === kind && item.id === id,
    )
  )
    return { problem: "several", found } as const;
  return { found: { ...found, id } };
}

// Home Assistant can rename an entity independently of its storage key.
// Aliases, filenames and entity IDs alone cannot identify the running YAML.
export async function managedCounterpart(
  remote: Remote,
  symbols: readonly Flow[],
  path: string,
  offset: number,
  line: number,
) {
  const { found, problem } = definitionAt(symbols, path, offset, line);
  if (problem === "none")
    return {
      message: t(
        "Place the cursor inside one automation or script to find its managed version.",
      ),
    };
  if (problem === "no_id")
    return {
      message: t(
        "This definition has no saved automation ID or script key to match. Choose the item in Home.",
      ),
    };
  if (problem === "several")
    return {
      message: t("Several definitions share this ID. Choose the item in Home."),
    };
  const { kind, id } = found;
  if (!can(remote, "editor.files"))
    return {
      message: t(
        "This home cannot list managed files. Choose a saved automation or script from Home Assistant.",
      ),
    };
  const key = kind === "script" ? id.slice("script.".length) : id;
  const { items, unreadable } = readItemList(
    await remote.client.request("spook/editor/files"),
  );
  const ofKind = items.filter(({ ref }) => ref.kind === kind);
  const item = ofKind.find((listed) => listed.key === key);
  if (item) return item;

  const unread = unreadable.get(kind);
  if (unread && !ofKind.length) throw editorError(unread);
  return {
    message:
      kind === "script"
        ? t(
            "Home Assistant has no matching UI-managed script. Live debugging requires a managed item.",
          )
        : t(
            "Home Assistant has no matching UI-managed automation. Live debugging requires a managed item.",
          ),
  };
}
