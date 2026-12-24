"""Spook - Your homie. Why the walk says what it says: a code, its facts, its words.

An agent reads why in English. The editor speaks the language of whoever
reads it, so it gets a code with the facts, and words it itself. Both come
from the table below: a `Why` is its English, and carries the code and the
facts it was made of. So nothing can be said to one and left out for the
other, and what an agent reads stays what it was, down to the last word.

A code nobody wrote down here cannot be used, and a test holds the table to
the one in the VS Code extension, both ways.

Text of Home Assistant itself is no code: nobody can translate that. It goes
in as `home_assistant`, cleaned by `safe_error_message`, so whoever shows it
knows whose words they are.
"""

from __future__ import annotations

from string import Formatter
from typing import Any, Final

from ..runs.trace_errors import safe_error_message

# The words of each code, with its facts in them. A fact that is a `because`
# is a `Why` itself.
WORDS: Final[dict[str, str]] = {
    # Text that is not Spook's: of Home Assistant, and of who wrote the stop.
    "home_assistant": "{said}",
    "stop_with_error": "{message}",
    # What a step reads that the walk does not know.
    "reads_unknown": "it reads {name}: {because}",
    "reads_changed": "it reads {entity_id}, {because}",
    "reads_house": "it reads the house, after {because}",
    "reads_clock": "it reads the time, after {because}",
    # Why a value is not known.
    "no_trigger_given": "no trigger was given, so nothing says what started the run",
    "not_there_yet": "Home Assistant does not have it yet",
    "context_of_a_run": "a run makes a context of its own",
    "trigger_data_not_given": "the trigger data was not given, so it is not known",
    "trigger_data_partly_known": "only part of the trigger data is known",
    "set_by_a_trigger": "a trigger sets it, and no trigger was given",
    "drawn": "it is drawn at random",
    "response": "it is the response of {step}, which only a real run gives",
    "response_if_any": (
        "it is the response of {step}, which only a real run gives, if any: "
        "with continue_on_error, a failing call sets none"
    ),
    "wait_for_the_house": "only the wait itself tells, and it waits for the house",
    "wait_for_something": (
        "only the wait itself tells, and it waits for something to happen"
    ),
    "set_by_a_waited_trigger": "a trigger of {step} sets it, if one fires",
    # What an earlier step did, so what a later one reads is not known.
    "step_changes": "which {step} changes",
    "step_may_change": "which {step} may change",
    "step_waits": "{step} waits",
    "step_hands_over": "{step} hands over {field}",
    "step_calls": "{step} calls {action}",
    "step_fires": "{step} fires {event}, and something listens for it",
    "step_runs": "which {step} runs",
    "step_starts": "{step} starts {entity_id}, and goes on beside it",
    "step_goes_on": "whatever {step} started this from goes on beside it",
    # What is not known at another time than now.
    "state_of_now": (
        "it follows the clock, and this is its state of now, at another time"
    ),
    "how_long_at_another_time": (
        "how long something has been as it is, is not known at another time than now"
    ),
    "condition_at_another_time": (
        "Spook cannot tell what a {kind} condition says at another time than now"
    ),
    "clock_not_pretended": (
        "it reads the clock in a way Spook cannot pretend another time for"
    ),
    # Why the walk stops at a step.
    "scene_not_walked": "it turns on a scene, which the dry run does not walk yet",
    "device_action_not_walked": (
        "it is a device action, which the dry run does not walk yet"
    ),
    "event_not_walked": "it fires an event, which the dry run does not walk yet",
    "parallel_not_walked": (
        "it runs steps side by side, which the dry run does not walk yet"
    ),
    # Loops are walked by now. The extension still words this one.
    "repeat_not_walked": "it repeats steps, which the dry run does not walk yet",
    "step_kind_unknown": "Spook does not know a {kind} step",
    # Loops.
    "rounds_unknown": "how often it repeats is not known: {because}",
    "too_many_rounds": (
        "it repeats too often to follow to the end: Spook stopped after {rounds} rounds"
    ),
    # Scripts that are called.
    "script_calls_itself": (
        "{entity_id} is what runs here already: it calls itself, directly or "
        "through another script, and Spook does not follow that round and round"
    ),
    "scripts_too_deep": (
        "it calls {entity_id}, {depth} scripts deep, and Spook goes no deeper"
    ),
    "too_many_steps": (
        "it calls {entity_id} after more steps in loops and scripts than Spook follows"
    ),
    "script_unreadable": "Spook cannot read {entity_id}: {because}",
    "script_not_opened": (
        "it calls {entity_id}, which is not saved where the editor can open "
        "it, or changed since Home Assistant loaded it"
    ),
    "script_fields_unknown": (
        "which fields it hands to {entity_id} is not known: {because}"
    ),
    "script_may_run_already": (
        "whether {entity_id} runs already by then is not known: {because}"
    ),
    "script_runs_already": (
        "{entity_id} runs already, and with mode {mode} it does not start again"
    ),
    "script_turns_this_off": (
        "{entity_id} goes on beside this automation and turns it off, which "
        "stops this run: how far it gets is not known"
    ),
    "enabled_drawn": "whether it is enabled is drawn at random",
    "enabled_unknown": "whether it is enabled is not known: {because}",
    "response_may_be_missing": (
        "whether it ends with an error is not known: {because}"
    ),
    "runs_something_else": (
        "{action} starts another run. Following it is not something the dry "
        "run does yet."
    ),
    "changes_the_setup": (
        "{action} changes how the house is set up, which the dry run does not follow"
    ),
    "toggles_itself": "it toggles this automation, and {because}",
    "may_turn_itself_off": (
        "it turns this automation off, and whether that stops this run is not "
        "known: {because}"
    ),
    "stop_actions_unclear": (
        "it turns this automation off with a stop_actions that is no yes or no"
    ),
    # Conditions.
    "condition_reads_unknown": (
        "Spook cannot tell what a {kind} condition reads, and an earlier step "
        "changes the house"
    ),
    "value_template_reads_unknown": (
        "Spook cannot tell what the value template of a numeric_state "
        "condition reads, and an earlier step changes the house"
    ),
    "template_draws": "a template draws something at random",
    "condition_draws": "a {kind} condition draws at random",
    # Waits.
    "duration_drawn": "its {key} is drawn at random",
    "duration_unknown": "its {key} is not known: {because}",
    "may_time_out": (
        "it waits with a timeout, and continue_on_timeout ends the run when it "
        "times out: whether it does is not known"
    ),
    "wait_draws": "it draws something at random",
    "times_out_unknown": "whether it times out is not known: {because}",
    "waits_forever": (
        "it waits forever: its template is false now, and reads nothing that "
        "could make it true"
    ),
    # Calls: what is called, on what, with what.
    "action_unknown": "which action it calls is not known: {because}",
    "target_unknown": "what it aims at is not known: {because}",
    "target_may_be_invalid": (
        "what it aims at may not be valid, and the rest of its data is not known"
    ),
    "features_unknown": (
        "whether {entity_id} supports {action} is not known: {because}"
    ),
    "features_unreadable": (
        "Home Assistant keeps the features it needs where Spook cannot read them"
    ),
    "data_may_be_refused": (
        "whether the action takes its data is not known: {because}"
    ),
    "entity_may_refuse": ("whether {entity_id} takes the call is not known: {because}"),
    "data_unknown": "its data is not known: {because}",
    "replaces_with_unknown": (
        "it replaces itself, but its data is not known: {because}"
    ),
    "no_rule_no_entity": "Spook has no rule for {action}, and it aims at no entity",
    "variable_draws": "variable {name} draws something at random",
    # Verdicts: why it is not known whether a call changes an entity.
    "no_rule": "Spook has no rule for {action} yet",
    "no_options": "{entity_id} lists no options",
    "is_a_group": (
        "{entity_id} is a group: Home Assistant hands the call on to its "
        "members, each as it is"
    ),
    "data_handed_on": (
        "{action} hands its data on to {handed_to}, which Spook does not judge"
    ),
    "other_domain": (
        "{entity_id} is no {domain} entity; what {action} does with it is up to "
        "the action"
    ),
    "text_may_be_refused": (
        "{entity_id} may refuse this text: it says nothing of what it takes, or "
        "the text is too long, too short or off its pattern"
    ),
    "amount_may_be_refused": (
        "{action} refuses an amount that is not a multiple of the step, which "
        "Spook does not judge yet"
    ),
    "preset_modes_not_reported": (
        "{entity_id} does not report its preset modes, so whether it takes "
        "{value} is not known"
    ),
    "field_missing": "the call gives no {field}",
    "range_not_reported": "{entity_id} does not say its range",
    "options_not_reported": "{entity_id} does not list its options",
    "text_may_be_left_alone": (
        "{entity_id} may not take this text: it says nothing of what it takes, "
        "or the text is too long, too short or off its pattern"
    ),
    "step_with_amount": "{action} with an amount or cycle is not judged yet",
    "step_not_reported": "{entity_id} does not say its value, step and range",
    "steps_from_where_it_is": (
        "{action} steps from where {entity_id} is, and stops at the end of its "
        "range, which Spook does not judge yet"
    ),
    "asks_for_more": "it asks for {field}, which Spook does not judge yet",
    "steps_brightness": (
        "it steps the brightness, which stops at full and at off; Spook does "
        "not judge that yet"
    ),
    "brightness_no_number": "the brightness it asks for is no number",
    "default_profile": "a default light profile applies to it",
    "color_temperature_as_color": (
        "it asks for a color temperature, which Home Assistant turns into a "
        "color for this light"
    ),
    "color_temperature_out_of_range": (
        "the color temperature is outside what the light reports"
    ),
    "notification_text_unknown": (
        "an earlier step shows it with text that is not known, so whether this "
        "text is new is not known either: {because}"
    ),
    "clears_a_phone": (
        "it clears the notification with tag {tag}; whether the phone shows one "
        "now, Home Assistant does not know. A second run changes nothing"
    ),
    "replaces_on_a_phone": (
        "it replaces the notification with tag {tag} and alerts once; whether "
        "the phone shows it now, Home Assistant does not know. A second run "
        "changes nothing"
    ),
    # Errors a real run would meet.
    "response_not_defined": "Response variable '{name}' is not defined",
    "count_no_number": "Its count is no whole number: {value}",
    "items_no_list": "What it repeats for is no list.",
    "script_response_no_mapping": "The response of {entity_id} is no mapping.",
    "no_time_period": "Its {key} is no time period: {because}",
    "timed_out": ("The wait timed out, and continue_on_timeout ends the run there."),
    "action_not_found": "The action {action} does not exist.",
    "only_gives_a_response": (
        "it only gives a response, and no response_variable takes it"
    ),
    "gives_no_response": "it gives no response, but has a response_variable",
    "features_missing": "{entity_id} does not support {action}.",
    "outside_the_range": (
        "{value} is outside the range of {entity_id}, {min} to {max}."
    ),
    "not_an_option": "{value} is not an option of {entity_id}.",
    "not_a_preset_mode": "{value} is not a preset mode of {entity_id}.",
    "trigger_variables_fail": (
        "They do not render, so Home Assistant sets up no trigger: {because}"
    ),
    # How a run stops without a stop step.
    "turns_itself_off": "It turns this automation off, which stops this run.",
    # Notes on a step.
    "error_passed_over": (
        "continue_on_error: an error the integration raises here is passed "
        "over. Spook cannot tell whether it would."
    ),
    "alerts_again": (
        "it replaces the notification with tag {tag} on the phone, and still "
        "alerts again: only an Android phone told alert_once does not"
    ),
    "ends_this_sequence": "this sequence, the run goes on after it",
    "ends_this_round": "this round, the loop goes on after it",
    "ends_this_script": "this script, whatever called it goes on",
    # Notes on the whole: what matters for a real start now.
    "is_off": "It is off: its triggers would not start it.",
    "runs_already": (
        "It runs right now and its mode is single: a real start now would be dropped."
    ),
    "trigger_disabled": "Trigger {index} is disabled: it would not start a run.",
    "trigger_not_just_now": (
        "{entity_id} is {state} now, so with the current state this trigger "
        "could not have just fired."
    ),
    "fields_not_given": (
        "Fields not given: {names}. Templates read them as undefined, like a "
        "run without them."
    ),
    "not_assumed": (
        "Home Assistant has no state for {entity_id}, so Spook did not assume "
        "one: the walk reads it as missing, as a real run would."
    ),
    # Why a call may reach something that opens, unlocks or arms.
    "may_reach_this": "{action} may reach {entity_id}, if the run gets there",
    "may_reach_any": "{action} may reach it, and what it aims at is not known",
    "handed_over": "{action} is handed {entity_id}, and may use it",
    # Why there is no walk at all, or no second one to compare it with.
    "too_slow": "It takes too long to tell.",
    "devices_not_loaded": (
        "Checking it can make Home Assistant set up or install {names} first."
    ),
    "not_saved": "Home Assistant has nothing saved under this ID.",
    "not_managed": "It is written by hand, so Spook cannot read the saved version.",
    "saved_unreadable": "Home Assistant could not read the saved version.",
    "no_such_trigger_saved": "The saved version does not have this trigger.",
    "invalid": "It does not validate: {because}",
    "invalid_no_reason": "It does not validate.",
    "no_trigger_with_id": "It has no trigger with ID {id}.",
    "which_trigger": "Say which trigger, by its index or its ID.",
    "no_trigger_at": "It has {count} triggers, so there is no trigger {index}.",
    "which_entity": (
        "Say which entity {key} is of, with entity_id in the trigger data."
    ),
    "not_a_moment": "{key} is not a date and time.",
    "not_an_entity_id": ("{asked} is no entity ID, like binary_sensor.kitchen_leak."),
    "assume_unknown_keys": (
        "Assume {entity_id} as a state, or as {{state, attributes}}, not with {names}."
    ),
    "assume_no_attributes": ("The attributes to assume for {entity_id} are no object."),
    "assume_no_state": (
        "Give the state to assume for {entity_id} the way Home Assistant writes "
        "it, like 'on' or '21.5'."
    ),
}


