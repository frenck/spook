import type { Memento } from "vscode";

import { t } from "../i18n.ts";
import { editorError } from "../protocol/client.ts";
import { hex } from "../protocol/values.ts";
import { displayName } from "./home.ts";
import type { Remote } from "./session.ts";

export async function fingerprint(...parts: string[]) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(parts)),
  );
  return hex(new Uint8Array(digest));
}

export function accountGuard(
  state: Pick<Memento, "get" | "update">,
  {
    hasDrafts,
    active,
    confirm,
    switched,
    signedIn,
    former = () => [],
  }: {
    hasDrafts: (home: string) => Promise<boolean>;
    active: (home: string) => boolean;
    confirm: (home: string, name: string, legacy: boolean) => Promise<boolean>;
    switched?: (home: string) => void;
    // Whoever signed in, also when this workspace keeps another account.
    signedIn?: (home: string, account: string) => void;
    // What this home was called here before it was joined with another one.
    former?: (home: string) => string[];
  },
) {
  // The account of a workspace that never saw the home under its key of now.
  async function boundBefore(home: string, user: string) {
    for (const old of former(home)) {
      const account = state.get<string>(
        "spook.account." + (await fingerprint(old)),
      );
      if (account === (await fingerprint(old, user))) return true;
    }
    return false;
  }

  let pending = Promise.resolve();
  return async function check(remote: Remote, current: () => boolean) {
    const { home, client } = remote;
    const user = await client.request<{
      id?: unknown;
      is_admin?: unknown;
      name?: unknown;
    }>("auth/current_user");
    if (!current()) return;
    if (user?.is_admin === false) throw editorError("unauthorized");
    if (
      user?.is_admin !== true ||
      typeof user.id !== "string" ||
      !/^[a-f0-9]{32}$/.test(user.id)
    )
      throw editorError("invalid_response");
    const userId = user.id;
    const key = "spook.account." + (await fingerprint(home));
    const id = await fingerprint(home, userId);
    if (!current()) return;
    remote.account = id;
    signedIn?.(home, id);
    // Serialize the check and binding across overlapping reconnect attempts.
    const change = pending.then(async () => {
      if (!current()) return;
      const previous = state.get<string>(key);
      if (previous === id) return;
      if (previous === undefined && (await boundBefore(home, userId))) {
        if (current()) await state.update(key, id);
        return;
      }
      const legacy = previous === undefined;
      const blocked = () =>
        Object.assign(new Error("Workspace account mismatch"), {
          code: "account_changed",
        });
      if (!legacy && active(home)) throw blocked();
      const drafts = await hasDrafts(home);
      if (!current()) return;
      if (!legacy && drafts) throw blocked();
      if (!legacy || drafts) {
        const approved = await confirm(
          home,
          displayName(user.name, t("the signed-in account")),
          legacy,
        );
        if (!current()) return;
        if (!approved)
          throw Object.assign(new Error("Account confirmation cancelled"), {
            code: "account_cancelled",
          });
        if (!legacy && (active(home) || (await hasDrafts(home))))
          throw blocked();
      }
      if (!current()) return;
      await state.update(key, id);
      if (!current()) await state.update(key, previous);
      else if (!legacy) switched?.(home);
    });
    pending = change.catch(() => {});
    await change;
  };
}
