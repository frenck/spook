import assert from "node:assert/strict";
import test from "node:test";

import {
  documentationUrl,
  inputDocumentation,
  platformPage,
} from "../../../src/editor/home/documentation.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";

test("only fixed HTTPS documentation destinations are accepted", () => {
  assert.equal(
    documentationUrl("/docs/automation/yaml/#variables"),
    "https://www.home-assistant.io/docs/automation/yaml/?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode#variables",
  );
  assert.equal(
    documentationUrl("spook"),
    "https://spook.boo/?utm_source=spook&utm_medium=referral&utm_campaign=spook_vscode",
  );
  for (const path of [
    null,
    1,
    "//example.org",
    "command:test",
    "/docs/../admin",
    "/docs/%2e%2e/test",
    "/docs/x?token=abc",
    "/docs/x)",
    "/docs/\\evil",
    "/docs/hello world",
  ])
    assert.equal(documentationUrl(path), undefined);
});

test("action links use advertised domains only and ignore untrusted manifest URLs", async () => {
  const integrations: unknown[] = [];
  const home = homeData(
    {
      async request<T>(type: string, args?: Record<string, unknown>) {
        if (type === "get_services")
          return {
            light: { turn_on: {}, custom: {} },
            demo: { evil: {} },
            spook: { run: {} },
          } as T;
        if (type === "frontend/get_translations")
          return {
            resources: { "component.light.services.turn_on.name": "Turn on" },
          } as T;
        const domain = args?.integration;
        integrations.push(domain);
        return {
          domain,
          documentation:
            domain === "light"
              ? "https://www.home-assistant.io/integrations/light/"
              : domain === "spook"
                ? "https://spook.boo"
                : "https://evil.example/",
        } as T;
      },
    },
    [],
    "en",
  );
  assert.equal(await home.actionDocs("private.draft"), undefined);
  assert.equal(
    await home.actionDocs("light.turn_on"),
    "/actions/light.turn_on/",
  );
  assert.equal(await home.actionDocs("light.custom"), "/integrations/light/");
  assert.equal(await home.actionDocs("demo.evil"), undefined);
  assert.equal(await home.actionDocs("spook.run"), "spook");
  assert.deepEqual(integrations, ["light", "demo", "spook"]);
});

test("documentation follows YAML input names on dedicated operation pages", () => {
  const light = "/actions/light.turn_on/";
  for (const key of ["brightness_pct", "rgb_color"])
    assert.equal(inputDocumentation(light, key), light + "#" + key);
  assert.equal(inputDocumentation(light, "rgbw_color"), light + "#rgbw-color");
  assert.equal(inputDocumentation(light, "bad/key"), light);
  assert.equal(inputDocumentation(light), light);
  assert.equal(inputDocumentation("spook", "name"), "spook");
  assert.equal(
    inputDocumentation("/integrations/script/", "name"),
    "/integrations/script/",
  );
  assert.equal(
    inputDocumentation(platformPage("trigger", "state"), "to"),
    "/triggers/state/#to",
  );
  assert.equal(
    inputDocumentation(platformPage("condition", "numeric_state"), "above"),
    "/conditions/numeric_state/#above",
  );
  assert.equal(
    platformPage("trigger", "light.turned_on", "/integrations/light/"),
    "/triggers/light.turned_on/",
  );
  assert.equal(platformPage("trigger", "custom.private"), undefined);
  assert.equal(platformPage("trigger", "zone"), undefined);
});
