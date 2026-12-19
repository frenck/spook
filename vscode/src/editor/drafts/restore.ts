import {
  Draft,
  identity,
  type DocumentRef,
  type EditorAPI,
  type Snapshot,
} from "./draft.ts";

// VS Code remembers the tab URI. Keep only the address needed to reopen it
// in workspace storage. Edited YAML belongs in SecretStorage.
export type TabAddress = {
  uri: string;
  home: string;
  ref: DocumentRef;
  key: string;
};

export async function restoreDraft(
  address: TabAddress,
  authority: string,
  snapshot: Snapshot | undefined,
  api: Pick<EditorAPI, "open">,
  startup?: () => Promise<unknown>,
) {
  const { home, ref, key } = address;
  if ((await identity(home, ref.kind, key)) !== authority)
    throw new Error("This tab does not match the saved document.");
  if (snapshot) return new Draft(home, ref, { key, snapshot });
  await startup?.();
  const item = await api.open(home, ref);
  if (item.key !== key)
    throw new Error(
      "This document was replaced. Open it again from Home Assistant.",
    );
  return new Draft(home, ref, item);
}
