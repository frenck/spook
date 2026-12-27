// What makes a row of an automation a step, a condition or a trigger.
export const conditionKeys = ["condition", "and", "or", "not"];
export const triggerKeys = ["trigger", "platform", "triggers"];
export const stepKeys = [
  ...["action", "service", "service_template", "event", "scene", "stop"],
  ...["delay", "wait_template", "wait_for_trigger", "variables", "device_id"],
  ...["if", "choose", "repeat", "parallel", "sequence"],
  ...["set_conversation_response", ...conditionKeys],
];
