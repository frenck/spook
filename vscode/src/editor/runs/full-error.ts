import { t } from "../../i18n.ts";
import { env, window } from "vscode";

const longest = 4000;

// Somebody asked for this. It is on the screen until they close it, and goes
// nowhere else unless they say so.
export async function showFullError(error: string) {
  const shown =
    error.length > longest ? error.slice(0, longest - 1) + "…" : error;
  const copy = t("Copy");
  const picked = await window.showInformationMessage(
    t("Full error of this run"),
    {
      modal: true,
      detail:
        t(
          "This is all that Home Assistant wrote. It can hold a code or a token, so read it before you share it.",
        ) +
        "\n\n" +
        shown,
    },
    copy,
  );
  if (picked === copy) await env.clipboard.writeText(error);
}
