export const gestureDocs = "/dashboards/actions/";

type Entry = { key: string; title: string; description: string };

export const gestureActions: readonly Entry[] = [
  {
    key: "more-info",
    title: "More info",
    description: "Open the details dialog for an entity.",
  },
  {
    key: "toggle",
    title: "Toggle",
    description: "Turn the card's entity on or off.",
  },
  {
    key: "perform-action",
    title: "Perform action",
    description:
      "Run a Home Assistant action with the target and inputs you choose.",
  },
  {
    key: "navigate",
    title: "Navigate",
    description: "Go to a view or another page in Home Assistant.",
  },
  {
    key: "url",
    title: "Open URL",
    description: "Open a web address.",
  },
  {
    key: "assist",
    title: "Assist",
    description: "Open Assist to give a command.",
  },
  {
    key: "none",
    title: "No action",
    description: "Disable this gesture.",
  },
];

// Recognize existing configurations without suggesting these for new gestures.
const additionalActions: readonly Entry[] = [
  {
    key: "call-service",
    title: "Call service",
    description: "Run a Home Assistant action using the older service syntax.",
  },
  {
    key: "fire-dom-event",
    title: "Fire browser event",
    description: "Send an event to a custom listener in the browser.",
  },
];

export function gestureAction(key: string) {
  return (
    gestureActions.find((action) => action.key === key) ??
    additionalActions.find((action) => action.key === key)
  );
}

const actionField: Entry = {
  key: "action",
  title: "Gesture action",
  description: "Choose what happens when you use this gesture.",
};
const confirmation: Entry = {
  key: "confirmation",
  title: "Confirm action",
  description: "Ask for confirmation before carrying out this gesture.",
};
const target: Entry = {
  key: "target",
  title: "Action target",
  description: "Choose which entities, devices or areas receive the action.",
};
const inputs: Entry = {
  key: "data",
  title: "Action inputs",
  description: "Supply the fields accepted by the selected action.",
};

function options(action?: string): Entry[] {
  switch (action) {
    case "perform-action":
      return [
        {
          key: "perform_action",
          title: "Home Assistant action",
          description: "Run this action when the gesture occurs.",
        },
        target,
        inputs,
      ];
    case "call-service":
      return [
        {
          key: "service",
          title: "Home Assistant service",
          description: "Choose the service to call when the gesture occurs.",
        },
        target,
        { ...inputs, key: "service_data" },
      ];
    case "navigate":
      return [
        {
          key: "navigation_path",
          title: "Navigation destination",
          description: "Open this path inside Home Assistant.",
        },
        {
          key: "navigation_replace",
          title: "Replace current page",
          description: "Replace the current entry in the browser history.",
        },
      ];
    case "url":
      return [
        {
          key: "url_path",
          title: "Web address",
          description: "Open this URL when the gesture occurs.",
        },
      ];
    case "more-info":
      return [
        {
          key: "entity",
          title: "More info entity",
          description:
            "Override the card's default entity for the details dialog.",
        },
      ];
    case "assist":
      return [
        {
          key: "pipeline_id",
          title: "Assist pipeline",
          description: "Choose last_used, preferred or a specific pipeline ID.",
        },
        {
          key: "start_listening",
          title: "Start listening",
          description:
            "Listen for a voice command as soon as Assist opens on supported devices.",
        },
      ];
    default:
      return [];
  }
}

export function gestureFields(action?: string): readonly Entry[] {
  return action === "none"
    ? [actionField]
    : [actionField, ...options(action), confirmation];
}
