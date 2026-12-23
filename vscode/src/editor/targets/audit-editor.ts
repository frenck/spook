import { countText, t } from "../../i18n.ts";
import { showFailure } from "../open-update.ts";
import { SpookTooOld } from "../too-old.ts";
import {
  commands,
  ProgressLocation,
  QuickPickItemKind,
  Range,
  window,
  type QuickPickItem,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import type { HomeData } from "../home/home-data.ts";
import { readFiles } from "../search/home-search.ts";
import type { registerSearch } from "../search/search-editor.ts";
import { auditTargets } from "./target-audit.ts";
import { needsRepair } from "./target-health.ts";

const titles = {
  missing: "Missing",
  disabled: "Disabled",
  inactive: "No current state",
  unknown: "Unknown",
  unavailable: "Unavailable",
};

export function registerAudit(
  current: () => Remote | undefined,
  dataForHome: () => HomeData | undefined,
  search: Pick<ReturnType<typeof registerSearch>, "openFiles" | "reveal">,
) {
  return commands.registerCommand("spook.checkHomeTargets", async () => {
    const remote = current();
    const data = dataForHome();
    if (!remote || !data) return;
    try {
      if (
        !data.supportsTargets ||
        !remote.client.result.capabilities.includes("editor.audit")
      )
        throw new SpookTooOld(remote, "audit");
      const result = await window.withProgress(
        {
          location: ProgressLocation.Notification,
          title: t("Checking targets on {0}", remote.name),
          cancellable: true,
        },
        async (_, token) => {
          data.invalidateTargets();
          const [raw, inventory] = await Promise.all([
            remote.client.request("spook/editor/audit"),
            data.inventory(),
          ]);
          const cancelled = () =>
            token.isCancellationRequested || current() !== remote;
          if (cancelled()) return;
          if (!inventory)
            throw new Error(
              t(
                "The home returned an incomplete registry or state list. Try again after reconnecting.",
              ),
            );
          return auditTargets(
            readFiles(raw),
            search.openFiles(remote.home),
            inventory,
            cancelled,
          );
        },
      );
      if (!result || current() !== remote) return;
      const { findings, skipped, limited, truncated } = result;
      const partial = [
        truncated && t("Partial results"),
        skipped &&
          countText(
            skipped,
            "{0} invalid draft skipped",
            "{0} invalid drafts skipped",
          ),
      ]
        .filter(Boolean)
        .join(" · ");
      if (!findings.length) {
        void window.showInformationMessage(
          [
            t(
              "No issues found in the supported targets checked on {0}",
              remote.name,
            ),
            partial,
          ]
            .filter(Boolean)
            .join(" · "),
        );
        return;
      }
      const rows: (QuickPickItem & { finding?: (typeof findings)[number] })[] =
        [];
      let section: boolean | undefined;
      for (const finding of findings) {
        const { file, issue, line } = finding;
        const group = needsRepair(issue);
        if (section !== group) {
          rows.push({
            kind: QuickPickItemKind.Separator,
            label: group ? t("Missing or disabled") : t("Current availability"),
          });
          section = group;
        }
        rows.push({
          label: issue.ref.id,
          description:
            issue.ref.kind === "device" && issue.status === "unavailable"
              ? issue.message
              : t(titles[issue.status]) + " · " + t(issue.ref.kind),
          detail: file.ref.id + " · " + t("Line {0}", line + 1),
          finding,
        });
      }
      const picked = await window.showQuickPick(rows, {
        title: [
          remote.name,
          limited
            ? t("First {0}. There are more.", findings.length)
            : countText(
                findings.length,
                "{0} target issue",
                "{0} target issues",
              ),
          partial,
        ]
          .filter(Boolean)
          .join(" · "),
        placeHolder: t("Filter by target, status or item"),
        matchOnDescription: true,
        matchOnDetail: true,
      });
      if (!picked?.finding || current() !== remote) return;
      const { file, issue, line, column } = picked.finding;
      await search.reveal(
        remote,
        file,
        new Range(line, column, line, column + issue.ref.id.length),
      );
    } catch (error) {
      if (current() === remote)
        showFailure(error, t("Could not check Home Assistant targets."));
    }
  });
}
