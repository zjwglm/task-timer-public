import { z } from "zod";
import { createRouter, authedQuery } from "./middleware";
import { getDb } from "./queries/connection";
import { boardColumns } from "../db/schema";
import { and, eq, asc } from "drizzle-orm";
import { TRPCError } from "@trpc/server";

export const COLUMN_COLORS = ["yellow", "green", "blue", "pink"] as const;

/* 宽表 = 一组自由文本列。列内不做任何结构化解析，
 * 用户敲的 "[ ]"、"**加粗**" 等都只是普通文字，与便签同一套约定。 */

export const boardRouter = createRouter({
  // 拉取该用户的列，按 position 排序；默认只取使用中的，归档视图传 archived: true
  list: authedQuery
    .input(z.object({ archived: z.boolean().default(false) }).optional())
    .query(async ({ ctx, input }) => {
      const db = getDb();
      const archived = input?.archived ?? false;

      const cols = await db
        .select()
        .from(boardColumns)
        .where(
          and(eq(boardColumns.userId, ctx.user.id), eq(boardColumns.archived, archived))
        )
        .orderBy(asc(boardColumns.position), asc(boardColumns.id));

      return { columns: cols };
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
          content: "",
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
        content: z.string().max(20000).optional(),
        color: z.enum(COLUMN_COLORS).optional(),
        archived: z.boolean().optional(),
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
      if (input.content !== undefined) patch.content = input.content;
      if (input.color !== undefined) patch.color = input.color;
      if (input.archived !== undefined) patch.archived = input.archived;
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
        .delete(boardColumns)
        .where(
          and(eq(boardColumns.id, input.id), eq(boardColumns.userId, ctx.user.id))
        );
      return { ok: true };
    }),
});
