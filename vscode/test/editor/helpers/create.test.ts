import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";

import type { ExtensionContext } from "vscode";

import type { Away } from "../../../src/connection/away.ts";
import type { Remote } from "../../../src/connection/session.ts";
import type { HomeData } from "../../../src/editor/home/home-data.ts";

const api =
  "data:text/javascript," +
  encodeURIComponent(`
  // Creating the helper a draft already names.
  export const commands = {}, window = {}, workspace = {}, env = {};
  export const CodeActionKind = {QuickFix: "quickfix"};
  export class CodeAction {constructor(title, kind) {this.title = title; this.kind = kind}}
  export const Uri = {};
`);
const { commands, window, workspace } = await import(api);
const hooks = registerHooks({
  resolve: (name, context, next) =>
    name === "vscode" ? { url: api, shortCircuit: true } : next(name, context),
});
const { registerHelperCreation } =
  await import("../../../src/editor/helpers/create.ts");
hooks.deregister();

const home = "https://home.example.test/";
const lost = (code: string) => Object.assign(new Error("lost"), { code });

type Box = {
  prompt: string;
  value?: string;
  validateInput(value: string): string | undefined;
};

function setup() {
  const told: string[] = [];
  const requests: Record<string, unknown>[] = [];
  const boxes: Box[] = [];
  const dialogs: { message: string; detail?: string }[] = [];
  const connection = (): Remote =>
    ({
      home,
      address: home,
      name: "My Home",
      client: {
        result: { capabilities: ["editor.create_helper"] },
        async request(_: string, fields: Record<string, unknown>) {
          requests.push(fields);
          const answer = state.answer(fields.entity_id as string);
          if (answer instanceof Error) throw answer;
          return answer;
        },
      },
    }) as unknown as Remote;
  const state = {
    remote: undefined as Remote | undefined,
    away: undefined as Away | undefined,
    visit: 0,
    yes: true,
    dialog: () => {},
    typed: [] as (string | undefined)[],
    picked: 0,
    has: [] as string[] | undefined,
    answer: (id: string): unknown => ({ created: id }),
  };
  state.remote = connection();
  const say = async (message: string) => void told.push(message);
  Object.assign(workspace, { isTrusted: true });
  Object.assign(window, {
    showErrorMessage: say,
    showInformationMessage: say,
    setStatusBarMessage: say,
    async showWarningMessage(
      message: string,
      options?: { modal?: boolean; detail?: string },
      ...actions: string[]
    ) {
      if (!options?.modal) return say(message);
      dialogs.push({ message, detail: options.detail });
      state.dialog();
      return state.yes ? actions[0] : undefined;
    },
    async showInputBox(box: Box) {
      boxes.push(box);
      return state.typed.length ? state.typed.shift() : box.value;
    },
    showQuickPick: async (items: unknown[]) => items[state.picked],
  });
  const registered = new Map<string, (ticket: unknown) => Promise<void>>();
  commands.registerCommand = (id: string, run: () => Promise<void>) =>
    void registered.set(id, run);
  const helpers = registerHelperCreation(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      current: () => state.remote,
      away: () => state.away,
      data: () =>
        ({
          invalidateTargets() {},
          async inventory() {
            const { has } = state;
            if (!has) throw new Error("gone");
            return {
              registry: { lookup: () => undefined },
              states: new Map(has.map((id) => [id, {}])),
            };
          },
        }) as unknown as HomeData,
      sameVisit() {
        const from = state.visit;
        return () => state.visit === from;
      },
    },
  );
  const run = (ticket: unknown) =>
    registered.get("spook.createThisHelper")!(ticket);
  return {
    state,
    told,
    requests,
    boxes,
    dialogs,
    helpers,
    connection,
    run,
    async create(id: string) {
      const offer = helpers.offer(id, []);
      assert.ok(offer);
      const [ticket] = offer.action.command!.arguments!;
      await run(ticket);
    },
  };
}

