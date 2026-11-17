import express, { type Express } from "express";
import cors from "cors";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";

const app: Express = express();
export const statusSiteDirectory = fileURLToPath(
  new URL("../../alpha-status/dist/public/", import.meta.url),
);
export const statusSiteIndex = path.join(statusSiteDirectory, "index.html");

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use("/api", router);
app.use(express.static(statusSiteDirectory, { index: false }));
app.use((req, res, next) => {
  if (req.path.startsWith("/api") || (req.method !== "GET" && req.method !== "HEAD")) {
    next();
    return;
  }
  res.sendFile(statusSiteIndex, (error) => {
    if (error) next(error);
  });
});

export default app;
