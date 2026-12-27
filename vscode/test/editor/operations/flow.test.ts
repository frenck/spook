import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";

import type { Away } from "../../../src/connection/away.ts";
import type { Remote } from "../../../src/connection/session.ts";
import {
  type Clock,
  createOperations,
  type Interaction,
} from "../../../src/editor/operations/flow.ts";
import type {
  Confirmation,
  Notice,
} from "../../../src/editor/operations/messages.ts";
import type { ReloadTarget } from "../../../src/editor/operations/reloads.ts";
import { codedError, recordingHome, services } from "./fixtures.ts";

const instantClock: Clock = {
  now: (() => {
    let time = 0;
    return () => (time += 1000);
  })(),
  sleep: async () => {},
};

// A person who answers what the test tells them to, and notes what they saw.
function person(
  answers: {
    pick?: (targets: ReloadTarget[]) => ReloadTarget | undefined;
    confirm?: boolean | (() => boolean);
    unsaved?: number;
    cancel?: AbortController;
  } = {},
) {
  const seen = {
    updates: [] as string[],
    cancellable: [] as boolean[],
    notices: [] as Notice[],
    confirmations: [] as Confirmation[],
    offered: [] as ReloadTarget[][],
  };
  const ui: Interaction = {
    unsavedEditors: () => answers.unsaved ?? 0,
    async pickReload(_remote, targets) {
      seen.offered.push(targets);
      const target = answers.pick?.(targets);
      return target && { target };
    },
    async confirm(confirmation) {
      seen.confirmations.push(confirmation);
      const answer = answers.confirm ?? false;
      return typeof answer === "function" ? answer() : answer;
    },
    progress: (_title, task, { cancellable } = { cancellable: true }) => {
      seen.cancellable.push(cancellable);
      return task({
        signal: (answers.cancel ?? new AbortController()).signal,
        update: (message) => seen.updates.push(message),
      });
    },
    notify: (notice) => seen.notices.push(notice),
  };
  return { ui, seen };
}

const pickTarget = (service: string) => (targets: ReloadTarget[]) =>
  targets.find((target) => target.service === service);

function serviceCalls(
  calls: { type: string; fields?: Record<string, unknown> }[],
) {
  return calls
    .filter((call) => call.type === "call_service")
    .map((call) => `${call.fields?.domain}.${call.fields?.service}`);
}

test("without a home nothing is called", async () => {
  const { ui, seen } = person({ confirm: true });
  const { checkServerConfig, reloadHome, restartHome } = createOperations(
    () => undefined,
    ui,
    instantClock,
  );
  await checkServerConfig();
  await reloadHome();
  await restartHome();
  assert.equal(seen.notices.length, 3);
  assert.ok(seen.notices.every((notice) => notice.level === "warning"));
});

test("a check names the home and what it did not include", async () => {
  const { remote, calls } = recordingHome();
  const { ui, seen } = person({ unsaved: 2 });
  await createOperations(() => remote, ui, instantClock).checkServerConfig();
  assert.deepEqual(serviceCalls(calls), ["homeassistant.check_config"]);
  assert.equal(seen.confirmations.length, 0);
  assert.match(seen.notices[0]?.message ?? "", /saved on Home is valid/);
  assert.match(
    seen.notices[0]?.message ?? "",
    /2 editors have unsaved changes/,
  );
});

test("an invalid configuration is a failure, not a pass", async () => {
  const { remote } = recordingHome(() => {
    throw codedError("error");
  });
  const { ui, seen } = person();
  await createOperations(() => remote, ui, instantClock).checkServerConfig();
  assert.equal(seen.notices[0]?.level, "error");
  assert.match(seen.notices[0]?.message ?? "", /not valid/);
});

