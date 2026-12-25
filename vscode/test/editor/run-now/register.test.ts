import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { waitFor } from "../../wait-for.ts";
import { answerBoxes, type Box } from "./boxes.ts";

const stub =
  "data:text/javascript," +
  encodeURIComponent(`
  export const commands = {}, window = {}, workspace = {}, env = {};
  export const ProgressLocation = { Window: 10 };
  export const InputBoxValidationSeverity = { Info: 1 };
  export const QuickInputButtons = { Back: { tooltip: "Back" } };
  export class ThemeIcon {}
  export class Uri {}
`);
const { commands, window, workspace } = await import(stub);
const hooks = registerHooks({
  resolve(name, context, next) {
    return name === "vscode"
      ? { url: stub, shortCircuit: true }
      : next(name, context);
  },
});
const { registerRunNow } =
  await import("../../../src/editor/run-now/register.ts");
hooks.deregister();

type Raw = Record<string, unknown>;
type Asked = { text: string; detail?: string; buttons: string[] };

const home = "https://home.example.test/";
const started = {
  started: true,
  running: false,
  entity_id: "automation.hall",
  run_id: "run-1",
  start: "2026-12-20T20:00:00+00:00",
};
const saved = { revision: "one", loaded: true };
const unlocks = (entity_id = "lock.front") => ({
  saved,
  kind: "automation",
  asked_at: "2026-12-20T12:00:00-08:00",
  time_zone: "US/Pacific",
  entity_id: "automation.hall",
  entities: { "lock.front": { name: "Front door", state: "locked" } },
  run: {
    steps: [
      {
        kind: "call_service",
        path: "action/0",
        call: "lock.unlock",
        entities: [{ entity_id, is: "every_run" }],
      },
    ],
    doors: [
      {
        step: "action/0",
        action: "lock.unlock",
        entity_id,
        door: "lock",
        verdict: { is: "every_run" },
      },
    ],
    may_reach: [],
    end: { how: "finished" },
    changes: "something",
    conditions: { skipped: true },
  },
});
const conditions = (result: boolean | null) => {
  const answer = unlocks();
  return { ...answer, run: { ...answer.run, conditions: { result } } };
};
const nothing = (code: string, more: Raw = {}) => ({
  kind: "automation",
  asked_at: "2026-12-20T12:00:00-08:00",
  time_zone: "US/Pacific",
  saved,
  problem: { code },
  ...more,
});

type Setup = {
  // What the dry run says, one after the other. The last one stays.
  looks?: (Raw | (() => Raw))[];
  says?: boolean | null;
  // What Home Assistant says about the run.
  answer?: () => unknown;
  // What somebody selects, by the text of the message.
  select?: (asked: Asked) => string | undefined | Promise<string | undefined>;
  open?: (valid: () => boolean) => Promise<void>;
  edited?: boolean;
  capabilities?: string[];
  kind?: string;
  selected?: () => unknown;
  inFile?: () => unknown;
  // The fields of the script, as Home Assistant tells them of the action.
  fields?: () => Raw;
  // What somebody does in the box of a field.
  act?: (box: Box, index: number) => void;
};

const press = ({ text, buttons }: Asked) =>
  text.startsWith("Run ") ? buttons[0] : undefined;

function setup({
  looks = [unlocks()],
  says = true,
  answer = () => started,
  select = press,
  open = async () => {},
  edited = false,
  capabilities = ["editor.dry_run", "editor.run_now"],
  kind = "automation",
  selected = () => ({
    home,
    ref: { kind, id: kind + ".hall" },
    key: "hall",
  }),
  inFile = () => undefined,
  fields = () => ({}),
  act = (box) => box.enter(),
}: Setup = {}) {
  const asked: Asked[] = [];
  const sent: Raw[] = [];
  const looked: Raw[] = [];
  const ran: [string, unknown][] = [];
  const opened: unknown[] = [];
  const editor = {};
  let run!: (target?: unknown) => Promise<void>;
  let look = 0;

  const remote = {
    home,
    address: home,
    client: {
      result: { capabilities },
      async request(type: string, payload: Raw) {
        if (type === "spook/editor/run_now") {
          sent.push(payload);
          return answer();
        }
        assert.equal(type, "spook/editor/dry_run");
        looked.push(payload);
        // The one that is only for the conditions.
        if (!payload.trigger) return conditions(says);
        const value = looks[Math.min(look++, looks.length - 1)];
        return typeof value === "function" ? value() : value;
      },
    },
  };
  const connection = {
    now: remote as typeof remote | undefined,
    lose: () => (connection.now = undefined),
  };

  const message = async (text: string, ...rest: unknown[]) => {
    const options = rest.find((one) => typeof one === "object") as
      { modal?: boolean; detail?: string } | undefined;
    const buttons = rest.filter((one) => typeof one === "string");
    const one = { text, detail: options?.detail, buttons };
    asked.push(one);
    return select(one);
  };
  const boxes = answerBoxes(window, act);
  window.showWarningMessage = message;
  window.showInformationMessage = message;
  window.showErrorMessage = message;
  window.withProgress = async (_: unknown, work: () => unknown) => work();
  window.setStatusBarMessage = () => {};
  window.activeTextEditor = editor;
  workspace.isTrusted = true;
  commands.registerCommand = (name: string, handler: typeof run) => {
    assert.equal(name, "spook.runNow");
    run = handler;
  };
  commands.executeCommand = async (name: string, target: unknown) => {
    ran.push([name, target]);
  };

  registerRunNow({
    selected: async () => selected(),
    inFile: async () => inFile(),
    hasLocalChanges: async () => edited,
    current: () => connection.now,
    homeData: () => ({
      actions: async () => ({
        services: {
          script: {
            hall: { fields: fields() },
            packaged: { fields: fields() },
          },
        },
      }),
    }),
    away: () => undefined,
    nameOf: (id: string) => (id.endsWith(".hall") ? "Hall" : undefined),
    async open(
      _remote: unknown,
      match: unknown,
      _visit: undefined,
      valid = () => true,
    ) {
      await open(valid);
      if (valid()) opened.push(match);
    },
  } as unknown as Parameters<typeof registerRunNow>[0]);

  return { asked, sent, looked, ran, opened, connection, boxes, run };
}

