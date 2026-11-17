import { access } from "node:fs/promises";
import app, { statusSiteIndex } from "./app";
import { logger } from "./lib/logger";
import { apiBindHost, parseApiPort } from "./server-config";

const port = parseApiPort(process.env["PORT"]);

try {
  await access(statusSiteIndex);
} catch {
  throw new Error("AlphaCollective status website is missing; run `pnpm build` before starting.");
}

const server = app.listen(port, apiBindHost, () => {
  logger.info({ host: apiBindHost, port }, "AlphaCollective API and status website listening");
});

server.once("error", (error: NodeJS.ErrnoException) => {
  logger.error({ code: error.code, host: apiBindHost, port }, "API server failed to bind.");
  process.exitCode = 1;
});
