"""What the old template readers found in the real-world corpus, kept when they went.

The readers that went by patterns over the source were removed once every
repair read templates with `template_reading.py` (plan 5.4). Their answers
on the corpus are kept here as data, so the new reader is still held to
every difference between the two: `CORPUS_DIFFERENCES` in
`test_template_reading_side_by_side.py`.

Per reader, by where the template is in the corpus, what the old reader
found there. A template not under a reader had it find nothing.

Generated once, from the old readers on the corpus as it stood, and only
ever made smaller. There is no old reader left to ask about a corpus case
added or changed since: a changed one takes its templates out of
`RECORDED` and `OLD_ANSWERS`, and a new one is never put in.
"""

from __future__ import annotations

from tests.template_construct_matrix import Found, Reader

# Every template of the corpus the old readers were asked about.
RECORDED: frozenset[str] = frozenset(
    {
        "automation/action-data-entity-id-with-attribute #0",
        "automation/action-names-chosen-in-template #0",
        "automation/binary-sensor-state-in-on-or-open #0",
        "automation/blueprint-boolean-input-as-entity #0",
        "automation/blueprint-input-lists-and-enabled #0",
        "automation/blueprint-input-lists-and-enabled #1",
        "automation/continue-on-error-and-choose-default #0",
        "automation/conversation-trigger-slots-and-response-template #0",
        "automation/delay-and-timeout-from-helpers #0",
        "automation/delay-and-timeout-from-helpers #1",
        "automation/description-with-example-template #0",
        "automation/device-attr-with-device-id-literal #0",
        "automation/device-attr-with-device-id-literal #1",
        "automation/device-entities-of-device-id-function #0",
        "automation/disabled-time-and-zone-parts #0",
        "automation/event-entity-attribute-trigger-fires-once #0",
        "automation/event-entity-to-state-event-type #0",
        "automation/event-trigger-payloads #0",
        "automation/expand-group-entity-id-attribute-all-on #0",
        "automation/file-notify-after-migration #0",
        "automation/floor-and-area-targets-mixed #0",
        "automation/floor-areas-match-pattern-is-state #0",
        "automation/floor-areas-match-pattern-is-state #1",
        "automation/for-each-mappings-entities-under-own-keys #0",
        "automation/for-each-mappings-entities-under-own-keys #1",
        "automation/for-each-mappings-entity-key #0",
        "automation/for-each-mappings-entity-key #1",
        "automation/format-filter-builds-entity-id #0",
        "automation/format-filter-builds-entity-id #1",
        "automation/from-state-less-than-to-state #0",
        "automation/geo-location-trigger-source-and-zone #0",
        "automation/hvac-action-ui-display-case #0",
        "automation/input-select-options-are-scene-ids #0",
        "automation/jinja-comment-mentions-old-entity #0",
        "automation/label-and-floor-template-functions-in-target #0",
        "automation/label-and-floor-template-functions-in-target #1",
        "automation/label-entities-template-trigger #0",
        "automation/label-entities-template-trigger #1",
        "automation/label-loop-without-namespace #0",
        "automation/label-loop-without-namespace #1",
        "automation/label-loop-without-namespace #2",
        "automation/legacy-platform-service-entity-id-at-step-level #0",
        "automation/macro-as-function-template-trigger #0",
        "automation/macro-import-event-trigger-variables #0",
        "automation/macro-import-event-trigger-variables #1",
        "automation/macro-import-event-trigger-variables #2",
        "automation/manual-change-by-user-context #0",
        "automation/manual-change-by-user-context #1",
        "automation/media-player-join-group-members #0",
        "automation/metadata-templates #0",
        "automation/metadata-templates #1",
        "automation/mqtt-discovery-payload-with-raw-block #0",
        "automation/mqtt-payload-picks-action-template #0",
        "automation/mqtt-payload-picks-action-template #1",
        "automation/not-to-list-with-none-string #0",
        "automation/numeric-state-above-entity-threshold #0",
        "automation/numeric-state-attribute-the-sensor-is #0",
        "automation/numeric-state-on-cover-state #0",
        "automation/numeric-state-value-template-attribute #0",
        "automation/partial-entity-id-with-inline-template #0",
        "automation/payload-description #0",
        "automation/payload-description #1",
        "automation/payload-description #2",
        "automation/payload-description #3",
        "automation/payload-description #4",
        "automation/payload-description #5",
        "automation/persistent-notification-id-with-iif #0",
        "automation/persistent-notification-trigger #0",
        "automation/persistent-notification-trigger #1",
        "automation/plus-concatenation-entity-literal #0",
        "automation/raw-block-hides-entity-text #0",
        "automation/regex-replace-sibling-entity #0",
        "automation/script-response-variable-scene-target #0",
        "automation/script-response-variable-scene-target #1",
        "automation/selectattr-quoted-loop-variable #0",
        "automation/selectattr-quoted-loop-variable #1",
        "automation/selectattr-quoted-loop-variable #2",
        "automation/shadowed-template-names #0",
        "automation/shadowed-template-names #1",
        "automation/shadowed-template-names #2",
        "automation/shadowed-template-names #3",
        "automation/shorthand-template-condition-attribute-trigger #0",
        "automation/shorthand-template-condition-attribute-trigger #1",
        "automation/startswith-prefix-namespace-loop #0",
        "automation/startswith-prefix-namespace-loop #1",
        "automation/startswith-prefix-namespace-loop #2",
        "automation/startswith-prefix-namespace-loop #3",
        "automation/startswith-prefix-namespace-loop #4",
        "automation/state-attr-old-state #0",
        "automation/state-attr-old-state #1",
        "automation/state-attr-plural-typo-variable-named-list #0",
        "automation/state-attr-plural-typo-variable-named-list #1",
        "automation/state-attr-plural-typo-variable-named-list #2",
        "automation/state-attr-plural-typo-variable-named-list #3",
        "automation/state-changed-event-entity-for-event-entity #0",
        "automation/state-changed-event-trigger-entity #0",
        "automation/state-comparisons-reversed-and-lists #0",
        "automation/state-trigger-empty-entity-list #0",
        "automation/state-trigger-to-null-attribute-changes #0",
        "automation/states-dot-repeat-loop #0",
        "automation/states-lookup-of-weather-attribute #0",
        "automation/states-or-states-truthiness #0",
        "automation/states-or-states-truthiness #1",
        "automation/states-selectattr-search-battery #0",
        "automation/target-as-whole-template #0",
        "automation/template-condition-closing-braces-only #0",
        "automation/template-condition-in-parentheses #0",
        "automation/template-condition-quoted-block #0",
        "automation/template-condition-quoted-block #1",
        "automation/template-condition-quoted-block #2",
        "automation/template-condition-renders-state #0",
        "automation/template-condition-renders-state #1",
        "automation/template-condition-without-braces #0",
        "automation/template-condition-without-braces #1",
        "automation/template-guard-against-four-empty-values #0",
        "automation/template-guard-with-a-bare-none #0",
        "automation/template-lookup-shapes #0",
        "automation/template-lookup-shapes #1",
        "automation/template-lookup-shapes #2",
        "automation/template-trigger-for-from-input-number #0",
        "automation/template-trigger-for-from-input-number #1",
        "automation/template-trigger-quoted-inside-block-scalar #0",
        "automation/templated-action-name-area-target #0",
        "automation/templated-device-id-target #0",
        "automation/templated-entity-id-concatenation #0",
        "automation/templated-entity-id-concatenation #1",
        "automation/templated-entity-id-concatenation #2",
        "automation/this-attributes-last-triggered #0",
        "automation/this-entity-id-nested-template #0",
        "automation/time-trigger-entity-and-offset #0",
        "automation/to-json-payload-with-entity #0",
        "automation/to-state-brightness-copied-into-helper #0",
        "automation/todo-response-variable-for-each #0",
        "automation/todo-response-variable-for-each #1",
        "automation/todo-response-variable-for-each #2",
        "automation/todo-response-variable-for-each #3",
        "automation/trigger-enabled-as-template #0",
        "automation/trigger-entity-id-in-device-and-area-functions #0",
        "automation/trigger-entity-id-in-device-and-area-functions #1",
        "automation/trigger-event-data-entity-comparison #0",
        "automation/trigger-from-to-attribute-difference #0",
        "automation/trigger-id-typo-in-template #0",
        "automation/trigger-id-typo-in-template #1",
        "automation/trigger-id-typo-in-template #2",
        "automation/trigger-id-typo-in-template #3",
        "automation/trigger-variables-entity-in-template-trigger #0",
        "automation/trigger-variables-entity-in-template-trigger #1",
        "automation/trigger-variables-templated-entity-id #0",
        "automation/trigger-variables-templated-entity-id #1",
        "automation/trigger-variables-templated-entity-id #2",
        "automation/uppercase-entity-id-in-template #0",
        "automation/uppercase-entity-id-in-template #1",
        "automation/variables-iif-picks-scene #0",
        "automation/variables-iif-picks-scene #1",
        "automation/variables-mapping-state-to-scene #0",
        "automation/variables-scoped-in-choose #0",
        "automation/wait-for-template-trigger-inside-repeat #0",
        "automation/wait-for-trigger-ids-input-select #0",
        "automation/wait-for-trigger-ids-input-select #1",
        "automation/wait-template-continue-on-timeout #0",
        "automation/wait-template-continue-on-timeout #1",
        "automation/wait-template-continue-on-timeout #2",
        "automation/weather-forecast-device-and-entity-target #0",
        "automation/weather-forecast-response-keyed-by-entity #0",
        "automation/weather-forecast-response-keyed-by-entity #1",
        "automation/zone-persons-reject-self #0",
        "script/blueprint-script-input-everywhere #0",
        "script/blueprint-script-input-everywhere #1",
        "script/calendar-events-data-template-html #0",
        "script/calendar-get-events-loop #0",
        "script/condition-steps #0",
        "script/data-as-string-not-mapping #0",
        "script/disabled-steps #0",
        "script/expand-group-selectattr-lt-string #0",
        "script/field-default-entity #0",
        "script/field-default-entity #1",
        "script/field-example-mentions #0",
        "script/field-example-mentions #1",
        "script/field-select-default-scene-name #0",
        "script/fields-and-variables #0",
        "script/fields-and-variables #1",
        "script/fields-and-variables #2",
        "script/for-each-mappings-condition-key #0",
        "script/for-each-mappings-condition-key #1",
        "script/for-each-object-id-suffix-concatenation #0",
        "script/for-each-object-id-suffix-concatenation #1",
        "script/garage-open-by-user-at-home #0",
        "script/garage-open-by-user-at-home #1",
        "script/hysteresis-macro-in-custom-action #0",
        "script/input-datetime-set-from-timestamp #0",
        "script/macro-called-with-entity-argument #0",
        "script/macro-called-with-entity-argument #1",
        "script/macro-for-each-from-import #0",
        "script/macro-for-each-from-import #1",
        "script/macro-for-each-from-import #2",
        "script/macro-import-with-doubled-single-quotes #0",
        "script/namespace-loop-over-variable-list-with-secret #0",
        "script/namespace-loop-over-variable-list-with-secret #1",
        "script/namespace-loop-over-variable-list-with-secret #2",
        "script/namespace-loop-over-variable-list-with-secret #3",
        "script/nested-repeat-service-template-from-item #0",
        "script/nested-repeat-service-template-from-item #1",
        "script/nested-repeat-service-template-from-item #2",
        "script/nested-repeat-service-template-from-item #3",
        "script/nested-repeat-service-template-from-item #4",
        "script/repeat-count-with-index-math #0",
        "script/repeat-count-with-index-math #1",
        "script/repeat-count-with-index-math #2",
        "script/repeat-halting-condition-multi-integration #0",
        "script/repeat-halting-condition-multi-integration #1",
        "script/repeat-halting-condition-multi-integration #2",
        "script/repeat-halting-condition-multi-integration #3",
        "script/repeat-halting-condition-multi-integration #4",
        "script/repeat-halting-condition-multi-integration #5",
        "script/repeat-targets #0",
        "script/repeat-targets #1",
        "script/response-variable-path-mapping #0",
        "script/response-variable-path-mapping #1",
        "script/response-variable-shadowing #0",
        "script/returns-response-with-stop #0",
        "script/scripts-calling-scripts-with-entity-fields #0",
        "script/selectattr-contains-entity-prefix #0",
        "script/selectattr-contains-entity-prefix #1",
        "script/state-attr-of-states-indirection #0",
        "script/state-attr-of-states-indirection #1",
        "script/state-attr-of-states-indirection #2",
        "script/state-attr-of-states-indirection #3",
        "script/state-condition-with-templated-state #0",
        "script/state-condition-with-templated-state #1",
        "script/states-lookup-saved-to-a-variable #0",
        "script/states-lookup-saved-to-a-variable #1",
        "script/system-log-write-logger-and-message #0",
        "script/template-condition-yaml-pasted #0",
        "script/template-condition-yaml-pasted #1",
        "script/templated-action-and-secrets #0",
        "script/todo-get-items-status-filter #0",
        "script/todo-get-items-status-filter #1",
        "script/wait-for-event-with-field-examples #0",
        "script/wait-for-event-with-field-examples #1",
        "script/wait-for-trigger #0",
        "script/wait-template-trigger-with-field-variables #0",
        "script/wait-template-trigger-with-field-variables #1",
        "script/wait-template-trigger-with-field-variables #2",
        "script/wait-template-trigger-with-field-variables #3",
        "dashboard/area-is-not-always-an-area #0",
        "dashboard/auto-entities-template-builds-cards #0",
        "dashboard/card-mod-config-entity-and-secret #0",
        "dashboard/card-mod-config-entity-and-secret #1",
        "dashboard/conditional-card-template-condition-not-supported #0",
        "dashboard/custom-card-placeholders #0",
        "dashboard/entity-badge-color-template-with-hash-lines #0",
        "dashboard/fire-dom-event-browser-mod-command-card #0",
        "dashboard/heading-card-badges-and-includes #0",
        "dashboard/markdown-card-entity-id-option #0",
        "dashboard/markdown-namespace-loop-over-states-by-label #0",
        "dashboard/multiple-entity-row-template-name #0",
        "dashboard/mushroom-chips-conditional-chip #0",
        "dashboard/mushroom-template-card-area-key #0",
        "dashboard/mushroom-template-card-area-key #1",
        "dashboard/mushroom-template-card-area-key #2",
        "dashboard/perform-action-data-entity-id-template #0",
        "dashboard/picture-elements-state-icon-script-with-card-mod #0",
        "dashboard/sections-view-visibility-and-include #0",
        "dashboard/sections-view-visibility-and-include #1",
        "dashboard/sections-view-visibility-and-include #2",
        "dashboard/template-entity-row-config-entity-in-filter #0",
        "dashboard/template-entity-row-config-entity-in-filter #1",
        "dashboard/template-entity-row-config-entity-in-filter #2",
        "dashboard/template-entity-row-config-entity-in-filter #3",
        "dashboard/whole-dashboard-with-tags #0",
    }
)

