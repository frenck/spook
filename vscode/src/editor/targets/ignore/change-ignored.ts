import { env, Uri, window, workspace } from "vscode";

import { browserHome } from "../../../connection/browser.ts";
import {
  hasPanel,
  panelLink,
  type PanelPlace,
} from "../../../connection/panel-link.ts";
import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { answerLost, errorCode, messageOf } from "../../../protocol/values.ts";
import type { IgnoreList } from "./ignore-list.ts";
import { names, question } from "./ignore-words.ts";
import type { Finding, Item } from "./ignored.ts";
import type { NamedItem } from "./items.ts";
import type { Missing } from "./missing.ts";

// What a link or a light bulb is about.
export type Subject = { item: NamedItem; missing: Missing };

// Never by itself a second time: the person deciding has to know what happened.
async function change(
  list: IgnoreList,
  at: Remote,
  item: Item,
  found: Finding,
  ignored: boolean,
) {
  try {
    await at.client.request("spook/editor/change_ignored", {
      issue_id: found.issue,
      findings: found.ids,
      ignored,
    });
    return "done";
  } catch (error) {
    if (errorCode(error) === "conflict") return "changed";
    void window.showErrorMessage(
      answerLost(error)
        ? t(
            "Home Assistant did not answer, so Spook does not know whether this changed. Look in Spook’s panel.",
          )
        : messageOf(error, t("Could not change what is ignored.")),
    );
    return "failed";
  } finally {
    if (list.remote === at) await list.read([item]);
  }
}

function sayNothingChanged() {
  void window.showInformationMessage(
    t("Nothing changed. Spook’s panel does not have this any more."),
  );
}

export async function ignoreInHome(
  list: IgnoreList,
  { item, missing }: Subject,
) {
  const at = list.remote;
  if (!at || !list.known || !workspace.isTrusted) return;
  let changed = false;
  for (;;) {
    const found = list.finding(item, missing, false);
    if (!found) return sayNothingChanged();
    const { message, detail } = question(missing, found, item.name(), changed);
    const yes = t("Ignore");
    const answer = await window.showWarningMessage(
      message,
      { modal: true, detail },
      yes,
    );
    if (answer !== yes || list.remote !== at || !workspace.isTrusted) return;

    const outcome = await change(list, at, item, found, true);
    if (outcome === "failed" || list.remote !== at) return;
    changed = outcome === "changed";
    if (changed) continue;

    const undo = t("Undo");
    const next = await window.showInformationMessage(
      t("Ignored in the whole home: {0}.", names(found.ids)),
      undo,
    );
    if (next !== undo || list.remote !== at || !workspace.isTrusted) return;
    if ((await change(list, at, item, found, false)) === "changed")
      sayNothingChanged();
    return;
  }
}

export async function stopIgnoring(
  list: IgnoreList,
  { item, missing }: Subject,
) {
  const at = list.remote;
  if (!at || !list.known || !workspace.isTrusted) return;
  const found = list.finding(item, missing, true);
  const outcome = found && (await change(list, at, item, found, false));
  if (outcome === "failed" || list.remote !== at) return;
  if (!found || outcome === "changed") return sayNothingChanged();
  void window.showInformationMessage(
    t("No longer ignored: {0}.", names(found.ids)),
  );
}

export async function openPanel(list: IgnoreList, place: PanelPlace) {
  const at = list.remote;
  if (!at) return;
  try {
    if (!(await hasPanel(at.client)))
      throw new Error(t("This home has no Spook panel to open."));
    const base = await browserHome(at.home);
    if (!base || list.remote !== at) return;
    if (!(await env.openExternal(Uri.parse(panelLink(base, place)))))
      throw new Error(t("Could not open Home Assistant in your browser."));
  } catch (error) {
    if (list.remote === at && error instanceof Error)
      void window.showErrorMessage(error.message);
  }
}