test("a helper gets exactly the typed ID, after a question that names the home", async () => {
  const { create, boxes, dialogs, requests, told } = setup();
  await create("input_boolean.guests_downstairs");
  assert.deepEqual(
    boxes.map(({ value }) => value),
    ["Guests downstairs"],
  );
  assert.equal(boxes[0].validateInput("  "), "Enter a value.");
  assert.deepEqual(dialogs, [
    {
      message: "Create input_boolean.guests_downstairs in My Home?",
      detail: "This changes My Home right away, not when you save.",
    },
  ]);
  assert.deepEqual(requests, [
    {
      entity_id: "input_boolean.guests_downstairs",
      helper: { name: "Guests downstairs" },
    },
  ]);
  assert.deepEqual(told, [
    "Created input_boolean.guests_downstairs in My Home.",
  ]);
});

test("each kind only asks what it needs", async () => {
  for (const kind of [
    "counter",
    "input_boolean",
    "input_button",
    "input_text",
    "schedule",
    "timer",
  ]) {
    const host = setup();
    await host.create(kind + ".laundry");
    assert.equal(host.boxes.length, 1, kind);
    assert.deepEqual(host.requests[0].helper, { name: "Laundry" }, kind);
  }

  const number = setup();
  number.state.typed = ["Volume", "-5", "5.5"];
  await number.create("input_number.volume");
  assert.deepEqual(number.requests[0].helper, {
    name: "Volume",
    min: -5,
    max: 5.5,
  });
  assert.equal(number.boxes[1].validateInput("a lot"), "Enter a number.");
  assert.equal(number.boxes[2].validateInput(""), "Enter a number.");
  assert.match(number.boxes[2].validateInput("-5")!, /higher than -5/);

  const choice = setup();
  choice.state.typed = ["Mode", "Day,  Night ,"];
  await choice.create("input_select.mode");
  assert.deepEqual(choice.requests[0].helper, {
    name: "Mode",
    options: ["Day", "Night"],
  });
  assert.match(choice.boxes[1].validateInput(" , ")!, /at least one/);
  assert.match(choice.boxes[1].validateInput("a, b, a")!, /“a” is there more/);

  const moment = setup();
  moment.state.picked = 2;
  await moment.create("input_datetime.alarm");
  assert.deepEqual(moment.requests[0].helper, {
    name: "Alarm",
    has_date: false,
    has_time: true,
  });
});

test("a timer and a schedule say what they do not have yet", async () => {
  const timer = setup();
  await timer.create("timer.laundry");
  assert.match(timer.dialogs[0].detail!, /no duration yet/);
  const schedule = setup();
  await schedule.create("schedule.work");
  assert.match(schedule.dialogs[0].detail!, /stays off until you add them/);
});

test("only helpers are offered, and creating is first when nothing looks like it", () => {
  const { helpers, state } = setup();
  const first = (id: string, ...existing: string[]) =>
    helpers.offer(
      id,
      existing.map((other) => ({ id: other, search: other })),
    )?.first;
  assert.equal(first("light.hall"), undefined);
  assert.equal(first("group.lights"), undefined);
  assert.equal(first("input_boolean.guests"), true);
  assert.equal(
    first("input_boolean.guests", "input_boolean.vacation", "light.guest"),
    true,
  );
  assert.equal(first("input_boolean.guests", "input_boolean.guest"), false);
  assert.equal(first("input_boolean.guests", "input_select.guests"), false);

  workspace.isTrusted = false;
  assert.equal(first("input_boolean.guests"), undefined);
  workspace.isTrusted = true;
  state.remote = undefined;
  assert.equal(first("input_boolean.guests"), undefined);
});

test("an ID that Home Assistant cannot have is said before anything is asked", async () => {
  for (const id of [
    "input_boolean.guests__two",
    "input_boolean._guests",
    "timer.laundry_",
    "counter." + "a".repeat(250),
  ]) {
    const { create, boxes, requests, told } = setup();
    await create(id);
    assert.match(told[0], /cannot have a helper with the ID/, id);
    assert.deepEqual([boxes, requests], [[], []], id);
  }
});

