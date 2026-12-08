import { z } from "zod";
import { createRouter, authedQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { boardColumns, boardRows } from "../db/schema";
import { and, eq, asc } from "drizzle-orm";
import { TRPCError } from "@trpc/server";

export const COLUMN_COLORS = ["yellow", "green", "blue", "pink"] as const;

/* 行尾 "[ ]" / "[x]" 是用户可手敲的完成标记：
 * 保存时解析出来转成 done 字段，文本里不再保留标记。 */
const MARKER_RE = /\s*\[( |x|X)\]$/;

function parseContent(raw: string): { content: string; done: boolean } {
  const m = raw.match(MARKER_RE);
  if (m) {
    return { content: raw.slice(0, m.index).trimEnd(), done: m[1] !== " " };
  }
  return { content: raw.trimEnd(), done: false };
}

export const boardRouter = createRouter({
  // 一次拉取该用户所有列和行，按 position 排序
  list: authedQuery.query(async ({ ctx }) => {
    const db = getDb();

    const cols = await db
      .select()
      .from(boardColumns)
      .where(eq(boardColumns.userId, ctx.user.id))
      .orderBy(asc(boardColumns.position), asc(boardColumns.id));

    if (cols.length === 0) return { columns: [] };

    const rows = await db
      .select()
      .from(boardRows)
      .where(eq(boardRows.userId, ctx.user.id))
      .orderBy(asc(boardRows.position), asc(boardRows.id));

    const byColumn = new Map<number, typeof rows>();
    for (const r of rows) {
      const arr = byColumn.get(r.columnId) ?? [];
      arr.push(r);
      byColumn.set(r.columnId, arr);
    }

    return {
      columns: cols.map((c) => ({ ...c, rows: byColumn.get(c.id) ?? [] })),
    };
  }),

  addColumn: authedQuery
    .input(
      z
        .object({
          title: z.string().max(255).optional(),
          color: z.enum(COLUMN_COLORS).optional(),
        })
        .optional()
    )
    .mutation(async ({ ctx, input }) => {
      const db = getDb();

      const existing = await db
        .select({ position: boardColumns.position })
        .from(boardColumns)
        .where(eq(boardColumns.userId, ctx.user.id));
      const maxPos = existing.reduce((m, c) => Math.max(m, c.position), -1);

      const [result] = await db
        .insert(boardColumns)
        .values({
          userId: ctx.user.id,
          title: input?.title ?? "",
          color: input?.color ?? "yellow",
          position: maxPos + 1,
        })
        .$returningId();

      return { id: result.id };
    }),

  updateColumn: authedQuery
    .input(
      z.object({
        id: z.number(),
        title: z.string().max(255).optional(),
        color: z.enum(COLUMN_COLORS).optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = getDb();

      const [col] = await db
        .select()
        .from(boardColumns)
        .where(
          and(eq(boardColumns.id, input.id), eq(boardColumns.userId, ctx.user.id))
        )
        .limit(1);
      if (!col) throw new TRPCError({ code: "NOT_FOUND", message: "Column not found" });

      const patch: Record<string, unknown> = {};
      if (input.title !== undefined) patch.title = input.title;
      if (input.color !== undefined) patch.color = input.color;
      if (Object.keys(patch).length > 0) {
        await db.update(boardColumns).set(patch).where(eq(boardColumns.id, input.id));
      }
      return { ok: true };
    }),

  // 与相邻列交换位置（dir=left/right），位置始终重排为 0..n-1
  moveColumn: authedQuery
    .input(z.object({ id: z.number(), dir: z.enum(["left", "right"]) }))
    .mutation(async ({ ctx, input }) => {
      const db = getDb();

      const cols = await db
        .select()
        .from(boardColumns)
        .where(eq(boardColumns.userId, ctx.user.id))
        .orderBy(asc(boardColumns.position), asc(boardColumns.id));

      const idx = cols.findIndex((c) => c.id === input.id);
      if (idx === -1) throw new TRPCError({ code: "NOT_FOUND", message: "Column not found" });

      const swapWith = input.dir === "left" ? idx - 1 : idx + 1;
      if (swapWith < 0 || swapWith >= cols.length) return { ok: true };

      const reordered = [...cols];
      [reordered[idx], reordered[swapWith]] = [reordered[swapWith], reordered[idx]];
      for (let i = 0; i < reordered.length; i++) {
        if (reordered[i].position !== i) {
          await db
            .update(boardColumns)
            .set({ position: i })
            .where(eq(boardColumns.id, reordered[i].id));
        }
      }
      return { ok: true };
    }),

  deleteColumn: authedQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const db = getDb();

      await db
        .delete(boardRows)
        .where(
          and(eq(boardRows.columnId, input.id), eq(boardRows.userId, ctx.user.id))
        );
      await db
        .delete(boardColumns)
        .where(
          and(eq(boardColumns.id, input.id), eq(boardColumns.userId, ctx.user.id))
        );
      return { ok: true };
    }),

  addRow: authedQuery
    .input(
      z.object({
        columnId: z.number(),
        content: z.string().max(2000),
        // 指定后新行插入到该行之后（回车拆行用），否则追加到列尾
        afterRowId: z.number().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = getDb();

      const [col] = await db
        .select({ id: boardColumns.id })
        .from(boardColumns)
        .where(
          and(eq(boardColumns.id, input.columnId), eq(boardColumns.userId, ctx.user.id))
        )
        .limit(1);
      if (!col) throw new TRPCError({ code: "NOT_FOUND", message: "Column not found" });

      const rows = await db
        .select({ id: boardRows.id, position: boardRows.position })
        .from(boardRows)
        .where(eq(boardRows.columnId, input.columnId))
        .orderBy(asc(boardRows.position), asc(boardRows.id));

      let at = rows.length;
      if (input.afterRowId !== undefined) {
        const idx = rows.findIndex((r) => r.id === input.afterRowId);
        if (idx !== -1) at = idx + 1;
      }

      // 插入点之后的行统一后移一位，保证新行正好落在目标位置
      for (let i = at; i < rows.length; i++) {
        await db
          .update(boardRows)
          .set({ position: rows[i].position + 1 })
          .where(eq(boardRows.id, rows[i].id));
      }

      const parsed = parseContent(input.content);

      const [result] = await db
        .insert(boardRows)
        .values({
          userId: ctx.user.id,
          columnId: input.columnId,
          content: parsed.content,
          done: parsed.done,
          position: at,
        })
        .$returningId();

      return { id: result.id };
    }),

  updateRow: authedQuery
    .input(
      z.object({
        id: z.number(),
        content: z.string().max(2000).optional(),
        done: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const db = getDb();

      const [row] = await db
        .select()
        .from(boardRows)
        .where(and(eq(boardRows.id, input.id), eq(boardRows.userId, ctx.user.id)))
        .limit(1);
      if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Row not found" });

      const patch: Record<string, unknown> = {};
      if (input.content !== undefined) {
        const parsed = parseContent(input.content);
        patch.content = parsed.content;
        // 文本里带 [ ]/[x] 时以文本为准（用户手敲的标记），
        // 没带标记时保持原完成状态，除非调用方显式传了 done
        if (MARKER_RE.test(input.content)) patch.done = parsed.done;
      }
      if (input.done !== undefined) patch.done = input.done;

      if (Object.keys(patch).length > 0) {
        await db.update(boardRows).set(patch).where(eq(boardRows.id, input.id));
      }
      return { ok: true };
    }),

  deleteRow: authedQuery
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const db = getDb();

      await db
        .delete(boardRows)
        .where(and(eq(boardRows.id, input.id), eq(boardRows.userId, ctx.user.id)));
      return { ok: true };
    }),
});
