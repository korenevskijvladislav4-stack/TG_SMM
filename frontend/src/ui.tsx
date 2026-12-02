import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api } from "./api";
import { Icon, type IconName } from "./icons";
import type { Channel } from "./types";

// ------------------------------------------------------------------ тема
export type Theme = "light" | "dark" | "system";
const prefersDark = () => window.matchMedia("(prefers-color-scheme: dark)").matches;
export function applyTheme(t: Theme) {
  document.documentElement.dataset.theme = t === "system" ? (prefersDark() ? "dark" : "light") : t;
}
export function useTheme() {
  const [theme, setThemeState] = useState<Theme>(() => (localStorage.getItem("theme") as Theme) || "system");
  useEffect(() => {
    applyTheme(theme);
    if (theme !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const h = () => applyTheme("system");
    mq.addEventListener("change", h);
    return () => mq.removeEventListener("change", h);
  }, [theme]);
  const setTheme = (t: Theme) => {
    localStorage.setItem("theme", t);
    setThemeState(t);
  };
  return { theme, setTheme };
}

// ------------------------------------------------------------------ заголовок страницы
export function PageHeader({ title, subtitle, icon, actions }: { title: ReactNode; subtitle?: ReactNode; icon?: IconName; actions?: ReactNode }) {
  return (
    <div className="ph">
      <div className="ph-title">
        {icon && (
          <span className="ph-icon">
            <Icon name={icon} size={20} />
          </span>
        )}
        <div>
          <h1>{title}</h1>
          {subtitle && <div className="ph-sub">{subtitle}</div>}
        </div>
      </div>
      {actions && <div className="ph-actions">{actions}</div>}
    </div>
  );
}

// ------------------------------------------------------------------ выпадающее меню
export function Menu({ trigger, children, align = "right", up }: { trigger: (toggle: () => void, open: boolean) => ReactNode; children: (close: () => void) => ReactNode; align?: "left" | "right"; up?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const k = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", h);
    document.addEventListener("keydown", k);
    return () => {
      document.removeEventListener("mousedown", h);
      document.removeEventListener("keydown", k);
    };
  }, [open]);
  return (
    <div className="menu-wrap" ref={ref}>
      {trigger(() => setOpen((v) => !v), open)}
      {open && <div className={"menu" + (align === "left" ? " menu-left" : "") + (up ? " menu-up" : "")}>{children(() => setOpen(false))}</div>}
    </div>
  );
}

// ------------------------------------------------------------------ аватары авторов
const PERSON_COLORS = ["#ef4444", "#f59e0b", "#10b981", "#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899", "#14b8a6", "#f97316", "#6366f1"];
export function PersonAvatar({ name, seed, size }: { name: string; seed?: number | string | null; size?: number }) {
  const key = String(seed ?? name);
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  const letters = name.replace(/[^\p{L}\p{N}\s]/gu, "").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
  return (
    <span className="comment-avatar" style={{ background: PERSON_COLORS[h % PERSON_COLORS.length], ...(size ? { width: size, height: size, fontSize: size * 0.4 } : {}) }}>
      {letters}
    </span>
  );
}

export const greeting = () => {
  const h = new Date().getHours();
  return h < 5 ? "Доброй ночи" : h < 12 ? "Доброе утро" : h < 18 ? "Добрый день" : "Добрый вечер";
};

// ------------------------------------------------------------------ форматирование
export const fmtDate = (s?: string | null) =>
  s ? new Date(s).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";

export const fmtRel = (s?: string | null) => {
  if (!s) return "—";
  const diff = (Date.now() - new Date(s).getTime()) / 1000;
  if (diff < 60) return "только что";
  if (diff < 3600) return `${Math.floor(diff / 60)} мин назад`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} ч назад`;
  return fmtDate(s);
};

export const fmtSize = (b: number) =>
  b > 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} МБ` : `${Math.max(1, Math.round(b / 1024))} КБ`;

export const plain = (html: string) => {
  const d = document.createElement("div");
  d.innerHTML = sanitizeTgHtml(html);
  return d.textContent || "";
};

// ------------------------------------------------------------------ безопасный рендер HTML Telegram
const ALLOWED = new Set(["B", "STRONG", "I", "EM", "U", "INS", "S", "STRIKE", "DEL", "A", "CODE", "PRE", "BLOCKQUOTE", "TG-SPOILER", "SPAN", "TG-EMOJI"]);

export function sanitizeTgHtml(input: string): string {
  const doc = new DOMParser().parseFromString(`<div>${input || ""}</div>`, "text/html");
  const root = doc.body.firstElementChild as HTMLElement;
  const walk = (el: Element) => {
    Array.from(el.children).forEach((child) => {
      walk(child);
      if (!ALLOWED.has(child.tagName)) {
        child.replaceWith(...Array.from(child.childNodes));
        return;
      }
      const href = child.getAttribute("href");
      const cls = child.getAttribute("class");
      Array.from(child.attributes).forEach((a) => child.removeAttribute(a.name));
      if (child.tagName === "A" && href && /^(https?:|tg:)/i.test(href)) {
        child.setAttribute("href", href);
        child.setAttribute("target", "_blank");
        child.setAttribute("rel", "noopener noreferrer");
      }
      if (child.tagName === "SPAN" && cls === "tg-spoiler") child.setAttribute("class", "tg-spoiler");
    });
  };
  walk(root);
  return root.innerHTML;
}