test("a reload waits for a choice and a confirmation", async () => {
  const { remote, calls } = recordingHome(({ type }) =>
    type === "get_services" ? services : {},
  );
  const declined = person({ pick: pickTarget("reload"), confirm: false });
  await createOperations(() => remote, declined.ui, instantClock).reloadHome();
  assert.deepEqual(serviceCalls(calls), []);
  assert.match(
    declined.seen.confirmations[0]?.message ?? "",
    /Home \(home\.example\)/,
  );

  const nothing = person({ pick: () => undefined, confirm: true });
  await createOperations(() => remote, nothing.ui, instantClock).reloadHome();
  assert.deepEqual(serviceCalls(calls), []);
  assert.equal(nothing.seen.confirmations.length, 0);

  const accepted = person({ pick: pickTarget("reload"), confirm: true });
  await createOperations(() => remote, accepted.ui, instantClock).reloadHome();
  assert.deepEqual(serviceCalls(calls), ["automation.reload"]);
  assert.equal(accepted.seen.notices[0]?.level, "info");
});

test("a reload the home does not offer is not in the list", async () => {
  const { remote } = recordingHome(({ type }) =>
    type === "get_services" ? { automation: { reload: {} } } : {},
  );
  const { ui, seen } = person();
  await createOperations(() => remote, ui, instantClock).reloadHome();
  assert.deepEqual(
    seen.offered[0]?.map((target) => target.domain),
    ["automation"],
  );
});

test("a home with no reloads says so and asks nothing", async () => {
  const { remote } = recordingHome(({ type }) =>
    type === "get_services" ? {} : {},
  );
  const { ui, seen } = person();
  await createOperations(() => remote, ui, instantClock).reloadHome();
  assert.equal(seen.offered.length, 0);
  assert.match(seen.notices[0]?.message ?? "", /does not offer any reload/);
});

test("reload all is confirmed as a broad change", async () => {
  const { remote, calls } = recordingHome(({ type }) =>
    type === "get_services" ? services : {},
  );
  const { ui, seen } = person({
    pick: pickTarget("reload_all"),
    confirm: true,
  });
  await createOperations(() => remote, ui, instantClock).reloadHome();
  assert.match(seen.confirmations[0]?.detail ?? "", /wider than saving/);
  assert.deepEqual(serviceCalls(calls), ["homeassistant.reload_all"]);
});

test("switching home while the dialog is open changes nothing", async () => {
  const first = recordingHome(({ type }) =>
    type === "get_services" ? services : {},
  );
  const second = recordingHome(() => ({}), "https://other.example/");
  let selected: Remote = first.remote;
  const { ui, seen } = person({
    pick: pickTarget("reload"),
    confirm: () => {
      selected = second.remote;
      return true;
    },
  });
  await createOperations(() => selected, ui, instantClock).reloadHome();
  assert.deepEqual(serviceCalls(first.calls), []);
  assert.deepEqual(second.calls, []);
  assert.match(seen.notices[0]?.message ?? "", /different home/);
});

test("a reload that vanished is reported as no longer offered", async () => {
  const { remote } = recordingHome(({ type }) => {
    if (type === "get_services") return services;
    throw codedError("not_found");
  });
  const { ui, seen } = person({ pick: pickTarget("reload"), confirm: true });
  await createOperations(() => remote, ui, instantClock).reloadHome();
  assert.match(seen.notices[0]?.message ?? "", /no longer offers/);
});

test("a declined restart never calls Home Assistant", async () => {
  const { remote, calls } = recordingHome();
  const { ui, seen } = person({ confirm: false, unsaved: 1 });
  await createOperations(() => remote, ui, instantClock).restartHome();
  assert.deepEqual(calls, []);
  assert.match(seen.confirmations[0]?.detail ?? "", /does not reboot the host/);
  assert.match(seen.confirmations[0]?.detail ?? "", /1 editor has unsaved/);
  assert.equal(seen.notices.length, 0);
});

test("a restart is done when the home comes back on a new connection", async () => {
  const next = recordingHome();
  let selected: Remote | undefined;
  const first = recordingHome(() => {
    // Home Assistant accepts, then the connection goes away.
    selected = undefined;
    return {};
  });
  selected = first.remote;
  // The session reconnects while the editor waits.
  const clock: Clock = {
    ...instantClock,
    sleep: async () => {
      selected = next.remote;
    },
  };
  const { ui, seen } = person({ confirm: true });
  await createOperations(
    () => selected,
    ui,
    clock,
    () =>
      selected
        ? undefined
        : { home: next.remote.home, name: "Home", state: "reconnecting" },
  ).restartHome();
  assert.deepEqual(serviceCalls(first.calls), ["homeassistant.restart"]);
  assert.deepEqual(seen.updates, [
    "Restart accepted. Waiting for Home (home.example) to come back…",
    "Reconnecting to Home (home.example)",
  ]);
  assert.equal(seen.notices[0]?.level, "info");
  assert.match(
    seen.notices[0]?.message ?? "",
    /restarted and VS Code is connected/,
  );
});

