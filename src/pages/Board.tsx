import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { useAuth } from "@/hooks/useAuth";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import {
  Loader2,
  LogOut,
  User,
  RefreshCw,
  Clock,
  StickyNote,
  Plus,
  Trash2,
  ChevronLeft,
  ChevronRight,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useNavigate } from "react-router";

type ColumnColor = "yellow" | "green" | "blue" | "pink";

const COLOR_ORDER: ColumnColor[] = ["yellow", "green", "blue", "pink"];

const COLOR_BG: Record<ColumnColor, string> = {
  yellow: "#fefce8",
  green: "#f0fdf4",
  blue: "#eff6ff",
  pink: "#fdf2f8",
};

type BoardRowT = {
  id: number;
  columnId: number;
  content: string;
  done: boolean;
  position: number;
};

type BoardColumnT = {
  id: number;
  title: string;
  color: string;
  rows: BoardRowT[];
};

/* textarea 自适应行高（内容多少决定高度，不显示滚动条） */
function grow(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = "0px";
  el.style.height = el.scrollHeight + "px";
}

export default function Board() {
  const { user, isAuthenticated, isLoading: authLoading, logout } = useAuth();
  const navigate = useNavigate();
  const utils = trpc.useUtils();

  const [saveStatus, setSaveStatus] = useState("");
  // 行内容草稿（未送达云端的本地修改）与防抖计时器
  const drafts = useRef(new Map<number, string>());
  const saveTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  // 列标题草稿
  const titleDrafts = useRef(new Map<number, string>());
  // rowId → textarea DOM，用于新建/拆分/删除行后移动焦点
  const rowEls = useRef(new Map<number, HTMLTextAreaElement>());
  // 数据刷新后需要聚焦的行
  const pendingFocus = useRef<{ rowId: number; caret: "start" | "end" } | null>(null);

  // 整体缩放：一屏看全所有列（记忆在本机）
  const [zoom, setZoom] = useState(() => {
    const saved = parseFloat(localStorage.getItem("board_zoom") ?? "1");
    return Number.isFinite(saved) ? Math.min(1.6, Math.max(0.4, saved)) : 1;
  });
  useEffect(() => {
    localStorage.setItem("board_zoom", String(zoom));
  }, [zoom]);

  const { data, isLoading: boardLoading } = trpc.board.list.useQuery(
    undefined,
    { enabled: isAuthenticated }
  );

  const columns = useMemo<BoardColumnT[]>(
    () => (data?.columns as BoardColumnT[] | undefined) ?? [],
    [data]
  );

  const invalidate = useCallback(
    () => utils.board.list.invalidate(),
    [utils]
  );

  const addColumn = trpc.board.addColumn.useMutation({ onSuccess: invalidate });
  const updateColumn = trpc.board.updateColumn.useMutation({ onSuccess: invalidate });
  const moveColumn = trpc.board.moveColumn.useMutation({ onSuccess: invalidate });
  const deleteColumn = trpc.board.deleteColumn.useMutation({ onSuccess: invalidate });
  const addRow = trpc.board.addRow.useMutation({ onSuccess: invalidate });
  const updateRow = trpc.board.updateRow.useMutation({
    onSuccess: () => {
      setSaveStatus("已保存");
      invalidate();
    },
    onError: () => setSaveStatus("保存失败"),
  });
  const updateRowRef = useRef(updateRow);
  updateRowRef.current = updateRow;
  const deleteRow = trpc.board.deleteRow.useMutation({ onSuccess: invalidate });

  useEffect(() => {
    if (!saveStatus) return;
    const t = setTimeout(() => setSaveStatus(""), 500);
    return () => clearTimeout(t);
  }, [saveStatus]);

  /* ---------- 行编辑：草稿 + 防抖保存 ----------
   * 草稿在"云端内容与之相等"之前一直保留（见下方收敛 effect），
   * 避免保存后、刷新回来之前的瞬间输入框跳回旧文字。 */

  const saveDraft = useCallback((rowId: number, content: string) => {
    updateRowRef.current.mutate({ id: rowId, content });
  }, []);

  const handleRowChange = useCallback(
    (rowId: number, value: string) => {
      drafts.current.set(rowId, value);
      const timers = saveTimers.current;
      clearTimeout(timers.get(rowId));
      timers.set(
        rowId,
        setTimeout(() => {
          timers.delete(rowId);
          const c = drafts.current.get(rowId);
          if (c !== undefined) saveDraft(rowId, c);
        }, 1200)
      );
    },
    [saveDraft]
  );

  // 立即保存某行并取消它的防抖（用于 blur / 回车拆行前）
  const flushRow = useCallback(
    (rowId: number) => {
      clearTimeout(saveTimers.current.get(rowId));
      saveTimers.current.delete(rowId);
      const c = drafts.current.get(rowId);
      if (c !== undefined) saveDraft(rowId, c);
    },
    [saveDraft]
  );

  // 行即将被删除：清掉它的草稿和防抖，避免保存到已删除的行上
  const discardRow = useCallback((rowId: number) => {
    clearTimeout(saveTimers.current.get(rowId));
    saveTimers.current.delete(rowId);
    drafts.current.delete(rowId);
  }, []);

  const flushAll = useCallback(() => {
    for (const [rowId, timer] of Array.from(saveTimers.current.entries())) {
      clearTimeout(timer);
      const c = drafts.current.get(rowId);
      if (c !== undefined) updateRowRef.current.mutate({ id: rowId, content: c });
    }
    saveTimers.current.clear();
    drafts.current.clear();
  }, []);

  // 卸载时清除防抖计时器
  useEffect(() => {
    const timers = saveTimers.current;
    return () => timers.forEach(clearTimeout);
  }, []);

  /* ---------- 同步策略：只在打开 / 切回页面 / 手动刷新时拉取，不做定时轮询 ---------- */

  const syncFromCloud = useCallback(() => {
    flushAll();
    invalidate()
      .then(() => setSaveStatus("已从云端同步"))
      .catch(() => setSaveStatus("同步失败"));
  }, [flushAll, invalidate]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") syncFromCloud();
    };
    const onHidden = () => {
      if (document.visibilityState === "hidden") flushAll();
    };
    const onPageHide = () => flushAll();
    document.addEventListener("visibilitychange", onVisible);
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("focus", syncFromCloud);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("focus", syncFromCloud);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [syncFromCloud, flushAll]);

  // 首次打开：数据加载完成后提示一次
  const firstLoadDone = useRef(false);
  useEffect(() => {
    if (!firstLoadDone.current && !boardLoading && data) {
      firstLoadDone.current = true;
      setSaveStatus("已从云端同步");
    }
  }, [boardLoading, data]);

  // 数据刷新后：1) 清理已与云端一致的草稿；2) 把焦点移到刚新建/拆分/删除后该去的行
  useEffect(() => {
    for (const col of columns) {
      for (const row of col.rows) {
        const d = drafts.current.get(row.id);
        if (d !== undefined && d === row.content) drafts.current.delete(row.id);
      }
      const td = titleDrafts.current.get(col.id);
      if (td !== undefined && td === col.title) titleDrafts.current.delete(col.id);
    }

    const pf = pendingFocus.current;
    if (!pf) return;
    const el = rowEls.current.get(pf.rowId);
    if (!el) return; // 数据还没回来，下次刷新再试
    pendingFocus.current = null;
    el.focus();
    const pos = pf.caret === "end" ? el.value.length : 0;
    el.setSelectionRange(pos, pos);
    grow(el);
  }, [columns]);

  /* ---------- 行操作 ---------- */

  const handleRowKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>, col: BoardColumnT, row: BoardRowT) => {
      const el = e.currentTarget;
      // Enter：拆成两行（光标前留在本行，光标后成为下一行）
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        const pos = el.selectionStart ?? el.value.length;
        const before = el.value.slice(0, pos);
        const after = el.value.slice(pos);
        // 本行立刻只剩光标前的内容（草稿先顶上，不等服务器回来）
        drafts.current.set(row.id, before);
        saveDraft(row.id, before);
        addRow.mutate(
          { columnId: col.id, content: after, afterRowId: row.id },
          {
            onSuccess: (res) => {
              pendingFocus.current = { rowId: res.id, caret: "start" };
            },
          }
        );
      } else if (e.key === "Backspace" && el.value === "") {
        // 空行退格 = 删除该行，焦点移到上一行末尾
        e.preventDefault();
        const idx = col.rows.findIndex((r) => r.id === row.id);
        const prev = idx > 0 ? col.rows[idx - 1] : null;
        if (prev) pendingFocus.current = { rowId: prev.id, caret: "end" };
        discardRow(row.id);
        deleteRow.mutate({ id: row.id });
      }
    },
    [saveDraft, addRow, deleteRow, discardRow]
  );

  const handleToggleDone = useCallback(
    (row: BoardRowT) => {
      flushRow(row.id);
      updateRowRef.current.mutate({ id: row.id, done: !row.done });
    },
    [flushRow]
  );

  const handleDeleteRow = useCallback(
    (col: BoardColumnT, row: BoardRowT) => {
      if (row.content && !window.confirm(`删除这一行吗？\n${row.content}`)) return;
      const idx = col.rows.findIndex((r) => r.id === row.id);
      const prev = idx > 0 ? col.rows[idx - 1] : null;
      if (prev) pendingFocus.current = { rowId: prev.id, caret: "end" };
      discardRow(row.id);
      deleteRow.mutate({ id: row.id });
    },
    [deleteRow, discardRow]
  );

  const handleAddRow = useCallback(
    (col: BoardColumnT) => {
      const last = col.rows[col.rows.length - 1];
      addRow.mutate(
        { columnId: col.id, content: "", afterRowId: last?.id },
        {
          onSuccess: (res) => {
            pendingFocus.current = { rowId: res.id, caret: "start" };
          },
        }
      );
    },
    [addRow]
  );

  /* ---------- 列操作 ---------- */

  const handleTitleChange = useCallback((colId: number, value: string) => {
    titleDrafts.current.set(colId, value);
  }, []);

  const flushTitle = useCallback(
    (colId: number) => {
      const t = titleDrafts.current.get(colId);
      if (t !== undefined) {
        const cur = columns.find((c) => c.id === colId);
        if (t !== cur?.title) updateColumn.mutate({ id: colId, title: t });
      }
    },
    [updateColumn, columns]
  );

  const handleCycleColor = useCallback(
    (col: BoardColumnT) => {
      const cur = COLOR_ORDER.includes(col.color as ColumnColor)
        ? (col.color as ColumnColor)
        : "yellow";
      const next = COLOR_ORDER[(COLOR_ORDER.indexOf(cur) + 1) % COLOR_ORDER.length];
      updateColumn.mutate({ id: col.id, color: next });
    },
    [updateColumn]
  );

  const handleDeleteColumn = useCallback(
    (col: BoardColumnT) => {
      const label = col.title || "（未命名）";
      if (window.confirm(`确定删除「${label}」这一列吗？列内 ${col.rows.length} 行都会删除。`)) {
        deleteColumn.mutate({ id: col.id });
      }
    },
    [deleteColumn]
  );

  const handleAddColumn = useCallback(() => {
    addColumn.mutate({ title: "", color: COLOR_ORDER[columns.length % COLOR_ORDER.length] });
  }, [addColumn, columns.length]);

  /* ---------- 缩放 ---------- */

  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      setZoom((z) => Math.min(1.6, Math.max(0.4, z + (e.deltaY < 0 ? 0.08 : -0.08))));
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  }, []);

  /* ---------- 视图 ---------- */

  if (!isAuthenticated && !authLoading) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center px-4">
        <div className="text-center space-y-6">
          <h1 className="text-3xl font-semibold text-gray-800">大宽表</h1>
          <p className="text-gray-500 text-sm">登录后同步你的大宽表</p>
          <Button size="lg" className="w-48" onClick={() => navigate("/login")}>
            去登录
          </Button>
        </div>
      </div>
    );
  }

  if (authLoading || (boardLoading && !data)) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-gray-400" />
      </div>
    );
  }

  return (
    <div className="h-screen flex flex-col bg-gray-100 overflow-hidden">
      {/* 顶栏 */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 bg-white shrink-0 gap-2">
        <div className="flex items-center gap-4 min-w-0">
          <h1 className="text-base font-medium text-gray-800 shrink-0">大宽表</h1>
          <div className="flex items-center gap-3 text-sm">
            <button
              onClick={() => navigate("/")}
              className="text-gray-400 hover:text-gray-600 transition-colors flex items-center gap-1"
            >
              <Clock className="w-3.5 h-3.5" />
              打卡
            </button>
            <button
              onClick={() => navigate("/notes")}
              className="text-gray-400 hover:text-gray-600 transition-colors flex items-center gap-1"
            >
              <StickyNote className="w-3.5 h-3.5" />
              便签
            </button>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="text-xs text-gray-400 hidden sm:inline">{saveStatus}</span>
          <button
            onClick={syncFromCloud}
            className="text-gray-400 hover:text-gray-600 transition-colors"
            title="立即从云端同步"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
          <div className="w-px h-4 bg-gray-200 mx-1" />
          <button
            onClick={() => setZoom((z) => Math.max(0.4, z - 0.1))}
            className="text-gray-400 hover:text-gray-600 transition-colors"
            title="缩小"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="text-xs text-gray-500 tabular-nums w-10 text-center">
            {Math.round(zoom * 100)}%
          </span>
          <button
            onClick={() => setZoom((z) => Math.min(1.6, z + 0.1))}
            className="text-gray-400 hover:text-gray-600 transition-colors"
            title="放大"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <div className="w-px h-4 bg-gray-200 mx-1" />
          {user?.avatar ? (
            <img src={user.avatar} alt="" className="w-7 h-7 rounded-full object-cover" />
          ) : (
            <div className="w-7 h-7 rounded-full bg-gray-200 flex items-center justify-center">
              <User className="w-4 h-4 text-gray-500" />
            </div>
          )}
          <button
            onClick={logout}
            className="text-gray-400 hover:text-gray-600 transition-colors"
            title="退出登录"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* 提示条：只在空表时显示 */}
      {columns.length === 0 && (
        <div className="px-4 py-2 text-xs text-gray-400 bg-white/60 border-b border-gray-100 shrink-0">
          点最右侧的「新建一列」开始：每一列对应一个事项（一门课、一类家务…），列内一行一条任务；行尾敲
          [ ] 或 [x] 就是完成标记。
        </div>
      )}

      {/* 大宽表：列贴在一起，横向滑动 */}
      <div className="flex-1 overflow-auto">
        <div
          className="flex items-stretch min-h-full w-max min-w-full p-3"
          style={{ fontSize: `${14 * zoom}px` }}
        >
          {columns.map((col, colIdx) => (
            <Column
              key={col.id}
              col={col}
              colIdx={colIdx}
              totalCols={columns.length}
              zoom={zoom}
              draftTitle={titleDrafts.current.get(col.id)}
              getDraft={(rowId) => drafts.current.get(rowId)}
              registerRowEl={(rowId, el) => {
                if (el) rowEls.current.set(rowId, el);
                else rowEls.current.delete(rowId);
              }}
              onTitleChange={handleTitleChange}
              onTitleBlur={flushTitle}
              onMove={(dir) => moveColumn.mutate({ id: col.id, dir })}
              onCycleColor={() => handleCycleColor(col)}
              onDeleteColumn={() => handleDeleteColumn(col)}
              onRowChange={handleRowChange}
              onRowBlur={flushRow}
              onRowKeyDown={(e, row) => handleRowKeyDown(e, col, row)}
              onToggleDone={handleToggleDone}
              onDeleteRow={(row) => handleDeleteRow(col, row)}
              onAddRow={() => handleAddRow(col)}
            />
          ))}

          {/* 新建列 */}
          <button
            onClick={handleAddColumn}
            disabled={addColumn.isPending}
            className="shrink-0 w-[10em] self-stretch rounded-md border-2 border-dashed border-gray-300 text-gray-400 hover:text-gray-600 hover:border-gray-400 transition-colors flex flex-col items-center justify-center gap-1"
            style={{ margin: "0.75em" }}
          >
            {addColumn.isPending ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Plus className="w-4 h-4" />
            )}
            <span className="text-xs">新建一列</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---------- 单列 ---------- */

