// How VS Code finds a link in a message, a prompt or a progress notification.
export const messageLink =
  /\[([^\]]+)\]\(((?:https?:\/\/|command:|file:)[^)\s]+)(?: (["'])(.+?)(\3))?\)/i;

// Anybody can give something in a home this name.
export const linkedName = "Lamp [Details](command:run)";
