import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Policy } from "../../src/draft-preview/policy";

let load: (address: string) => void;

beforeEach(() => {
  class Observer {
    constructor(heard: (list: object) => void) {
      load = (name) => heard({ getEntries: () => [{ name }] });
    }

    public observe(): void {}
  }
  vi.stubGlobal("PerformanceObserver", Observer);
});

afterEach(() => {
  document.head.replaceChildren();
  vi.unstubAllGlobals();
});

const rule = () => document.head.querySelector("meta")?.content;
const of = (name: string) =>
  rule()!
    .split("; ")
    .find((one) => one.startsWith(`${name} `))!
    .split(" ")
    .slice(1);

it("lets through what the home used before, and nothing else", () => {
  const policy = new Policy(() => {});
  load("https://radar.example/tile/1.png?key=secret");
  load("data:image/png;base64,AAAA");
  const states = {
    "media_player.a": {
      attributes: { entity_picture: "https://art.example/cover.png" },
    },
    "light.a": { attributes: { entity_picture: "/api/image/1" } },
  };
  policy.start(
    ["https://cam.example:8443", "nonsense; script-src *", "https://a b"],
    {
      states,
      themes: { themes: { a: { x: "url(https://pic.example/bg.jpg)" } } },
    } as never,
    [{ url: "https://cdn.example/card.js" }],
  );
  expect(of("img-src")).toEqual([
    "'self'",
    "data:",
    "blob:",
    "https://brands.home-assistant.io",
    "https://demo.home-assistant.io",
    "https://tiles.versatiles.org",
    "https://cam.example:8443",
    "https://radar.example",
    "https://art.example",
    "https://pic.example",
    "https://cdn.example",
  ]);
  expect(of("connect-src")).toContain(`ws://${location.host}`);
  expect(rule()).not.toMatch(/secret|script-src|\*/);
});

it("goes on once, and hears what it stops", () => {
  const blocked = vi.fn();
  const policy = new Policy(blocked);
  const stopped = () =>
    document.dispatchEvent(new Event("securitypolicyviolation"));
  stopped();
  expect(blocked).not.toHaveBeenCalled();
  policy.start(["https://fonts.googleapis.com"], undefined, undefined);
  policy.start(["https://late.example"], undefined, undefined);
  expect(policy.isOn).toBe(true);
  expect(document.head.querySelectorAll("meta")).toHaveLength(1);
  expect(of("font-src")).toContain("https://fonts.gstatic.com");
  expect(of("font-src")).not.toContain("https://late.example");
  stopped();
  expect(blocked).toHaveBeenCalledOnce();
});