# What each old reader found, where it found anything.
OLD_ANSWERS: dict[Reader, dict[str, Found]] = {
    Reader.ENTITIES: {
        "automation/action-names-chosen-in-template #0": frozenset(
            {"sun.sun", "switch.turn_off", "switch.turn_on"}
        ),
        "automation/binary-sensor-state-in-on-or-open #0": frozenset(
            {"binary_sensor.kids_room_window"}
        ),
        "automation/conversation-trigger-slots-and-response-template #0": frozenset(
            {"sensor.outdoor_temperature"}
        ),
        "automation/delay-and-timeout-from-helpers #0": frozenset(
            {"input_number.fan_run_minutes"}
        ),
        "automation/delay-and-timeout-from-helpers #1": frozenset(
            {"input_number.fan_max_wait"}
        ),
        "automation/description-with-example-template #0": frozenset(
            {"sensor.your_entity_last_changed"}
        ),
        "automation/device-entities-of-device-id-function #0": frozenset(
            {"light.kitchen"}
        ),
        "automation/disabled-time-and-zone-parts #0": frozenset(
            {"sensor.phone_next_alarm"}
        ),
        "automation/expand-group-entity-id-attribute-all-on #0": frozenset(
            {"binary_sensor.downstairs_occupancy_group"}
        ),
        "automation/file-notify-after-migration #0": frozenset(
            {
                "sensor.electricity_export_tariff_1",
                "sensor.electricity_import_tariff_1",
                "sensor.gas_consumption",
                "sensor.solar_production_energy",
            }
        ),
        "automation/floor-and-area-targets-mixed #0": frozenset(
            {"input_text.extra_area"}
        ),
        "automation/input-select-options-are-scene-ids #0": frozenset(
            {"input_select.active_scene"}
        ),
        "automation/jinja-comment-mentions-old-entity #0": frozenset(
            {"sensor.outdoor_temperature"}
        ),
        "automation/macro-as-function-template-trigger #0": frozenset(
            {
                "sensor.outdoor_dewpoint",
                "sensor.outdoor_precipitation_rate",
                "sensor.outdoor_temperature",
            }
        ),
        "automation/media-player-join-group-members #0": frozenset(
            {"input_select.sync_leader"}
        ),
        "automation/metadata-templates #0": frozenset({"sensor.old_power_meter"}),
        "automation/metadata-templates #1": frozenset({"sensor.old_power_meter"}),
        "automation/numeric-state-attribute-the-sensor-is #0": frozenset(
            {"sensor.watch_battery"}
        ),
        "automation/partial-entity-id-with-inline-template #0": frozenset(
            {"media_player.living_room_tv"}
        ),
        "automation/payload-description #0": frozenset({"sensor.outdoor_temperature"}),
        "automation/payload-description #1": frozenset({"sensor.indoor_temperature"}),
        "automation/payload-description #2": frozenset({"sensor.indoor_temperature"}),
        "automation/payload-description #5": frozenset({"sensor.outdoor_temperature"}),
        "automation/raw-block-hides-entity-text #0": frozenset(
            {"sensor.hallway_display_text"}
        ),
        "automation/shadowed-template-names #0": frozenset({"light.kitchen"}),
        "automation/shadowed-template-names #2": frozenset({"light.kitchen"}),
        "automation/shadowed-template-names #3": frozenset({"light.hallway"}),
        "automation/shorthand-template-condition-attribute-trigger #0": frozenset(
            {"input_select.front_room_preset"}
        ),
        "automation/startswith-prefix-namespace-loop #0": frozenset(
            {"input_boolean.notify_debug"}
        ),
        "automation/state-attr-old-state #0": frozenset({"light.living_room"}),
        "automation/state-attr-plural-typo-variable-named-list #0": frozenset(
            {"sensor.schedule_entities"}
        ),
        "automation/state-attr-plural-typo-variable-named-list #1": frozenset(
            {"sensor.schedule_entities"}
        ),
        "automation/state-comparisons-reversed-and-lists #0": frozenset(
            {"alarm_control_panel.home", "cover.garage_door"}
        ),
        "automation/state-trigger-to-null-attribute-changes #0": frozenset(
            {"media_player.living_room"}
        ),
        "automation/states-dot-repeat-loop #0": frozenset(
            {"input_text.expected_relay_state"}
        ),
        "automation/states-lookup-of-weather-attribute #0": frozenset({"weather.home"}),
        "automation/states-or-states-truthiness #0": frozenset(
            {"binary_sensor.hallway_motion", "input_boolean.guest_mode"}
        ),
        "automation/states-or-states-truthiness #1": frozenset(
            {"media_player.living_room_tv", "sensor.streaming_box_sessions"}
        ),
        "automation/states-selectattr-search-battery #0": frozenset(
            {"sensor.phone_battery"}
        ),
        "automation/template-condition-closing-braces-only #0": frozenset(
            {"sensor.phone_last_notification"}
        ),
        "automation/template-condition-in-parentheses #0": frozenset(
            {"climate.living_room", "sensor.living_room_temperature"}
        ),
        "automation/template-condition-quoted-block #0": frozenset(
            {"input_number.solar_peak_today", "sensor.solar_output_last_5_minutes"}
        ),
        "automation/template-condition-quoted-block #1": frozenset(
            {"input_number.solar_peak_today", "sensor.solar_output_last_5_minutes"}
        ),
        "automation/template-condition-quoted-block #2": frozenset(
            {"sensor.solar_output_last_5_minutes"}
        ),
        "automation/template-condition-renders-state #0": frozenset(
            {"input_number.cheap_power_hours"}
        ),
        "automation/template-condition-renders-state #1": frozenset(
            {"input_number.cheap_power_hours"}
        ),
        "automation/template-guard-against-four-empty-values #0": frozenset(
            {"media_player.living_room"}
        ),
        "automation/template-guard-with-a-bare-none #0": frozenset({"person.alex"}),
        "automation/template-lookup-shapes #0": frozenset({"person.alex"}),
        "automation/template-lookup-shapes #1": frozenset(
            {"input_select.house_mode", "media_player.living_room"}
        ),
        "automation/template-lookup-shapes #2": frozenset(
            {"climate.living_room", "light.kitchen"}
        ),
        "automation/template-trigger-for-from-input-number #0": frozenset(
            {"sensor.hallway_illuminance"}
        ),
        "automation/template-trigger-for-from-input-number #1": frozenset(
            {"input_number.dark_delay_minutes"}
        ),
        "automation/template-trigger-quoted-inside-block-scalar #0": frozenset(
            {"input_boolean.resident_one_home", "input_boolean.resident_two_home"}
        ),
        "automation/templated-entity-id-concatenation #0": frozenset(
            {"input_select.camera_to_record"}
        ),
        "automation/to-json-payload-with-entity #0": frozenset(
            {"sensor.outdoor_temperature"}
        ),
        "automation/todo-response-variable-for-each #0": frozenset(
            {"todo.household_chores"}
        ),
        "automation/todo-response-variable-for-each #1": frozenset(
            {"todo.household_chores"}
        ),
        "automation/trigger-event-data-entity-comparison #0": frozenset(
            {"fan.living_room_ceiling"}
        ),
        "automation/trigger-id-typo-in-template #0": frozenset(
            {"sensor.croton_soil_moisture"}
        ),
        "automation/trigger-id-typo-in-template #1": frozenset(
            {"sensor.dracaena_soil_moisture"}
        ),
        "automation/trigger-id-typo-in-template #2": frozenset(
            {"sensor.anthurium_soil_moisture"}
        ),
        "automation/uppercase-entity-id-in-template #0": frozenset(
            {"sensor.pump_interval"}
        ),
        "automation/uppercase-entity-id-in-template #1": frozenset(
            {"sensor.pump_interval"}
        ),
        "automation/variables-iif-picks-scene #0": frozenset(
            {"scene.daylight", "scene.evening", "sun.sun"}
        ),
        "automation/wait-for-template-trigger-inside-repeat #0": frozenset(
            {"binary_sensor.garage_door"}
        ),
        "automation/wait-template-continue-on-timeout #0": frozenset(
            {"binary_sensor.washer_running"}
        ),
        "automation/wait-template-continue-on-timeout #1": frozenset(
            {"input_number.washer_timeout"}
        ),
        "automation/weather-forecast-device-and-entity-target #0": frozenset(
            {"weather.home"}
        ),
        "automation/weather-forecast-response-keyed-by-entity #0": frozenset(
            {"weather.home"}
        ),
        "automation/weather-forecast-response-keyed-by-entity #1": frozenset(
            {"weather.home"}
        ),
        "automation/zone-persons-reject-self #0": frozenset(
            {"person.resident_one", "zone.home"}
        ),
        "script/calendar-events-data-template-html #0": frozenset({"calendar.family"}),
        "script/condition-steps #0": frozenset({"vacuum.downstairs"}),
        "script/disabled-steps #0": frozenset({"media_player.old_speaker"}),
        "script/expand-group-selectattr-lt-string #0": frozenset(
            {
                "group.keg_counters",
                "input_number.left_tap_counter",
                "input_number.right_tap_counter",
            }
        ),
        "script/field-example-mentions #0": frozenset({"sensor.old_thermostat"}),
        "script/fields-and-variables #0": frozenset({"light.reading_lamp"}),
        "script/fields-and-variables #1": frozenset({"light.fireplace"}),
        "script/for-each-mappings-condition-key #0": frozenset({"weather.home"}),
        "script/garage-open-by-user-at-home #0": frozenset({"person.alex"}),
        "script/garage-open-by-user-at-home #1": frozenset({"person.sam"}),
        "script/hysteresis-macro-in-custom-action #0": frozenset(
            {"climate.office_trv"}
        ),
        "script/input-datetime-set-from-timestamp #0": frozenset(
            {"sensor.phone_next_alarm"}
        ),
        "script/macro-called-with-entity-argument #0": frozenset(
            {"sensor.electricity_price_today"}
        ),
        "script/macro-import-with-doubled-single-quotes #0": frozenset(
            {"input_datetime.fell_asleep", "input_datetime.woke_up"}
        ),
        "script/returns-response-with-stop #0": frozenset(
            {"scene.high_power", "scene.low_power", "sensor.house_power_average"}
        ),
        "script/state-attr-of-states-indirection #0": frozenset(
            {"input_select.bedside_light_choice"}
        ),
        "script/states-lookup-saved-to-a-variable #1": frozenset(
            {"climate.family_room"}
        ),
        "script/template-condition-yaml-pasted #0": frozenset(
            {"input_datetime.last_manual_light_off"}
        ),
        "script/template-condition-yaml-pasted #1": frozenset(
            {"input_datetime.last_manual_light_off"}
        ),
        "script/todo-get-items-status-filter #0": frozenset({"todo.chores"}),
        "script/wait-for-trigger #0": frozenset({"binary_sensor.window"}),
        "dashboard/auto-entities-template-builds-cards #0": frozenset(
            {"input_number.power_warning", "sensor.power_demand"}
        ),
        "dashboard/entity-badge-color-template-with-hash-lines #0": frozenset(
            {"sensor.home_battery_level"}
        ),
        "dashboard/fire-dom-event-browser-mod-command-card #0": frozenset(
            {"sensor.washer_remaining"}
        ),
        "dashboard/markdown-card-entity-id-option #0": frozenset(
            {"input_text.vacuum_queue", "sensor.vacuum_battery"}
        ),
        "dashboard/multiple-entity-row-template-name #0": frozenset(
            {"sensor.lounge_humidity_min_today"}
        ),
        "dashboard/mushroom-chips-conditional-chip #0": frozenset(
            {"binary_sensor.waste_pickup_today"}
        ),
        "dashboard/mushroom-template-card-area-key #2": frozenset({"light.kitchen"}),
        "dashboard/picture-elements-state-icon-script-with-card-mod #0": frozenset(
            {"climate.living_room"}
        ),
        "dashboard/sections-view-visibility-and-include #0": frozenset(
            {"input_boolean.test_environment"}
        ),
        "dashboard/sections-view-visibility-and-include #1": frozenset(
            {"light.living_room"}
        ),
        "dashboard/sections-view-visibility-and-include #2": frozenset(
            {"binary_sensor.living_room_motion"}
        ),
        "dashboard/template-entity-row-config-entity-in-filter #0": frozenset(
            {"group.core_updates"}
        ),
        "dashboard/whole-dashboard-with-tags #0": frozenset(
            {"sensor.rain_today", "sensor.wind_speed"}
        ),
    },
    Reader.NOT_ENTITY_IDS: {
        "automation/states-lookup-of-weather-attribute #0": frozenset(
            {"weather.home.temperature"}
        ),
        "script/states-lookup-saved-to-a-variable #0": frozenset(
            {"climate.family_room.temperature"}
        ),
        "dashboard/conditional-card-template-condition-not-supported #0": frozenset(
            {"sensor"}
        ),
    },
    Reader.ATTRIBUTES: {
        "automation/expand-group-entity-id-attribute-all-on #0": frozenset(
            {("binary_sensor.downstairs_occupancy_group", "entity_id")}
        ),
        "automation/metadata-templates #0": frozenset(
            {("sensor.old_power_meter", "power")}
        ),
        "automation/numeric-state-attribute-the-sensor-is #0": frozenset(
            {("sensor.watch_battery", "battery_status")}
        ),
        "automation/partial-entity-id-with-inline-template #0": frozenset(
            {("media_player.living_room_tv", "source")}
        ),
        "automation/payload-description #0": frozenset(
            {("sensor.outdoor_temperature", "Unit")}
        ),
        "automation/payload-description #1": frozenset(
            {("sensor.indoor_temperature", "unit_of_measurement")}
        ),
        "automation/payload-description #2": frozenset(
            {("sensor.indoor_temperature", "unit_of_measurement")}
        ),
        "automation/payload-description #5": frozenset(
            {("sensor.outdoor_temperature", "unit_of_measurement")}
        ),
        "automation/state-attr-old-state #0": frozenset(
            {("light.living_room", "old_state")}
        ),
        "automation/state-attr-plural-typo-variable-named-list #0": frozenset(
            {("sensor.schedule_entities", "schedules_list")}
        ),
        "automation/state-trigger-to-null-attribute-changes #0": frozenset(
            {("media_player.living_room", "media_title")}
        ),
        "automation/states-lookup-of-weather-attribute #0": frozenset(
            {("weather.home", "temperature")}
        ),
        "automation/template-condition-closing-braces-only #0": frozenset(
            {("sensor.phone_last_notification", "android.title")}
        ),
        "automation/template-condition-in-parentheses #0": frozenset(
            {("climate.living_room", "temperature")}
        ),
        "automation/template-lookup-shapes #1": frozenset(
            {("media_player.living_room", "source")}
        ),
        "automation/template-lookup-shapes #2": frozenset(
            {
                ("climate.living_room", "current_temperature"),
                ("light.kitchen", "brightness"),
            }
        ),
        "automation/zone-persons-reject-self #0": frozenset({("zone.home", "persons")}),
        "script/field-example-mentions #0": frozenset(
            {("sensor.old_thermostat", "temperature")}
        ),
        "script/fields-and-variables #0": frozenset(
            {("light.reading_lamp", "brightness")}
        ),
        "script/fields-and-variables #1": frozenset(
            {("light.fireplace", "brightness")}
        ),
        "script/garage-open-by-user-at-home #1": frozenset({("person.sam", "user_id")}),
        "dashboard/multiple-entity-row-template-name #0": frozenset(
            {("sensor.lounge_humidity_min_today", "updated_at")}
        ),
        "dashboard/mushroom-chips-conditional-chip #0": frozenset(
            {("binary_sensor.waste_pickup_today", "icon")}
        ),
    },
    Reader.STATES: {
        "automation/action-names-chosen-in-template #0": frozenset(
            {("sun.sun", "below_horizon")}
        ),
        "automation/binary-sensor-state-in-on-or-open #0": frozenset(
            {
                ("binary_sensor.kids_room_window", 'on (one of "on", "open")'),
                ("binary_sensor.kids_room_window", 'open (one of "on", "open")'),
            }
        ),
        "automation/persistent-notification-id-with-iif #0": frozenset(
            {("persistent_notification.trash_today", "notifying")}
        ),
        "automation/startswith-prefix-namespace-loop #0": frozenset(
            {("input_boolean.notify_debug", "on")}
        ),
        "automation/state-comparisons-reversed-and-lists #0": frozenset(
            {
                (
                    "alarm_control_panel.home",
                    'armed_away (one of "armed_away", "armed_night")',
                ),
                (
                    "alarm_control_panel.home",
                    'armed_night (one of "armed_away", "armed_night")',
                ),
                ("cover.garage_door", "open"),
            }
        ),
        "automation/states-or-states-truthiness #1": frozenset(
            {("media_player.living_room_tv", "on")}
        ),
        "automation/template-guard-against-four-empty-values #0": frozenset(
            {
                (
                    "media_player.living_room",
                    ' (not one of "", "none", "unavailable", "unknown")',
                ),
                (
                    "media_player.living_room",
                    'none (not one of "", "none", "unavailable", "unknown")',
                ),
                (
                    "media_player.living_room",
                    'unavailable (not one of "", "none", "unavailable", "unknown")',
                ),
                (
                    "media_player.living_room",
                    'unknown (not one of "", "none", "unavailable", "unknown")',
                ),
            }
        ),
        "automation/template-lookup-shapes #0": frozenset({("person.alex", "home")}),
        "automation/template-lookup-shapes #1": frozenset(
            {("input_select.house_mode", 'Away (not one of "Away")')}
        ),
        "automation/template-trigger-quoted-inside-block-scalar #0": frozenset(
            {
                ("input_boolean.resident_one_home", "off"),
                ("input_boolean.resident_two_home", "off"),
            }
        ),
        "automation/variables-iif-picks-scene #0": frozenset(
            {("sun.sun", "above_horizon")}
        ),
        "automation/wait-for-template-trigger-inside-repeat #0": frozenset(
            {("binary_sensor.garage_door", "off")}
        ),
        "automation/wait-template-continue-on-timeout #0": frozenset(
            {("binary_sensor.washer_running", "off")}
        ),
        "script/condition-steps #0": frozenset({("vacuum.downstairs", "docked")}),
        "script/disabled-steps #0": frozenset({("media_player.old_speaker", "idle")}),
        "script/garage-open-by-user-at-home #0": frozenset({("person.alex", "home")}),
        "script/garage-open-by-user-at-home #1": frozenset({("person.sam", "home")}),
        "script/wait-for-trigger #0": frozenset({("binary_sensor.window", "off")}),
        "dashboard/picture-elements-state-icon-script-with-card-mod #0": frozenset(
            {("climate.living_room", 'off (not one of "off")')}
        ),
        "dashboard/sections-view-visibility-and-include #0": frozenset(
            {("input_boolean.test_environment", "on")}
        ),
        "dashboard/sections-view-visibility-and-include #2": frozenset(
            {("binary_sensor.living_room_motion", "on")}
        ),
    },
    Reader.DEVICES: {
        "automation/device-attr-with-device-id-literal #0": frozenset(
            {"8f1a3b7c9d2e4f60a1b2c3d4e5f60718"}
        ),
        "automation/device-attr-with-device-id-literal #1": frozenset(
            {"8f1a3b7c9d2e4f60a1b2c3d4e5f60718"}
        ),
    },
    Reader.AREAS: {
        "automation/templated-device-id-target #0": frozenset({"lounge"}),
    },
    Reader.FLOORS: {
        "automation/label-and-floor-template-functions-in-target #0": frozenset(
            {"outside"}
        ),
    },
    Reader.LABELS: {
        "automation/label-and-floor-template-functions-in-target #0": frozenset(
            {"garden_lights"}
        ),
        "automation/label-entities-template-trigger #0": frozenset({"critical"}),
    },
    Reader.TRIGGER_IDS: {
        "automation/trigger-id-typo-in-template #3": frozenset(
            {"anthurium", "croton", "draceana"}
        ),
    },
    Reader.USER_IDS: {
        "automation/manual-change-by-user-context #1": frozenset(
            {"5e4d3c2b1a0948f7e6d5c4b3a2918070"}
        ),
        "script/garage-open-by-user-at-home #0": frozenset(
            {"6b5a49382716f0e1d2c3b4a5968778a9"}
        ),
    },
}
