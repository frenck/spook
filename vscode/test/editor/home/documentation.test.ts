import assert from "node:assert/strict";
import test from "node:test";
import { documentationUrl } from "../../../src/editor/home/documentation.ts";
import { homeData } from "../../../src/editor/home/home-data.ts";

test("only fixed HTTPS documentation destinations are accepted", () => {
  assert.equal(
    documentationUrl("/docs/automation/yaml/#variables"),
    "https://www.home-assistant.io/docs/automation/yaml/#variables",
  );
  assert.equal(documentationUrl("spook"), "https://spook.boo/");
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
