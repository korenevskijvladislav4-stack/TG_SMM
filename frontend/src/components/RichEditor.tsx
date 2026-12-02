/**
 * Визуальный редактор текста поста. Хранит и отдаёт HTML в формате Telegram
 * (<b>, <i>, <u>, <s>, <code>, <pre>, <blockquote>, <tg-spoiler>, <a href>, переносы — "\n").
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { Icon } from "../icons";
import { sanitizeTgHtml } from "../ui";

// ------------------------------------------------------------------ конвертация
const TAGS: Record<string, string> = {
  B: "b", STRONG: "b", I: "i", EM: "i", U: "u", INS: "u", S: "s", STRIKE: "s", DEL: "s",
  CODE: "code", PRE: "pre", BLOCKQUOTE: "blockquote", "TG-SPOILER": "tg-spoiler",
};
const BLOCKS = new Set(["DIV", "P", "LI", "H1", "H2", "H3", "H4", "H5", "H6", "TR", "UL", "OL"]);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** DOM (редактора или вставленного фрагмента) → HTML Telegram. */
export function domToTg(root: Node, collapseWhitespace = false): string {
  let out = "";
  const walk = (node: Node, inPre: boolean) => {
    node.childNodes.forEach((n) => {
      if (n.nodeType === Node.TEXT_NODE) {
        let t = (n.textContent || "").replace(/ /g, " ");
        if (collapseWhitespace && !inPre) t = t.replace(/\s+/g, " ");
        out += esc(t);
        return;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) return;
      const el = n as HTMLElement;
      const tag = el.tagName;
      if (tag === "BR") {
        out += "\n";
        return;
      }
      if (tag === "STYLE" || tag === "SCRIPT" || tag === "META") return;
      let t = TAGS[tag];
      if (tag === "SPAN" && el.classList.contains("tg-spoiler")) t = "tg-spoiler";
      if (tag === "SPAN" && !t) {
        // вставка из Word/Google Docs: начертание задаётся стилями
        const st = el.style;
        if (st.fontWeight === "bold" || Number(st.fontWeight) >= 600) t = "b";
        else if (st.fontStyle === "italic") t = "i";
      }
      const block = BLOCKS.has(tag);
      if (block && out && !out.endsWith("\n")) out += "\n";
      if (tag === "LI") out += "• ";
      if (tag === "A") {
        const href = el.getAttribute("href") || "";
        if (/^(https?:|tg:|mailto:)/i.test(href)) {
          out += `<a href="${href.replace(/"/g, "&quot;")}">`;
          walk(el, inPre);
          out += "</a>";
          return;
        }
      }
      if (t) {
        out += `<${t}>`;
        walk(el, inPre || t === "pre");
        out += `</${t}>`;
      } else walk(el, inPre);
      if (block && !out.endsWith("\n")) out += "\n";
    });
  };
  walk(root, false);
  // пустые теги (остаются после правок) не нужны
  let prev = "";
  while (prev !== out) {
    prev = out;
    out = out.replace(/<(b|i|u|s|code|pre|blockquote|tg-spoiler)><\/\1>/g, "");
  }
  return out.replace(/\n+$/, "");
}

/** HTML Telegram → HTML для редактора. */
export function tgToEditor(tg: string): string {
  let h = sanitizeTgHtml(tg || "").replace(/<tg-spoiler>/g, '<span class="tg-spoiler">').replace(/<\/tg-spoiler>/g, "</span>");
  h = h.replace(/\n/g, "<br>");
  if (h.endsWith("<br>")) h += "<br>"; // иначе браузер не покажет последнюю пустую строку
  return h;
}

// ------------------------------------------------------------------ эмодзи
const EMOJI = "😀 😁 😂 🤣 😊 😍 🥰 😘 😎 🤩 🥳 😇 🙂 😉 😌 🤔 🤗 🤭 😏 😴 😢 😭 😡 🤯 😱 🙄 😬 🤝 👍 👎 👏 🙌 🙏 💪 👀 👉 👇 ✌️ 🤞 ✋ ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 ❗ ❓ ⚡ 🔥 ✨ ⭐ 🌟 💯 ✅ ❌ ⚠️ 🚀 🎉 🎁 🎯 🏆 📣 📢 📌 📍 📅 ⏰ 💡 📈 📉 💰 💸 🛒 🛍 📦 🚚 📝 📷 🎥 🎧 🔗 👉 ➡️ ⬇️ 🆕 🆓 🔝 💬 📩 ☎️ 🌍 ☀️ 🌙 🍀 🌸 ☕ 🍕"
  .split(" ")
  .filter(Boolean);

