/* 便签 / 宽表共用的富文本（仅加粗）辅助函数。
 *
 * 数据库内容格式：
 *   新格式 = 纯文本（\n 换行，**文字** 表示加粗）
 *   旧格式 = HTML 片段（<b>/<br>/<div>），早期版本写入，读取时兼容 */

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function toHtml(content: string): string {
  if (/<(?:b|br|div|strong)(?:\s|\/|>)/i.test(content)) return sanitizeHtml(content);
  return escapeHtml(content)
    .replace(/\n/g, "<br>")
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
}

// 只保留 <b>/<strong>/<br>/<div>，其余标签剥离但保留文字
export function sanitizeHtml(html: string): string {
  const tmp = document.createElement("div");
  tmp.innerHTML = html;
  const walk = (node: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement;
        const tag = el.tagName.toLowerCase();
        if (["script", "style", "iframe", "object", "embed", "img"].includes(tag)) {
          el.remove();
          continue;
        }
        walk(el);
        if (!["b", "strong", "br", "div"].includes(tag)) {
          el.replaceWith(...Array.from(el.childNodes));
        } else {
          for (const attr of Array.from(el.attributes)) el.removeAttribute(attr.name);
        }
      }
    }
  };
  walk(tmp);
  return tmp.innerHTML;
}

// 序列化为纯文本存储格式：\n 换行，**文字** 表示加粗。
// 任何意外混入编辑区的元素（按钮、时间戳等）都不会被保存；
// 浏览器对 <br>/<div> 的各种结构差异在这里被统一消解
export function serializeEditor(root: HTMLElement): string {
  const walk = (node: Node, isFirstChild: boolean): string => {
    if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? "").replace(/\r/g, "");
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    if (tag === "br") return "\n";
    if (tag === "b" || tag === "strong") {
      const inner = Array.from(el.childNodes)
        .map((c, i) => walk(c, i === 0))
        .join("");
      return `**${inner}**`;
    }
    if (tag === "div") {
      // Chrome 的 bogus br：div 开头和结尾的 <br> 都是结构性垃圾。
      // 结尾的 <br> 是行尾占位符；开头的 <br> 出现在"中间回车"时
      // （Chrome 会把后续内容包进一个以 <br> 开头的 div），
      // 不剥掉的话每次编辑都会在回车位置多出一个空行。
      //
      // 关键：某些浏览器/输入法会先把 <br> 包在 <span> 等内联元素里
      // （如 <div><span><br></span></div>），只检查 div 的直接子节点
      // 会漏掉这些 bogus br，导致序列化后多出换行。因此先把 span、font
      // 等非白名单内联元素扁平化展开，再统一剥除首尾 BR。
      const flatten = (nodes: Node[]): Node[] => {
        const result: Node[] = [];
        for (const node of nodes) {
          if (node.nodeType === Node.TEXT_NODE) {
            result.push(node);
            continue;
          }
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          const childEl = node as HTMLElement;
          const childTag = childEl.tagName.toLowerCase();
          // 白名单元素保持原状；div 也保持（由外层递归处理）
          if (
            childTag === "br" ||
            childTag === "b" ||
            childTag === "strong" ||
            childTag === "div"
          ) {
            result.push(node);
          } else {
            // 其他元素（span, font, a 等）展开，只保留内部有效内容
            result.push(...flatten(Array.from(childEl.childNodes)));
          }
        }
        return result;
      };

      const kids = flatten(Array.from(el.childNodes));
      while (
        kids.length > 0 &&
        kids[0].nodeType === Node.ELEMENT_NODE &&
        (kids[0] as HTMLElement).tagName === "BR"
      ) {
        kids.shift();
      }
      while (
        kids.length > 0 &&
        kids[kids.length - 1].nodeType === Node.ELEMENT_NODE &&
        (kids[kids.length - 1] as HTMLElement).tagName === "BR"
      ) {
        kids.pop();
      }
      const inner = kids.map((c, i) => walk(c, i === 0)).join("");
      return (isFirstChild ? "" : "\n") + inner;
    }
    // 其他元素只保留文字内容
    return Array.from(el.childNodes)
      .map((c, i) => walk(c, i === 0))
      .join("");
  };
  return Array.from(root.childNodes)
    .map((n, i) => walk(n, i === 0))
    .join("");
}