test("the waiting for a restart follows the real retry to its end", async () => {
  const live = recordingHome(() => ({})).remote;
  const steps: { remote?: Remote; state?: Away["state"] }[] = [
    { state: "reconnecting" },
    { state: "unanswered" },
    { remote: { ...live, starting: true } },
    { remote: live },
  ];
  let step: (typeof steps)[number] = {};
  const original = recordingHome(() => {
    step = steps.shift()!;
    return {};
  }).remote;
  step = { remote: original };
  const { ui, seen } = person({ confirm: true });
  await createOperations(
    () => step.remote,
    ui,
    {
      ...instantClock,
      sleep: async () => {
        step = steps.shift() ?? step;
      },
    },
    () =>
      step.state && { home: original.home, name: "Home", state: step.state },
  ).restartHome();
  assert.deepEqual(seen.updates, [
    "Restart accepted. Waiting for Home (home.example) to come back…",
    "Reconnecting to Home (home.example)",
    "Home (home.example) is not answering",
    "Home (home.example) is starting",
  ]);
  assert.equal(seen.notices.length, 1);
  assert.equal(seen.notices[0].level, "info");
});

test("a restart never says the home is back when it is not", async () => {
  for (const [state, starting, words] of [
    ["stopped", false, /not connected. Connect again from Spook/],
    ["unanswered", false, /has not come back yet. Spook keeps trying/],
    [undefined, true, /still starting/],
  ] as const) {
    let current: Remote | undefined;
    const { remote } = recordingHome(() => {
      current = starting ? { ...remote, starting } : undefined;
      return {};
    });
    current = remote;
    const { ui, seen } = person({ confirm: true });
    await createOperations(
      () => current,
      ui,
      instantClock,
      () => state && { home: remote.home, name: "Home", state },
    ).restartHome();
    assert.equal(seen.notices[0].level, "warning");
    assert.match(seen.notices[0].message, words);
    assert.doesNotMatch(seen.notices[0].message, /restarted/);
  }
});

test("a refused restart says Home Assistant kept running", async () => {
  const { remote } = recordingHome(() => {
    throw codedError("error");
  });
  const { ui, seen } = person({ confirm: true });
  await createOperations(() => remote, ui, instantClock).restartHome();
  assert.equal(seen.notices[0]?.level, "error");
  assert.match(seen.notices[0]?.message ?? "", /still running/);
});

test("a lost answer does not count a reconnect as a confirmed restart", async () => {
  const next = recordingHome();
  let selected: Remote | undefined;
  const first = recordingHome(() => {
    selected = next.remote;
    throw codedError("disconnected");
  });
  selected = first.remote;
  const { ui, seen } = person({ confirm: true });
  await createOperations(() => selected, ui, instantClock).restartHome();
  assert.deepEqual(seen.updates, [
    "Restart unconfirmed. Waiting for Home (home.example) to reconnect…",
  ]);
  assert.equal(seen.notices[0]?.level, "warning");
  assert.match(seen.notices[0]?.message ?? "", /never confirmed/);
});

test("a timeout with no disconnect never implies restart acceptance", async () => {
  const { remote } = recordingHome(() => {
    throw codedError("timeout");
  });
  const { ui, seen } = person({ confirm: true });
  await createOperations(() => remote, ui, instantClock).restartHome();
  assert.match(seen.updates[0], /Restart unconfirmed/);
  assert.equal(seen.notices[0].level, "warning");
  assert.match(
    seen.notices[0].message,
    /never confirmed.*connection stayed open/,
  );
});