function Column({
  col,
  colIdx,
  totalCols,
  zoom,
  draftTitle,
  getDraft,
  registerRowEl,
  onTitleChange,
  onTitleBlur,
  onMove,
  onCycleColor,
  onDeleteColumn,
  onRowChange,
  onRowBlur,
  onRowKeyDown,
  onToggleDone,
  onDeleteRow,
  onAddRow,
}: {
  col: BoardColumnT;
  colIdx: number;
  totalCols: number;
  zoom: number;
  draftTitle: string | undefined;
  getDraft: (rowId: number) => string | undefined;
  registerRowEl: (rowId: number, el: HTMLTextAreaElement | null) => void;
  onTitleChange: (colId: number, value: string) => void;
  onTitleBlur: (colId: number) => void;
  onMove: (dir: "left" | "right") => void;
  onCycleColor: () => void;
  onDeleteColumn: () => void;
  onRowChange: (rowId: number, value: string) => void;
  onRowBlur: (rowId: number) => void;
  onRowKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>, row: BoardRowT) => void;
  onToggleDone: (row: BoardRowT) => void;
  onDeleteRow: (row: BoardRowT) => void;
  onAddRow: () => void;
}) {
  const colorKey = (COLOR_BG as Record<string, string>)[col.color]
    ? (col.color as ColumnColor)
    : "yellow";

  const doneCount = col.rows.filter((r) => r.done).length;

  return (
    <section
      className="shrink-0 flex flex-col bg-white self-stretch overflow-hidden"
      style={{
        width: "18em",
        background: COLOR_BG[colorKey],
        margin: "0.75em 0",
        borderRight: "1px solid rgba(0,0,0,0.08)",
        boxShadow: "0 1px 3px rgba(0,0,0,0.08)",
      }}
    >
      {/* 列头 */}
      <header className="shrink-0 border-b border-black/10 bg-white/50">
        <div className="flex items-center gap-1 px-2 pt-2">
          <input
            value={draftTitle ?? col.title}
            onChange={(e) => onTitleChange(col.id, e.target.value)}
            onBlur={() => onTitleBlur(col.id)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
            placeholder="未命名事项"
            className="flex-1 min-w-0 bg-transparent outline-none font-semibold text-gray-800 placeholder:text-gray-400 placeholder:font-normal"
            style={{ fontSize: "1em" }}
          />
          <button
            onClick={() => onMove("left")}
            disabled={colIdx === 0}
            className="p-1 rounded text-gray-400 hover:text-gray-700 hover:bg-black/5 transition-colors disabled:opacity-20"
            title="左移"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => onMove("right")}
            disabled={colIdx === totalCols - 1}
            className="p-1 rounded text-gray-400 hover:text-gray-700 hover:bg-black/5 transition-colors disabled:opacity-20"
            title="右移"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={onCycleColor}
            className="w-4 h-4 rounded-full border border-black/10 hover:scale-110 transition-transform"
            style={{ background: COLOR_BG[colorKey] }}
            title="换颜色"
          />
          <button
            onClick={onDeleteColumn}
            className="p-1 rounded text-gray-400 hover:text-red-600 hover:bg-black/5 transition-colors"
            title="删除此列"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
        <div className="px-3 pb-1.5 text-[0.75em] text-gray-400 tabular-nums">
          {doneCount}/{col.rows.length}
        </div>
      </header>

      {/* 行列表 */}
      <div className="flex-1 overflow-y-auto py-1">
        {col.rows.map((row) => (
          <Row
            key={row.id}
            row={row}
            zoom={zoom}
            draft={getDraft(row.id)}
            registerEl={(el) => registerRowEl(row.id, el)}
            onChange={(v) => onRowChange(row.id, v)}
            onBlur={() => onRowBlur(row.id)}
            onKeyDown={(e) => onRowKeyDown(e, row)}
            onToggleDone={() => onToggleDone(row)}
            onDelete={() => onDeleteRow(row)}
          />
        ))}
        {col.rows.length === 0 && (
          <p className="text-center text-gray-300 py-4" style={{ fontSize: "0.85em" }}>
            空列，点击下方按钮添加
          </p>
        )}
      </div>

      {/* 添加行 */}
      <button
        onClick={onAddRow}
        className="shrink-0 mx-2 mb-2 py-1 rounded border border-dashed border-gray-300 text-gray-400 hover:text-gray-600 hover:border-gray-400 transition-colors flex items-center justify-center gap-1"
        style={{ fontSize: "0.8em" }}
      >
        <Plus className="w-3 h-3" />
        添加一行
      </button>
    </section>
  );
}