// The list of entities is only there once somebody opened it.
test("the question has the name the home gives it", async () => {
  const { asked, run } = setup({
    looks: [
      {
        ...unlocks(),
        entity_id: "automation.stairs",
        name: "Light on the stairs",
      },
    ],
    select: () => undefined,
  });
  await run();

  assert.equal(asked[0].text, "Run Light on the stairs now?");
});

const texts = (asked: Asked[]) => asked.map(({ text }) => text);

test("asks what it does, runs exactly that once, and goes to the run", async () => {
  const { asked, sent, looked, opened, run } = setup({
    edited: true,
    says: false,
  });
  await run();

  assert.deepEqual(asked, [
    {
      text: "Run Hall now?",
      detail:
        "Runs the saved version, without your changes.\n" +
        "Its conditions say no right now. Running it here skips them.\n\n" +
        "Unlocks Front door",
      buttons: ["Run Now"],
    },
  ]);
  assert.deepEqual(looked[0], {
    kind: "automation",
    key: "hall",
    trigger: { by_hand: true },
    skip_conditions: true,
    check_devices: [],
  });
  assert.deepEqual(sent, [
    { kind: "automation", key: "hall", revision: "one" },
  ]);
  assert.deepEqual(opened, [
    {
      domain: "automation",
      id: "automation.hall",
      key: "hall",
      run: {
        id: "run-1",
        start: Date.parse(started.start),
        outcome: "Unknown outcome",
        failed: false,
      },
    },
  ]);
});

test("runs nothing without the button", async () => {
  const { asked, sent, run } = setup({ select: () => undefined });
  await run();
  assert.equal(asked.length, 1);
  assert.deepEqual(sent, []);
});

test("asks again when it changed while somebody was looking", async () => {
  const other = {
    ...unlocks("lock.back"),
    saved: { ...saved, revision: "two" },
  };
  const { asked, sent, run } = setup({ looks: [unlocks(), other] });
  await run();

  assert.deepEqual(
    asked.map(({ detail }) => detail),
    [
      "Unlocks Front door",
      "This changed while you were looking. It does this now.\n\nUnlocks lock.back",
    ],
  );
  assert.deepEqual(
    sent.map(({ revision }) => revision),
    ["two"],
  );
});

test("asks again when the home does something else with the same version", async () => {
  const { asked, sent, run } = setup({
    looks: [unlocks(), unlocks("lock.back")],
    // Yes to the first, no to the second.
    select: ({ detail, buttons }) =>
      detail === "Unlocks Front door" ? buttons[0] : undefined,
  });
  await run();
  assert.equal(asked.length, 2);
  assert.deepEqual(sent, []);
});