function EmojiPicker({ onPick }: { onPick: (e: string) => void }) {
  const [recent, setRecent] = useState<string[]>(() => JSON.parse(localStorage.getItem("emoji-recent") || "[]"));
  const pick = (e: string) => {
    const next = [e, ...recent.filter((x) => x !== e)].slice(0, 16);
    setRecent(next);
    localStorage.setItem("emoji-recent", JSON.stringify(next));
    onPick(e);
  };
  return (
    <div className="emoji-pop" onMouseDown={(e) => e.preventDefault()}>
      {recent.length > 0 && (
        <>
          <div className="menu-label">Недавние</div>
          <div className="emoji-grid">
            {recent.map((e) => (
              <button key={"r" + e} type="button" onClick={() => pick(e)}>
                {e}
              </button>
            ))}
          </div>
        </>
      )}
      <div className="menu-label">Популярные</div>
      <div className="emoji-grid">
        {[...new Set(EMOJI)].map((e) => (
          <button key={e} type="button" onClick={() => pick(e)}>
            {e}
          </button>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ редактор
export interface RichEditorHandle {
  focus: () => void;
  insertText: (t: string) => void;
}

interface Props {
  value: string;
  onChange: (html: string) => void;
  readOnly?: boolean;
  placeholder?: string;
  /** Дополнительные кнопки справа в панели инструментов. */
  extra?: ReactNode;
  footer?: ReactNode;
}

type Fmt = "bold" | "italic" | "underline" | "strike" | "code" | "pre" | "quote" | "spoiler" | "link";

const closestIn = (node: Node | null, root: HTMLElement, test: (el: HTMLElement) => boolean): HTMLElement | null => {
  let n: Node | null = node;
  while (n && n !== root) {
    if (n.nodeType === Node.ELEMENT_NODE && test(n as HTMLElement)) return n as HTMLElement;
    n = n.parentNode;
  }
  return null;
};

const RichEditor = forwardRef<RichEditorHandle, Props>(function RichEditor({ value, onChange, readOnly, placeholder, extra, footer }, ref) {
  const el = useRef<HTMLDivElement>(null);
  const last = useRef<string | null>(null);
  const saved = useRef<Range | null>(null);
  const [active, setActive] = useState<Set<Fmt>>(new Set());
  const [bubble, setBubble] = useState<{ x: number; y: number } | null>(null);
  const [link, setLink] = useState<{ url: string; editing: boolean } | null>(null);
  const [emoji, setEmoji] = useState(false);
  const [focused, setFocused] = useState(false);

  // внешнее значение → DOM (загрузка поста, ИИ, восстановление черновика)
  useEffect(() => {
    if (el.current && value !== last.current) {
      el.current.innerHTML = tgToEditor(value);
      last.current = value;
    }
  }, [value]);

  const emit = useCallback(() => {
    if (!el.current) return;
    const html = domToTg(el.current);
    last.current = html;
    onChange(html);
  }, [onChange]);

  const saveRange = () => {
    const sel = window.getSelection();
    if (sel && sel.rangeCount && el.current?.contains(sel.getRangeAt(0).commonAncestorContainer)) saved.current = sel.getRangeAt(0).cloneRange();
  };
  const restoreRange = () => {
    el.current?.focus();
    const sel = window.getSelection();
    if (saved.current && sel) {
      sel.removeAllRanges();
      sel.addRange(saved.current);
    }
  };

  const refreshState = useCallback(() => {
    const root = el.current;
    const sel = window.getSelection();
    if (!root || !sel || !sel.rangeCount || !root.contains(sel.anchorNode)) {
      setBubble(null);
      return;
    }
    const node = sel.anchorNode;
    const has = (t: (e: HTMLElement) => boolean) => !!closestIn(node, root, t);
    const s = new Set<Fmt>();
    if (document.queryCommandState("bold")) s.add("bold");
    if (document.queryCommandState("italic")) s.add("italic");
    if (document.queryCommandState("underline")) s.add("underline");
    if (document.queryCommandState("strikeThrough")) s.add("strike");
    if (has((e) => e.tagName === "CODE")) s.add("code");
    if (has((e) => e.tagName === "PRE")) s.add("pre");
    if (has((e) => e.tagName === "BLOCKQUOTE")) s.add("quote");
    if (has((e) => e.classList.contains("tg-spoiler") || e.tagName === "TG-SPOILER")) s.add("spoiler");
    if (has((e) => e.tagName === "A")) s.add("link");
    setActive(s);
    const r = sel.getRangeAt(0);
    if (!r.collapsed && !readOnly) {
      const rect = r.getBoundingClientRect();
      setBubble({ x: rect.left + rect.width / 2, y: rect.top });
    } else setBubble(null);
  }, [readOnly]);

  useEffect(() => {
    document.addEventListener("selectionchange", refreshState);
    try {
      document.execCommand("styleWithCSS", false, "false");
    } catch {
      /* старые браузеры */
    }
    return () => document.removeEventListener("selectionchange", refreshState);
  }, [refreshState]);

  const exec = (cmd: string, arg?: string) => {
    el.current?.focus();
    document.execCommand(cmd, false, arg);
    emit();
    refreshState();
  };

  /** Обернуть выделение в тег или снять обёртку, если курсор уже внутри. */
  const toggleWrap = (test: (e: HTMLElement) => boolean, open: string, close: string) => {
    const root = el.current;
    const sel = window.getSelection();
    if (!root || !sel || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    if (!root.contains(range.commonAncestorContainer)) return;
    const existing = closestIn(range.startContainer, root, test);
    if (existing) {
      existing.replaceWith(...Array.from(existing.childNodes));
      emit();
      refreshState();
      return;
    }
    if (range.collapsed) return;
    const tmp = document.createElement("div");
    tmp.appendChild(range.cloneContents());
    document.execCommand("insertHTML", false, open + tmp.innerHTML + close);
    emit();
  };

  const apply = (f: Fmt) => {
    if (readOnly) return;
    switch (f) {
      case "bold":
        return exec("bold");
      case "italic":
        return exec("italic");
      case "underline":
        return exec("underline");
      case "strike":
        return exec("strikeThrough");
      case "code":
        return toggleWrap((e) => e.tagName === "CODE", "<code>", "</code>");
      case "pre":
        return toggleWrap((e) => e.tagName === "PRE", "<pre>", "</pre>");
      case "quote":
        return toggleWrap((e) => e.tagName === "BLOCKQUOTE", "<blockquote>", "</blockquote>");
      case "spoiler":
        return toggleWrap((e) => e.classList.contains("tg-spoiler") || e.tagName === "TG-SPOILER", '<span class="tg-spoiler">', "</span>");
      case "link": {
        saveRange();
        const a = closestIn(window.getSelection()?.anchorNode || null, el.current!, (e) => e.tagName === "A");
        setLink({ url: a?.getAttribute("href") || "https://", editing: !!a });
        return;
      }
    }
  };

  const applyLink = (url: string) => {
    restoreRange();
    const clean = url.trim();
    if (!clean || clean === "https://") document.execCommand("unlink");
    else {
      const href = /^(https?:|tg:|mailto:)/i.test(clean) ? clean : "https://" + clean;
      const sel = window.getSelection();
      if (sel && sel.isCollapsed) document.execCommand("insertHTML", false, `<a href="${href.replace(/"/g, "&quot;")}">${esc(clean)}</a>`);
      else document.execCommand("createLink", false, href);
    }
    setLink(null);
    emit();
  };

  useImperativeHandle(ref, () => ({
    focus: () => el.current?.focus(),
    insertText: (t: string) => {
      restoreRange();
      document.execCommand("insertText", false, t);
      emit();
    },
  }));

  const onKeyDown = (e: React.KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === "Enter" && !mod) {
      // перенос строки вместо нового <div> — в Telegram абзацев нет
      e.preventDefault();
      document.execCommand("insertLineBreak");
      emit();
      return;
    }
    if (!mod) return;
    const k = e.key.toLowerCase();
    const map: Record<string, Fmt> = { b: "bold", i: "italic", u: "underline", k: "link" };
    if (map[k] && !e.shiftKey) {
      e.preventDefault();
      apply(map[k]);
    } else if (e.shiftKey && k === "x") {
      e.preventDefault();
      apply("strike");
    } else if (e.shiftKey && k === "m") {
      e.preventDefault();
      apply("code");
    } else if (e.shiftKey && k === "p") {
      e.preventDefault();
      apply("spoiler");
    }
  };

  const onPaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    const html = e.clipboardData.getData("text/html");
    const text = e.clipboardData.getData("text/plain");
    let tg: string;
    if (html) {
      const doc = new DOMParser().parseFromString(html, "text/html");
      tg = domToTg(doc.body, true).trim();
    } else tg = esc(text);
    document.execCommand("insertHTML", false, tgToEditor(tg).replace(/<br>$/, ""));
    emit();
  };

  const Btn = ({ f, title, children }: { f: Fmt; title: string; children: ReactNode }) => (
    <button
      type="button"
      className={"fmt-btn" + (active.has(f) ? " on" : "")}
      title={title}
      disabled={readOnly}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => apply(f)}
    >
      {children}
    </button>
  );

  const tools = (
    <>
      <Btn f="bold" title="Жирный · Ctrl+B">
        <b>B</b>
      </Btn>
      <Btn f="italic" title="Курсив · Ctrl+I">
        <i style={{ fontFamily: "Georgia, serif" }}>I</i>
      </Btn>
      <Btn f="underline" title="Подчёркнутый · Ctrl+U">
        <u>U</u>
      </Btn>
      <Btn f="strike" title="Зачёркнутый · Ctrl+Shift+X">
        <s>S</s>
      </Btn>
      <span className="sep" />
      <Btn f="link" title="Ссылка · Ctrl+K">
        <Icon name="link" size={14} />
      </Btn>
      <Btn f="code" title="Моноширинный · Ctrl+Shift+M">
        {"</>"}
      </Btn>
      <Btn f="spoiler" title="Скрытый текст (спойлер) · Ctrl+Shift+P">
        <span className="fmt-spoiler">▒▒</span>
      </Btn>
      <Btn f="quote" title="Цитата">
        ❝
      </Btn>
      <Btn f="pre" title="Блок кода">
        {"{ }"}
      </Btn>
    </>
  );

  return (
    <div className={"rte" + (focused ? " focused" : "") + (readOnly ? " readonly" : "")}>
      <div className="toolbar-fmt">
        {tools}
        <span className="sep" />
        <span className="menu-wrap">
          <button
            type="button"
            className={"fmt-btn" + (emoji ? " on" : "")}
            title="Эмодзи"
            disabled={readOnly}
            onMouseDown={(e) => {
              e.preventDefault();
              saveRange();
            }}
            onClick={() => setEmoji(!emoji)}
          >
            <Icon name="smile" size={15} />
          </button>
          {emoji && (
            <>
              <div className="emoji-backdrop" onMouseDown={() => setEmoji(false)} />
              <EmojiPicker
                onPick={(em) => {
                  restoreRange();
                  document.execCommand("insertText", false, em);
                  saveRange();
                  emit();
                }}
              />
            </>
          )}
        </span>
        <button type="button" className="fmt-btn" title="Отменить · Ctrl+Z" disabled={readOnly} onMouseDown={(e) => e.preventDefault()} onClick={() => exec("undo")}>
          <Icon name="refresh" size={14} style={{ transform: "scaleX(-1)" }} />
        </button>
        <button
          type="button"
          className="fmt-btn"
          title="Очистить форматирование выделенного"
          disabled={readOnly}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => exec("removeFormat")}
        >
          <Icon name="x" size={14} />
        </button>
        <span className="spacer" />
        {extra}
      </div>

      {link && (
        <form
          className="rte-link"
          onSubmit={(e) => {
            e.preventDefault();
            applyLink(link.url);
          }}
        >
          <Icon name="link" size={14} className="muted" />
          <input autoFocus value={link.url} onChange={(e) => setLink({ ...link, url: e.target.value })} placeholder="https://example.com" onKeyDown={(e) => e.key === "Escape" && setLink(null)} />
          <button className="btn btn-sm btn-primary">Применить</button>
          {link.editing && (
            <button type="button" className="btn btn-sm btn-danger-ghost" onClick={() => applyLink("")}>
              Убрать ссылку
            </button>
          )}
          <button type="button" className="btn-icon" onClick={() => setLink(null)} aria-label="Отмена">
            <Icon name="x" />
          </button>
        </form>
      )}

      <div
        ref={el}
        className="rte-content tg-html"
        contentEditable={!readOnly}
        suppressContentEditableWarning
        data-placeholder={placeholder}
        onInput={emit}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          saveRange();
          setTimeout(() => setBubble(null), 150);
        }}
        onClick={(e) => {
          // ссылки в редакторе не открываем, а даём отредактировать
          if ((e.target as HTMLElement).closest("a") && !readOnly) e.preventDefault();
        }}
        spellCheck
      />
      {footer && <div className="rte-footer">{footer}</div>}

      {bubble && focused && !link && (
        <div className="rte-bubble" style={{ left: bubble.x, top: bubble.y }} onMouseDown={(e) => e.preventDefault()}>
          <Btn f="bold" title="Жирный">
            <b>B</b>
          </Btn>
          <Btn f="italic" title="Курсив">
            <i style={{ fontFamily: "Georgia, serif" }}>I</i>
          </Btn>
          <Btn f="underline" title="Подчёркнутый">
            <u>U</u>
          </Btn>
          <Btn f="strike" title="Зачёркнутый">
            <s>S</s>
          </Btn>
          <span className="sep" />
          <Btn f="link" title="Ссылка">
            <Icon name="link" size={14} />
          </Btn>
          <Btn f="code" title="Моноширинный">
            {"</>"}
          </Btn>
          <Btn f="spoiler" title="Спойлер">
            <span className="fmt-spoiler">▒▒</span>
          </Btn>
          <Btn f="quote" title="Цитата">
            ❝
          </Btn>
        </div>
      )}
    </div>
  );
});

export default RichEditor;
