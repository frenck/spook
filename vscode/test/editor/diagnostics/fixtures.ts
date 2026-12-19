// Shaped like the answers of `repairs/list_issues`, `system_log/list` and
// `frontend/get_translations` in Home Assistant Core.
export const issues = {
  issues: [
    {
      breaks_in_ha_version: "2027.1.0",
      created: "2026-12-18T10:00:00+00:00",
      dismissed_version: null,
      domain: "zha",
      ignored: false,
      is_fixable: false,
      issue_domain: null,
      issue_id: "deprecated_yaml",
      learn_more_url: "https://www.home-assistant.io/integrations/zha",
      severity: "warning",
      translation_key: "deprecated_yaml",
      translation_placeholders: { name: "ZHA" },
    },
    {
      breaks_in_ha_version: null,
      created: "2026-12-19T08:00:00+00:00",
      dismissed_version: null,
      domain: "hue",
      ignored: false,
      is_fixable: true,
      issue_domain: null,
      issue_id: "bridge_unreachable",
      learn_more_url: null,
      severity: "error",
      translation_key: "bridge_unreachable",
      translation_placeholders: null,
    },
    {
      breaks_in_ha_version: null,
      created: "2026-12-17T08:00:00+00:00",
      dismissed_version: "2026.12.0",
      domain: "mqtt",
      ignored: true,
      is_fixable: false,
      issue_domain: null,
      issue_id: "legacy_option",
      learn_more_url: "https://user:pw@example.test/help",
      severity: null,
      translation_key: null,
      translation_placeholders: null,
    },
  ],
};

export const translations = {
  resources: {
    "component.zha.issues.deprecated_yaml.title":
      "The {name} YAML configuration is being removed",
    "component.zha.issues.deprecated_yaml.description":
      "Remove the {name} block from configuration.yaml (password={name}).",
    "component.hue.issues.bridge_unreachable.title": "Hue bridge unreachable",
  },
};

export const logs = [
  {
    count: 3,
    exception:
      'Traceback (most recent call last):\n  File "/home/frenck/x.py", line 1\nValueError: password=hunter2',
    first_occurred: 1766130000,
    level: "ERROR",
    message: [
      "Unable to reach https://admin:hunter2@bridge.local/api?token=abc123",
      "Second try failed",
    ],
    name: "homeassistant.components.hue.light",
    source: ["components/hue/light.py", 42],
    timestamp: 1766138400.5,
  },
  {
    count: 1,
    exception: "",
    first_occurred: 1766100000,
    level: "WARNING",
    message: ["Update of sensor.energy is taking over 10 seconds"],
    name: "custom_components.foo.sensor",
    source: ["custom_components/foo/sensor.py", 7],
    timestamp: 1766100000,
  },
];