// Both say the same in short, and something else happens.
test("asks again when it reads the same and does something else", async (t) => {
  const arms = (mode: string) => {
    const call = "alarm_control_panel.alarm_arm_" + mode;
    const entity_id = "alarm_control_panel.house";
    const answer = unlocks(entity_id);
    return {
      ...answer,
      entities: { [entity_id]: { name: "House alarm" } },
      run: {
        ...answer.run,
        steps: [{ ...answer.run.steps[0], call }],
        doors: [{ ...answer.run.doors[0], action: call }],
      },
    };
  };
  const named = (id: string) => ({
    ...unlocks(id),
    entities: { [id]: { name: "Front door" } },
  });
  // More lights than there is room for, and only the last one is another.
  const lights = (last: string) => {
    const answer = unlocks();
    const steps = [...Array(9).keys()].map((index) => ({
      kind: "call_service",
      path: "action/" + index,
      call: "light.turn_on",
      entities: [
        { entity_id: index < 8 ? "light.l" + index : last, is: "every_run" },
      ],
    }));
    return { ...answer, run: { ...answer.run, steps, doors: [] } };
  };

  for (const [name, looks, first, second] of [
    [
      "another lock with the same name",
      [named("lock.front"), named("lock.rear")],
      "Unlocks Front door",
      "Calls lock.unlock for Front door (lock.rear)",
    ],
    [
      "another way to arm",
      [arms("home"), arms("away")],
      "Arms House alarm",
      "Calls alarm_control_panel.alarm_arm_away for House alarm (alarm_control_panel.house)",
    ],
    ["what is cut off", [lights("light.a"), lights("light.b")]],
  ] as const)
    await t.test(name, async () => {
      const { asked, sent, run } = setup({
        looks: [...looks],
        select: ({ detail, buttons }) =>
          detail!.startsWith("This changed") ? undefined : buttons[0],
      });
      await run();
      assert.equal(asked.length, 2);
      assert.deepEqual(sent, []);
      if (!first) return;
      assert.equal(asked[0].detail, first);
      assert.equal(
        asked[1].detail,
        "This changed while you were looking. It does this now.\n\n" + second,
      );
    });
});

test("a reading that changes all the time is not another run", async () => {
  const dims = (brightness: number) => {
    const answer = unlocks();
    const changes = [{ what: "brightness", from: 0, to: brightness }];
    const [step] = answer.run.steps;
    const entities = [{ entity_id: "light.hall", is: "changes", changes }];
    return {
      ...answer,
      run: {
        ...answer.run,
        steps: [{ ...step, call: "light.turn_on", entities }],
        doors: [],
      },
    };
  };
  const { asked, sent, run } = setup({ looks: [dims(20), dims(21)] });
  await run();
  assert.equal(asked.length, 1);
  assert.equal(sent.length, 1);
});

test("a door that opens further is another run", async () => {
  const opens = (to: number) => {
    const answer = unlocks("cover.garage");
    const verdict = {
      is: "changes",
      changes: [{ what: "current_position", from: 0, to }],
    };
    const call = "cover.set_cover_position";
    return {
      ...answer,
      run: {
        ...answer.run,
        doors: [{ ...answer.run.doors[0], action: call, verdict }],
      },
    };
  };
  const { asked, run } = setup({ looks: [opens(20), opens(100)] });
  await run();
  assert.equal(asked.length, 2);
});

test("an answer with a door that cannot be read runs nothing", async () => {
  for (const part of ["steps", "doors", "may_reach"]) {
    const answer = unlocks();
    const { asked, sent, run } = setup({
      looks: [
        {
          ...answer,
          run: { ...answer.run, [part]: [null], changes: "nothing" },
        },
      ],
    });
    await run();
    assert.deepEqual(texts(asked), [
      "Spook gave an answer this extension cannot read.",
    ]);
    assert.deepEqual(sent, []);
  }
});

test("asks again when Home Assistant says that it was saved in between", async () => {
  let times = 0;
  const { asked, sent, opened, run } = setup({
    answer: () => (times++ ? started : { started: false, because: "changed" }),
  });
  await run();
  assert.equal(asked.length, 2);
  assert.match(asked[1].detail!, /^This changed while you were looking\./);
  assert.equal(sent.length, 2);
  assert.equal(opened.length, 1);
});

test("a delay that counts down is no change, and one that jumps is", async () => {
  const after = (delay: number) => {
    const answer = unlocks();
    const [step] = answer.run.steps;
    return {
      ...answer,
      run: {
        ...answer.run,
        steps: [{ kind: "delay", path: "action/9", delay, waits: true }, step],
      },
    };
  };
  const counts = setup({ looks: [after(20), after(19.5)] });
  await counts.run();
  assert.equal(counts.asked.length, 1);
  assert.equal(counts.sent.length, 1);

  const jumps = setup({ looks: [after(20), after(7200)] });
  await jumps.run();
  assert.equal(jumps.asked.length, 2);
});

test("a connection that is lost before the button runs nothing", async (t) => {
  const notRun =
    "Hall was not run: the connection to your home changed. Try again.";

  await t.test("while it looks", async () => {
    const { asked, sent, connection, run } = setup({
      looks: [
        () => {
          connection.lose();
          throw new Error("The connection was lost.");
        },
      ],
    });
    await run();
    assert.deepEqual(texts(asked), [notRun]);
    assert.deepEqual(sent, []);
  });

  await t.test("while somebody reads the question", async () => {
    const { asked, sent, connection, run } = setup({
      select: (one) => {
        connection.lose();
        return press(one);
      },
    });
    await run();
    assert.deepEqual(texts(asked), ["Run Hall now?", notRun]);
    assert.deepEqual(sent, []);
  });

  await t.test("while it looks again", async () => {
    const { asked, sent, connection, run } = setup({
      looks: [
        unlocks(),
        () => {
          connection.lose();
          return unlocks();
        },
      ],
    });
    await run();
    assert.deepEqual(texts(asked), ["Run Hall now?", notRun]);
    assert.deepEqual(sent, []);
  });

  await t.test("and it comes back as another connection", async () => {
    const { asked, sent, connection, run } = setup({
      select: (one) => {
        connection.now = { ...connection.now! };
        return press(one);
      },
    });
    await run();
    assert.deepEqual(texts(asked), ["Run Hall now?", notRun]);
    assert.deepEqual(sent, []);
  });
});

