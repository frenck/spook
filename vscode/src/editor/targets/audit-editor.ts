import {
  commands,
  ProgressLocation,
  type QuickPickItem,
  QuickPickItemKind,
  Range,
  window,
} from "vscode";

import { homeName } from "../../connection/home-name.ts";
import type { Remote } from "../../connection/session.ts";
import { countText, t } from "../../i18n.ts";
import { can } from "../../protocol/capabilities.ts";
import type { HomeData } from "../home/home-data.ts";
import { showFailure } from "../open-update.ts";
import { readFiles } from "../search/home-search.ts";
import type { registerSearch } from "../search/search-editor.ts";
import { SpookTooOld } from "../too-old.ts";
import { knowsIgnored, readIgnored } from "./ignore/read-ignored.ts";
import { auditedItem, auditTargets, type Finding } from "./target-audit.ts";
import { needsRepair } from "./target-health.ts";

const titles = {
  missing: "Missing",
  disabled: "Disabled",
  inactive: "No current state",
  unknown: "Unknown",
  unavailable: "Unavailable",
};

type Row = QuickPickItem & { finding?: Finding; ignored?: boolean };

function rows(findings: Finding[], ignored = false) {
  const result: Row[] = [];
  let section: boolean | undefined;
  for (const finding of findings) {
    const { file, issue, line } = finding;
    const group = needsRepair(issue);
    if (section !== group && !ignored)
      result.push({
        kind: QuickPickItemKind.Separator,
        label: group ? t("Missing or disabled") : t("Current availability"),
      });
    section = group;
    result.push({
      label: issue.ref.id,
      description:
        issue.ref.kind === "device" && issue.status === "unavailable"
          ? issue.message
          : t(titles[issue.status]) + " · " + t(issue.ref.kind),
      detail: file.ref.id + " · " + t("Line {0}", line + 1),
      finding,
    });
  }
  return result;
}

const filtering = () => ({
  placeHolder: t("Filter by target, status or item"),
  matchOnDescription: true,
  matchOnDetail: true,
});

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
      if (!data.supportsTargets || !can(remote, "editor.audit"))
        throw new SpookTooOld(remote, "audit");
      const result = await window.withProgress(
        {
          location: ProgressLocation.Notification,
          title: t("Checking targets on {0}", homeName(remote)),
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
          const saved = readFiles(raw);
          const answers = knowsIgnored(remote)
            ? await readIgnored(
                remote,
                saved.files.flatMap((file) => auditedItem(file) ?? []),
              ).catch(() => undefined)
            : undefined;
          const audit = await auditTargets(
            saved,
            search.openFiles(remote.home),
            inventory,
            cancelled,
            answers,
          );
          return (
            audit && { ...audit, unread: knowsIgnored(remote) && !answers }
          );
        },
      );
      if (!result || current() !== remote) return;
      const { findings, ignored, skipped, limited, truncated, unread } = result;
      const partial = [
        unread && t("Could not read what is ignored"),
        truncated && t("Partial results"),
        skipped &&
          countText(
            skipped,
            "{0} invalid draft skipped",
            "{0} invalid drafts skipped",
          ),
      ];
      const title = (...parts: unknown[]) =>
        [...new Set([...parts, ...partial])].filter(Boolean).join(" · ");
      const show = t("Show Ignored");
      // Behind a full list Spook did not look, so then there is no number to
      // tell.
      const leftAlone =
        ignored.length &&
        (limited
          ? show
          : countText(
              ignored.length,
              "{0} is ignored in Spook’s panel",
              "{0} are ignored in Spook’s panel",
            ));
      if (!findings.length) {
        const answer = await window.showInformationMessage(
          title(
            t(
              "No issues found in the supported targets checked on {0}",
              homeName(remote),
            ),
            leftAlone,
          ),
          ...(leftAlone ? [show] : []),
        );
        if (answer !== show || current() !== remote) return;
      }

      let picked: Partial<Row> | undefined = findings.length
        ? await window.showQuickPick(
            [
              ...rows(findings),
              ...(leftAlone
                ? [
                    { kind: QuickPickItemKind.Separator, label: "" },
                    { label: "$(bell-slash) " + leftAlone, ignored: true },
                  ]
                : []),
            ],
            {
              title: title(
                homeName(remote),
                limited
                  ? t("First {0}. There are more.", findings.length)
                  : countText(
                      findings.length,
                      "{0} target issue",
                      "{0} target issues",
                    ),
              ),
              ...filtering(),
            },
          )
        : { ignored: true };
      if (picked?.ignored && leftAlone && current() === remote)
        picked = await window.showQuickPick(rows(ignored, true), {
          title: title(
            homeName(remote),
            limited ? t("Partial results") : leftAlone,
          ),
          ...filtering(),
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
