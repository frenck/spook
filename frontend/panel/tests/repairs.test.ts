import type { SpookIssueOwner } from "@spook/shared/websocket/issues-owners";
import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  homeAssistant,
  issue,
  mountPanel,
  problemsAnswer,
} from "./home-assistant";

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const titles = (
  wrapper: { findAll: (selector: string) => { text(): string }[] },
  selector: string,
) => wrapper.findAll(`${selector} [data-title]`).map((title) => title.text());

describe("the repairs", () => {
  it("lists Spook's open issues, worst first, with their titles", async () => {
    const { hass } = homeAssistant([
      issue({ issue_id: "warning", translation_key: "a_warning" }),
      issue({
        issue_id: "error",
        severity: "error",
        translation_key: "an_error",
      }),
      issue({ issue_id: "hue", domain: "hue", translation_key: "not_ours" }),
      issue({ issue_id: "user_1", translation_key: "user_issue" }),
    ]);

    const { wrapper } = await mountPanel(hass, "/repairs");

    expect(titles(wrapper, "")).toEqual([
      '<component.spook.issues.an_error.title {"automation":"Lights"}>',
      '<component.spook.issues.a_warning.title {"automation":"Lights"}>',
    ]);
  });

  it("says how old an issue is", async () => {
    vi.useFakeTimers({
      now: new Date("2026-11-28T08:00:00+00:00"),
      toFake: ["Date"],
    });
    const { hass } = homeAssistant([issue()]);

    const { wrapper } = await mountPanel(hass, "/repairs");

    expect(wrapper.find("[data-issue] time").text()).toBe("3 days ago");
  });

  it("ignores an issue, and lists it as ignored", async () => {
    const { hass, callWS } = homeAssistant([issue()]);
    const { wrapper } = await mountPanel(hass, "/repairs");

    const ignore = wrapper
      .findAll("[data-issue] button")
      .find((button) => button.text().includes("repairs.ignore"));
    await ignore!.trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "repairs/ignore_issue",
      domain: "spook",
      issue_id: issue().issue_id,
      ignore: true,
    });
    expect(wrapper.find("[data-empty]").exists()).toBe(true);
    expect(wrapper.findAll("[data-ignored] [data-issue]")).toHaveLength(1);
  });

  it("takes an ignore back", async () => {
    const { hass, callWS } = homeAssistant([
      issue({ ignored: true, dismissed_version: "2026.12.0" }),
    ]);
    const { wrapper } = await mountPanel(hass, "/repairs");

    const undo = wrapper
      .findAll("[data-ignored] [data-issue] button")
      .find((button) => button.text().includes("repairs.undo"));
    await undo!.trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "repairs/ignore_issue",
      domain: "spook",
      issue_id: issue().issue_id,
      ignore: false,
    });
    expect(wrapper.find("[data-ignored]").exists()).toBe(false);
    expect(wrapper.findAll("[data-issue]")).toHaveLength(1);
  });

  it("sends fixing to Home Assistant's own Repairs", async () => {
    const navigate = vi.fn();
    const parent = { customPanel: { navigate } } as unknown as Window;
    vi.spyOn(window, "parent", "get").mockReturnValue(
      parent as Window & typeof globalThis,
    );
    const { hass } = homeAssistant([issue()]);
    const { wrapper } = await mountPanel(hass, "/repairs");

    const fix = wrapper.find('[data-issue] a[href^="/config/repairs"]');
    await fix.trigger("click");

    expect(navigate).toHaveBeenCalledExactlyOnceWith(
      "/config/repairs?historyBack=1",
    );
    vi.restoreAllMocks();
  });

  it("shows the ghost when nothing is open", async () => {
    const { hass } = homeAssistant();

    const { wrapper } = await mountPanel(hass, "/repairs");

    expect(
      wrapper.find("[data-empty] svg.spook-ghost").attributes("data-mood"),
    ).toBe("happy");
  });

  it("stops following the issues when it goes", async () => {
    const { hass, fireIssueRegistryUpdated, callWS } = homeAssistant();
    const { wrapper } = await mountPanel(hass, "/repairs");
    const calls = callWS.mock.calls.length;

    wrapper.unmount();
    fireIssueRegistryUpdated();
    await flushPromises();

    expect(callWS.mock.calls.length).toBe(calls);
  });
});