test("does not know whether it ran when the answer never came", async () => {
  for (const answer of [
    () => {
      throw new Error("The connection was lost.");
    },
    () => {
      throw { code: "home_assistant_error", message: "no" };
    },
    () => undefined,
    () => ({ started: "maybe" }),
  ]) {
    const made = setup({
      answer,
      select: ({ buttons }) => buttons[0],
    });
    await made.run();
    await turn();

    assert.deepEqual(texts(made.asked), [
      "Run Hall now?",
      "Spook does not know whether Hall ran. Look at its runs before you run it again.",
    ]);
    // Once, whatever came back. The way out is to its runs.
    assert.equal(made.sent.length, 1);
    assert.deepEqual(
      made.ran.map(([name]) => name),
      ["spook.showItemRuns"],
    );
  }
});

test("a connection that drops while it runs still leads to its runs", async () => {
  const { asked, sent, ran, connection, run } = setup({
    answer: () => {
      connection.lose();
      throw new Error("The connection was lost.");
    },
    select: ({ buttons }) => buttons[0],
  });
  await run();
  await turn();
  assert.match(asked[1].text, /^Spook does not know whether Hall ran\./);
  assert.equal(asked.length, 2);
  assert.equal(sent.length, 1);
  assert.equal(ran.length, 1);
});

test("a second press does nothing while the first is on its way", async () => {
  let finish!: (value: unknown) => void;
  const { asked, sent, run } = setup({
    answer: () => new Promise((done) => (finish = done)),
  });
  const first = run();
  await run();
  await waitFor("the first run to be sent", () => sent.length);
  await run();
  assert.equal(asked.length, 1);
  finish(started);
  await first;
  assert.equal(sent.length, 1);

  // Done, so it can be run again. That asks again.
  const again = run();
  await waitFor("the second run to be sent", () => sent.length > 1);
  finish(started);
  await again;
  assert.equal(asked.length, 2);
});

test("a message that nobody closes does not keep it from running again", async () => {
  const { asked, sent, run } = setup({
    answer: () => ({ ...started, running: true }),
    select: (one) =>
      one.text.startsWith("Run ") ? one.buttons[0] : new Promise(() => {}),
  });
  await run();
  await run();
  assert.equal(sent.length, 2);
  assert.equal(asked.length, 4);
});

test("says why it did not run, and does not ask first", async () => {
  for (const [code, text, more] of [
    [
      "not_saved",
      "Hall was not run: Home Assistant does not have it any more.",
      { saved: { problem: { code: "not_saved" } } },
    ],
    [
      "not_managed",
      "Hall was not run: it is written by hand in a YAML file. Run it from that file, in the folder of your configuration.",
      { saved: { problem: { code: "not_managed" } } },
    ],
    [
      "invalid_no_reason",
      "Hall was not run: the saved version is not valid.",
      {},
    ],
    ["something_else", "Hall was not run.", {}],
  ] as const) {
    const { asked, sent, run } = setup({ looks: [nothing(code, more)] });
    await run();
    assert.deepEqual(texts(asked), [text]);
    assert.deepEqual(sent, []);
  }

  const { asked, sent, run } = setup({
    looks: [{ ...unlocks(), saved: { ...saved, loaded: false } }],
  });
  await run();
  assert.match(asked[0].text, /has another version loaded/);
  assert.equal(asked.length, 1);
  assert.deepEqual(sent, []);
});

test("says why when Home Assistant refuses", async () => {
  for (const [because, text] of [
    ["not_loaded", /has another version loaded/],
    ["not_saved", /does not have it any more/],
    ["not_managed", /written by hand/],
    ["needs_fields", /fields that need a value/],
    ["too_slow", /too busy right now/],
    ["saved_unreadable", /could not be read/],
    ["new_reason", /^Hall was not run\.$/],
  ] as const) {
    const { asked, sent, opened, run } = setup({
      answer: () => ({ started: false, because }),
    });
    await run();
    assert.equal(asked.length, 2);
    assert.match(asked[1].text, text);
    assert.equal(sent.length, 1);
    assert.deepEqual(opened, []);
  }
});

