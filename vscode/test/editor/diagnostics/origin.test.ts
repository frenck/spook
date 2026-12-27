import assert from "node:assert/strict";
import test from "node:test";

import { exceptionType } from "../../../src/editor/diagnostics/traceback.ts";
import { integrations, placed } from "./fixtures.ts";

const known = await integrations("gone");

function traceback(...files: string[]) {
  return [
    "Traceback (most recent call last):",
    ...files.map((file) => `  File "${file}", line 12, in update`),
    "KeyError: 'state'",
  ].join("\n");
}

const core = "/usr/src/homeassistant/homeassistant/";
const packages = "/usr/local/lib/python3.14/site-packages/";

// What Python writes when it crashes. Hue is in another thread.
function threads(crashed: string) {
  const other = core + "components/hue/bridge.py";
  return [
    "Fatal Python error: Segmentation fault",
    "",
    `Thread 0x01 (most recent call first):\n  File "${other}", line 1 in a`,
    "",
    `Current thread 0x02 (most recent call first):\n  File "${crashed}", line 2 in b`,
    "",
    `Thread 0x03 (most recent call first):\n  File "${other}", line 3 in c`,
  ].join("\n");
}

// What an entry says, and which integrations that leads to.
const entries: {
  what: string;
  logger?: string;
  message?: string;
  exception?: string;
  certainty: "sure" | "probably" | "unknown";
  from: string[];
}[] = [
  {
    what: "the logger is all there is",
    logger: "homeassistant.components.hue.light",
    certainty: "sure",
    from: ["hue"],
  },
  {
    what: "a part of Home Assistant logs what an integration does wrong",
    logger: "homeassistant.helpers.entity",
    exception: traceback(
      core + "helpers/entity.py",
      core + "components/sensor/__init__.py",
      "/config/custom_components/foo/sensor.py",
    ),
    certainty: "sure",
    from: ["foo, custom"],
  },
  {
    what: "a chained exception starts in the same integration",
    logger: "homeassistant.config_entries",
    exception:
      traceback(core + "components/hue/bridge.py", packages + "x/a.py") +
      "\n\nThe above exception was the direct cause of the following exception:\n\n" +
      traceback(core + "config_entries.py", core + "components/hue/hub.py"),
    certainty: "sure",
    from: ["hue"],
  },
  {
    what: "a custom copy is not the built-in one",
    logger: "homeassistant.config_entries",
    exception: traceback("/config/custom_components/hue/__init__.py"),
    certainty: "sure",
    from: ["hue, custom, replaces"],
  },
  {
    what: "a custom copy that the home knows, by its logger only",
    logger: "homeassistant.components.eufy",
    certainty: "sure",
    from: ["eufy, custom, replaces"],
  },
  {
    what: "two custom ones, the nearest to the line that broke first",
    logger: "homeassistant.helpers.entity",
    exception: traceback(
      "/config/custom_components/bar/sensor.py",
      "/config/custom_components/foo/sensor.py",
    ),
    certainty: "probably",
    from: ["foo, custom", "bar, custom"],
  },
  {
    what: "a custom one that uses a built-in one comes first",
    logger: "homeassistant.components.mqtt.client",
    exception: traceback("/config/custom_components/foo/sensor.py"),
    certainty: "probably",
    from: ["foo, custom", "mqtt"],
  },
  {
    what: "a library that one integration uses",
    logger: "aiohue.v2.controllers",
    certainty: "probably",
    from: ["hue"],
  },
  {
    what: "a library in the traceback",
    logger: "asyncio",
    exception: traceback(packages + "aiohue/v2/client.py"),
    certainty: "probably",
    from: ["hue"],
  },
  {
    what: "a library that two integrations use",
    logger: "zeep.transports",
    certainty: "unknown",
    from: [],
  },
  {
    what: "the traceback is in the message",
    logger: "homeassistant.util.logging",
    message:
      "Exception in message_received when handling msg\n" +
      traceback("/config/custom_components/foo/__init__.py"),
    certainty: "sure",
    from: ["foo, custom"],
  },
  {
    what: "a folder with a dash is not a domain",
    logger: "homeassistant.helpers.entity",
    exception: traceback(
      "/config/custom_components/foo-main/custom_components/bar/sensor.py",
    ),
    certainty: "sure",
    from: ["bar, custom"],
  },
  {
    what: "it broke in a custom one with a folder that says nothing",
    logger: "homeassistant.helpers.entity",
    exception: traceback(
      core + "components/hue/light.py",
      "/config/custom_components/foo-main/sensor.py",
    ),
    certainty: "probably",
    from: ["hue"],
  },
  {
    what: "a library does not say which folder it was",
    logger: "aiohue",
    exception: traceback("/config/custom_components/foo-main/sensor.py"),
    certainty: "unknown",
    from: [],
  },
  {
    what: "what other threads were doing says nothing",
    logger: "asyncio",
    exception: threads(packages + "x/a.py"),
    certainty: "unknown",
    from: [],
  },
  {
    what: "the thread that crashed does say something",
    logger: "asyncio",
    exception: threads("/config/custom_components/foo/sensor.py"),
    certainty: "sure",
    from: ["foo, custom"],
  },
  {
    what: "a sentence of Home Assistant names it",
    logger: "homeassistant.config_entries",
    message: "Error setting up entry Canal House for hue",
    certainty: "sure",
    from: ["hue"],
  },
  {
    what: "what others are built on is never where it comes from",
    logger: "homeassistant.components.sensor",
    exception: traceback(core + "components/http/view.py"),
    certainty: "unknown",
    from: [],
  },
  {
    what: "a custom one that the home does not know",
    logger: "custom_components.gone.sensor",
    certainty: "sure",
    from: ["gone, custom"],
  },
  {
    what: "nothing says where it comes from",
    logger: "asyncio",
    message: "Task was destroyed but it is pending!",
    certainty: "unknown",
    from: [],
  },
];