export function TgHtml({ html, className }: { html: string; className?: string }) {
  return <div className={"tg-html " + (className || "")} dangerouslySetInnerHTML={{ __html: sanitizeTgHtml(html) }} />;
}

// ------------------------------------------------------------------ справочники
export const CATEGORY_LABELS: Record<string, string> = {
  question: "Вопрос",
  complaint: "Жалоба",
  problem: "Тех. проблема",
  suggestion: "Предложение",
  praise: "Похвала",
  negative: "Негатив",
  spam: "Спам",
  other: "Прочее",
  unclassified: "Не размечено",
};
export const CATEGORY_COLORS: Record<string, string> = {
  question: "blue",
  complaint: "red",
  problem: "orange",
  suggestion: "violet",
  praise: "green",
  negative: "red",
  spam: "gray",
  other: "gray",
  unclassified: "gray",
};
export const SENTIMENT_LABELS: Record<string, string> = { positive: "Позитив", neutral: "Нейтрально", negative: "Негатив", unknown: "—" };
export const SENTIMENT_COLORS: Record<string, string> = { positive: "green", neutral: "gray", negative: "red", unknown: "gray" };
export const PRIORITY_LABELS: Record<string, string> = { high: "Срочно", medium: "Средний", low: "Низкий" };
export const COMMENT_STATUS: Record<string, string> = { new: "Новый", read: "Прочитан", answered: "Отвечен", ignored: "Игнор", deleted: "Удалён" };
export const POST_STATUS: Record<string, { label: string; color: string }> = {
  draft: { label: "Черновик", color: "gray" },
  scheduled: { label: "Запланирован", color: "blue" },
  publishing: { label: "Публикуется", color: "orange" },
  published: { label: "Опубликован", color: "green" },
  failed: { label: "Ошибка", color: "red" },
  deleted: { label: "Удалён", color: "gray" },
};

// ------------------------------------------------------------------ мелкие компоненты
export const Badge = ({ color = "gray", children, title }: { color?: string; children: ReactNode; title?: string }) => (
  <span className={`badge badge-${color}`} title={title}>
    {children}
  </span>
);

export const Spinner = ({ small }: { small?: boolean }) => <span className={small ? "spinner spinner-sm" : "spinner"} />;

export const Loading = () => (
  <div className="loading">
    <Spinner /> Загрузка…
  </div>
);

export const ErrorBox = ({ error }: { error: unknown }) =>
  error ? (
    <div className="alert alert-error">
      <Icon name="alert" />
      <div>{error instanceof Error ? error.message : String(error)}</div>
    </div>
  ) : null;

export const Empty = ({ children, icon, title, action }: { children?: ReactNode; icon?: IconName; title?: ReactNode; action?: ReactNode }) => (
  <div className="empty">
    {icon && (
      <span className="empty-icon">
        <Icon name={icon} size={22} />
      </span>
    )}
    {title && <div className="empty-title">{title}</div>}
    {children && <div>{children}</div>}
    {action}
  </div>
);

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={"modal" + (wide ? " modal-wide" : "")} role="dialog" aria-modal="true">
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="btn-icon" onClick={onClose} aria-label="Закрыть">
            <Icon name="x" />
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}

export function Pager({ total, limit, offset, onChange }: { total: number; limit: number; offset: number; onChange: (o: number) => void }) {
  if (total <= limit) return null;
  const page = Math.floor(offset / limit) + 1;
  const pages = Math.ceil(total / limit);
  return (
    <div className="pager">
      <button className="btn btn-sm" disabled={page <= 1} onClick={() => onChange(offset - limit)}>
        <Icon name="chevronLeft" size={14} /> Назад
      </button>
      <span className="small">
        Страница {page} из {pages} · всего {total}
      </span>
      <button className="btn btn-sm" disabled={page >= pages} onClick={() => onChange(offset + limit)}>
        Вперёд <Icon name="chevronRight" size={14} />
      </button>
    </div>
  );
}