test("one that a home only reads from a file has a clear answer", async () => {
  const { asked, sent, run } = setup({
    selected: () => {
      throw { code: "not_editable", message: "no" };
    },
  });
  await run({ ref: { kind: "automation", id: "automation.package" } });
  assert.match(
    asked[0].text,
    /^automation\.package was not run: it is written/,
  );
  assert.deepEqual(sent, []);
});

// One in a YAML file, and what Home Assistant says about it.
const inFile = (config?: Raw, kind = "automation") => ({
  home,
  ref: { kind, id: kind + ".packaged" },
  key: "packaged",
  kind,
  name: "Hall in the file",
  config: () => config,
});
const loaded = (revision = "one", same = false, entity_id = "lock.front") => {
  const { saved: _, ...answer } = unlocks(entity_id);
  return { ...answer, loaded: { revision, same } };
};
const older =
  "Runs what Home Assistant has loaded. Changes in the file since the last reload are not in it.";

test("one in a YAML file runs what is loaded, and says so", async () => {
  const { asked, sent, looked, opened, run } = setup({
    inFile: () => inFile(),
    looks: [loaded()],
    // A draft of the same item has nothing to do with it.
    edited: true,
  });
  await run();

  assert.deepEqual(asked, [
    {
      text: "Run Hall now?",
      detail: older + "\n\nUnlocks Front door",
      buttons: ["Run Now"],
    },
  ]);
  assert.ok(looked.every((one) => one.loaded === true && !("config" in one)));
  assert.deepEqual(sent, [
    { kind: "automation", key: "packaged", revision: "one", loaded: true },
  ]);
  // The run is of the entity Home Assistant has it under.
  assert.deepEqual(
    opened.map((match) => {
      const { id, key } = match as { id: string; key: string };
      return { id, key };
    }),
    [{ id: "automation.hall", key: "packaged" }],
  );
});

test("leaves that out only when Home Assistant says it is the same", async () => {
  const config = { actions: [] };
  const same = setup({
    inFile: () => inFile(config),
    looks: [loaded("one", true)],
  });
  await same.run();
  assert.equal(same.asked[0].detail, "Unlocks Front door");
  assert.deepEqual(same.looked[0].config, config);
  // It runs what is loaded all the same. The text is not in the request.
  assert.deepEqual(same.sent, [
    { kind: "automation", key: "packaged", revision: "one", loaded: true },
  ]);

  const other = setup({ inFile: () => inFile(config), looks: [loaded()] });
  await other.run();
  assert.match(
    other.asked[0].detail!,
    /^Runs what Home Assistant has loaded\./,
  );
});

test("asks again when something else was loaded in the meantime", async () => {
  const looks = [loaded(), loaded("two", false, "lock.back")];
  const { asked, sent, run } = setup({ inFile: () => inFile(), looks });
  await run();
  assert.equal(asked.length, 2);
  assert.match(
    asked[1].detail!,
    /^This changed.*\n\n.*\n\nUnlocks lock\.back$/,
  );
  assert.deepEqual(
    sent.map(({ revision }) => revision),
    ["two"],
  );

  // Also when only a text changed that the question cannot show.
  const hidden = setup({
    inFile: () => inFile(),
    looks: [loaded(), loaded("two")],
    select: ({ detail, buttons }) =>
      detail!.startsWith("This changed") ? undefined : buttons[0],
  });
  await hidden.run();
  assert.equal(hidden.asked.length, 2);
  assert.deepEqual(hidden.sent, []);

  let times = 0;
  const late = setup({
    inFile: () => inFile(),
    looks: [loaded()],
    answer: () => (times++ ? started : { started: false, because: "changed" }),
  });
  await late.run();
  assert.equal(late.asked.length, 2);
  assert.equal(late.sent.length, 2);
});

test("one in a YAML file that is not loaded does not run", async () => {
  const { saved: _, ...bare } = nothing("not_saved");
  for (const [answer, text] of [
    [
      bare,
      "Hall in the file was not run: Home Assistant has not loaded it. Reload it in Home Assistant first.",
    ],
    [
      {
        ...bare,
        entity_id: "automation.hall",
        problem: { code: "invalid_no_reason" },
      },
      "Hall was not run: Home Assistant could not load it. Check it, and reload it there.",
    ],
    // An answer about the saved version is not one about this.
    [unlocks(), "Hall was not run."],
  ] as const) {
    const { asked, sent, ran, run } = setup({
      inFile: () => inFile(),
      looks: [answer],
    });
    await run();
    assert.deepEqual(texts(asked), [text]);
    assert.deepEqual([sent, ran], [[], []]);
  }
});

// A script whose walk turns on the light somebody fills in.
const lights: Raw = {
  lamp: { name: "Lamp", required: true, selector: { text: {} } },
  level: {
    name: "Level",
    default: 40,
    selector: { number: { min: 1, max: 100 } },
  },
  note: {},
};
const scripted = (more: Raw = {}, names = Object.keys(lights)) => ({
  ...unlocks(),
  kind: "script",
  entity_id: "script.hall",
  name: "Hall",
  fields: names.map((field) => ({ field, required: false, given: false })),
  ...more,
});

