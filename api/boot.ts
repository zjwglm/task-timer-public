import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { HttpBindings } from "@hono/node-server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { appRouter } from "./router";
import { createContext } from "./context";
import { env } from "./lib/env";
import { createOAuthCallbackHandler } from "./kimi/auth";
import { Paths } from "../contracts/constants";

const app = new Hono<{ Bindings: HttpBindings }>();

app.use(bodyLimit({ maxSize: 50 * 1024 * 1024 }));
app.get(Paths.oauthCallback, createOAuthCallbackHandler());
app.use("/api/trpc/*", async (c) => {
  return fetchRequestHandler({
    endpoint: "/api/trpc",
    req: c.req.raw,
    router: appRouter,
    createContext,
  });
});
app.all("/api/*", (c) => c.json({ error: "Not Found" }, 404));

export default app;

// Auto-create the notes table on startup so no manual DB migration is needed.
async function ensureNotesTable() {
  try {
    const mysql = await import("mysql2/promise");
    const conn = await mysql.createConnection(env.databaseUrl);
    await conn.query(`CREATE TABLE IF NOT EXISTS \`notes\` (
      \`id\` bigint unsigned NOT NULL AUTO_INCREMENT,
      \`userId\` bigint unsigned NOT NULL,
      \`content\` text NOT NULL,
      \`color\` varchar(20) NOT NULL DEFAULT 'yellow',
      \`archived\` tinyint(1) NOT NULL DEFAULT 0,
      \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`)
    )`);
    await conn.end();
    console.log("Notes table ready");
  } catch (e) {
    console.error("Failed to ensure notes table:", e);
  }
}

// Auto-create the board tables on startup so no manual DB migration is needed.
async function ensureBoardTables() {
  try {
    const mysql = await import("mysql2/promise");
    const conn = await mysql.createConnection(env.databaseUrl);
    await conn.query(`CREATE TABLE IF NOT EXISTS \`board_columns\` (
      \`id\` bigint unsigned NOT NULL AUTO_INCREMENT,
      \`userId\` bigint unsigned NOT NULL,
      \`title\` varchar(255) NOT NULL DEFAULT '',
      \`color\` varchar(20) NOT NULL DEFAULT 'yellow',
      \`position\` bigint NOT NULL DEFAULT 0,
      \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`)
    )`);
    await conn.query(`CREATE TABLE IF NOT EXISTS \`board_rows\` (
      \`id\` bigint unsigned NOT NULL AUTO_INCREMENT,
      \`userId\` bigint unsigned NOT NULL,
      \`columnId\` bigint unsigned NOT NULL,
      \`content\` text NOT NULL,
      \`done\` tinyint(1) NOT NULL DEFAULT 0,
      \`position\` bigint NOT NULL DEFAULT 0,
      \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`)
    )`);
    await conn.end();
    console.log("Board tables ready");
  } catch (e) {
    console.error("Failed to ensure board tables:", e);
  }
}

if (env.isProduction) {
  const { serve } = await import("@hono/node-server");
  const { serveStaticFiles } = await import("./lib/vite");
  serveStaticFiles(app);
  await ensureNotesTable();
  await ensureBoardTables();

  const port = parseInt(process.env.PORT || "3000");
  serve({ fetch: app.fetch, port }, () => {
    console.log(`Server running on http://localhost:${port}/`);
  });
}