describe("keeping what an issue is about out", () => {
  const AUTOMATION_ISSUE = issue().issue_id;

  // Unmounted after each test: a toast closes itself on a timer, and one
  // still up when the test environment goes would close into nothing.
  const mounted: { unmount(): void }[] = [];
  afterEach(() => {
    for (const wrapper of mounted.splice(0)) {
      wrapper.unmount();
    }
  });

  const mount = async (hass: Parameters<typeof mountPanel>[0]) => {
    const result = await mountPanel(hass, "/repairs");
    mounted.push(result.wrapper);
    return result;
  };

  const withOwner = (
    owner: SpookIssueOwner = { kind: "entity", thing_id: "automation.lights" },
  ) => {
    const home = homeAssistant([issue()]);
    home.state.owners = { [AUTOMATION_ISSUE]: owner };
    return home;
  };

  const keepOutButton = (wrapper: {
    find: (selector: string) => {
      exists(): boolean;
      text(): string;
      trigger(event: string): Promise<void>;
      find: (selector: string) => { text(): string; classes(): string[] };
    };
  }) => wrapper.find("[data-issue] [data-keep-this-out]");

  it("offers to keep the thing out, by the name it has", async () => {
    const { hass } = withOwner();
    hass.states = {
      "automation.lights": {
        entity_id: "automation.lights",
        state: "on",
        attributes: { friendly_name: "Hallway lights" },
        last_changed: "",
        last_updated: "",
      },
    };

    const { wrapper } = await mount(hass);

    const owner = keepOutButton(wrapper).find("[data-owner]");
    expect(owner.text()).toBe("Hallway lights");
    expect(owner.classes()).not.toContain("font-mono");
  });

  it("goes by the ID, in mono, for a thing without a name", async () => {
    const { hass } = withOwner({ kind: "entity", thing_id: "alert.door" });

    const { wrapper } = await mount(hass);

    const owner = keepOutButton(wrapper).find("[data-owner]");
    expect(owner.text()).toBe("alert.door");
    expect(owner.classes()).toContain("font-mono");
  });

  it("calls the files straight in www what they are", async () => {
    const { hass } = withOwner({ kind: "www_folder", thing_id: "." });

    const { wrapper } = await mount(hass);

    expect(keepOutButton(wrapper).find("[data-owner]").text()).toBe(
      "<component.spook.config_panel.repairs.www_root>",
    );
  });

  it("names a config entry by its title", async () => {
    const { hass, state } = withOwner({
      kind: "config_entry",
      thing_id: "01JGHOST",
    });
    state.configEntries = [
      { entry_id: "01JGHOST", domain: "template", title: "Spooky sensor" },
    ];

    const { wrapper } = await mount(hass);

    expect(keepOutButton(wrapper).find("[data-owner]").text()).toBe(
      "Spooky sensor",
    );
  });

  it("offers nothing for an issue with nothing to keep out", async () => {
    const { hass } = homeAssistant([issue()]);

    const { wrapper } = await mount(hass);

    expect(wrapper.find("[data-issue]").exists()).toBe(true);
    expect(keepOutButton(wrapper).exists()).toBe(false);
  });

  it("offers nothing while Spook cannot say", async () => {
    const { hass, state } = withOwner();
    state.refuseOwners = { code: "not_set_up", message: "Not yet" };

    const { wrapper } = await mount(hass);

    expect(wrapper.find("[data-issue]").exists()).toBe(true);
    expect(keepOutButton(wrapper).exists()).toBe(false);
  });

  it("keeps the one thing out, and waits for the issue to go", async () => {
    const { hass, callWS, state, fireIssueRegistryUpdated } = withOwner();
    const { wrapper } = await mount(hass);

    await keepOutButton(wrapper).trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/exclusions/add",
      kind: "entity",
      thing_id: "automation.lights",
    });
    expect(wrapper.find("[data-issue] [data-kept-out]").exists()).toBe(true);
    expect(keepOutButton(wrapper).exists()).toBe(false);

    // Spook looked again: the issue went.
    state.issues = [];
    state.owners = {};
    fireIssueRegistryUpdated();
    await flushPromises();

    expect(wrapper.find("[data-issue]").exists()).toBe(false);
    expect(wrapper.find("[data-empty]").exists()).toBe(true);
  });

  it("takes it back before the issue went", async () => {
    const { hass, callWS } = withOwner();
    const { wrapper } = await mount(hass);
    await keepOutButton(wrapper).trigger("click");
    await flushPromises();

    await wrapper.find("[data-issue] [data-let-back-in]").trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({
      type: "spook/exclusions/remove",
      kind: "entity",
      thing_id: "automation.lights",
    });
    expect(wrapper.find("[data-issue] [data-kept-out]").exists()).toBe(false);
    expect(keepOutButton(wrapper).exists()).toBe(true);
  });

  it("keeps what it kept out when Spook cannot say for a moment", async () => {
    const { hass, state, fireIssueRegistryUpdated } = withOwner();
    const { wrapper } = await mount(hass);
    await keepOutButton(wrapper).trigger("click");
    await flushPromises();

    // The issue is still up, and this time asking what it is about fails.
    state.refuseOwners = { code: "unknown_error", message: "Not now" };
    fireIssueRegistryUpdated();
    await flushPromises();

    expect(wrapper.find("[data-issue] [data-kept-out]").exists()).toBe(true);
    expect(wrapper.find("[data-issue] [data-let-back-in]").exists()).toBe(true);
  });

  const removesOf = (callWS: { mock: { calls: unknown[][] } }) =>
    callWS.mock.calls.filter(
      ([message]) =>
        (message as { type: string }).type === "spook/exclusions/remove",
    );

  it("lets two changes to one thing land in turn, also from the toast", async () => {
    const { hass, callWS, holdChanges } = withOwner();
    const { wrapper } = await mount(hass);
    await keepOutButton(wrapper).trigger("click");
    await flushPromises();

    // The toast shows a moment later, in its own corner of the page. The
    // newest one: toasts of the tests before can still be up.
    const toastUndo = await vi.waitFor(() => {
      const button = [...document.body.querySelectorAll("button")]
        .reverse()
        .find(
          (candidate) =>
            !candidate.hasAttribute("data-let-back-in") &&
            candidate.textContent?.includes("repairs.undo"),
        );
      expect(button).toBeDefined();
      return button!;
    });

    // The undo from the toast is on its way, and does not arrive yet.
    const release = holdChanges();
    toastUndo.click();
    await flushPromises();
    expect(removesOf(callWS)).toHaveLength(1);

    // The one from the row waits for it, instead of running beside it.
    await wrapper.find("[data-issue] [data-let-back-in]").trigger("click");
    await flushPromises();
    expect(removesOf(callWS)).toHaveLength(1);

    release();
    await flushPromises();
    expect(removesOf(callWS)).toHaveLength(2);
  });

  it("lets an undo from the toast reach the page that came after it", async () => {
    const { hass } = withOwner();
    const first = await mount(hass);
    await keepOutButton(first.wrapper).trigger("click");
    await flushPromises();
    const toastUndo = await vi.waitFor(() => {
      const button = [...document.body.querySelectorAll("button")]
        .reverse()
        .find(
          (candidate) =>
            !candidate.hasAttribute("data-let-back-in") &&
            candidate.textContent?.includes("repairs.undo"),
        );
      expect(button).toBeDefined();
      return button!;
    });

    // Off to another page and back: a new Repairs page, the toast stays.
    first.wrapper.unmount();
    const { wrapper } = await mount(hass);
    expect(wrapper.find("[data-issue] [data-kept-out]").exists()).toBe(true);

    toastUndo.click();
    await flushPromises();

    expect(wrapper.find("[data-issue] [data-kept-out]").exists()).toBe(false);
    expect(keepOutButton(wrapper).exists()).toBe(true);
  });

  it("lets the Exclusions page hear about an undo from the toast", async () => {
    const { hass } = withOwner();
    const { wrapper, router } = await mount(hass);
    await keepOutButton(wrapper).trigger("click");
    await flushPromises();
    const toastUndo = await vi.waitFor(() => {
      const button = [...document.body.querySelectorAll("button")]
        .reverse()
        .find(
          (candidate) =>
            !candidate.hasAttribute("data-let-back-in") &&
            candidate.textContent?.includes("repairs.undo"),
        );
      expect(button).toBeDefined();
      return button!;
    });

    await router.push("/exclusions");
    await flushPromises();
    const thing = '[data-thing="automation.lights"]';
    expect(wrapper.find(thing).exists()).toBe(true);

    toastUndo.click();
    await flushPromises();

    await vi.waitFor(() => expect(wrapper.find(thing).exists()).toBe(false));
  });

  it("forgets what was kept out once it is off the list elsewhere", async () => {
    const { hass, state } = withOwner();
    const first = await mount(hass);
    await keepOutButton(first.wrapper).trigger("click");
    await flushPromises();
    expect(state.exclusions.excluded.entities).toContain("automation.lights");

    // Off to the Exclusions page, where it comes off the list again.
    first.wrapper.unmount();
    state.exclusions.excluded.entities = [];

    // Back on Repairs, with the issue still up: it can be kept out again.
    const { wrapper } = await mount(hass);
    expect(wrapper.find("[data-issue] [data-kept-out]").exists()).toBe(false);
    expect(keepOutButton(wrapper).exists()).toBe(true);
  });

  it("does not let one thing wait for another", async () => {
    const lights = issue();
    const door = issue({ issue_id: "door", translation_key: "door" });
    const { hass, state, callWS, holdChanges } = homeAssistant([lights, door]);
    state.owners = {
      [lights.issue_id]: { kind: "entity", thing_id: "automation.lights" },
      [door.issue_id]: { kind: "entity", thing_id: "automation.door" },
    };
    const { wrapper } = await mount(hass);
    const buttons = () => wrapper.findAll("[data-issue] [data-keep-this-out]");
    await buttons()[0]!.trigger("click");
    await flushPromises();

    // The door is on its way, and does not arrive yet.
    const release = holdChanges();
    await buttons()[0]!.trigger("click");
    await flushPromises();

    // Taking the lights back goes straight away all the same.
    await wrapper.find("[data-issue] [data-let-back-in]").trigger("click");
    await flushPromises();
    expect(removesOf(callWS)).toHaveLength(1);

    release();
    await flushPromises();
  });

  it("says so when Home Assistant does not take it", async () => {
    const { hass, state } = withOwner();
    state.refuseChange = { code: "unknown_error", message: "No" };
    const { wrapper } = await mount(hass);

    await keepOutButton(wrapper).trigger("click");
    await flushPromises();

    expect(wrapper.find("[data-issue] [data-kept-out]").exists()).toBe(false);
    expect(document.body.textContent).toContain("repairs.failed");
  });
});

