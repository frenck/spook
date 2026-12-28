import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";

import type { ExtensionContext } from "vscode";

import type { Away } from "../../src/connection/away.ts";
import type {
  Access,
  ConnectionHost,
} from "../../src/connection/controller.ts";
import { type Address, type Home } from "../../src/connection/home.ts";
import type { Remote } from "../../src/connection/session.ts";
import type { Unready } from "../../src/connection/status-bar.ts";
import type { SetupIssue } from "../../src/protocol/setup.ts";
import { fakeVscode } from "../fake-vscode.ts";
import { turns as flush } from "../wait-for.ts";

const { workspace, window, env } = fakeVscode({
  commands: { executeCommand() {} },
  window: { onDidChangeWindowState() {} },
  Uri: { parse: String, joinPath: (_, name) => ({ path: name }) },
});

const { connectionController } =
  await import("../../src/connection/controller.ts");
const { homeSelection } = await import("../../src/connection/commands.ts");

// People, homes and networks do things in any order, and nobody can think of
// all of them. So this makes them up, and holds what is always true against
// each. The same seed always makes up the same things.
const orders = 600;
const stepsInOrder = 25;

const homeassistant = "2026.12.1";
const contract = {
  protocol_min: 1,
  protocol_max: 1,
  homeassistant_min: homeassistant,
};
const flow = { handler: "spook", flow_id: "a".repeat(32) };

// How Spook is there: "early" is one from before the editor, and "old" is one
// that this extension is too new for.
type Spook =
  "missing" | "unconfigured" | "starting" | "early" | "old" | "ready";
const next: { [spook in Spook]?: Spook[] } = {
  missing: ["unconfigured", "unconfigured", "unconfigured", "old", "ready"],
  unconfigured: ["starting", "ready"],
  starting: ["ready"],
  early: ["starting", "ready"],
  old: ["ready"],
};
// What the list of integrations leads to.
const issues: { [spook in Spook]?: SetupIssue } = {
  unconfigured: "unconfigured",
  starting: "inactive",
  early: "outdated",
  old: "unavailable",
  ready: "unavailable",
};

const address = (name: string) => `https://${name}.example/` as Address;
const one = address("one");
const two = address("two");
// This saved home moved to another address. Its first one is what it is still
// known by, and another home answers there now.
const moved = address("moved");
const another = "https://another.invalid/";
const places: Record<string, { address: Address; home: string }> = {
  one: { address: one, home: one },
  two: { address: two, home: two },
  moved: { address: address("now"), home: moved },
  another: { address: moved, home: another },
};
const requests: Record<string, Home> = {
  one: { home: one },
  two: { home: two },
  moved: { home: moved },
  // Somebody types this address.
  another: { home: moved, only: moved },
};
const names = Object.keys(places);

type Choice = {
  name: string;
  home: string;
  // Only what was asked for says which home it is, until it is looked up.
  about?: string;
  // Somebody went to Home Assistant for it.
  waits?: boolean;
  // Somebody selected Connect, which opens the folder of the home as well.
  opens?: boolean;
  // Try Again started this one, so nobody here hears how it ends.
  retried?: boolean;
  // Its home went away during the setup, and the window may not know it yet.
  unsure?: boolean;
  settled: boolean;
};
type Question = {
  kind: "pick" | "sign in" | "save" | "detach" | "offer" | "set up";
  by?: Choice;
  answer: (yes: boolean) => void;
};
type Login = {
  home: string;
  // Without a place to save it, it is kept for as long as the connection.
  state: "new" | "kept" | "saved" | "gone";
  // The window has its home, and nobody left since.
  counts: boolean;
};

// Always the same numbers for the same seed.
function madeUp(seed: number) {
  let state = seed;
  const number = (below: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % below;
  };
  return {
    chance: (percent: number) => number(100) < percent,
    oneOf: <T>(items: readonly T[]) => items[number(items.length)],
  };
}

// The keychain and the debugger answer these, and not a person.
const isOwn = ({ kind }: Question) => kind === "save" || kind === "detach";

class Problem extends Error {}

function hold(holds: unknown, what: string): asserts holds {
  if (!holds) throw new Problem(what);
}

