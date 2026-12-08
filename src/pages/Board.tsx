import { useState, useEffect, useCallback, useRef } from "react";
import { useAuth } from "@/hooks/useAuth";
import { trpc } from "@/providers/trpc";
import { Button } from "@/components/ui/button";
import { NoteEditor } from "@/components/NoteEditor";
import { toHtml, serializeEditor } from "@/lib/noteContent";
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
  Archive,
  ArchiveRestore,
} from "lucide-react";
import { useNavigate } from "react-router";

type ColumnColor = "yellow" | "green" | "blue" | "pink";

const COLOR_ORDER: ColumnColor[] = ["yellow", "green", "blue", "pink"];

const COLOR_BG: Record<ColumnColor, string> = {
  yellow: "#fefce8",
  green: "#f0fdf4",
  // 存储字段里的 "blue" 历史名称不变，显示色已改为浅紫（purple-100）
  blue: "#f3e8ff",
  pink: "#fdf2f8",
};

type BoardColumnT = {
  id: number;
  title: string;
  content: string;
  color: string;
  archived: boolean;
  updatedAt: Date | string;
};

export default function Board() {
  const { user, isAuthenticated, isLoading: authLoading, logout } = useAuth();
  const navigate = useNavigate();
  const utils = trpc.useUtils();

  const [showArchived, setShowArchived] = useState(false);
  const [saveStatus, setSaveStatus] = useState("");
  // 每列的本地草稿和防抖计时器（与便签同一套保存策略）
  const drafts = useRef<Record<number, string>>({});
  const saveTimers = useRef<Record<number, ReturnType<typeof setTimeout>>>({});
  // 列 id → 编辑器 DOM（用于跨设备同步时直接更新内容）
  const editors = useRef(new Map<number, HTMLDivElement>());
  // 每列最近一次确认与云端一致的内容（避免重复写入 DOM）
  const lastSynced = useRef<Record<number, string>>({});
  // 列标题草稿（失焦时保存）
  const titleDrafts = useRef(new Map<number, string>());

  // 整体缩放：一屏看全所有列（记忆在本机）
  const [zoom, setZoom] = useState(() => {
    const saved = parseFloat(localStorage.getItem("board_zoom") ?? "1");
    return Number.isFinite(saved) ? Math.min(1.6, Math.max(0.4, saved)) : 1;
  });
  useEffect(() => {
    localStorage.setItem("board_zoom", String(zoom));
  }, [zoom]);

  const { data, isLoading: boardLoading } = trpc.board.list.useQuery(
    { archived: showArchived },
    { enabled: isAuthenticated }
  );
  const columns = (data?.columns as BoardColumnT[] | undefined) ?? [];

  const invalidate = useCallback(() => utils.board.list.invalidate(), [utils]);

  const addColumn = trpc.board.addColumn.useMutation({ onSuccess: invalidate });
  const moveColumn = trpc.board.moveColumn.useMutation({ onSuccess: invalidate });
  const deleteColumn = trpc.board.deleteColumn.useMutation({ onSuccess: invalidate });

  const updateColumn = trpc.board.updateColumn.useMutation({
    onSuccess: () => {
      setSaveStatus("已保存");
      invalidate();
    },
    onError: () => setSaveStatus("保存失败"),
  });
  const updateColumnRef = useRef(updateColumn);
  updateColumnRef.current = updateColumn;

  useEffect(() => {
    if (!saveStatus) return;
    const t = setTimeout(() => setSaveStatus(""), 500);
    return () => clearTimeout(t);
  }, [saveStatus]);

  // 某列是否有"尚未送达云端"的本地修改
  const hasPending = (id: number) =>
    drafts.current[id] !== undefined || saveTimers.current[id] !== undefined;

  /* ---------- 列内容编辑：草稿 + 防抖保存（同便签） ---------- */

  const handleEdit = useCallback((id: number, content: string) => {
    drafts.current[id] = content;
    clearTimeout(saveTimers.current[id]);
    saveTimers.current[id] = setTimeout(() => {
      delete saveTimers.current[id];
      const c = drafts.current[id];
      delete drafts.current[id];
      if (c !== undefined) updateColumnRef.current.mutate({ id, content: c });
    }, 1200);
  }, []);

  // 立刻把所有待保存的修改发出去（切走页面/关闭页面时调用）
  const flushPendingSaves = useCallback(() => {
    for (const idStr of Object.keys(saveTimers.current)) {
      const id = Number(idStr);
      clearTimeout(saveTimers.current[id]);
      delete saveTimers.current[id];
      const content = drafts.current[id];
      if (content !== undefined) {
        updateColumnRef.current.mutate({ id, content });
        delete drafts.current[id];
      }
    }
  }, []);

  // 卸载时清除所有防抖计时器
  useEffect(() => {
    const timers = saveTimers.current;
    return () => Object.values(timers).forEach(clearTimeout);
  }, []);

  /* ---------- 同步策略：只在打开 / 切回页面 / 手动刷新时拉取，不做定时轮询 ---------- */

  const syncFromCloud = useCallback(() => {
    flushPendingSaves();
    invalidate()
      .then(() => setSaveStatus("已从云端同步"))
      .catch(() => setSaveStatus("同步失败"));
  }, [flushPendingSaves, invalidate]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") syncFromCloud();
    };
    const onHidden = () => {
      if (document.visibilityState === "hidden") flushPendingSaves();
    };
    const onPageHide = () => flushPendingSaves();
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
  }, [syncFromCloud, flushPendingSaves]);

  // 首次打开页面：数据加载完成后提示一次
  const firstLoadDone = useRef(false);
  useEffect(() => {
    if (!firstLoadDone.current && !boardLoading && data) {
      firstLoadDone.current = true;
      setSaveStatus("已从云端同步");
    }
  }, [boardLoading, data]);

  // 跨设备同步：数据变化时，直接更新编辑器内容。
  // 唯一跳过条件：这一列有"还没送达云端"的本地修改（避免覆盖正在输入的内容）。
  useEffect(() => {
    if (!data) return;
    for (const col of columns) {
      const el = editors.current.get(col.id);
      if (!el) continue;
      if (hasPending(col.id)) continue;
      if (lastSynced.current[col.id] === col.content) continue;
      // 双保险：编辑器当前序列化结果与云端一致时也无需触碰 DOM
      if (serializeEditor(el) === col.content) {
        lastSynced.current[col.id] = col.content;
        continue;
      }
      el.innerHTML = toHtml(col.content);
      lastSynced.current[col.id] = col.content;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  // 列标题与云端一致后清理草稿
  useEffect(() => {
    for (const col of columns) {
      const td = titleDrafts.current.get(col.id);
      if (td !== undefined && td === col.title) titleDrafts.current.delete(col.id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  /* ---------- 列操作 ---------- */

  const flushTitle = useCallback(
    (colId: number) => {
      const t = titleDrafts.current.get(colId);
      if (t === undefined) return;
      const cur = columns.find((c) => c.id === colId);
      if (t !== cur?.title) updateColumnRef.current.mutate({ id: colId, title: t });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data]
  );

  const handleCycleColor = useCallback(
    (col: BoardColumnT) => {
      const cur = COLOR_ORDER.includes(col.color as ColumnColor)
        ? (col.color as ColumnColor)
        : "yellow";
      const next = COLOR_ORDER[(COLOR_ORDER.indexOf(cur) + 1) % COLOR_ORDER.length];
      updateColumnRef.current.mutate({ id: col.id, color: next });
    },
    []
  );

  const handleDeleteColumn = useCallback(
    (col: BoardColumnT) => {
      const label = col.title || "（未命名）";
      if (window.confirm(`确定删除「${label}」这一列吗？列内的文字都会被删除。`)) {
        deleteColumn.mutate({ id: col.id });
      }
    },
    [deleteColumn]
  );

  // 归档只是打个标记：这一列从主视图消失，进入"已归档"视图，文字完整保留
  const handleToggleArchive = useCallback((col: BoardColumnT) => {
    updateColumnRef.current.mutate({ id: col.id, archived: !col.archived });
  }, []);

  const handleAddColumn = useCallback(() => {
    addColumn.mutate({
      title: "",
      color: COLOR_ORDER[columns.length % COLOR_ORDER.length],
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addColumn, data]);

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
          <h1 className="text-3xl font-semibold text-gray-800">宽表</h1>
          <p className="text-gray-500 text-sm">登录后同步你的宽表</p>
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
          <h1 className="text-base font-medium text-gray-800 shrink-0">宽表</h1>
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

      {/* 工具栏：新建列 / 归档视图切换 */}
      <div className="flex items-center gap-3 px-4 py-2 border-b border-gray-100 bg-white/60 shrink-0">
        {!showArchived && (
          <Button onClick={handleAddColumn} disabled={addColumn.isPending} size="sm">
            {addColumn.isPending ? (
              <Loader2 className="w-4 h-4 animate-spin mr-1" />
            ) : (
              <Plus className="w-4 h-4 mr-1" />
            )}
            新建一列
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          onClick={() => setShowArchived((v) => !v)}
        >
          {showArchived ? "返回使用中" : "查看已归档"}
        </Button>
        <span className="text-xs text-gray-400 ml-auto">
          {showArchived ? `已归档 ${columns.length} 列` : `使用中 ${columns.length} 列`}
        </span>
      </div>

      {/* 宽表：列贴在一起，横向滑动；列内是便签式自由文本 */}
      <div className="flex-1 overflow-auto">
        <div
          className="flex items-stretch min-h-full w-max min-w-full p-3"
          style={{ fontSize: `${14 * zoom}px` }}
        >
          {columns.map((col, colIdx) => (
            <ColumnCard
              key={col.id}
              col={col}
              colIdx={colIdx}
              totalCols={columns.length}
              draftTitle={titleDrafts.current.get(col.id)}
              onTitleChange={(v) => titleDrafts.current.set(col.id, v)}
              onTitleBlur={() => flushTitle(col.id)}
              onMove={(dir) => moveColumn.mutate({ id: col.id, dir })}
              onCycleColor={() => handleCycleColor(col)}
              onToggleArchive={() => handleToggleArchive(col)}
              onDeleteColumn={() => handleDeleteColumn(col)}
              onEdit={handleEdit}
              registerEditor={(el) => {
                if (el) {
                  editors.current.set(col.id, el);
                  lastSynced.current[col.id] = col.content;
                } else {
                  editors.current.delete(col.id);
                  delete lastSynced.current[col.id];
                }
              }}
            />
          ))}

          {/* 新建列（归档视图下不显示） */}
          {!showArchived && (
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
          )}

          {/* 归档视图为空时的提示 */}
          {showArchived && columns.length === 0 && (
            <p className="self-center mx-auto text-gray-400" style={{ fontSize: "1em" }}>
              暂无已归档的列。完成的事项可以点列头的归档按钮收进来。
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------- 单列：列头 + 便签式自由文本 ---------- */

function ColumnCard({
  col,
  colIdx,
  totalCols,
  draftTitle,
  onTitleChange,
  onTitleBlur,
  onMove,
  onCycleColor,
  onToggleArchive,
  onDeleteColumn,
  onEdit,
  registerEditor,
}: {
  col: BoardColumnT;
  colIdx: number;
  totalCols: number;
  draftTitle: string | undefined;
  onTitleChange: (value: string) => void;
  onTitleBlur: () => void;
  onMove: (dir: "left" | "right") => void;
  onCycleColor: () => void;
  onToggleArchive: () => void;
  onDeleteColumn: () => void;
  onEdit: (id: number, content: string) => void;
  registerEditor: (el: HTMLDivElement | null) => void;
}) {
  const colorKey = (COLOR_BG as Record<string, string>)[col.color]
    ? (col.color as ColumnColor)
    : "yellow";

  // 初始内容只在挂载时计算一次（之后编辑器 DOM 由浏览器接管，
  // 跨设备同步由父组件通过 registerEditor 拿到的元素直接更新）
  const [initialHtml] = useState(() => toHtml(col.content));
  const handleEditorInput = useCallback(
    (text: string) => onEdit(col.id, text),
    [onEdit, col.id]
  );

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
        <div className="flex items-center gap-1 px-2 py-2">
          <input
            value={draftTitle ?? col.title}
            onChange={(e) => onTitleChange(e.target.value)}
            onBlur={onTitleBlur}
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
            onClick={onToggleArchive}
            className="p-1 rounded text-gray-400 hover:text-gray-700 hover:bg-black/5 transition-colors"
            title={col.archived ? "恢复到使用中" : "归档"}
          >
            {col.archived ? (
              <ArchiveRestore className="w-3.5 h-3.5" />
            ) : (
              <Archive className="w-3.5 h-3.5" />
            )}
          </button>
          <button
            onClick={onDeleteColumn}
            className="p-1 rounded text-gray-400 hover:text-red-600 hover:bg-black/5 transition-colors"
            title="删除此列"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </header>

      {/* 自由文本正文：和便签完全一致的编辑体验 */}
      <div className="flex-1 min-h-0 flex flex-col px-3 py-2">
        <NoteEditor
          initialHtml={initialHtml}
          onInput={handleEditorInput}
          register={registerEditor}
        />
      </div>
    </section>
  );
}
