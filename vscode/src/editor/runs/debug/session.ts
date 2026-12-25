import type { Remote } from "../../../connection/session.ts";
import { t } from "../../../i18n.ts";
import { can } from "../../../protocol/capabilities.ts";
import { errorCode, mapping } from "../../../protocol/values.ts";
import { currentScope, type Variable } from "./scope.ts";

export type Hit = { runId: string; path: string; scope?: Variable[] };
type Target = { domain: "automation" | "script"; key: string };
type Mode = "continue" | "step" | "stop";

const base = "trace/debug/breakpoint/";
const active = new Set<string>();

// Core has no owner token or conditional write. Exact snapshots detect changes
// except an identical breakpoint added by another client between requests.
// Closing the last subscription makes Core clear and resume globally. When
// other subscribers remain, disconnecting alone cannot clean up our pauses.
export async function attach(
  remote: Remote,
  target: Target,
  current: () => boolean,
  hit: (event: Hit) => void,
  failed: (message: string) => void,
) {
  const conflict = new Error(
    t(
      "Another debugger may be using this automation or script. Check its breakpoints in Home Assistant.",
    ),
  );
  const uncertain = t(
    "Lost track of live breakpoints. Check Home Assistant for paused runs and remaining breakpoints.",
  );
  const ended = new Error(t("This debugging session is no longer active."));
  const { client } = remote;
  const scoped = can({ client }, "debug.scope");
  const item = { domain: target.domain, item_id: target.key };
  const identity = JSON.stringify([remote.home, item.domain, item.item_id]);
  const prefix = item.domain === "automation" ? "action/" : "sequence/";
  const valid = (path: string) =>
    path.startsWith(prefix) &&
    /^(action|sequence)\/\d+(?:\/(?:then|else|default|sequence|repeat\/sequence|parallel\/\d+\/sequence|choose\/\d+\/sequence)\/\d+)*$/.test(
      path,
    );
  const paths = new Set<string>();
  const stepping = new Set<string>();
  const paused = new Map<string, { resuming: boolean }>();
  let unsubscribe: (() => void) | undefined;
  let closing: Promise<void> | undefined;
  let tail = Promise.resolve();
  let ambiguous = false;
  let ready = false;

  // One at a time. Whoever queued a task hears that it failed, and the next one
  // still runs.
  function queue(task: () => Promise<void>) {
    const next = tail.then(task);
    tail = next.catch(() => {});
    return next;
  }
  function check() {
    if (ambiguous) throw conflict;
    if (closing || !current()) throw ended;
  }
  async function verify() {
    const list = await client.request<unknown>(base + "list");
    const expected = new Set(
      [...paths].map((node) => JSON.stringify(["*", node])),
    );
    for (const id of stepping) expected.add(JSON.stringify([id, "*"]));
    if (!Array.isArray(list)) throw conflict;
    for (const row of list) {
      if (
        !mapping(row) ||
        typeof row.domain !== "string" ||
        typeof row.item_id !== "string"
      )
        throw conflict;
      if (row.domain !== item.domain || row.item_id !== item.item_id) continue;
      if (
        typeof row.run_id !== "string" ||
        typeof row.node !== "string" ||
        !expected.delete(JSON.stringify([row.run_id, row.node]))
      )
        throw conflict;
    }
    if (ambiguous || expected.size) throw conflict;
  }

  async function clear(node: string, run_id?: string) {
    await verify();
    await client.request(base + "clear", {
      ...item,
      node,
      ...(run_id && { run_id }),
    });
    if (run_id) stepping.delete(run_id);
    else paths.delete(node);
  }

  function close() {
    return (closing ??= queue(async () => {
      try {
        if (ambiguous) throw conflict;
        for (const path of paths) await clear(path);
        for (const id of stepping) await clear("*", id);
        for (const run_id of paused.keys()) {
          await verify();
          await client.request("trace/debug/continue", { ...item, run_id });
        }
      } catch {
        failed(uncertain);
      } finally {
        remote.detachDebuggers?.delete(close);
        ready = false;
        unsubscribe?.();
        active.delete(identity);
      }
    }));
  }

  function run(task: () => Promise<void>) {
    return queue(async () => {
      try {
        check();
        await task();
        check();
      } catch (error) {
        if (error === conflict) ambiguous = true;
        void close();
        if (error === conflict || error === ended) throw error;
        throw new Error(uncertain);
      }
    });
  }

  function event(value: unknown) {
    if (scoped && mapping(value) && value.ended === true) {
      void close();
      failed(
        t(
          "The Home Assistant debugger subscription ended. Reattach to continue debugging.",
        ),
      );
      return;
    }
    if (
      !mapping(value) ||
      value.domain !== item.domain ||
      value.item_id !== item.item_id
    )
      return;
    const { node: path, run_id: runId } = value;
    if (
      typeof runId !== "string" ||
      !/^[a-zA-Z0-9_-]+$/.test(runId) ||
      typeof path !== "string" ||
      !valid(path) ||
      (!paths.has(path) && !stepping.has(runId))
    ) {
      ambiguous = true;
      if (ready) void close();
      return;
    }
    // A hit can arrive while a clear is pending. Remember it for detach
    // even if the editor is already gone. Core resumes a whole run at once.
    const stop = paused.get(runId) ?? { resuming: false };
    paused.set(runId, stop);
    if (ready && !closing)
      void run(async () => {
        await verify();
        check();
        if (paused.get(runId) === stop && !stop.resuming) {
          const scope = scoped ? currentScope(value.scope) : undefined;
          hit({ runId, path, ...(scope && { scope }) });
        }
      }).catch((error) => {
        if (error !== conflict && error !== ended) failed(uncertain);
      });
  }

  check();
  if (!item.item_id.trim() || active.has(identity)) throw conflict;
  active.add(identity);
  try {
    await verify();
    check();
    unsubscribe = scoped
      ? await client.subscribe("spook/editor/debug_scope", item, event)
      : await client.subscribe(base + "subscribe", {}, event);
    check();
    await verify();
    check();
    (remote.detachDebuggers ??= new Set()).add(close);
    ready = true;
  } catch (error) {
    unsubscribe?.();
    active.delete(identity);
    if (!current()) throw ended;
    if (error === conflict) throw conflict;
    throw new Error(
      t(
        "Could not attach the Home Assistant debugger. Check administrator access and trace support.",
      ),
    );
  }

  return {
    set(requested: string[]) {
      const wanted = new Set(requested);
      if (requested.some((node) => !valid(node)))
        return Promise.reject(
          new Error(t("Choose a supported action breakpoint.")),
        );
      return run(async () => {
        for (const node of paths) if (!wanted.has(node)) await clear(node);
        for (const node of wanted) {
          if (paths.has(node)) continue;
          await verify();
          check();
          await client.request(base + "set", { ...item, node });
          paths.add(node);
        }
        await verify();
      });
    },
    resume(runId: string, mode: Mode) {
      const stop = paused.get(runId);
      if (!stop || stop.resuming)
        return Promise.reject(
          new Error(t("This run is not paused by this debugger.")),
        );
      stop.resuming = true;
      return run(async () => {
        await verify();
        check();
        if (!paused.delete(runId)) throw ended;
        // The next hit can arrive together with the reply. Expect it upfront,
        // or it looks like it belongs to another debugger.
        const first = mode === "step" && !stepping.has(runId);
        if (first) stepping.add(runId);
        // A new hit can arrive before the reply. Restore the old pause
        // only on a rejection, never replay a command after a lost reply.
        try {
          await client.request("trace/debug/" + mode, {
            ...item,
            run_id: runId,
          });
        } catch (error) {
          if (
            ["timeout", "disconnected", "invalid_response"].includes(
              errorCode(error) ?? "",
            )
          )
            ambiguous = true;
          else {
            if (first) stepping.delete(runId);
            if (!paused.has(runId)) paused.set(runId, stop);
          }
          throw error;
        }
        // Step installs a persistent run wildcard. Continue removes it,
        // but stop leaves it behind even after the run has finished.
        if (mode === "continue") stepping.delete(runId);
        else if (mode === "stop" && stepping.has(runId))
          await clear("*", runId);
        await verify();
      });
    },
    close,
  };
}
