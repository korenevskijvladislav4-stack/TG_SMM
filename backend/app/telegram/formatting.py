"""Проверка HTML-разметки Telegram и подсчёт длины текста по правилам Telegram (UTF-16)."""
from __future__ import annotations

import html
import re
from html.parser import HTMLParser

ALLOWED = {"b", "strong", "i", "em", "u", "ins", "s", "strike", "del", "span", "tg-spoiler",
           "a", "code", "pre", "blockquote", "tg-emoji"}

TEXT_LIMIT = 4096
CAPTION_LIMIT = 1024


class _Checker(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.stack: list[str] = []
        self.errors: list[str] = []
        self.text_parts: list[str] = []

    def handle_starttag(self, tag, attrs):
        if tag == "br":
            self.errors.append("Тег <br> не поддерживается Telegram — используйте перенос строки")
            return
        if tag not in ALLOWED:
            self.errors.append(f"Тег <{tag}> не поддерживается Telegram")
            return
        a = dict(attrs)
        if tag == "a" and not a.get("href"):
            self.errors.append("У ссылки <a> нет href")
        if tag == "span" and a.get("class") != "tg-spoiler":
            self.errors.append('Поддерживается только <span class="tg-spoiler">')
        self.stack.append(tag)

    def handle_endtag(self, tag):
        if tag not in ALLOWED:
            return
        if not self.stack or self.stack[-1] != tag:
            self.errors.append(f"Неверно закрыт тег </{tag}>")
            if tag in self.stack:
                while self.stack and self.stack.pop() != tag:
                    pass
            return
        self.stack.pop()

    def handle_data(self, data):
        self.text_parts.append(data)


def utf16_len(s: str) -> int:
    return len(s.encode("utf-16-le")) // 2


def check_html(text: str) -> tuple[int, list[str]]:
    """Возвращает (видимая длина, список ошибок)."""
    p = _Checker()
    try:
        p.feed(text or "")
        p.close()
    except Exception as e:  # pragma: no cover
        return utf16_len(text), [f"Ошибка разбора HTML: {e}"]
    errors = list(dict.fromkeys(p.errors))
    if p.stack:
        errors.append("Не закрыты теги: " + ", ".join(f"<{t}>" for t in p.stack))
    return utf16_len("".join(p.text_parts)), errors


def html_to_plain(text: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", text or ""))


def entities_to_html(text: str, entities: list[dict] | None) -> str:
    """Преобразование text+entities (из постов, опубликованных вручную) в HTML Telegram."""
    if not text:
        return ""
    if not entities:
        return html.escape(text, quote=False)
    # работаем в UTF-16 смещениях
    units = text.encode("utf-16-le")

    def sl(a: int, b: int) -> str:
        return units[a * 2:b * 2].decode("utf-16-le")

    simple = {"bold": "b", "italic": "i", "underline": "u", "strikethrough": "s", "spoiler": "tg-spoiler",
              "code": "code", "pre": "pre", "blockquote": "blockquote", "expandable_blockquote": "blockquote"}
    opens: dict[int, list[str]] = {}
    closes: dict[int, list[str]] = {}
    for e in sorted(entities, key=lambda x: (x["offset"], -x["length"])):
        t = e.get("type")
        start, end = e["offset"], e["offset"] + e["length"]
        if t in simple:
            tag = simple[t]
            o, c = f"<{tag}>", f"</{tag}>"
        elif t == "text_link":
            o, c = f'<a href="{html.escape(e.get("url", ""), quote=True)}">', "</a>"
        else:
            continue
        opens.setdefault(start, []).append(o)
        closes.setdefault(end, []).insert(0, c)
    total = len(units) // 2
    points = sorted({0, total, *opens.keys(), *closes.keys()})
    out: list[str] = []
    for idx, p in enumerate(points):
        out.extend(closes.get(p, []))
        out.extend(opens.get(p, []))
        if idx + 1 < len(points):
            out.append(html.escape(sl(p, points[idx + 1]), quote=False))
    return "".join(out)