def facts_of(code: str) -> list[str]:
    """Return the names of the facts a code comes with."""
    return [
        name
        for _text, name, _spec, _conversion in Formatter().parse(WORDS[code])
        if name
    ]


class Why(str):
    """A reason in English, that knows its code and what it was made of.

    It is the text an agent reads, so whatever took a reason as text still
    does. Whoever words it anew reads the code and the facts.
    """

    __slots__ = ("code", "facts")

    code: str
    facts: dict[str, Any]


def why(code: str, **facts: Any) -> Why:
    """Return the reason with this code, about these facts."""
    said = Why(
        WORDS[code].format(
            **{
                name: ", ".join(map(str, value)) if isinstance(value, list) else value
                for name, value in facts.items()
            }
        )
    )
    said.code = code
    said.facts = facts
    return said


def of_home_assistant(err: BaseException | str) -> Why:
    """Return what Home Assistant said, without what a template read."""
    return why("home_assistant", said=safe_error_message(str(err)))


class NotSaid(str):
    """What stands in an answer in place of a value that is not known."""

    __slots__ = ("why",)

    why: Why


def not_said(reason: Why) -> NotSaid:
    """Return what to put in place of a value, for this reason."""
    text = NotSaid(f"unknown: {reason}")
    text.why = reason
    return text


def in_words(value: Any) -> Any:
    """Return an answer in plain English, the way the agents read it."""
    if isinstance(value, dict):
        return {key: in_words(inner) for key, inner in value.items()}
    if isinstance(value, list):
        return [in_words(inner) for inner in value]
    if isinstance(value, (Why, NotSaid)):
        return str(value)
    return value