/* ---------- 单行 ---------- */

function Row({
  row,
  zoom,
  draft,
  registerEl,
  onChange,
  onBlur,
  onKeyDown,
  onToggleDone,
  onDelete,
}: {
  row: BoardRowT;
  zoom: number;
  draft: string | undefined;
  registerEl: (el: HTMLTextAreaElement | null) => void;
  onChange: (value: string) => void;
  onBlur: () => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onToggleDone: () => void;
  onDelete: () => void;
}) {
  const value = draft ?? row.content;
  const taRef = useRef<HTMLTextAreaElement | null>(null);

  const setRef = useCallback(
    (el: HTMLTextAreaElement | null) => {
      taRef.current = el;
      registerEl(el);
      grow(el);
    },
    [registerEl]
  );

  // 内容或缩放变化时重算高度
  useEffect(() => {
    grow(taRef.current);
  }, [value, zoom]);

  return (
    <div
      className={`group flex items-start gap-2 px-3 py-1 border-b border-black/5 ${
        row.done ? "opacity-60" : ""
      }`}
    >
      <button
        onClick={onToggleDone}
        className={`shrink-0 mt-[0.2em] w-[1.1em] h-[1.1em] rounded border flex items-center justify-center transition-colors ${
          row.done
            ? "bg-emerald-500 border-emerald-500 text-white"
            : "border-gray-300 bg-white hover:border-emerald-500"
        }`}
        style={{ fontSize: "0.75em" }}
        title={row.done ? "标记未完成" : "标记完成"}
      >
        {row.done ? "✓" : ""}
      </button>
      <textarea
        ref={setRef}
        value={value}
        rows={1}
        onChange={(e) => {
          onChange(e.target.value);
          grow(e.target);
        }}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
        placeholder="……"
        className={`flex-1 min-w-0 bg-transparent outline-none resize-none leading-relaxed placeholder:text-gray-300 ${
          row.done ? "line-through text-gray-400" : "text-gray-800"
        }`}
        style={{ fontSize: "0.9em", height: "auto", overflow: "hidden" }}
      />
      <button
        onClick={onDelete}
        className="shrink-0 mt-[0.15em] p-0.5 rounded text-gray-300 hover:text-red-500 hover:bg-black/5 transition-colors opacity-0 group-hover:opacity-100"
        style={{ fontSize: "0.7em" }}
        title="删除此行"
      >
        <Trash2 className="w-3 h-3" />
      </button>
    </div>
  );
}