test("a script in a YAML file is asked about here, with no other place to go", async () => {
  const { boxes, looked, sent, run } = setup({
    inFile: () => inFile(undefined, "script"),
    looks: [{ ...loaded(), ...scripted({}, ["lamp"]), saved: undefined }],
    fields: () => ({ lamp: lights.lamp }),
    act: (box) => {
      box.type("desk");
      box.enter();
    },
  });
  await run();

  assert.deepEqual(
    boxes.map(({ buttons }) => buttons),
    [[]],
  );
  assert.deepEqual(looked.at(-1)?.variables, { lamp: "desk" });
  assert.deepEqual(sent[0].variables, { lamp: "desk" });
  assert.equal(sent[0].loaded, true);
});

test("says why one in a file cannot be found, and asks nothing", async () => {
  const { asked, looked, sent, run } = setup({
    inFile: () => ({ refused: "Nothing was run: because." }),
  });
  await run();
  assert.deepEqual(texts(asked), ["Nothing was run: because."]);
  assert.deepEqual([looked, sent], [[], []]);
});

const script: Setup = {
  kind: "script",
  looks: [scripted()],
  fields: () => lights,
};

test("asks for the fields of a script, shows them, and runs with exactly those", async () => {
  const { asked, boxes, looked, sent, run } = setup({
    ...script,
    act: (box, index) => {
      if (!index) box.type("desk");
      box.enter();
    },
  });
  await run();

  assert.deepEqual(
    boxes.map(({ title }) => title),
    ["Hall · Lamp · 1 of 3", "Hall · Level · 2 of 3", "Hall · note · 3 of 3"],
  );
  assert.equal(
    asked[0].detail,
    "Lamp: desk\nLevel: 40\nLeft empty: note\n\nUnlocks Front door",
  );
  // Once to know the fields, once with them, and once after the yes.
  const variables = { lamp: "desk", level: 40 };
  assert.deepEqual(
    looked.map((question) => question.variables),
    [undefined, variables, variables],
  );
  assert.deepEqual(sent, [
    { kind: "script", key: "hall", revision: "one", variables },
  ]);
});

test("closing any of the questions runs nothing", async () => {
  for (const at of [0, 1, 2]) {
    const { asked, boxes, sent, run } = setup({
      ...script,
      act(box, index) {
        if (index === at) return box.close();
        if (!index) box.type("desk");
        box.enter();
      },
    });
    await run();
    assert.equal(boxes.length, at + 1);
    assert.deepEqual([asked, sent], [[], []]);
  }
});

test("a script with fields can be opened in Home Assistant instead", async () => {
  const { asked, boxes, sent, ran, run } = setup({
    ...script,
    act: (box) => box.press(box.buttons[0]),
  });
  await run();

  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].buttons[0].tooltip, "Open in Home Assistant");
  assert.deepEqual([asked, sent], [[], []]);
  assert.deepEqual(
    ran.map(([name]) => name),
    ["spook.openInHomeAssistant"],
  );
});

test("asks for the fields again when the script changed in between", async () => {
  const two = {
    lamp: lights.lamp,
    room: { name: "Room", required: true, selector: { text: {} } },
  };
  let changed = false;
  const { asked, boxes, sent, run } = setup({
    ...script,
    looks: [
      () =>
        changed
          ? scripted({ saved: { ...saved, revision: "two" } }, Object.keys(two))
          : scripted(),
    ],
    fields: () => (changed ? two : lights),
    act(box) {
      if (box.title.includes("Lamp") && !box.value) box.type("desk");
      if (box.title.includes("Room")) box.type("attic");
      box.enter();
    },
    select(asked) {
      changed = true;
      return press(asked);
    },
  });
  await run();

  // What was typed for the lamp is still there.
  assert.deepEqual(
    boxes.slice(3).map(({ title, value }) => [title, value]),
    [
      ["Hall · Lamp · 1 of 2", "desk"],
      ["Hall · Room · 2 of 2", "attic"],
    ],
  );
  assert.match(asked[1].detail!, /^This changed while you were looking\./);
  assert.match(asked[1].detail!, /Lamp: desk\nRoom: attic/);
  assert.deepEqual(sent, [
    {
      kind: "script",
      key: "hall",
      revision: "two",
      variables: { lamp: "desk", room: "attic" },
    },
  ]);
});

test("a connection that is lost between two fields runs nothing", async () => {
  const { asked, boxes, connection, sent, run } = setup({
    ...script,
    act(box) {
      connection.lose();
      box.type("desk");
      box.enter();
    },
  });
  await run();

  assert.equal(boxes.length, 1);
  assert.deepEqual(texts(asked), [
    "Hall was not run: the connection to your home changed. Try again.",
  ]);
  assert.deepEqual(sent, []);
});