for (const [operation, expected] of [
  ["checkServerConfig", /may still finish checking its configuration/],
  ["restartHome", /was asked to restart and may still be restarting/],
] as const) {
  test(`cancelling ${operation} stops waiting for a home that does not answer`, async () => {
    const cancel = new AbortController();
    const { remote } = recordingHome(({ type }) => {
      if (type === "get_services") return services;
      void setImmediate().then(() => cancel.abort());
      return new Promise(() => {});
    });
    const { ui, seen } = person({
      confirm: true,
      cancel,
    });

    await createOperations(() => remote, ui, instantClock)[operation]();
    assert.equal(seen.notices.length, 1);
    assert.equal(seen.notices[0].level, "info");
    assert.match(seen.notices[0].message, /^Stopped waiting/);
    assert.match(seen.notices[0].message, expected);
  });
}

test("only a reload cannot be cancelled", async () => {
  const { remote } = recordingHome(({ type }) =>
    type === "get_services" ? services : undefined,
  );
  const { ui, seen } = person({ pick: pickTarget("reload"), confirm: true });
  const { checkServerConfig, reloadHome } = createOperations(
    () => remote,
    ui,
    instantClock,
  );

  await checkServerConfig();
  await reloadHome();
  assert.deepEqual(seen.cancellable, [true, false]);
});

test("an answer that fails after cancelling is not reported on top of it", async () => {
  const cancel = new AbortController();
  const { remote } = recordingHome(async () => {
    cancel.abort();
    await setImmediate();
    throw codedError("error");
  });
  const { ui, seen } = person({ cancel });
  await createOperations(() => remote, ui, instantClock).checkServerConfig();
  await setImmediate();
  assert.equal(seen.notices.length, 1);
  assert.match(seen.notices[0].message, /^Stopped waiting/);
});

// Two reloads for saved files, and what the message about them is told.
async function reloadSaved(
  answer: (service: string) => unknown,
  names = ["automation.reload", "script.reload"],
) {
  const { remote, calls } = recordingHome(({ type, fields }) =>
    type === "get_services" ? services : answer(String(fields?.domain)),
  );
  const { ui, seen } = person({ confirm: true });
  const read: [string, boolean][] = [];
  ui.reloading = (target) => (done) => read.push([target.domain, done]);
  await createOperations(() => remote, ui, instantClock).reloadServices(names);
  return { calls: serviceCalls(calls), seen, read };
}

test("saved files reload after one confirmation that names each reload", async () => {
  const { calls, seen, read } = await reloadSaved(() => ({}));
  assert.deepEqual(calls, ["automation.reload", "script.reload"]);
  assert.equal(seen.confirmations.length, 1);
  assert.match(
    seen.confirmations[0].message,
    /automations and scripts on Home/i,
  );
  assert.equal(seen.notices.length, 1);
  assert.deepEqual(read, [
    ["automation", true],
    ["script", true],
  ]);
});

test("a lost answer never leads to the same reload again", async () => {
  for (const code of ["disconnected", "timeout"]) {
    const { calls, read } = await reloadSaved(() => {
      throw codedError(code);
    });
    assert.deepEqual(calls, ["automation.reload"]);
    assert.deepEqual(read, [["automation", true]]);
  }

  const refused = await reloadSaved(() => {
    throw codedError("unauthorized");
  });
  assert.deepEqual(refused.read, [["automation", false]]);
});

test("a reload for a saved file that is gone changes nothing", async () => {
  const { calls, seen } = await reloadSaved(
    () => ({}),
    ["automation.reload", "knx.reload"],
  );
  assert.deepEqual(calls, []);
  assert.match(seen.notices[0].message, /no longer offers/);
});

test("only an accepted restart is told as one", async () => {
  for (const [code, expected] of [
    [undefined, [true]],
    ["disconnected", [false]],
    ["error", []],
  ] as const) {
    const { remote } = recordingHome(() => {
      if (code) throw codedError(code);
      return {};
    });
    const { ui } = person({ confirm: true });
    const told: boolean[] = [];
    ui.restarting = (accepted) => told.push(accepted);
    await createOperations(() => remote, ui, instantClock).restartHome();
    assert.deepEqual(told, expected);
  }
});