export function BarList({ data, labels, colors, total }: { data: Record<string, number>; labels: Record<string, string>; colors?: Record<string, string>; total?: number }) {
  const entries = Object.entries(data).sort((a, b) => b[1] - a[1]);
  const max = total ?? Math.max(1, ...entries.map((e) => e[1]));
  if (!entries.length) return <div className="muted">Нет данных</div>;
  return (
    <div className="barlist">
      {entries.map(([k, v]) => (
        <div className="barlist-row" key={k}>
          <span className="barlist-label">{labels[k] || k}</span>
          <span className="barlist-track">
            <span className={`barlist-fill fill-${colors?.[k] || "blue"}`} style={{ width: `${(v / max) * 100}%` }} />
          </span>
          <span className="barlist-value">{v}</span>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ уведомления
type Toast = { id: number; text: string; kind: "ok" | "error" };
const ToastCtx = createContext<(text: string, kind?: "ok" | "error") => void>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const push = useCallback((text: string, kind: "ok" | "error" = "ok") => {
    const id = ++seq.current;
    setToasts((t) => [...t, { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 7000 : 3500);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`} onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}>
            <span className="toast-icon">
              <Icon name={t.kind === "ok" ? "check" : "alert"} size={13} strokeWidth={2.5} />
            </span>
            <div>{t.text}</div>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

/** Обёртка для действий: показывает ошибку тостом. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(
    async <T,>(fn: () => Promise<T>, ok?: string): Promise<T | undefined> => {
      setBusy(true);
      try {
        const r = await fn();
        if (ok) toast(ok);
        return r;
      } catch (e) {
        toast(e instanceof Error ? e.message : String(e), "error");
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [toast],
  );
  return { busy, run };
}

// ------------------------------------------------------------------ загрузка данных
export function useFetch<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(!!path);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!path) return;
    const ctl = new AbortController();
    setLoading(true);
    api
      .get<T>(path, ctl.signal)
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => {
        if (e?.name !== "AbortError") setError(e);
      })
      .finally(() => setLoading(false));
    return () => ctl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, tick, ...deps]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { data, error, loading, reload, setData };
}

// Список каналов — общий для сайдбара и страниц, обновляется раз в минуту
type ChannelsState = ReturnType<typeof useFetch<Channel[]>>;
const ChannelsCtx = createContext<ChannelsState | null>(null);

export function ChannelsProvider({ children }: { children: ReactNode }) {
  const state = useFetch<Channel[]>("/channels");
  const { reload } = state;
  useEffect(() => {
    const t = setInterval(reload, 60000);
    return () => clearInterval(t);
  }, [reload]);
  return <ChannelsCtx.Provider value={state}>{children}</ChannelsCtx.Provider>;
}

export function useChannels(): ChannelsState {
  const ctx = useContext(ChannelsCtx);
  if (!ctx) throw new Error("useChannels вне ChannelsProvider");
  return ctx;
}

const AVATAR_COLORS = ["#e17076", "#7bc862", "#65aadd", "#a695e7", "#ee7aae", "#6ec9cb", "#faa774", "#4f8ff7"];

export function ChannelAvatar({ ch, size = 40 }: { ch: Pick<Channel, "id" | "title">; size?: number }) {
  const letters = ch.title
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.4, background: AVATAR_COLORS[ch.id % AVATAR_COLORS.length] }}>
      {letters || "#"}
    </span>
  );
}

/** Канал требует внимания: бот без прав или не выполнены обязательные пункты. */
export const channelProblem = (c: Channel) => c.status === "disconnected" || c.readiness.some((r) => r.required && !r.ok);

export function ChannelSelect({
  channels,
  value,
  onChange,
  allLabel = "Все каналы",
  filter,
}: {
  channels: Channel[] | null;
  value: number | "";
  onChange: (v: number | "") => void;
  allLabel?: string | null;
  filter?: (c: Channel) => boolean;
}) {
  const list = (channels || []).filter((c) => (filter ? filter(c) : true));
  return (
    <select value={value} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : "")}>
      {allLabel !== null && <option value="">{allLabel}</option>}
      {list.map((c) => (
        <option key={c.id} value={c.id}>
          {c.title}
        </option>
      ))}
    </select>
  );
}

export function ConfirmButton({
  children,
  confirm,
  onConfirm,
  className = "btn btn-sm",
  disabled,
}: {
  children: ReactNode;
  confirm: string;
  onConfirm: () => void;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button className={className} disabled={disabled} onClick={() => window.confirm(confirm) && onConfirm()}>
      {children}
    </button>
  );
}

export function Stat({ label, value, hint, tone, icon, to }: { label: string; value: ReactNode; hint?: string; tone?: string; icon?: IconName; to?: string }) {
  const inner = (
    <>
      {icon && (
        <div className="stat-top">
          <span className="stat-icon">
            <Icon name={icon} />
          </span>
          {to && <Icon name="arrowRight" className="muted" size={14} />}
        </div>
      )}
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
      {hint && <div className="stat-hint">{hint}</div>}
    </>
  );
  const cls = "stat" + (tone ? ` stat-${tone}` : "");
  return to ? (
    <Link to={to} className={cls}>
      {inner}
    </Link>
  ) : (
    <div className={cls}>{inner}</div>
  );
}

export function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalInput(v: string): string | null {
  return v ? new Date(v).toISOString() : null;
}
