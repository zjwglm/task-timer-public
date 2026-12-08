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
      \`content\` text NOT NULL,
      \`color\` varchar(20) NOT NULL DEFAULT 'yellow',
      \`archived\` tinyint(1) NOT NULL DEFAULT 0,
      \`position\` bigint NOT NULL DEFAULT 0,
      \`createdAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
      \`updatedAt\` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`)
    )`);

    // 兼容早期版本（列内是"任务行"的 board_columns + board_rows 结构）：
    // 1) 老库的 board_columns 没有 content 列，补上（已存在则报 1060，忽略）
    try {
      await conn.query(
        `ALTER TABLE \`board_columns\` ADD COLUMN \`content\` text NOT NULL AFTER \`color\``
      );
    } catch (e) {
      const errno = (e as { errno?: number })?.errno;
      if (errno !== 1060) throw e; // 1060 = Duplicate column name
    }

    // 归档字段：新装的库上面 CREATE 已带 archived；老库在这里补上（已存在报 1060，忽略）
    try {
      await conn.query(
        `ALTER TABLE \`board_columns\` ADD COLUMN \`archived\` tinyint(1) NOT NULL DEFAULT 0 AFTER \`color\``
      );
    } catch (e) {
      const errno = (e as { errno?: number })?.errno;
      if (errno !== 1060) throw e;
    }

    // 2) 如果早期版本的 board_rows 表还在，把每列的行拼成自由文本迁到 content 里
    //    （完成的行补回用户习惯的 " [x]" 标记）；只迁 content 还为空的列，不覆盖新内容。
    //    board_rows 不存在时此步报错，直接跳过。
    try {
      await conn.query(`SET SESSION group_concat_max_len = 1048576`);
      await conn.query(
        `UPDATE \`board_columns\` c
         SET \`content\` = (
           SELECT GROUP_CONCAT(CONCAT(r.content, IF(r.done, ' [x]', ''))
                               ORDER BY r.position, r.id SEPARATOR '\\n')
           FROM \`board_rows\` r WHERE r.columnId = c.id
         )
         WHERE c.\`content\` = ''
           AND EXISTS (SELECT 1 FROM \`board_rows\` r2 WHERE r2.columnId = c.id)`
      );
    } catch {
      console.log("No legacy board_rows to migrate");
    }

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
