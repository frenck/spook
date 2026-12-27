import assert from "node:assert/strict";
import test from "node:test";

import type { InputBoxOptions, QuickPickItem } from "vscode";

import { fakeVscode } from "../fake-vscode.ts";

const { window } = fakeVscode();

const { addressProblem, homeAddresses, manualAddress } =
  await import("../../src/connection/address.ts");

const home = "http://homeassistant.local:8123/";

test("an address without a scheme gets the one that fits the place it names", () => {
  for (const [typed, used] of [
    ["homeassistant.local:8123", home],
    ["  homeassistant.local:8123  ", home],
    ["HomeAssistant.local:8123", home],
    ["homeassistant.local", "http://homeassistant.local/"],
    ["192.168.1.10:8123", "http://192.168.1.10:8123/"],
    ["10.0.0.4:8123", "http://10.0.0.4:8123/"],
    ["172.16.0.4", "http://172.16.0.4/"],
    ["homeassistant:8123", "http://homeassistant:8123/"],
    ["homeassistant", "http://homeassistant/"],
    ["localhost:8123", "http://localhost:8123/"],
    ["[::1]:8123", "http://[::1]:8123/"],
    ["100.101.102.103:8123", "http://100.101.102.103:8123/"],
    ["[fd7a:115c:a1e0::1]:8123", "http://[fd7a:115c:a1e0::1]:8123/"],
    ["homeassistant.lan:8123", "http://homeassistant.lan:8123/"],
    // Without a port, Tailscale has it on HTTPS.
    ["ha.tail1234.ts.net:8123", "http://ha.tail1234.ts.net:8123/"],
    ["ha.tail1234.ts.net", "https://ha.tail1234.ts.net/"],
    ["home.example", "https://home.example/"],
    ["home.example:8123", "https://home.example:8123/"],
    // Public addresses, however local they look.
    ["172.32.0.4:8123", "https://172.32.0.4:8123/"],
    ["93.184.215.14:8123", "https://93.184.215.14:8123/"],
    ["localhost.example.org", "https://localhost.example.org/"],
    ["homeassistant.:8123", "https://homeassistant.:8123/"],
    [
      "homeassistant.local.example.org",
      "https://homeassistant.local.example.org/",
    ],
    // What somebody typed themselves stays.
    ["https://homeassistant.local:8123", "https://homeassistant.local:8123/"],
    ["HTTP://homeassistant.local:8123", home],
  ])
    assert.deepEqual(homeAddresses(typed), [used], typed);
});

test("a pasted page offers its home first, and the path as it is", () => {
  for (const [typed, ...used] of [
    [home + "lovelace/0", home, home + "lovelace/0/"],
    [home + "my-dashboard/0", home, home + "my-dashboard/0/"],
    [
      "homeassistant.local:8123/config/automation/edit/1",
      home,
      home + "config/automation/edit/1/",
    ],
    [
      "https://example.org/cabin/lovelace/0",
      "https://example.org/cabin/",
      "https://example.org/cabin/lovelace/0/",
    ],
    [
      "https://example.org/cabin",
      "https://example.org/",
      "https://example.org/cabin/",
    ],
  ])
    assert.deepEqual(homeAddresses(typed), used, typed);

  // A search and a fragment never travel along, as they can be private.
  assert.deepEqual(homeAddresses(home + "?auth_callback=1&code=private#x"), [
    home,
  ]);
  assert.deepEqual(homeAddresses(home + "lovelace/0?edit=1"), [
    home,
    home + "lovelace/0/",
  ]);
});

test("every form of input goes through the guards of a home address", () => {
  for (const address of [
    "",
    " ",
    "http://example.org",
    "http://example.org/lovelace/0",
    "http://localhost.example.org",
    "http://ai.",
    "user:secret@homeassistant.local:8123",
    "http://user:secret@homeassistant.local:8123/lovelace/0",
    "https://user@example.org",
    "file:///config",
    "javascript:alert(1)",
    "vscode://frenck.spook/open",
    "ws://homeassistant.local:8123",
    "https://[private",
    "home assistant",
  ]) {
    assert.throws(() => homeAddresses(address), address);
    assert.match(
      addressProblem(address, "desktop") ?? "",
      /^Enter the address/,
    );
  }

  for (const address of [
    home + "api/hassio_ingress/private-value/",
    "homeassistant.local:8123/api/hassio_ingress/private-value",
    "example.org/proxy/api%252Fhassio_ingress%252Fprivate-value?x=1",
  ]) {
    const problem = addressProblem(address, "desktop") ?? "";
    assert.match(problem, /ingress/);
    assert.doesNotMatch(problem, /private-value/);
  }
});

test("the web editor needs HTTPS or a loopback address, and says so", () => {
  for (const address of [
    "homeassistant.local:8123",
    "http://homeassistant:8123/lovelace/0",
    "192.168.1.10:8123",
    "100.101.102.103:8123",
  ])
    assert.equal(
      addressProblem(address, "web"),
      "The web editor needs an HTTPS address, like the one of Home Assistant Link. Without HTTPS, use VS Code on your computer.",
    );
  for (const address of [
    "localhost:8123",
    "http://127.0.0.1:8123",
    "home.example",
    "https://homeassistant.local:8123",
  ])
    assert.equal(addressProblem(address, "web"), undefined);
  assert.match(addressProblem("http://home.example", "web")!, /HTTPS/);

  // The app is in a container, where a loopback address is the container.
  for (const address of ["homeassistant.local:8123", "localhost:8123"])
    assert.match(addressProblem(address, "studio")!, /Studio.*HTTPS/);
  assert.equal(addressProblem("home.example", "studio"), undefined);
});

test("the input says what will be used, and only a path asks a question", async () => {
  let typed: string | undefined = "homeassistant.local:8123";
  let options!: InputBoxOptions;
  let offered: string[] = [];
  let choose = 0;
  window.showInputBox = async (value: InputBoxOptions) => {
    options = value;
    return typed;
  };
  window.showQuickPick = async (items: QuickPickItem[]) => {
    offered = items.map(({ label }) => label);
    return items[choose];
  };

  assert.equal(await manualAddress("typed before", "desktop"), home);
  assert.equal(options.value, "typed before");
  assert.deepEqual(offered, []);
  assert.deepEqual(options.validateInput?.(typed), {
    message: "Connects to " + home,
    severity: 1,
  });
  assert.equal(typeof options.validateInput?.(""), "string");

  typed = "https://example.org/cabin";
  assert.equal(await manualAddress("", "desktop"), "https://example.org/");
  assert.deepEqual(offered, [
    "https://example.org/",
    "https://example.org/cabin/",
  ]);
  choose = 1;
  assert.equal(
    await manualAddress("", "desktop"),
    "https://example.org/cabin/",
  );
  choose = 2;
  assert.equal(await manualAddress("", "desktop"), undefined);

  typed = undefined;
  assert.equal(await manualAddress("", "desktop"), undefined);
});