for (const { what, certainty, from, ...entry } of entries)
  test("where it comes from: " + what, () => {
    const [{ origin }] = placed(
      [
        {
          name: entry.logger,
          message: [entry.message ?? "It broke"],
          exception: entry.exception ?? "",
        },
      ],
      known,
    );
    assert.deepEqual(
      origin?.integrations.map(({ domain, custom, replacesBuiltIn }) =>
        [domain, custom && "custom", replacesBuiltIn && "replaces"]
          .filter(Boolean)
          .join(", "),
      ),
      from,
    );
    assert.equal(origin.certainty, certainty);
  });

test("the end of a long traceback still says where it comes from", () => {
  const between = Array.from({ length: 400 }, () => packages + "x/loop.py");
  const [entry] = placed(
    [
      {
        name: "asyncio",
        message: ["x".repeat(3000)],
        exception: traceback(
          packages + "x/a.py",
          ...between,
          "/config/custom_components/foo/sensor.py",
          ...between,
        ),
      },
    ],
    known,
  );
  assert.doesNotMatch(entry.exception, /custom_components/);
  assert.equal(entry.integration, "foo");
  // Every frame is there, or counted.
  const [, leftOut] = /^ {2}… (\d+) frames left out$/m.exec(entry.exception)!;
  assert.equal(
    entry.exception.split('  File "').length - 1 + Number(leftOut),
    802,
  );
  assert.equal(entry.raised, "KeyError");
});

test("a traceback in the message moves to where a traceback belongs", () => {
  const broken = traceback("/config/custom_components/foo/__init__.py");
  const [callback, bare] = placed(
    ["Exception in update\n" + broken, broken].map((message) => ({
      name: "homeassistant.util.logging",
      message: [message],
      exception: "",
    })),
    known,
  );
  assert.deepEqual(callback.messages, ["Exception in update"]);
  assert.equal(callback.exception, broken);
  assert.deepEqual(bare.messages, ["KeyError: 'state'"]);
});

test("the tree names an integration only when that is sure", () => {
  const items = [
    { name: "homeassistant.helpers.entity", message: ["It broke"] },
    { name: "aiohue.v2", message: ["It broke"] },
    {
      name: "homeassistant.config_entries",
      message: ["Error setting up entry Canal House for hue"],
    },
    { name: "custom_components.foo.sensor", message: ["It broke"] },
  ];
  assert.deepEqual(
    placed(items, known)!.map((entry) => entry.integration),
    [undefined, undefined, "hue", "foo"],
  );
  // Without the integrations of the home, the logger is all there is.
  const alone = placed(items);
  assert.deepEqual(
    alone.map((entry) => entry.integration),
    [undefined, undefined, undefined, "foo"],
  );
  assert.ok(alone.every((entry) => !entry.origin));
});

test("the type of an exception, and never what it says", () => {
  const ends = {
    "KeyError: 'state'": "KeyError",
    "aiohttp.client_exceptions.ClientError: 10.0.0.1": "ClientError",
    "_frozen_importlib._DeadlockError: deadlock": "_DeadlockError",
    StopIteration: "StopIteration",
    "something else": undefined,
    // A note under an exception can have the name of something in the home.
    "socket.gaierror: [Errno 8] not known\nKitchenCam: no": undefined,
    "KeyError: 1\nKitchenCam: failed to resolve": "KeyError",
  };
  for (const [end, type] of Object.entries(ends))
    assert.equal(
      exceptionType(traceback("a.py").replace("KeyError: 'state'", end)),
      type,
    );
  for (const text of ["", "KitchenCam: failed to resolve"])
    assert.equal(exceptionType(text), undefined);
  // The last one is what a report is about.
  assert.equal(
    exceptionType(
      traceback("a.py") + "\n\nDuring handling:\n\n" + traceback("b.py") + "x",
    ),
    "KeyError",
  );
});
