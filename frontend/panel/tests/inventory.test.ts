import type {
  InventoryDevice,
  InventoryEntity,
} from "@spook/shared/websocket/inventory-list";
import { flushPromises } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  csvCell,
  DEVICE_COLUMNS,
  ENTITY_COLUMNS,
  inventoryFile,
  saveFile,
  toCsv,
} from "../src/inventory";
import { RETRY_AFTER } from "../src/composables/rules";
import { homeAssistant, mountPanel } from "./home-assistant";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.innerHTML = "";
});

const entity = (overrides: Partial<InventoryEntity> = {}): InventoryEntity => ({
  entity_id: "sensor.smoke_battery",
  name: "Smoke battery",
  domain: "sensor",
  integration: "zha",
  device_id: "smoke",
  device: "Smoke detector",
  area_id: "attic",
  area: "Attic",
  floor_id: "upstairs",
  floor: "Upstairs",
  labels: ["Battery", "Safety"],
  disabled_by: null,
  hidden_by: null,
  state: "87",
  ...overrides,
});

const device = (overrides: Partial<InventoryDevice> = {}): InventoryDevice => ({
  device_id: "smoke",
  name: "Smoke detector",
  manufacturer: "Heiman",
  model: "HS1SA",
  sw_version: "1.2.3",
  integration: "zha",
  area_id: "attic",
  area: "Attic",
  floor_id: "upstairs",
  floor: "Upstairs",
  labels: [],
  disabled_by: "user",
  entity_count: 2,
  ...overrides,
});

/** Reads a CSV file back the way a spreadsheet would, minus the formulas. */
const lines = (csv: string) => csv.replace(/^\uFEFF/, "").split("\r\n");

describe("csvCell", () => {
  it("quotes every cell, and doubles a quote in it", () => {
    expect(csvCell("Attic")).toBe('"Attic"');
    expect(csvCell('The "big" lamp')).toBe('"The ""big"" lamp"');
    expect(csvCell("Hall, upstairs")).toBe('"Hall, upstairs"');
  });

  it("leaves nothing empty, and puts labels in one cell", () => {
    expect(csvCell(null)).toBe('""');
    expect(csvCell(undefined)).toBe('""');
    expect(csvCell(["Battery", "Safety"])).toBe('"Battery, Safety"');
    expect(csvCell(3)).toBe('"3"');
  });

  it("puts a quote before what a spreadsheet would run as a formula", () => {
    expect(csvCell('=HYPERLINK("http://boo")')).toBe(
      '"\'=HYPERLINK(""http://boo"")"',
    );
    expect(csvCell("+cmd")).toBe(`"'+cmd"`);
    expect(csvCell("-2+3")).toBe(`"'-2+3"`);
    expect(csvCell("@SUM(A1)")).toBe(`"'@SUM(A1)"`);
    expect(csvCell("\t=1")).toBe(`"'\t=1"`);
    expect(csvCell("\r=1")).toBe(`"'\r=1"`);
  });

  it("leaves a plain number alone, a minus sign and all", () => {
    expect(csvCell("-5.2")).toBe('"-5.2"');
    expect(csvCell("+3")).toBe('"+3"');
    expect(csvCell("-1e3")).toBe('"-1e3"');
  });
});

describe("toCsv", () => {
  it("is a header and a line per row, for Excel and everyone else", () => {
    const csv = toCsv(ENTITY_COLUMNS, [entity()]);

    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
    expect(lines(csv)).toEqual([
      '"entity_id","name","domain","integration","device_id","device",' +
        '"area_id","area","floor_id","floor","labels","disabled_by",' +
        '"hidden_by","state"',
      '"sensor.smoke_battery","Smoke battery","sensor","zha","smoke",' +
        '"Smoke detector","attic","Attic","upstairs","Upstairs",' +
        '"Battery, Safety","","","87"',
      "",
    ]);
  });

  it("has the columns of a device for devices", () => {
    const [header, row] = lines(toCsv(DEVICE_COLUMNS, [device()]));

    expect(header).toBe(
      '"device_id","name","manufacturer","model","sw_version",' +
        '"integration","area_id","area","floor_id","floor","labels",' +
        '"disabled_by","entity_count"',
    );
    expect(row).toBe(
      '"smoke","Smoke detector","Heiman","HS1SA","1.2.3","zha","attic",' +
        '"Attic","upstairs","Upstairs","","user","2"',
    );
  });
});

describe("inventoryFile", () => {
  const inventory = { devices: [device()], entities: [entity()] };
  const today = new Date(2026, 11, 3, 9, 30);

  it("names each file after what is in it, and the day", () => {
    expect(inventoryFile(inventory, "entities", today)).toMatchObject({
      name: "home-assistant-entities-2026-12-03.csv",
      type: "text/csv;charset=utf-8",
    });
    expect(inventoryFile(inventory, "devices", today).name).toBe(
      "home-assistant-devices-2026-12-03.csv",
    );
    expect(inventoryFile(inventory, "json", today).name).toBe(
      "home-assistant-devices-and-entities-2026-12-03.json",
    );
  });

  it("puts both in the JSON file, as the backend answered", () => {
    const file = inventoryFile(inventory, "json", today);

    expect(JSON.parse(file.content)).toEqual(inventory);
    expect(file.type).toBe("application/json");
  });
});

