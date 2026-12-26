import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { homeAssistantLogo } from "../src/home-assistant-logo.ts";

// Use the same MDI symbols as the Home Assistant sidebar. VS Code matches
// literal names, dot-separated extensions and the immediate parent directory.
const kinds = [
  ["home-assistant", "configuration"],
  [
    "robot",
    "automation",
    "automations",
    "automations_manual",
    "manual_automations",
  ],
  ["script-text", "script", "scripts"],
  ["palette", "scene", "scenes"],
  [
    "view-dashboard",
    "dashboard",
    "dashboards",
    "lovelace",
    "ui-lovelace",
    "lovelace-ui",
    "yaml-dashboard",
  ],
  [
    "code-braces",
    "template",
    "templates",
    "custom_templates",
    "template_sensors",
    "template_binary_sensors",
  ],
  ["package-variant", "package", "packages"],
  ["key", "secrets"],
  ["brush", "theme", "themes"],
  ["draw", "blueprint", "blueprints"],
  ["account-multiple", "group", "groups"],
  ["eye", "sensor", "sensors"],
  ["thermometer", "temperature"],
  ["map-marker-radius", "zone", "zones"],
  ["account", "person", "persons", "people"],
  ["shield-home", "ip_bans", "alarm_control_panel"],
  ["home-map-marker", "known_devices", "device_tracker", "device_trackers"],
  ["clock", "time", "times"],
  [
    "calendar-clock",
    "input_datetime",
    "input_datetimes",
    "schedule",
    "schedules",
  ],
  ["counter", "counter", "counters"],
  ["timer-outline", "timer", "timers"],
  ["numeric", "input_number", "input_numbers", "number", "numbers"],
  ["text", "input_text", "input_texts"],
  [
    "format-list-bulleted",
    "input_select",
    "input_selects",
    "select",
    "selects",
  ],
  ["gesture-tap-button", "input_button", "input_buttons", "button", "buttons"],
  ["calendar", "calendar", "calendars"],
  ["bell", "notify", "notifications", "alert", "alerts"],
  ["database", "recorder"],
  ["book-open-page-variant", "logbook", "history"],
  ["bug", "logger"],
  ["web", "http"],
  ["access-point", "mqtt"],
  ["chart-line", "utility_meter", "utility_meters", "statistics"],
  ["chat", "conversation", "custom_sentences", "sentences", "intents"],
  ["account-voice", "intent_script", "intent_scripts"],
  ["speaker-message", "tts"],
  ["thermostat", "climate"],
  ["fan", "fan", "fans"],
  ["window-shutter", "cover", "covers"],
  ["lock", "lock", "locks"],
  ["camera", "camera", "cameras"],
  ["speaker", "media_player", "media_players"],
  ["remote", "remote", "remotes"],
  ["robot-vacuum", "vacuum", "vacuums"],
  ["weather-partly-cloudy", "weather"],
  ["folder-multiple", "include", "includes"],
  ["tune", "helper", "helpers"],
  ["tools", "services", "actions"],
  [
    "file-edit",
    "rest_command",
    "rest_commands",
    "shell_command",
    "shell_commands",
    "command_line",
  ],
  ["lightbulb", "light", "lights"],
  [
    "toggle-switch",
    "switch",
    "switches",
    "input_boolean",
    "input_booleans",
    "binary_sensor",
    "binary_sensors",
  ],
  ["puzzle", "custom_components"],
  [
    "file-cog",
    "customize",
    "customization",
    "customize_domain",
    "customize_glob",
  ],
];

export async function buildFileIcons(directory) {
  await mkdir(directory, { recursive: true });
  const iconDefinitions = {};
  const fileNames = {};
  const fileExtensions = {
    yaml: "file-code",
    yml: "file-code",
    jinja: "code-braces",
    jinja2: "code-braces",
    j2: "code-braces",
  };
  const folderNames = {};
  for (const [icon, ...names] of kinds) {
    for (const name of new Set(
      names.flatMap((id) => [id, id.replaceAll("_", "-")]),
    )) {
      folderNames[name] = icon;
      for (const ext of ["yaml", "yml"]) {
        fileNames[name + "." + ext] = icon;
        fileExtensions[name + "." + ext] = icon;
        fileExtensions[name + "/" + ext] = icon;
      }
    }
  }
  for (const name of [
    "folder",
    "file",
    "file-code",
    ...kinds.map(([icon]) => icon),
  ]) {
    if (name === "home-assistant") {
      const iconPath = "./home-assistant.svg";
      await writeFile(join(directory, iconPath), homeAssistantLogo);
      iconDefinitions[name] = { iconPath };
      continue;
    }
    const source = new URL(
      "../../design/icons/mdi/" + name + ".svg",
      import.meta.url,
    );
    const svg = await readFile(source, "utf8");
    const color =
      {
        file: "#8794a2",
        folder: "#8295a9",
        robot: "#399bdd",
        "script-text": "#29aa91",
        palette: "#ac80d9",
        "view-dashboard": "#dd9242",
        key: "#de7070",
        "code-braces": "#ca78aa",
        "file-code": "#8192ba",
      }[name] ?? "#459eb8";
    const iconPath = "./" + name + ".svg";
    await writeFile(
      join(directory, iconPath),
      svg.replace("<svg ", `<svg fill="${color}" `),
    );
    iconDefinitions[name] = { iconPath };
  }
  const theme = {
    iconDefinitions,
    file: "file",
    folder: "folder",
    folderNames,
    fileNames,
    fileExtensions,
    languageIds: { "spook-yaml": "file-code" },
  };
  await writeFile(
    join(directory, "home-assistant.json"),
    JSON.stringify(theme) + "\n",
  );
}