describe("the issues of one rule", () => {
  const ISSUES = [
    issue({ issue_id: "a_warning_one", translation_key: "a_warning" }),
    issue({
      issue_id: "another_warning_two",
      translation_key: "another_warning",
    }),
    issue({
      issue_id: "a_warning_three",
      translation_key: "a_warning",
      ignored: true,
      dismissed_version: "2026.12.0",
    }),
    issue({
      issue_id: "another_warning_four",
      translation_key: "another_warning",
      ignored: true,
      dismissed_version: "2026.12.0",
    }),
  ];

  it("shows only what that rule found, open and ignored", async () => {
    const { hass } = homeAssistant(ISSUES);

    const { wrapper } = await mountPanel(hass, "/repairs?rule=a_warning");

    expect(titles(wrapper, "")).toEqual([
      '<component.spook.issues.a_warning.title {"automation":"Lights"}>',
      '<component.spook.issues.a_warning.title {"automation":"Lights"}>',
    ]);
    expect(wrapper.find("[data-only-rule]").text()).toContain(
      '<component.spook.config_panel.rule_filter.only {"name":"<component.spook.config_panel.rules.a_warning.name>"}>',
    );
  });

  it("knows a finding by its rule, also when it is worded differently", async () => {
    const { hass } = homeAssistant([
      ...ISSUES,
      issue({ issue_id: "a_warning_yaml", translation_key: "a_warning_yaml" }),
    ]);

    const { wrapper } = await mountPanel(hass, "/repairs?rule=a_warning");

    expect(titles(wrapper, "")).toContain(
      '<component.spook.issues.a_warning_yaml.title {"automation":"Lights"}>',
    );
    expect(titles(wrapper, "")).toHaveLength(3);
  });

  it("leads back to every repair", async () => {
    const { hass } = homeAssistant(ISSUES);
    const { wrapper, router } = await mountPanel(
      hass,
      "/repairs?rule=a_warning",
    );

    await wrapper.find("[data-only-rule-clear]").trigger("click");
    await flushPromises();

    expect(router.currentRoute.value.fullPath).toBe("/repairs/findings");
    expect(wrapper.find("[data-only-rule]").exists()).toBe(false);
    expect(titles(wrapper, "")).toHaveLength(4);
  });
});

