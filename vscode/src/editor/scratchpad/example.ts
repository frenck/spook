import { t } from "../../i18n.ts";

// What the scratchpad opens with the very first time. It works in every home,
// also in one without lights, and it changes when somebody switches one.
export function example() {
  return `{# ${t("Change anything here. Switch a light and see the result change.")} #}
{% set on = states.light | selectattr("state", "eq", "on") | list %}
${t(
  "It is {0}, and {1} of your {2} lights are on.",
  '{{ now().strftime("%H:%M") }}',
  "{{ on | count }}",
  "{{ states.light | count }}",
)}
{% for light in on %}
- {{ light.name }}
{% endfor %}
`;
}
