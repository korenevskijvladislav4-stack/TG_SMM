import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../auth";
import { Icon, type IconName } from "../icons";
import { ChannelAvatar, useChannels, type Theme } from "../ui";

interface Cmd {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon?: IconName;
  avatar?: { id: number; title: string };
  keywords?: string;
  run: () => void;
}

export default function CommandPalette({ onClose, setTheme, theme }: { onClose: () => void; setTheme: (t: Theme) => void; theme: Theme }) {
  const nav = useNavigate();
  const { isAdmin, canAny, can, logout } = useAuth();
  const { data: channels } = useChannels();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  const commands = useMemo<Cmd[]>(() => {
    const go = (to: string) => () => nav(to);
    const out: Cmd[] = [];
    for (const c of channels || []) {
      out.push({ id: `ch${c.id}`, group: "Каналы", label: c.title, hint: c.username ? `@${c.username}` : undefined, avatar: c, keywords: c.username || "", run: go(`/channels/${c.id}/feed`) });
    }
    if (q.trim()) {
      for (const c of channels || []) {
        out.push({ id: `chc${c.id}`, group: "В канале", label: `${c.title} — комментарии`, icon: "message", keywords: "комментарии отзывы", run: go(`/channels/${c.id}/comments`) });
        out.push({ id: `chk${c.id}`, group: "В канале", label: `${c.title} — календарь`, icon: "calendar", keywords: "календарь план расписание", run: go(`/channels/${c.id}/calendar`) });
        out.push({ id: `cha${c.id}`, group: "В канале", label: `${c.title} — аналитика`, icon: "chart", keywords: "аналитика статистика", run: go(`/channels/${c.id}/analytics`) });
        if (can(c.id, "posts.write"))
          out.push({ id: `chn${c.id}`, group: "В канале", label: `${c.title} — новый пост`, icon: "pencil", keywords: "написать пост создать", run: go(`/posts/new?channel_id=${c.id}`) });
      }
    }
    if (canAny("posts.write")) out.push({ id: "new", group: "Действия", label: "Написать пост", icon: "pencil", hint: "N", keywords: "новый создать", run: go("/posts/new") });
    if (isAdmin) out.push({ id: "add", group: "Действия", label: "Подключить канал", icon: "plus", keywords: "добавить бот", run: go("/channels?add=1") });
    out.push({
      id: "theme",
      group: "Действия",
      label: theme === "dark" ? "Включить светлую тему" : "Включить тёмную тему",
      icon: theme === "dark" ? "sun" : "moon",
      keywords: "тема оформление dark light",
      run: () => setTheme(theme === "dark" ? "light" : "dark"),
    });
    out.push({ id: "home", group: "Разделы", label: "Обзор", icon: "home", keywords: "главная дашборд", run: go("/") });
    if (canAny("comments.read")) out.push({ id: "inbox", group: "Разделы", label: "Входящие комментарии", icon: "inbox", keywords: "все комментарии", run: go("/comments") });
    if (canAny("reports.read")) out.push({ id: "reports", group: "Разделы", label: "ИИ-отчёты", icon: "sparkles", keywords: "сводка отчет", run: go("/reports") });
    if (canAny("comments.moderate")) out.push({ id: "tpl", group: "Разделы", label: "Шаблоны ответов", icon: "bookmark", keywords: "быстрые ответы", run: go("/templates") });
    out.push({ id: "chs", group: "Разделы", label: "Все каналы", icon: "megaphone", run: go("/channels") });
    if (isAdmin) {
      out.push({ id: "users", group: "Разделы", label: "Пользователи и доступ", icon: "users", keywords: "права роли", run: go("/users") });
      out.push({ id: "settings", group: "Разделы", label: "Настройки", icon: "sliders", keywords: "ии модели openrouter", run: go("/settings") });
      out.push({ id: "audit", group: "Разделы", label: "Журнал действий", icon: "history", keywords: "аудит лог", run: go("/audit") });
    }
    out.push({ id: "pwd", group: "Аккаунт", label: "Сменить пароль", icon: "key", run: go("/password") });
    out.push({ id: "logout", group: "Аккаунт", label: "Выйти", icon: "logout", run: logout });
    return out;
  }, [channels, q, nav, isAdmin, canAny, can, logout, theme, setTheme]);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return commands;
    const words = s.split(/\s+/);
    return commands.filter((c) => {
      const hay = `${c.label} ${c.hint || ""} ${c.keywords || ""}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [commands, q]);

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    list.current?.querySelector(".cmdk-item.active")?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const exec = (c: Cmd | undefined) => {
    if (!c) return;
    onClose();
    c.run();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      exec(filtered[active]);
    } else if (e.key === "Escape") onClose();
  };

  let lastGroup = "";
  return (
    <div className="cmdk-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="cmdk" role="dialog" aria-label="Командная палитра">
        <div className="cmdk-input">
          <Icon name="search" size={18} />
          <input autoFocus placeholder="Канал, раздел или действие…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} />
          <kbd>Esc</kbd>
        </div>
        <div className="cmdk-list" ref={list}>
          {filtered.length === 0 && <div className="cmdk-empty">Ничего не найдено</div>}
          {filtered.map((c, i) => {
            const head = c.group !== lastGroup;
            lastGroup = c.group;
            return (
              <div key={c.id}>
                {head && <div className="cmdk-group">{c.group}</div>}
                <button className={"cmdk-item" + (i === active ? " active" : "")} onMouseMove={() => setActive(i)} onClick={() => exec(c)}>
                  {c.avatar ? <ChannelAvatar ch={c.avatar} size={22} /> : c.icon && <Icon name={c.icon} />}
                  <span className="grow clamp-1">{c.label}</span>
                  {c.hint && <span className="cmdk-hint">{c.hint}</span>}
                </button>
              </div>
            );
          })}
        </div>
        <div className="cmdk-foot">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> выбор
          </span>
          <span>
            <kbd>Enter</kbd> открыть
          </span>
          <span>
            <kbd>Ctrl</kbd> <kbd>K</kbd> палитра
          </span>
        </div>
      </div>
    </div>
  );
}
