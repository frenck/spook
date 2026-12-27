import { type QuickPickItem, window } from "vscode";

import type { Address } from "../../connection/home.ts";
import { t } from "../../i18n.ts";
import type { Homes } from "../homes.ts";
import { passAt } from "../pass.ts";

const most = 10;

// What Home Assistant, a proxy or the connection itself puts in these decides
// where a request goes and from whom it is.
const reserved =
  /^(?:cookie|host|origin|connection|keep-alive|upgrade|te|trailer|expect|transfer-encoding|forwarded|(?:content|sec|proxy|x-forwarded)-.*)$/i;

export function headerNameProblem(name: string) {
  if (!/^[\w!#$%&'*+.^`|~-]+$/.test(name))
    return t("Use letters, digits and hyphens, like X-Example.");
  if (/^authorization$/i.test(name))
    return t("Home Assistant needs Authorization for your own sign-in.");
  if (reserved.test(name))
    return t("The connection itself uses this header. Choose another one.");
  return undefined;
}

export function headerValueProblem(value: string) {
  return /^[ -~]+$/.test(value)
    ? undefined
    : t("Use letters, digits and signs that are on an English keyboard.");
}

// Every change shows the list again, as many a proxy wants two of them. Says
// whether anything changed.
export async function askHeaders(
  homes: Pick<Homes, "changePass">,
  address: Address,
) {
  let changed = false;
  const names = () => Object.keys(passAt(address).headers ?? {});

  // Without a value, the header goes. The same name in other capitals is the
  // same header.
  async function set(name: string, value?: string) {
    await homes.changePass(address, ({ headers = {}, ...pass }) => {
      const all = Object.entries(headers).filter(
        ([other]) => other.toLowerCase() !== name.toLowerCase(),
      );
      if (value !== undefined) all.push([name, value]);
      return { ...pass, headers: Object.fromEntries(all) };
    });
    changed = true;
  }

  async function setValue(name: string) {
    const value = await window.showInputBox({
      title: name,
      prompt: t("The value of this header. Spook does not show it again."),
      password: true,
      ignoreFocusOut: true,
      validateInput: (input) => headerValueProblem(input.trim()),
    });
    if (value !== undefined) await set(name, value.trim());
  }

  async function add() {
    const name = await window.showInputBox({
      title: t("Add a Header"),
      prompt: t("The name of the header"),
      ignoreFocusOut: true,
      validateInput: (input) => headerNameProblem(input.trim()),
    });
    if (name) await setValue(name.trim());
  }

  async function change(name: string) {
    const remove: QuickPickItem = { label: "$(trash) " + t("Remove") };
    const choice = await window.showQuickPick(
      [{ label: "$(edit) " + t("Change the Value…") }, remove],
      { title: name },
    );
    if (choice === remove) await set(name);
    else if (choice) await setValue(name);
  }

  if (!names().length) await add();
  const done: QuickPickItem = { label: "$(check) " + t("Done") };
  const another: QuickPickItem = { label: "$(add) " + t("Add a Header…") };
  while (names().length) {
    const known = names().map((name) => ({ label: "$(key) " + name, name }));
    const items = [done, ...known, ...(known.length < most ? [another] : [])];
    const choice = await window.showQuickPick(items, {
      title: t("Custom Headers for {0}", address),
      placeHolder: t("Spook sends these to this address only."),
    });
    if (!choice || choice === done) break;
    if ("name" in choice) await change(String(choice.name));
    else await add();
  }
  return changed;
}