test("nothing is created without a yes, a trusted workspace and the same home", async () => {
  const no = setup();
  no.state.yes = false;
  await no.create("timer.laundry");

  const stopped = setup();
  stopped.state.typed = [undefined];
  await stopped.create("timer.laundry");
  assert.deepEqual(stopped.dialogs, []);

  const distrusted = setup();
  distrusted.state.dialog = () => (workspace.isTrusted = false);
  await distrusted.create("timer.laundry");

  const left = setup();
  left.state.dialog = () => left.state.visit++;
  await left.create("timer.laundry");
  assert.deepEqual(left.told, []);

  const back = setup();
  back.state.dialog = () => (back.state.remote = back.connection());
  await back.create("timer.laundry");
  assert.deepEqual(back.told, ["The connection changed. Nothing was created."]);

  for (const { requests } of [no, stopped, distrusted, left, back])
    assert.deepEqual(requests, []);
});

test("nobody can make up a ticket, and another home takes them all back", async () => {
  const { helpers, run, requests, boxes } = setup();
  await run("input_boolean.guests");
  await run(undefined);
  const offer = helpers.offer("input_boolean.guests", [])!;
  helpers.clear();
  await run(offer.action.command!.arguments![0]);
  assert.deepEqual([requests, boxes], [[], []]);
});

test("an older Spook and somebody who is no administrator are told", async () => {
  const old = setup();
  old.state.remote!.client.result.capabilities = [];
  await old.create("timer.laundry");
  assert.match(old.told[0], /needs a newer Spook.*creating helpers/);
  assert.deepEqual(old.boxes, []);

  const user = setup();
  user.state.answer = () =>
    Object.assign(new Error("Sign in with an administrator account."), {
      code: "unauthorized",
    });
  await user.create("timer.laundry");
  assert.deepEqual(user.told, ["Sign in with an administrator account."]);

  const away = setup();
  away.state.away = { home, name: "My Home" } as Away;
  await away.create("timer.laundry");
  assert.match(away.told[0], /is not connected/);
});

test("somebody else was first, or Home Assistant says no", async () => {
  const taken = setup();
  taken.state.answer = () => ({ why_not: "taken" });
  await taken.create("timer.laundry");
  assert.deepEqual(taken.told, [
    "My Home already has something with the ID timer.laundry. Nothing was created.",
  ]);

  const refused = setup();
  refused.state.answer = () => ({ why_not: "refused", message: "Too long" });
  await refused.create("timer.laundry");
  assert.deepEqual(refused.told, [
    "Home Assistant did not create timer.laundry: Too long",
  ]);

  // An answer that says nothing is no yes.
  const strange = setup();
  strange.state.answer = () => ({ created: "timer.laundry_2" });
  await strange.create("timer.laundry");
  assert.match(strange.told[0], /could not check whether My Home has/);
});

test("without an answer Spook looks once, and never asks for it again", async () => {
  for (const [has, message] of [
    [["timer.laundry"], "My Home has timer.laundry now."],
    [[], /does not have timer\.laundry\. Create it again if/],
    [undefined, /could not check whether My Home has timer\.laundry/],
  ] as const) {
    const host = setup();
    host.state.answer = () => lost("timeout");
    host.state.has = has && [...has];
    await host.create("timer.laundry");
    assert.equal(host.requests.length, 1);
    assert.equal(host.told.length, 1);
    assert.match(
      host.told[0],
      message instanceof RegExp ? message : new RegExp(message),
    );
    host.helpers.changeHome(host.connection());
    await turn();
    assert.equal(host.told.length, 1);
  }
});

test("a lost connection looks when it is back, unless somebody left", async () => {
  const drop = async (host: ReturnType<typeof setup>) => {
    host.state.answer = () => {
      host.state.remote = undefined;
      return lost("disconnected");
    };
    host.state.has = ["timer.laundry"];
    await host.create("timer.laundry");
    assert.match(host.told[0], /does not know whether it created/);
  };

  const host = setup();
  await drop(host);
  // A home that is starting does not have everything yet.
  host.state.remote = host.connection();
  host.helpers.changeHome({ ...host.state.remote, starting: true });
  await turn();
  assert.equal(host.told.length, 1);
  host.helpers.changeHome(host.state.remote);
  await turn();
  assert.equal(host.told[1], "My Home has timer.laundry now.");
  assert.equal(host.requests.length, 1);

  const left = setup();
  await drop(left);
  left.helpers.clear();
  left.state.remote = left.connection();
  left.helpers.changeHome(left.state.remote);
  await turn();
  assert.equal(left.told.length, 1);
});