describe("Show in X-ray", () => {
  const KEY = `spook.${issue().issue_id}`;

  /** Problems says the issue sits in the hallway. */
  const placed = (issues = [issue()]) => {
    const fake = homeAssistant(issues);
    fake.state.xrayProblems = problemsAnswer({
      repairs: {
        [KEY]: {
          domain: "spook",
          issue_id: issue().issue_id,
          spook: true,
          issue_domain: "automation",
          severity: "warning",
          translation_key: null,
          placeholders: {},
          created: "2026-11-25T08:00:00+00:00",
          placed_by: "named",
          owner: { kind: "entity", id: "group.hall" },
          names: [],
          gone: [],
          devices: [],
          areas: ["hallway"],
          floors: [],
          link: "/config/repairs",
        },
      },
    });
    return fake;
  };
  const problemAsks = (fake: ReturnType<typeof homeAssistant>) =>
    fake.callWS.mock.calls.filter(
      ([message]) => message.type === "spook/xray/problems",
    );

  it("leads a repair X-ray has a page for there, as a link, asking Problems once", async () => {
    const fake = placed();
    const { wrapper } = await mountPanel(fake.hass, "/repairs");

    const link = wrapper.find("[data-show-in-xray]");
    expect(link.element.tagName).toBe("A");
    expect(link.attributes("href")).toContain(
      `/xray/area/hallway?lens=problems&repair=${KEY}`,
    );
    expect(problemAsks(fake)).toEqual([[{ type: "spook/xray/problems" }]]);
  });

  it("offers nothing for a repair X-ray has no page for", async () => {
    const fake = placed();
    fake.state.xrayProblems = problemsAnswer();
    const { wrapper } = await mountPanel(fake.hass, "/repairs");

    expect(wrapper.find("[data-issue]").exists()).toBe(true);
    expect(wrapper.find("[data-show-in-xray]").exists()).toBe(false);
  });

  it("says when it could not read where X-ray leads, keeps the repairs, and tries again", async () => {
    const fake = placed();
    fake.state.refuseXrayProblems = { code: "unknown_error", message: "Nope" };
    const { wrapper } = await mountPanel(fake.hass, "/repairs");

    const failed = wrapper.find("[data-xray-paths-problem]");
    expect(failed.text()).toContain("xray.from_repair.paths_failed");
    expect(wrapper.find("[data-issue]").exists()).toBe(true);

    fake.state.refuseXrayProblems = undefined;
    await failed.find("[data-xray-retry]").trigger("click");
    await flushPromises();

    expect(wrapper.find("[data-xray-paths-problem]").exists()).toBe(false);
    expect(wrapper.find("[data-show-in-xray]").exists()).toBe(true);
  });

  it("asks Problems nothing without an open repair", async () => {
    const fake = placed([]);
    await mountPanel(fake.hass, "/repairs");

    expect(problemAsks(fake)).toHaveLength(0);
  });

  it("marks the row it came back to from X-ray", async () => {
    const fake = placed([
      issue(),
      issue({ issue_id: "other", translation_key: "other" }),
    ]);
    const { wrapper } = await mountPanel(
      fake.hass,
      `/repairs/findings?repair=${KEY}`,
    );

    const marked = wrapper.findAll("[data-issue][data-came-back]");
    expect(marked).toHaveLength(1);
    expect(marked[0]!.find("[data-show-in-xray]").exists()).toBe(true);
  });

  it("brings the row into view once more when its way into X-ray arrives", async () => {
    // Without scroll anchoring, as in Safari on iOS 26, the links that
    // arrive above it would push the row out of view.
    const seen: boolean[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      seen.push(this.querySelector("[data-show-in-xray]") !== null);
    };
    onTestFinished(() => {
      Element.prototype.scrollIntoView = original;
    });
    const fake = placed();
    await mountPanel(fake.hass, `/repairs/findings?repair=${KEY}`);
    await flushPromises();

    expect(seen[seen.length - 1]).toBe(true);
    expect(seen.filter(Boolean)).toHaveLength(1);
  });

  it("brings the row into view again when the address comes back to it", async () => {
    const scrolled = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    onTestFinished(() => {
      Element.prototype.scrollIntoView = original;
    });
    const fake = placed();
    const { router } = await mountPanel(fake.hass, "/repairs/findings");
    expect(scrolled).not.toHaveBeenCalled();

    await router.push(`/repairs/findings?repair=${KEY}`);
    await flushPromises();

    expect(scrolled).toHaveBeenCalledTimes(1);
  });
});
