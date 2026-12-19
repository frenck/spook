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
        throw new Error(
          "Update Spook in Home Assistant and reconnect to check targets across this home.",
        );
      const result = await window.withProgress(
        {
          location: ProgressLocation.Notification,
          title: "Checking targets on " + remote.name,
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
              "The home returned an incomplete registry or state list. Try again after reconnecting.",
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
      const { findings, skipped, truncated } = result;
      const partial = [
        truncated ? "Partial results" : "",
        skipped ? `${skipped} invalid drafts skipped` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      if (!findings.length) {
        void window.showInformationMessage(
          [
            "No issues found in the supported targets checked on " +
              remote.name,
            partial,
          ]
            .filter(Boolean)
            .join(" · "),
        );
        return;
      }
      const rows: (QuickPickItem & { finding?: (typeof findings)[number] })[] =
        [];
      let section = "";
      for (const finding of findings) {
        const { file, issue, line } = finding;
        const group = needsRepair(issue)
          ? "Missing or disabled"
          : "Current availability";
        if (section !== group) {
          rows.push({ kind: QuickPickItemKind.Separator, label: group });
          section = group;
        }
        rows.push({
          label: issue.ref.id,
          description:
            issue.ref.kind === "device" && issue.status === "unavailable"
              ? issue.message
              : titles[issue.status] + " · " + issue.ref.kind,
          detail: file.ref.id + " · Line " + (line + 1),
          finding,
        });
      }
      const picked = await window.showQuickPick(rows, {
        title: [
          remote.name,
          `${findings.length} target ${findings.length === 1 ? "issue" : "issues"}`,
          partial,
        ]
          .filter(Boolean)
          .join(" · "),
        placeHolder: "Filter by target, status or document",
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
        void window.showErrorMessage(
          error instanceof Error
            ? error.message
            : "Could not check Home Assistant targets.",
        );
    }
  });
}
