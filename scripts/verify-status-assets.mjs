import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const statusSiteDirectory = fileURLToPath(
  new URL("../artifacts/alpha-status/dist/public/", import.meta.url),
);
const indexPath = path.join(statusSiteDirectory, "index.html");

try {
  await access(indexPath);
  const html = await readFile(indexPath, "utf8");
  if (!html.trim()) throw new Error("index.html is empty");

  const references = [...html.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)]
    .map((match) => match[1])
    .filter((reference) => reference && !/^(?:[a-z]+:|#|data:|\/\/)/i.test(reference));

  for (const reference of references) {
    const assetPath = path.join(
      statusSiteDirectory,
      decodeURIComponent(reference.split(/[?#]/, 1)[0]).replace(/^\/+/, ""),
    );
    await access(assetPath);
  }
} catch (error) {
  throw new Error(
    `The AlphaCollective status build is incomplete. Expected a populated site at ${statusSiteDirectory}; build @workspace/alpha-status before building the API server.`,
    { cause: error },
  );
}

console.info(`Verified AlphaCollective status site at ${statusSiteDirectory}`);
