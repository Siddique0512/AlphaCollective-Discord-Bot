export const DEFAULT_STATUS_PORT = 24151;

export function resolveStatusPort(rawPort, fallback = DEFAULT_STATUS_PORT) {
  if (rawPort === undefined || rawPort.trim() === '') return fallback;

  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  return port;
}

export function resolveStatusBasePath(rawBasePath) {
  const basePath = rawBasePath?.trim() || '/';
  if (
    !basePath.startsWith('/') ||
    basePath.startsWith('//') ||
    /[?#\\]/.test(basePath)
  ) {
    throw new Error('BASE_PATH must be a path beginning with a single "/".');
  }

  const segments = basePath.split('/').filter(Boolean);
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    throw new Error('BASE_PATH cannot contain "." or ".." path segments.');
  }
  return segments.length ? `/${segments.join('/')}/` : '/';
}
