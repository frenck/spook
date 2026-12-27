/**
 * The export of every device and entity: the files, made in the browser.
 *
 * The backend hands out the rows (`spook/inventory/list`). This turns them
 * into a CSV file per kind, or one JSON file with both, and hands that to
 * the browser to save. Home Assistant does none of that work.
 *
 * The column names are the field names of the rows, in English, and stay
 * as they are: a spreadsheet or script that reads them by name keeps
 * working. The website lists them.
 */
import { referralLink } from "@spook/shared/referral";
import type {
  Inventory,
  InventoryDevice,
  InventoryEntity,
} from "@spook/shared/websocket/inventory-list";

export const INVENTORY_DOCUMENTATION = referralLink(
  "https://spook.boo/panel#export",
);

/** The columns of the entities file, in this order. */
export const ENTITY_COLUMNS = [
  "entity_id",
  "name",
  "domain",
  "integration",
  "device_id",
  "device",
  "area_id",
  "area",
  "floor_id",
  "floor",
  "labels",
  "disabled_by",
  "hidden_by",
  "state",
] as const satisfies readonly (keyof InventoryEntity)[];

/** The columns of the devices file, in this order. */
export const DEVICE_COLUMNS = [
  "device_id",
  "name",
  "manufacturer",
  "model",
  "sw_version",
  "integration",
  "area_id",
  "area",
  "floor_id",
  "floor",
  "labels",
  "disabled_by",
  "entity_count",
] as const satisfies readonly (keyof InventoryDevice)[];

// A spreadsheet runs a cell that starts with one of these as a formula, or
// as the start of one. A name like `=cmd|' /C calc'!A0` is no name to run.
const FORMULA_START = /^[=+\-@\t\r]/;

// A plain number is safe to leave as it is, minus sign and all: a
// temperature of -5 has to stay a number in the spreadsheet.
const PLAIN_NUMBER = /^[+-]?\d+(\.\d+)?([eE][+-]?\d+)?$/;

/**
 * One cell, ready for a CSV file: quoted, and with a quote in front of
 * anything a spreadsheet would run as a formula. Labels go in one cell,
 * split by a comma. Nothing is an empty cell.
 */
export const csvCell = (value: unknown): string => {
  let text: string;
  if (value === null || value === undefined) {
    text = "";
  } else if (Array.isArray(value)) {
    text = value.join(", ");
  } else {
    text = String(value);
  }

  if (FORMULA_START.test(text) && !PLAIN_NUMBER.test(text)) {
    text = `'${text}`;
  }

  return `"${text.replace(/"/g, '""')}"`;
};

/**
 * A CSV file: a header of the column names, then a line per row. Lines end
 * the way RFC 4180 says, and the file starts with a byte order mark: without
 * it, Excel garbles every accent and emoji in a name.
 */
export const toCsv = <Row extends object>(
  columns: readonly (keyof Row & string)[],
  rows: readonly Row[],
): string => {
  const lines = [
    columns.map(csvCell).join(","),
    ...rows.map((row) =>
      columns.map((column) => csvCell(row[column])).join(","),
    ),
  ];
  return `\uFEFF${lines.join("\r\n")}\r\n`;
};

/** What a press on one of the export's buttons makes. */
export type InventoryFormat = "entities" | "devices" | "json";

/** One file to save: its name, what is in it, and what kind of file it is. */
export interface InventoryFile {
  name: string;
  content: string;
  type: string;
}

/** The date in the file name: today where the browser is, like `2026-12-03`. */
const dateStamp = (now: Date): string =>
  [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("-");

/** The file for a format, out of the rows the backend answered with. */
export const inventoryFile = (
  inventory: Inventory,
  format: InventoryFormat,
  now: Date = new Date(),
): InventoryFile => {
  const date = dateStamp(now);
  switch (format) {
    case "entities":
      return {
        name: `home-assistant-entities-${date}.csv`,
        content: toCsv(ENTITY_COLUMNS, inventory.entities),
        type: "text/csv;charset=utf-8",
      };
    case "devices":
      return {
        name: `home-assistant-devices-${date}.csv`,
        content: toCsv(DEVICE_COLUMNS, inventory.devices),
        type: "text/csv;charset=utf-8",
      };
    case "json":
      return {
        name: `home-assistant-devices-and-entities-${date}.json`,
        content: `${JSON.stringify(inventory, null, 2)}\n`,
        type: "application/json",
      };
  }
};

// How long the file stays there to save, after the press. The Android app
// hands it to its own download manager, which reads it a moment later:
// Home Assistant's own downloads wait this long too.
const KEEP_FOR = 10_000;

/**
 * Hands the browser a file to save. The panel sits in an iframe of the
 * same origin, without a sandbox, so a link with `download` works there
 * the way it does on Home Assistant's own pages.
 */
export const saveFile = (file: InventoryFile): void => {
  const url = URL.createObjectURL(
    new Blob([file.content], { type: file.type }),
  );

  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();

  setTimeout(() => URL.revokeObjectURL(url), KEEP_FOR);
};
