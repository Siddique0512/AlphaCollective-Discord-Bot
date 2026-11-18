import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveStatusBasePath, resolveStatusPort } from './vite-env.mjs';

const builtSiteDirectory = fileURLToPath(
  new URL('./dist/public/', import.meta.url),
);

const contentTypes = new Map([
  ['.css', 'text/css; charset=utf-8'],
  ['.html', 'text/html; charset=utf-8'],
  ['.ico', 'image/x-icon'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.webp', 'image/webp'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
]);

function sendText(res, statusCode, body, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(statusCode, {
    'content-type': contentType,
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

export function createStatusServer({
  publicDirectory = builtSiteDirectory,
  port = resolveStatusPort(process.env.PORT),
  host = '0.0.0.0',
  basePath = resolveStatusBasePath(process.env.BASE_PATH),
} = {}) {
  const root = path.resolve(publicDirectory);
  const indexFile = path.join(root, 'index.html');

  if (!existsSync(indexFile) || !statSync(indexFile).isFile()) {
    throw new Error(
      `Alpha Status production files are missing at ${root}; run the Alpha Status build before starting.`,
    );
  }

  const server = createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('allow', 'GET, HEAD');
      sendText(res, 405, 'Method not allowed');
      return;
    }

    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://status.local').pathname);
    } catch {
      sendText(res, 400, 'Invalid request path');
      return;
    }
    if (pathname.includes('\0')) {
      sendText(res, 400, 'Invalid request path');
      return;
    }

    if (pathname === '/healthz') {
      const body = JSON.stringify({ status: 'ok' });
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(body),
        'cache-control': 'no-store',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return;
    }

    const mountPath = basePath === '/' ? '/' : basePath.slice(0, -1);
    if (basePath !== '/' && pathname === mountPath) {
      res.writeHead(308, { location: basePath, 'cache-control': 'no-store' });
      res.end();
      return;
    }
    if (basePath !== '/' && !pathname.startsWith(basePath)) {
      sendText(res, 404, 'Not found');
      return;
    }
    const sitePath = basePath === '/' ? pathname : pathname.slice(mountPath.length);
    const relativePath = sitePath.replace(/^\/+/, '');
    const requestedFile = path.resolve(root, relativePath);
    if (requestedFile !== root && !requestedFile.startsWith(`${root}${path.sep}`)) {
      sendText(res, 404, 'Not found');
      return;
    }

    let file = requestedFile;
    let isFallback = false;
    if (!existsSync(file) || !statSync(file).isFile()) {
      if (path.extname(sitePath) || sitePath.startsWith('/assets/')) {
        sendText(res, 404, 'Not found');
        return;
      }
      file = indexFile;
      isFallback = true;
    }

    const extension = path.extname(file).toLowerCase();
    res.writeHead(200, {
      'content-type': contentTypes.get(extension) ?? 'application/octet-stream',
      'content-length': statSync(file).size,
      'cache-control': isFallback || path.basename(file) === 'index.html'
        ? 'no-cache'
        : sitePath.startsWith('/assets/')
          ? 'public, max-age=31536000, immutable'
          : 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    createReadStream(file).on('error', () => {
      if (!res.headersSent) sendText(res, 500, 'Unable to read site asset');
      else res.destroy();
    }).pipe(res);
  });

  return { server, host, port };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let statusServer;
  try {
    statusServer = createStatusServer();
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Alpha Status failed to start.');
    process.exitCode = 1;
  }

  if (statusServer) {
    const { server, host, port } = statusServer;
    server.listen(port, host, () => {
      console.info(`Alpha Status production server listening on ${host}:${port}`);
    });
    server.once('error', (error) => {
      console.error(`Alpha Status failed to bind: ${error.message}`);
      process.exitCode = 1;
    });
    const close = () => server.close(() => process.exit(0));
    process.once('SIGTERM', close);
    process.once('SIGINT', close);
  }
}
