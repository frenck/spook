import assert from "node:assert/strict";
import test from "node:test";

import { reloadAll } from "../../../src/editor/operations/reloads.ts";
import {
  checkConfiguration,
  reload,
  reloadsOffered,
  restart,
} from "../../../src/editor/operations/services.ts";
import { fakeRemote, services } from "./fixtures.ts";

test("each operation is one call_service for its own service", async () => {
  const { remote, calls } = fakeRemote();
  await checkConfiguration(remote);
  await restart(remote);
  await reload(remote, reloadAll);
  assert.deepEqual(calls, [
    {
      type: "call_service",
      fields: { domain: "homeassistant", service: "check_config" },
    },
    {
      type: "call_service",
      fields: { domain: "homeassistant", service: "restart" },
    },
    {
      type: "call_service",
      fields: { domain: "homeassistant", service: "reload_all" },
    },
  ]);
});

test("no call can carry service data, a target or a response request", async () => {
  const { remote, calls } = fakeRemote();
  await restart(remote);
  assert.deepEqual(Object.keys(calls[0]?.fields ?? {}).sort(), [
    "domain",
    "service",
  ]);
});

test("the offered reloads come from get_services", async () => {
  const { remote, calls } = fakeRemote(() => services);
  const targets = await reloadsOffered(remote);
  assert.deepEqual(calls, [{ type: "get_services", fields: undefined }]);
  assert.ok(targets.some((target) => target.service === "reload_all"));
});