function world(seed: number) {
  const { chance, oneOf } = madeUp(seed);
  const steps: string[] = [];
  const homes = names.map((name) => ({
    ...places[name],
    name,
    up: true,
    spook: oneOf<Spook>([
      ...(["missing", "missing", "unconfigured", "early", "ready"] as const),
    ]),
    // What it said the last time that keeps its Spook from running.
    said: undefined as SetupIssue | undefined,
    sockets: [] as { onclose?: () => void }[],
  }));
  const homeAt = (url: string) =>
    homes.find((item) => new URL(item.address).host === new URL(url).host)!;

  const questions: Question[] = [];
  const notices: { title: string; open: boolean; cancel: () => void }[] = [];
  const logins: Login[] = [];
  const saved = new Set<string>();
  const choices: Choice[] = [];
  const opened: Remote[] = [];
  let shown: { remote?: Remote; away?: Away; unready?: Unready } = {};
  // The last choice, for as long as nobody took it back and nothing explained
  // why it ended.
  let last: Choice | undefined;
  // The home that this window has, or goes back to.
  let held: string | undefined;
  // Its folder has to be open in the end.
  let toOpen: Remote | undefined;
  // Nobody asked for these again since they signed out.
  const signedOut = new Set<string>();
  // What went wrong while something else happened.
  let broken: unknown;

  function ask(kind: Question["kind"]) {
    return new Promise<boolean>((resolve) => {
      const question: Question = {
        kind,
        by: last,
        answer(yes) {
          questions.splice(questions.indexOf(question), 1);
          if (!yes && !isOwn(question) && question.by === last)
            last = undefined;
          resolve(yes);
        },
      };
      questions.push(question);
    });
  }

  // Without a word, nothing here notices before it wants an answer.
  function goDown(home: (typeof homes)[number], up = false, silent = false) {
    home.up = up;
    for (const login of logins)
      if (login.home === home.home) login.counts = false;
    for (const socket of home.sockets.splice(0))
      if (!silent) socket.onclose?.();
  }

  function reply(home: (typeof homes)[number], type: string) {
    const failed = (code: string) => ({ success: false, error: { code } });
    const result = (value: unknown) => ({ success: true, result: value });
    const { spook } = home;
    switch (type) {
      case "spook/editor/compatibility":
        if (spook !== "old" && spook !== "ready")
          return failed("unknown_command");
        home.said = undefined;
        return result({
          ...contract,
          protocol: spook === "old" ? null : 1,
          version: "1.2.3",
          reason: spook === "old" ? "client_too_old" : null,
          capabilities: [],
        });
      case "auth/current_user":
        return result({ is_admin: true });
      case "manifest/get":
        if (spook !== "missing")
          return result({
            domain: "spook",
            version: spook === "early" ? "6.1.0" : "6.2.0",
          });
        home.said = "missing";
        return failed("not_found");
      case "config_entries/get":
        // Without a list of entries, installing is up to the person.
        if (spook === "missing") return failed("unknown_error");
        home.said = issues[spook];
        return result(
          spook === "unconfigured"
            ? []
            : [
                {
                  domain: "spook",
                  state: spook === "starting" ? "not_loaded" : "loaded",
                },
              ],
        );
      default:
        return result({});
    }
  }

  function socket(url: string) {
    const home = homeAt(url);
    if (last) last.unsure = false;
    const connection: any = {
      close() {
        const open = home.sockets.indexOf(connection);
        if (open >= 0) home.sockets.splice(open, 1);
      },
      send(raw: string) {
        const { id, type } = JSON.parse(raw);
        if (type === "auth")
          return say({ type: "auth_ok", ha_version: homeassistant });
        if (type === "ping") return say({ type: "pong", id });
        say({ type: "result", id, ...reply(home, type) });
      },
    };
    const say = (data: object) =>
      queueMicrotask(() => {
        if (home.sockets.includes(connection))
          connection.onmessage?.({ data: JSON.stringify(data) });
      });
    home.sockets.push(connection);
    if (home.up) setImmediate(() => say({ type: "auth_required" }));
    else setImmediate(() => connection.onclose?.());
    return connection as WebSocket;
  }

  // Setting up Spook the way a person approves it here.
  async function send(to: string | URL, init: RequestInit) {
    const url = String(to);
    const home = homeAt(url);
    if (!home.up) {
      if (last) last.unsure = true;
      throw new TypeError("fetch failed");
    }
    if (init.method === "DELETE") return Response.json({});
    if (home.spook !== "unconfigured")
      return Response.json({ ...flow, type: "abort" });
    if (!url.endsWith(flow.flow_id))
      return Response.json({
        ...flow,
        type: "form",
        step_id: "user",
        data_schema: [],
      });
    home.spook = "ready";
    // Some restart Home Assistant right then.
    if (chance(60)) {
      const silent = chance(50);
      steps.push(
        `${home.name} restarts during the setup${silent ? ", without a word" : ""}`,
      );
      if (silent && last) last.unsure = true;
      if (silent) goDown(home, false, true);
      else setImmediate(() => goDown(home));
      throw new TypeError("fetch failed");
    }
    return Response.json({
      ...flow,
      type: "create_entry",
      result: { domain: "spook" },
    });
  }

  async function signIn(
    { home }: Home,
    signal: AbortSignal,
    stage: Parameters<ConnectionHost["signIn"]>[2],
  ): Promise<Access | undefined> {
    if (logins.some(({ state, counts }) => counts && state === "new"))
      broken ??= new Problem("does not wait until a sign-in is saved");
    const where = homes.find((item) => item.home === home)!.address;
    const watch = async () => ({ dispose() {} });
    if (saved.has(home)) return { token: "saved", address: where, watch };
    // Not every question goes away with the signal, so this one never does.
    if (!(await ask("sign in"))) return;
    if (signal.aborted) return;

    const login: Login = { home, state: "new", counts: false };
    logins.push(login);
    stage({
      async accept() {
        if (!(await ask("save"))) {
          Object.assign(login, { state: "kept", counts: false });
          throw new Error("The keychain is locked");
        }
        login.state = "saved";
        saved.add(home);
      },
      discard: () => (login.state = "gone"),
      renew: async () => "new",
    });
    return { token: "new", address: where };
  }

  const isConfirmation = (options: unknown[]) =>
    options.some((item) => !!(item as { modal?: boolean })?.modal);
  window.showWarningMessage = async (_: string, ...options: unknown[]) => {
    if (isConfirmation(options) && (await ask("set up"))) return options[1];
  };
  window.showErrorMessage = async (_: string, again?: unknown) => {
    // It says why there is no connection, and a person can leave it at that.
    const failed = last;
    last = undefined;
    if (!failed || !again || chance(50)) return;
    await flush();
    // They only see this one while nothing else is going on.
    if (last || choices.some(({ settled }) => !settled)) return;
    steps.push("tries again: " + failed.name);
    last = { ...failed, about: undefined, waits: false, retried: true };
    // That is about the home that was there, and no longer about an address.
    if (failed.name === "another") last.name = "";
    return again;
  };
  window.showInformationMessage = async (
    message: string,
    ...actions: unknown[]
  ) => {
    // Whatever happens after they went there, this asks to come back.
    const comeBack = message.startsWith("Retry when");
    const about = last && homes.find(({ home }) => home === last!.home);
    if (about && !about.up && !comeBack)
      broken ??= new Problem(
        "asks somebody to do something in a home that does not answer: " +
          message,
      );
    // The first of these goes to Home Assistant, and the other tries again.
    if (await ask("offer")) return actions[chance(80) ? 0 : 1] ?? actions[0];
  };
  window.withProgress = async (
    { title }: { title: string },
    run: (...args: unknown[]) => Promise<void>,
  ) => {
    const notice = { title, open: true, cancel() {} };
    notices.push(notice);
    await run(
      {},
      {
        onCancellationRequested: (cancel: () => void) =>
          (notice.cancel = cancel),
      },
    );
    notice.open = false;
  };
  window.state = { focused: true };
  env.openExternal = async (url: string) => {
    if (last && /marketplace|add\?domain|updates/.test(url)) last.waits = true;
    return true;
  };
  workspace.isTrusted = true;
  workspace.workspaceFolders = [{ uri: { scheme: "file" } }];
  workspace.fs = {
    readFile: async () => new TextEncoder().encode(JSON.stringify(contract)),
  };

  const context = {
    extension: { packageJSON: { version: "1.2.3" } },
    extensionUri: {},
    subscriptions: [],
    workspaceState: { get: () => "", update() {} },
  } as unknown as ExtensionContext;
  const controller = connectionController(
    context,
    {
      desktop: true,
      socket,
      send,
      signIn,
      async pick() {
        if (await ask("pick")) return requests.two;
      },
      async place(asked) {
        if (last) last.about = last.home;
        const at = asked.only
          ? homes.find((item) => item.address === asked.only)!
          : homes.find((item) => item.home === asked.home)!;
        signedOut.delete(at.home);
        return { ...asked, home: at.home, addresses: [at.address] };
      },
      async refresh(home) {
        const { up, address } = homes.find((item) => item.home === home)!;
        if (!up)
          throw Object.assign(new Error("away"), { code: "disconnected" });
        if (saved.has(home)) return { token: "saved", address };
      },
    },
    undefined,
    (remote, away, unready) => {
      const arrived = remote && remote !== shown.remote;
      shown = { remote, away, unready };
      if (!arrived) return;

      if (remote.home !== held && remote.home !== last?.home)
        broken ??= new Problem(`connects to ${remote.home}, unasked`);
      held = remote.home;
      toOpen = last?.opens && last.home === held ? remote : undefined;
      if (last?.retried && last.home === held) last = undefined;
      const login = logins.find(
        ({ home, state }) => home === held && state === "new",
      );
      if (login) login.counts = true;
      if (chance(70))
        remote.detachDebuggers = new Set([
          async () => void (await ask("detach")),
        ]);
    },
  );
  controller.start();
  const connect = homeSelection(
    controller,
    false,
    () => controller.session.current,
    async (remote) => {
      opened.push(remote);
      return false;
    },
  );

  // Somebody leaves a home here, so what was about to be saved does not count.
  function leave(home?: string) {
    for (const login of logins)
      if (!home || login.home === home) login.counts = false;
    if (!home || held === home) held = toOpen = undefined;
    if (!home || last?.about === home) last = undefined;
  }

  function choose(name: string, how: typeof connect, requested?: Home) {
    // Once it is the turn of the person, choosing the same starts over. Before
    // that, it goes on as one choice.
    const open = questions.find(({ by }) => by === last)?.kind;
    const theirs = open === "offer" || (last?.waits && open !== "set up");
    const same = requested && last?.about && last.name === name && !theirs;
    const choice: Choice = {
      name,
      home: places[name].home,
      about: requested?.home,
      settled: false,
    };
    if (!same) {
      last = choice;
      choices.push(choice);
      toOpen = undefined;
    }
    if (how === connect) last!.opens = true;
    void how(requested).then((remote) => {
      choice.settled = true;
      if (remote && remote.home !== choice.home)
        broken ??= new Problem(`gives ${remote.home} to who asked for ${name}`);
      if (last !== choice) return;

      last = undefined;
      if (!remote && held !== choice.home)
        broken ??= new Problem("ends without a word");
    });
  }

  // Most of what happens is about the home that somebody wants.
  function someHome() {
    const wanted = homes.find(({ home }) => home === last?.home);
    return wanted && chance(60) ? wanted : oneOf(homes);
  }

  const possible: Record<string, () => string | undefined> = {
    choose() {
      const { name } = someHome();
      if (last?.unsure && last.name === name) return;
      const [how, called] = oneOf([
        [connect, "connects to "],
        [controller.select, "wants "],
      ] as const);
      choose(name, how, requests[name]);
      return called + name;
    },
    pick() {
      // The picker of a home that is on its way is not shown at all.
      if (
        last ||
        questions.some((asked) => asked.kind === "pick" || isOwn(asked))
      )
        return;
      choose("two", connect);
      return "opens the picker";
    },
    signOut() {
      const { name, home } = someHome();
      saved.delete(home);
      signedOut.add(home);
      leave(home);
      void controller.disconnect(home);
      return "signs out of " + name;
    },
    disconnect() {
      leave();
      void controller.disconnect();
      return "disconnects";
    },
    cancel() {
      const notice = notices.find(({ open }) => open);
      if (!notice) return;
      last = undefined;
      notice.cancel();
      return "cancels " + notice.title;
    },
    drop() {
      const home = oneOf(homes.filter(({ sockets }) => sockets.length));
      if (!home) return;
      goDown(home, true);
      return home.name + " drops its connections";
    },
    restart() {
      const home = someHome();
      const silent = chance(30);
      if (home.up) goDown(home, false, silent);
      else home.up = true;
      if (home.up) return home.name + " is back";
      return `${home.name} goes down${silent ? " without a word" : ""}`;
    },
    install() {
      const home = someHome();
      const later = next[home.spook];
      if (!later || !home.up) return;
      home.spook = oneOf(later);
      return `Spook of ${home.name} is ${home.spook}`;
    },
  };
  const usual = [
    ...["choose", "choose", "choose", "pick", "signOut", "disconnect"],
    ...["cancel", "drop", "restart", "restart", "install", "install"],
    ...["answer", "answer", "answer", "answer", "answer", "pass", "pass"],
  ];

  async function pass(seconds: number, clock: TestContext["mock"]["timers"]) {
    for (let second = 0; second < seconds; second++) {
      clock.tick(1000);
      await flush();
      check();
    }
  }

  // What is true at every moment, once everything that can go on did.
  function check() {
    if (broken) throw broken;
    const { current } = controller.session;
    const open = notices.filter((notice) => notice.open);
    const saving = questions.some(isOwn);
    hold(open.length <= 1, "two notices at once");
    hold(last || !open.length, "a notice stays behind: " + open[0]?.title);
    hold(
      saving || choices.every((choice) => choice === last || choice.settled),
      "an earlier choice stays pending",
    );
    hold(shown.remote === current, "the status bar has another connection");
    const { place, issue } = shown.unready ?? {};
    const told = homes.find(({ home }) => home === place?.home)?.said;
    hold(
      issue === told || !issue,
      `the status bar says ${issue}, and the home said ${told}`,
    );
    hold(
      !place || !signedOut.has(place.home),
      "the status bar is about a home that somebody signed out of",
    );
    hold(new Set(opened).size === opened.length, "opens the folder twice");
  }

  return {
    steps,
    async step(clock: TestContext["mock"]["timers"]) {
      const what = oneOf(usual);
      if (what === "pass") {
        const seconds = oneOf([1, 3, 10, 30]);
        steps.push(seconds + " seconds pass");
        await pass(seconds, clock);
      } else if (what === "answer") {
        const question = questions.length && oneOf(questions);
        // They take their time.
        if (!question || (isOwn(question) && chance(60))) return;
        const yes = chance(80);
        steps.push(`says ${yes ? "yes" : "no"} to: ${question.kind}`);
        question.answer(yes);
      } else {
        const at = steps.push("") - 1;
        const said = possible[what]();
        if (said) steps[at] = said;
        else steps.splice(at, 1);
      }
      // Some do the next thing before this one gets anywhere.
      if (chance(25)) return void (await turn());
      await flush();
      check();
    },
    // Every home is there with Spook, and somebody does all that is asked.
    async settle(clock: TestContext["mock"]["timers"]) {
      steps.push("all is well");
      await flush();
      for (const home of homes)
        Object.assign(home, { up: true, spook: "ready" });
      const busy = () =>
        questions.length > 0 ||
        choices.some(({ settled }) => !settled) ||
        !!last ||
        !!shown.away;
      for (let round = 0; round < 30 && (busy() || !round); round++) {
        for (const question of [...questions]) question.answer(true);
        await flush();
        await pass(6, clock);
      }

      const { current } = controller.session;
      hold(!questions.length, "keeps asking: " + questions[0]?.kind);
      hold(!notices.some(({ open }) => open), "a notice stays behind");
      hold(
        choices.every(({ settled }) => settled),
        "a choice stays pending",
      );
      hold(!last || held === last.home, "the last choice was " + last?.name);
      hold(
        !held || !saved.has(held) || current?.home === held,
        "does not go back to " + held,
      );
      hold(!current || current.home === held, "connected after leaving");
      hold(
        !toOpen || toOpen !== current || opened.includes(toOpen),
        "does not open the folder of " + held,
      );
      hold(
        current || !shown.away || shown.away.state === "stopped",
        "the status bar says that it reconnects, and nothing does",
      );
      for (const { state, counts, home } of logins) {
        hold(!counts || state !== "gone", `loses the sign-in of ${home}`);
        hold(
          state === "saved" || state === "gone" || current?.home === home,
          `leaves the sign-in of ${home} behind`,
        );
      }
    },
    dispose: () => controller.dispose(),
  };
}

test("whatever happens in whatever order, the last choice counts", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const problems = new Map<string, string>();
  for (let seed = 1; seed <= orders; seed++) {
    const made = world(seed);
    try {
      for (let step = 0; step < stepsInOrder; step++)
        await made.step(t.mock.timers);
      await made.settle(t.mock.timers);
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      // The first order that shows a problem is enough to look into it.
      if (!problems.has(error.message))
        problems.set(
          error.message,
          [`order ${seed}`, ...made.steps].join("\n  "),
        );
    } finally {
      made.dispose();
      await flush();
    }
  }
  assert.deepEqual(Object.fromEntries(problems), {});
});