test("a password is never shown, and is what the script gets", async () => {
  const code = {
    name: "Code",
    required: true,
    selector: { text: { type: "password" } },
  };
  const { asked, boxes, sent, run } = setup({
    ...script,
    looks: [scripted({}, ["code"])],
    fields: () => ({ code }),
    act(box) {
      box.type("hunter2");
      box.enter();
    },
  });
  await run();

  assert.equal(boxes[0].password, true);
  assert.match(asked[0].detail!, /^Code: filled in, and not shown here$/m);
  assert.doesNotMatch(JSON.stringify(asked), /hunter2/);
  assert.deepEqual(sent[0].variables, { code: "hunter2" });
});

// The fields of a script that somebody saves while the question is open.
function resaved(before: Raw, after: Raw, more: Setup = {}) {
  let changed = false;
  const now = () => (changed ? after : before);
  return setup({
    ...script,
    looks: [
      () =>
        scripted(
          { saved: { ...saved, revision: changed ? "two" : "one" } },
          Object.keys(now()),
        ),
    ],
    fields: now,
    select(asked) {
      changed = true;
      return press(asked);
    },
    ...more,
  });
}

test("a password does not come back in a field that shows its text", async () => {
  const code = (settings: Raw) => ({
    name: "Code",
    required: true,
    selector: { text: settings },
  });
  const { asked, boxes, sent, run } = resaved(
    { code: code({ type: "password" }) },
    { code: code({}) },
    {
      act(box, index) {
        box.type(index ? box.value + "open" : "hunter2");
        box.enter();
      },
    },
  );
  await run();

  assert.deepEqual(
    boxes.map(({ password }) => password),
    [true, false],
  );
  assert.doesNotMatch(JSON.stringify(asked), /hunter2/);
  assert.match(asked[1].detail!, /Code: open/);
  assert.deepEqual(sent[0].variables, { code: "open" });
});

test("a script that lost its fields gets none of what was filled in", async () => {
  const { asked, boxes, looked, sent, run } = resaved(
    {
      code: { required: true, selector: { text: { type: "password" } } },
    },
    {},
    {
      act(box) {
        box.type("hunter2");
        box.enter();
      },
    },
  );
  await run();

  assert.equal(boxes.length, 1);
  assert.equal(asked.length, 2);
  assert.doesNotMatch(asked[1].detail!, /filled in/);
  assert.deepEqual(looked.at(-1)!.variables, {});
  assert.deepEqual(sent[0].variables, {});
  assert.equal(sent[0].revision, "two");
});

test("does not guess at fields it cannot read", async () => {
  const { asked, boxes, sent, run } = setup({ ...script, fields: () => ({}) });
  await run();
  assert.deepEqual(texts(asked), [
    "Spook could not read the fields of Hall. Try again.",
  ]);
  assert.deepEqual([boxes, sent], [[], []]);
});

test("asks for the fields also when Spook cannot tell what the script does", async () => {
  const { asked, sent, run } = setup({
    ...script,
    looks: [nothing("too_slow", { kind: "script" })],
    act(box, index) {
      if (!index) box.type("desk");
      box.enter();
    },
  });
  await run();
  assert.match(asked[0].detail!, /^Lamp: desk\nLevel: 40/);
  assert.match(asked[0].detail!, /Spook cannot tell what this does\./);
  assert.deepEqual(sent[0].variables, { lamp: "desk", level: 40 });
});

test("a script has no conditions to ask about", async () => {
  const { looked, run } = setup({
    kind: "script",
    looks: [{ ...unlocks(), kind: "script", entity_id: "script.hall" }],
  });
  await run();
  assert.ok(looked.length);
  assert.ok(looked.every(({ trigger }) => trigger));
});

test("asks before Home Assistant sets up what a device needs", async () => {
  const asks = nothing("invalid", {
    not_loaded: [{ domain: "hue", name: "Hue", steps: ["action/0"] }],
  });
  const no = setup({ looks: [asks], select: () => undefined });
  await no.run();
  assert.equal(no.asked.length, 1);
  assert.deepEqual(no.sent, []);

  const yes = setup({
    looks: [asks, unlocks()],
    select: ({ buttons }) => buttons[0],
  });
  await yes.run();
  assert.deepEqual(texts(yes.asked), [
    "Let Home Assistant set up what Hall needs?",
    "Run Hall now?",
  ]);
  assert.deepEqual(yes.looked.at(-1)!.check_devices, ["hue"]);
  assert.equal(yes.sent.length, 1);

  // Saved in between with a device of another one.
  const other = nothing("invalid", {
    not_loaded: [{ domain: "zha", name: "Zigbee", steps: ["action/0"] }],
  });
  const again = setup({
    looks: [asks, unlocks(), other],
    select: ({ text, buttons }) =>
      text.startsWith("Let ") && again.asked.length > 1
        ? undefined
        : buttons[0],
  });
  await again.run();
  assert.deepEqual(texts(again.asked), [
    "Let Home Assistant set up what Hall needs?",
    "Run Hall now?",
    "Let Home Assistant set up what Hall needs?",
  ]);
  assert.match(again.asked[2].detail!, /Zigbee\.$/);
  assert.deepEqual(again.sent, []);
});

