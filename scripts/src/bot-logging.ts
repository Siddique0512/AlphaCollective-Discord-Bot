import pino from "pino";

// Discord errors can contain callback tokens in URLs; database errors can
// include SQL parameters. Log only diagnostic identifiers, never raw payloads.
export function serializeBotError(error: unknown) {
  const record =
    error !== null && typeof error === "object"
      ? error as Record<string, unknown>
      : {};
  const name = typeof record.name === "string" ? record.name : "UnknownError";
  const code = record.code;
  return {
    type: /^[\w[\]-]{1,100}$/.test(name) ? name : "Error",
    ...(typeof code === "number" ||
    (typeof code === "string" && /^[\w-]{1,40}$/.test(code))
      ? { code }
      : {}),
  };
}

export function createBotLogger() {
  return pino({
    level: process.env["LOG_LEVEL"] ?? "info",
    serializers: { err: serializeBotError },
  });
}
