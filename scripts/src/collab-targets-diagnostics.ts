const expectedRelations = new Set([
  "alpha_collab_targets",
  "alpha_collab_target_settings",
  "alpha_collab_submissions",
  "public.alpha_collab_targets",
  "public.alpha_collab_target_settings",
  "public.alpha_collab_submissions",
]);

function errorParts(error: unknown) {
  let current = error;
  let code: string | undefined;
  const messages: string[] = [];
  for (let depth = 0; depth < 5 && current && typeof current === "object"; depth += 1) {
    const record = current as { code?: unknown; message?: unknown; cause?: unknown };
    if (
      code === undefined &&
      (typeof record.code === "string" || typeof record.code === "number")
    ) {
      code = String(record.code);
    }
    if (typeof record.message === "string") messages.push(record.message);
    current = record.cause;
  }
  return { code, messages };
}

function missingRelationName(message: string | undefined) {
  if (!message) return undefined;
  const match = message.match(
    /relation\s+(?:"([^"]+)"\."([^"]+)"|"([^"]+)"|([a-z_][a-z0-9_.]*))\s+does not exist/i,
  );
  const raw = match?.[1]
    ? `${match[1]}.${match[2]}`
    : match?.[3] ?? match?.[4];
  if (!raw || !expectedRelations.has(raw)) return undefined;
  return raw.includes(".") ? raw : `public.${raw}`;
}

/**
 * Emit only the SQLSTATE and known Collab relation name, never the raw
 * PostgreSQL message, which can include query details or values.
 */
export function collabTargetDatabaseDiagnostic(error: unknown) {
  const { code, messages } = errorParts(error);
  if (code !== "42P01") return {};
  const relation = messages.map(missingRelationName).find(Boolean);
  return {
    sqlState: code,
    ...(relation ? { missingRelation: relation } : {}),
  };
}