test("still asks when Spook cannot tell anything", async () => {
  const { asked, run } = setup({
    looks: [nothing("too_slow")],
    select: () => undefined,
  });
  await run();
  assert.match(asked[0].detail!, /^Spook cannot tell what this does\./);
});

test("says what came of it when there is no run to go to", async () => {
  for (const [more, text, buttons] of [
    [
      { run_id: null, keeps_runs: false },
      "Home Assistant was asked to run Hall. It keeps no runs of it, so Spook cannot tell more.",
      [],
    ],
    [
      { run_id: null, keeps_runs: true },
      "Home Assistant was asked to run Hall. Spook did not find its run.",
      ["Show Runs…"],
    ],
    [
      { run_id: null, keeps_runs: false, running: true },
      "Hall is still running.",
      [],
    ],
    [{ running: true }, "Hall is still running.", ["Open Run"]],
  ] as const) {
    const { asked, opened, run } = setup({
      answer: () => ({ ...started, ...more }),
    });
    await run();
    assert.equal(asked[1].text, text);
    assert.deepEqual(asked[1].buttons, buttons);
    assert.deepEqual(opened, []);
  }
});

test("does not take somebody away from what they do now", async (t) => {
  await t.test("they went to another editor", async () => {
    const { asked, opened, run } = setup({
      open: async () => {
        window.activeTextEditor = {};
      },
    });
    await run();
    assert.deepEqual(opened, []);
    assert.equal(asked[1].text, "Hall ran.");
    assert.deepEqual(asked[1].buttons, ["Open Run"]);
  });

  await t.test("they went there while it ran", async () => {
    const { asked, opened, run } = setup({
      answer: () => {
        window.activeTextEditor = {};
        return started;
      },
    });
    await run();
    assert.deepEqual(opened, []);
    assert.equal(asked[1].text, "Hall ran.");
  });

  await t.test("it took more than a moment", async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1000 });
    const { asked, opened, run } = setup({
      open: async () => t.mock.timers.tick(4000),
    });
    await run();
    assert.deepEqual(opened, []);
    assert.equal(asked[1].text, "Hall ran.");
  });

  await t.test("the run does not open", async () => {
    const { asked, run } = setup({
      open: async () => {
        throw new Error("no");
      },
    });
    await run();
    assert.equal(asked[1].text, "Hall ran. Spook could not open its run.");
    assert.deepEqual(asked[1].buttons, ["Show Runs…"]);
  });
});

test("does nothing in a workspace that is not trusted", async () => {
  const { asked, looked, sent, run } = setup();
  workspace.isTrusted = false;
  await run();
  assert.deepEqual([asked, looked, sent], [[], [], []]);
});

test("needs the home of the item, and a Spook that can do this", async () => {
  const elsewhere = setup({
    selected: () => ({
      home: "https://other.example.test/",
      ref: { kind: "automation", id: "automation.hall" },
      key: "hall",
    }),
  });
  await elsewhere.run();
  assert.equal(elsewhere.asked.length, 1);

  for (const capabilities of [["editor.dry_run"], ["editor.run_now"]]) {
    const old = setup({ capabilities });
    await old.run();
    assert.match(old.asked[0].text, /newer Spook.*running something from here/);
    assert.deepEqual([...old.looked, ...old.sent], []);
  }

  const other = setup({
    selected: () => ({ home, ref: { kind: "scene", id: "scene.a" }, key: "a" }),
  });
  await other.run();
  assert.equal(other.asked[0].text, "Open an automation or script first.");
});

test("only a person can run something, never an AI", async () => {
  const root = new URL("../../../", import.meta.url);
  const { contributes } = JSON.parse(
    await readFile(new URL("package.json", root), "utf8"),
  );
  assert.doesNotMatch(
    JSON.stringify(contributes.languageModelTools),
    /run_?now/i,
  );

  // Only these know the request: what sends it, and what is told about every
  // request. A new one is a decision to make here.
  const names: string[] = [];
  const files = await readdir(new URL("src/", root), { recursive: true });
  for (const file of files.filter((name) => name.endsWith(".ts"))) {
    const text = await readFile(new URL("src/" + file, root), "utf8");
    if (/editor\/run_now|spook\.runNow/.test(text)) names.push(file);
  }
  assert.deepEqual(names.sort(), [
    "editor/run-now/answer.ts",
    "editor/run-now/register.ts",
    "protocol/activity.ts",
    "protocol/requests.ts",
  ]);
});
