import { env, window } from "vscode";

import { t } from "../../i18n.ts";

const longest = 4000;

// Somebody asked for this. It is on the screen until they close it, and goes
// nowhere else unless they say so. Copy takes only what they could read.
export async function showFullError(error: string) {
  const cut = error.length > longest;
  const shown = cut ? error.slice(0, longest - 1) + "…" : error;
  const about = cut
    ? t(
        "This is the first part of what Home Assistant wrote, because it is very long. It can hold a code or a token, so read it before you share it. Copy takes only this part.",
      )
    : t(
        "This is all that Home Assistant wrote. It can hold a code or a token, so read it before you share it.",
      );
  const copy = t("Copy");

  const picked = await window.showInformationMessage(
    t("Full error of this run"),
    { modal: true, detail: about + "\n\n" + shown },
    copy,
  );
  if (picked === copy) await env.clipboard.writeText(shown);
}
