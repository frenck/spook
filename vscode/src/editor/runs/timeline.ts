import { t } from "../../i18n.ts";
import {
  commands,
  EventEmitter,
  ThemeIcon,
  workspace,
  window,
  type CancellationToken,
  type Disposable,
  type ExtensionContext,
  type Uri,
} from "vscode";
import type { Remote } from "../../connection/session.ts";
import { accessible } from "../accessibility.ts";
import type { Draft } from "../drafts/draft.ts";
import type { RunMatch } from "./run-matches.ts";
import type { registerHistory } from "./run-history.ts";
import { runs, runTimestamp, runDuration } from "./trace-data.ts";

// Stable since VS Code 1.145. Older hosts may expose the proposed
// two-argument API, which this extension must not call.
type Options = { cursor?: string; limit?: number };
type TimelineWorkspace = {
  registerTimelineProvider?(
    id: string,
    label: string,
    scheme: string,
    provider: {
      onDidChangeTimeline: EventEmitter<Uri | undefined>["event"];
      provideTimeline(
        uri: Uri,
        options: Options,
        token: CancellationToken,
      ): Promise<{ items: object[]; cursor?: string } | undefined>;
    },
  ): Disposable;
};
const command = "spook.openTimelineRun";

export function registerRunTimeline(
  context: ExtensionContext,
  current: () => Remote | undefined,
  lookup: (uri: Uri) => Draft | undefined,
  open: ReturnType<typeof registerHistory>["open"],
) {
  const api = workspace as TimelineWorkspace;
  if (!api.registerTimelineProvider || api.registerTimelineProvider.length < 4)
    return () => {};
  const change = new EventEmitter<Uri | undefined>();
  let disposed = false;
  let next = 0;
  let ids = new WeakMap<object, number>();
  function identity(value: object) {
    if (!ids.has(value)) ids.set(value, ++next);
    return ids.get(value)!;
  }
  // The host keeps command arguments for the visible timeline. An opaque
  // handle must never pin the remote client, draft text or a trace payload.
  const handles = new WeakMap<
    object,
    { uri: Uri; owner: string; match: RunMatch }
  >();
  function source(uri: Uri) {
    if (disposed || uri.scheme !== "spook") return;
    const remote = current();
    const draft = lookup(uri);
    if (
      !remote ||
      !draft ||
      draft.home !== remote.home ||
      draft.isNew ||
      draft.accessIssue ||
      !draft.key ||
      !draft.revision ||
      draft.kind === "dashboard" ||
      draft.kind === "scene"
    )
      return;
    const {
      kind: domain,
      key,
      ref: { id },
    } = draft;
    return {
      remote,
      domain,
      key,
      id,
      owner: identity(remote) + "-" + identity(draft),
    };
  }
  async function provideTimeline(
    uri: Uri,
    options: Options,
    token: CancellationToken,
  ) {
    const target = source(uri);
    if (!target || token.isCancellationRequested) return;
    const { remote, domain, key, id, owner } = target;
    const result = await remote.client
      .request("trace/list", { domain, item_id: key })
      .catch(() => undefined);
    const latest = source(uri);
    if (
      token.isCancellationRequested ||
      latest?.owner !== owner ||
      latest.id !== id ||
      latest.domain !== domain ||
      latest.key !== key
    )
      return;
    const seen = new Set<string>();
    const history = runs(result, domain, key).filter((run) => {
      if (seen.has(run.id)) return false;
      seen.add(run.id);
      return true;
    });
    const first =
      options.cursor === undefined
        ? 0
        : history.findIndex((run) => owner + ":" + run.id === options.cursor) +
          1;
    if (options.cursor !== undefined && !first) return;
    const limit = Math.max(1, Math.min(options.limit ?? 50, 100));
    const items = history.slice(first, first + limit).map((run) => {
      const handle = {};
      handles.set(handle, { uri, owner, match: { domain, key, id, run } });
      const description = [runDuration(run), run.trigger]
        .filter(Boolean)
        .join(" · ");
      const time = runTimestamp(run);
      return {
        id: owner + ":" + run.id,
        timestamp: Math.floor(run.start),
        label: t(run.outcome),
        description,
        tooltip: [t(run.outcome), time, description].filter(Boolean).join("\n"),
        accessibilityInformation: accessible(t(run.outcome), time, description),
        iconPath: new ThemeIcon(run.failed ? "error" : "history"),
        command: {
          command,
          title: t("Open Recorded Run"),
          arguments: [handle],
        },
      };
    });
    return {
      items,
      cursor:
        first + items.length < history.length ? items.at(-1)?.id : undefined,
    };
  }
  const provider = api.registerTimelineProvider(
    "spook.runs",
    t("Home Assistant Runs"),
    "spook",
    { onDidChangeTimeline: change.event, provideTimeline },
  );
  context.subscriptions.push(
    provider,
    change,
    commands.registerCommand(command, async (handle: unknown) => {
      const row =
        handle && typeof handle === "object" ? handles.get(handle) : undefined;
      if (!row) return;
      const { uri, owner, match } = row;
      const valid = () => {
        const latest = source(uri);
        return (
          latest?.owner === owner &&
          latest.domain === match.domain &&
          latest.key === match.key &&
          latest.id === match.id
        );
      };
      const remote = current();
      if (!remote || !valid()) return;
      try {
        await open(remote, match, undefined, valid);
      } catch {
        if (valid())
          void window.showWarningMessage(
            t(
              "Could not open this recorded run. Refresh the timeline to check whether it is still available.",
            ),
          );
      }
    }),
    {
      dispose() {
        disposed = true;
      },
    },
  );
  return (uri?: Uri) => {
    if (disposed) return;
    if (!uri) ids = new WeakMap();
    change.fire(uri);
  };
}
