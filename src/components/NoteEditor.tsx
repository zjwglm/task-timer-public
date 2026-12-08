import { memo, useEffect, useRef } from "react";
import { serializeEditor } from "@/lib/noteContent";

/* 便签 / 宽表共用的自由文本编辑器：
 * React 只在挂载时初始化一次，之后绝不重新渲染，
 * 避免框架与浏览器富文本编辑的 DOM 冲突。 */
export const NoteEditor = memo(
  function NoteEditor({
    initialHtml,
    onInput,
    register,
  }: {
    initialHtml: string;
    onInput: (html: string) => void;
    register: (el: HTMLDivElement | null) => void;
  }) {
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
      const el = ref.current;
      if (el) el.innerHTML = initialHtml;
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const handleInput = () => {
      const el = ref.current;
      if (el) onInput(serializeEditor(el));
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
      // Ctrl+B / Cmd+B 加粗选中文字
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        document.execCommand("bold");
        handleInput();
      }
    };

    const handlePaste = (e: React.ClipboardEvent) => {
      e.preventDefault();
      // 统一换行符：Windows/Word 的剪贴板常带 \r\n，手机 Chrome 会把 textNode
      // 里的 \r 也当成换行渲染，导致每行后面多出一个空行。先全部清理掉 \r。
      const text = e.clipboardData.getData("text/plain").replace(/\r/g, "");
      // 不同浏览器行为不一致（手机 Chrome 会插入多余的 <div><br></div>），
      // 导致 serializeEditor 序列化后多出空行。改为手动构建 DOM：
      // 按换行符分割，行间插入 <br>，与 toHtml 的行为保持一致。
      const selection = window.getSelection();
      if (!selection || !selection.rangeCount) return;
      const range = selection.getRangeAt(0);
      range.deleteContents();
      const lines = text.split("\n");
      const fragment = document.createDocumentFragment();
      lines.forEach((line, index) => {
        if (index > 0) {
          fragment.appendChild(document.createElement("br"));
        }
        if (line) {
          fragment.appendChild(document.createTextNode(line));
        }
      });
      range.insertNode(fragment);
      // 把光标移到插入内容末尾，并触发 input 事件让 serializeEditor 工作
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
      // 手动触发一次序列化（因为 insertNode 不会自动触发 onInput）
      handleInput();
    };

    return (
      <div
        ref={(el) => {
          ref.current = el;
          register(el);
        }}
        contentEditable
        suppressContentEditableWarning
        onInput={handleInput}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        data-placeholder="写点什么…"
        style={{ fontSize: "0.875em" }}
        className="note-editor flex-1 min-h-[120px] overflow-y-auto bg-transparent border-none outline-none leading-relaxed text-gray-800 whitespace-pre-wrap break-words"
      />
    );
  },
  () => true // 永不因 props 变化重新渲染，DOM 完全交给浏览器
);
