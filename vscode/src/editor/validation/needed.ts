import { window } from "vscode";

import { listText, t } from "../../i18n.ts";
import { type NeededIntegration, NotLoaded } from "./validation.ts";

// What a draft or a section needs, by what it is called.
type Asking = { name: string; needed: NeededIntegration[] };

// To check a device, Home Assistant can install what its integration needs.
// That is up to the person asking for the check, also when it is only to look.
export async function mayCheck(asking: Asking[]) {
  const integrations = new Set(
    asking.flatMap(({ needed }) => needed.map(({ name }) => name)),
  );
  const why = t(
    "Checking this can make Home Assistant set up or install something for {0}.",
    listText([...integrations]),
  );
  const each = asking.map(
    ({ name, needed }) =>
      `${name}: ${listText(needed.map((integration) => integration.name))}`,
  );

  const go = t("Check Anyway");
  const answer = await window.showWarningMessage(
    asking.length === 1
      ? t("Let Home Assistant set up what {0} needs?", asking[0].name)
      : t("Let Home Assistant set up what these drafts need?"),
    {
      modal: true,
      detail: asking.length === 1 ? why : `${why}\n\n${each.join("\n")}`,
    },
    go,
  );
  return answer === go;
}

// Checks, and asks first when Home Assistant has to set something up for it.
// Nothing back means that it was not checked.
export async function checkAfterAsking<T>(
  name: string,
  check: (approved: string[]) => Promise<T>,
  current: () => boolean,
): Promise<T | undefined> {
  try {
    return await check([]);
  } catch (error) {
    if (!(error instanceof NotLoaded) || !current()) throw error;

    const { needed } = error;
    if (!(await mayCheck([{ name, needed }])) || !current()) return;
    return check(needed.map(({ domain }) => domain));
  }
}