describe("saveFile", () => {
  it("hands the browser a link to save, and lets go of it later", () => {
    vi.useFakeTimers();
    const create = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:spook/file");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
    const clicked: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clicked.push(this);
    });

    saveFile({ name: "boo.csv", content: "a,b", type: "text/csv" });

    expect(create).toHaveBeenCalledWith(expect.any(Blob));
    expect(clicked).toHaveLength(1);
    expect(clicked[0]!.download).toBe("boo.csv");
    expect(clicked[0]!.href).toBe("blob:spook/file");
    // Gone from the page, but the file stays there to save a while longer.
    expect(document.querySelector("a")).toBeNull();
    expect(revoke).not.toHaveBeenCalled();

    vi.advanceTimersByTime(10_000);
    expect(revoke).toHaveBeenCalledWith("blob:spook/file");
  });
});

describe("the export under Tools", () => {
  it("asks for the rows on a press, and saves the file", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:spook/file");
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push(this.download);
    });
    const { hass, state, callWS } = homeAssistant();
    state.inventory = { devices: [device()], entities: [entity()] };

    const { wrapper } = await mountPanel(hass, "/tools/export");
    expect(wrapper.find("[data-inventory]").exists()).toBe(true);

    await wrapper.find('[data-inventory-format="devices"]').trigger("click");
    await flushPromises();

    expect(callWS).toHaveBeenCalledWith({ type: "spook/inventory/list" });
    expect(saved).toEqual([
      expect.stringMatching(/^home-assistant-devices-\d{4}-\d{2}-\d{2}\.csv$/),
    ]);
  });

  it("says so when the list cannot be had, and saves nothing", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click");
    const { hass, state } = homeAssistant();
    state.refuseInventory = { code: "unknown_error", message: "Broken" };

    const { wrapper } = await mountPanel(hass, "/tools/export");
    await wrapper.find('[data-inventory-format="json"]').trigger("click");
    await flushPromises();

    expect(click).not.toHaveBeenCalled();
    // The toast shows a moment later, in its own corner of the page.
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        "<component.spook.config_panel.inventory.failed>",
      ),
    );
    // A toast closes itself on a timer: not into an environment that went.
    wrapper.unmount();
  });

  it("asks again while Spook reloads, and saves the file once it is back", async () => {
    vi.useFakeTimers();
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:spook/file");
    vi.spyOn(URL, "revokeObjectURL").mockReturnValue();
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push(this.download);
    });
    const { hass, state, callWS } = homeAssistant();
    state.refuseInventory = { code: "not_loaded", message: "Spook went" };

    const { wrapper } = await mountPanel(hass, "/tools/export");
    const button = () => wrapper.find('[data-inventory-format="json"]');
    await button().trigger("click");
    await flushPromises();

    // Not refused, only too early: no toast, and the button keeps waiting.
    expect(saved).toEqual([]);
    expect(document.body.textContent).not.toContain("Spook went");
    expect(
      wrapper.find('[data-inventory-format="entities"]').attributes("disabled"),
    ).toBeDefined();

    state.refuseInventory = undefined;
    await vi.advanceTimersByTimeAsync(RETRY_AFTER);
    await flushPromises();

    expect(
      callWS.mock.calls.filter(
        ([message]) => message.type === "spook/inventory/list",
      ),
    ).toHaveLength(2);
    expect(saved).toEqual([
      expect.stringMatching(
        /^home-assistant-devices-and-entities-\d{4}-\d{2}-\d{2}\.json$/,
      ),
    ]);
    expect(
      wrapper.find('[data-inventory-format="entities"]').attributes("disabled"),
    ).toBeUndefined();
  });

  it("gives up after a minute, says so, and lets go of the buttons", async () => {
    vi.useFakeTimers();
    const { hass, state, callWS } = homeAssistant();
    // What an install answers that never registered the command: the same
    // as one that has not registered it yet.
    state.refuseInventory = { code: "unknown_command", message: "Unknown" };
    const asked = () =>
      callWS.mock.calls.filter(
        ([message]) => message.type === "spook/inventory/list",
      ).length;

    const { wrapper } = await mountPanel(hass, "/tools/export");
    await wrapper.find('[data-inventory-format="json"]').trigger("click");
    await flushPromises();
    // A toast closes itself after a few seconds: look as it comes.
    const failed = "<component.spook.config_panel.inventory.failed>";
    for (let tries = 0; tries < 30; tries++) {
      await vi.advanceTimersByTimeAsync(RETRY_AFTER);
      await flushPromises();
      if (document.body.textContent?.includes(failed)) {
        break;
      }
    }
    expect(document.body.textContent).toContain(failed);

    const given = asked();
    await vi.advanceTimersByTimeAsync(RETRY_AFTER * 4);

    expect(given).toBeGreaterThan(1);
    expect(asked()).toBe(given);
    expect(
      wrapper.find('[data-inventory-format="entities"]').attributes("disabled"),
    ).toBeUndefined();
    wrapper.unmount();
  });

  it("stops asking once the page is gone", async () => {
    vi.useFakeTimers();
    const { hass, state, callWS } = homeAssistant();
    state.refuseInventory = { code: "not_loaded", message: "Spook went" };

    const { wrapper } = await mountPanel(hass, "/tools/export");
    await wrapper.find('[data-inventory-format="json"]').trigger("click");
    await flushPromises();
    wrapper.unmount();

    await vi.advanceTimersByTimeAsync(RETRY_AFTER * 2);

    expect(
      callWS.mock.calls.filter(
        ([message]) => message.type === "spook/inventory/list",
      ),
    ).toHaveLength(1);
  });

  it("is there when Spook's happiness is not", async () => {
    const { hass, state } = homeAssistant();
    state.refuseHappiness = { code: "not_loaded", message: "Spook went" };

    const { wrapper } = await mountPanel(hass, "/tools/export");

    expect(wrapper.find("[data-inventory]").exists()).toBe(true);
  });
});
