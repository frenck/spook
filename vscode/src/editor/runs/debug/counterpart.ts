import { t } from "../../../i18n.ts";
import type { Remote } from "../../../connection/session.ts";
import type { Flow } from "../../navigation/script-calls.ts";
import { editorError } from "../../../protocol/client.ts";
import { WorkspaceIndex } from "../../workspace/workspace-model.ts";

// Home Assistant can rename an entity independently of its storage key.
// Aliases, filenames and entity IDs alone cannot identify the running YAML.
export async function managedCounterpart(
  remote: Remote,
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
  const [selected] = candidates;
  if (candidates.length !== 1)
    return {
      message: t(
        "Place the cursor inside one automation or script to find its managed version.",
      ),
    };
  if (!selected.id)
    return {
      message: t(
        "This definition has no saved automation ID or script key to match. Choose the managed item from Home Assistant.",
      ),
    };
  const { kind, id } = selected;
  if (
    symbols.some(
      (item) => item !== selected && item.kind === kind && item.id === id,
    )
  )
    return {
      message: t(
        "Several definitions share this ID. Choose the managed item from Home Assistant.",
      ),
    };
  if (!remote.client.result.capabilities.includes("editor.files"))
    return {
      message: t(
        "This home cannot list managed files. Choose a saved automation or script from Home Assistant.",
      ),
    };
  const key = kind === "script" ? id.slice("script.".length) : id;
  const files = new WorkspaceIndex(
    await remote.client.request("spook/editor/files"),
  );
  const file = files.byKey(kind, key);
  const problem = files.problem(`/${kind}s`);
  if (!file && problem) throw editorError(problem);
  return (
    file ?? {
      message:
        kind === "script"
          ? t(
              "Home Assistant has no matching UI-managed script. Live debugging requires a managed item.",
            )
          : t(
              "Home Assistant has no matching UI-managed automation. Live debugging requires a managed item.",
            ),
    }
  );
}
