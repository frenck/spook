export function mapping(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function mappings(value: unknown) {
  return Array.isArray(value) ? value.filter(mapping) : [];
}

// Written as an entity ID. Home Assistant may not know the entity.
export function isEntityId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9_]+\.[a-z0-9_]+$/.test(value);
}

export function hex(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

// What went wrong according to the home or the connection, when that is known.
export function errorCode(error: unknown) {
  return mapping(error) && error.code !== undefined
    ? String(error.code)
    : undefined;
}

// The answer to a request can get lost while Home Assistant still does it.
export function answerLost(error: unknown) {
  const code = errorCode(error);
  return code === "disconnected" || code === "timeout";
}

// What an error has to say, or something else when it is not an error at all.
export function messageOf(error: unknown, otherwise: string) {
  return error instanceof Error ? error.message : otherwise;
}

// An error that others can tell apart by its code.
export class CodedError<Code extends string = string> extends Error {
  readonly code: Code;

  constructor(code: Code, message?: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}
