import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { api, uploadWithProgress } from "../api";
import { useAuth } from "../auth";
import AiAssistant from "../components/AiAssistant";
import RichEditor, { type RichEditorHandle } from "../components/RichEditor";
import { Icon, type IconName } from "../icons";
import type { Channel, MediaItem, Post, PostButton } from "../types";
import { Badge, ChannelAvatar, ErrorBox, Loading, Menu, POST_STATUS, Spinner, TgHtml, fmtDate, fmtSize, fromLocalInput, plain, toLocalInput, useAction, useChannels } from "../ui";

interface Validation {
  length: number;
  limit: number;
  errors: string[];
}

interface Uploading {
  key: string;
  name: string;
  pct: number;
  preview?: string;
}

interface DraftState {
  channelId: number | "";
  text: string;
  media: MediaItem[];
  buttons: PostButton[][];
  silent: boolean;
  protect: boolean;
  noPreview: boolean;
  when: string;
  savedAt: number;
}

const DRAFT_KEY = "post-draft:new";

// ------------------------------------------------------------------ быстрые варианты времени
function presets(): { label: string; value: Date }[] {
  const now = new Date();
  const at = (days: number, h: number, m = 0) => {
    const d = new Date(now);
    d.setDate(d.getDate() + days);
    d.setHours(h, m, 0, 0);
    return d;
  };
  const inHour = new Date(now.getTime() + 60 * 60000);
  inHour.setMinutes(Math.ceil(inHour.getMinutes() / 5) * 5, 0, 0);
  const list = [{ label: "Через час", value: inHour }];
  if (now.getHours() < 18) list.push({ label: "Сегодня в 18:00", value: at(0, 18) });
  list.push({ label: "Завтра в 10:00", value: at(1, 10) }, { label: "Завтра в 19:00", value: at(1, 19) });
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  list.push({ label: "В понедельник в 10:00", value: at(toMonday, 10) });
  return list;
}

const fmtWhen = (v: string) =>
  new Date(v).toLocaleString("ru-RU", { weekday: "short", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

// ------------------------------------------------------------------ мелкие компоненты
function Switch({ checked, onChange, disabled, label, hint, icon }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string; hint: string; icon: IconName }) {
  return (
    <label className={"switch-row" + (disabled ? " disabled" : "")}>
      <span className="switch-icon">
        <Icon name={icon} size={15} />
      </span>
      <span className="grow">
        <span className="switch-label">{label}</span>
        <span className="switch-hint">{hint}</span>
      </span>
      <input type="checkbox" className="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

function Ring({ value, limit }: { value: number; limit: number }) {
  const pct = Math.min(1, value / limit);
  const r = 9;
  const c = 2 * Math.PI * r;
  const over = value > limit;
  const color = over ? "var(--red)" : pct > 0.9 ? "var(--orange)" : "var(--primary)";
  return (
    <span className={"ring" + (over ? " over" : "")} title={`${value} из ${limit} символов`}>
      <svg width="22" height="22" viewBox="0 0 22 22">
        <circle cx="11" cy="11" r={r} fill="none" stroke="var(--surface-3)" strokeWidth="2.5" />
        <circle cx="11" cy="11" r={r} fill="none" stroke={color} strokeWidth="2.5" strokeDasharray={c} strokeDashoffset={c * (1 - pct)} strokeLinecap="round" transform="rotate(-90 11 11)" />
      </svg>
      <span>{over ? `−${value - limit}` : limit - value}</span>
    </span>
  );
}

function ChannelPicker({ channels, value, onChange, disabled }: { channels: Channel[]; value: number | ""; onChange: (id: number) => void; disabled?: boolean }) {
  const cur = channels.find((c) => c.id === value);
  return (
    <Menu
      align="left"
      trigger={(toggle) => (
        <button type="button" className="channel-picker" onClick={toggle} disabled={disabled}>
          {cur ? <ChannelAvatar ch={cur} size={28} /> : <span className="avatar" style={{ width: 28, height: 28 }} />}
          <span className="grow" style={{ minWidth: 0 }}>
            <span className="muted small">Публикация в канал</span>
            <b className="clamp-1">{cur?.title || "Выберите канал"}</b>
          </span>
          {!disabled && <Icon name="chevronDown" className="muted" />}
        </button>
      )}
    >
      {(close) =>
        channels.map((c) => (
          <button
            key={c.id}
            className="menu-item"
            onClick={() => {
              onChange(c.id);
              close();
            }}
          >
            <ChannelAvatar ch={c} size={24} />
            <span className="grow">
              {c.title}
              <span className="menu-item-sub">{c.username ? `@${c.username}` : "приватный канал"}</span>
            </span>
            {c.id === value && <Icon name="check" />}
          </button>
        ))
      }
    </Menu>
  );
}

// ------------------------------------------------------------------ предпросмотр
function PhonePreview({ channel, text, media, uploading, buttons, silent, noPreview, when }: { channel?: Channel; text: string; media: MediaItem[]; uploading: Uploading[]; buttons: PostButton[][]; silent: boolean; noPreview: boolean; when: string }) {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === "dark");
  const visibleButtons = buttons.map((r) => r.filter((b) => b.text)).filter((r) => r.length);
  const photos = media.filter((m) => m.kind === "photo");
  const others = media.filter((m) => m.kind !== "photo");
  const time = when ? new Date(when) : new Date();
  return (
    <div className="phone-wrap">
      <div className="preview-label">
        <Icon name="eye" size={14} /> Так пост увидят подписчики
        <span className="spacer" />
        <div className="tabs" style={{ padding: 2 }}>
          <button className={"tab" + (!dark ? " active" : "")} style={{ height: 22 }} onClick={() => setDark(false)} title="Светлая тема Telegram">
            <Icon name="sun" size={13} />
          </button>
          <button className={"tab" + (dark ? " active" : "")} style={{ height: 22 }} onClick={() => setDark(true)} title="Тёмная тема Telegram">
            <Icon name="moon" size={13} />
          </button>
        </div>
      </div>
      <div className={"phone" + (dark ? " phone-dark" : " phone-light")}>
        <div className="phone-head">
          <Icon name="chevronLeft" size={18} />
          {channel ? <ChannelAvatar ch={channel} size={32} /> : <span className="avatar" style={{ width: 32, height: 32 }} />}
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="phone-title clamp-1">{channel?.title || "Канал"}</div>
            <div className="phone-sub">канал</div>
          </div>
        </div>
        <div className="phone-chat">
          <div className="phone-bubble">
            {(photos.length > 0 || uploading.length > 0) && (
              <div className={"tg-media tg-media-" + Math.min(photos.length + uploading.length, 4)}>
                {photos.slice(0, 4).map((m) => (
                  <img key={m.media_id} src={m.url} alt="" />
                ))}
                {uploading.map((u) => (u.preview ? <img key={u.key} src={u.preview} alt="" style={{ opacity: 0.5 }} /> : null))}
              </div>
            )}
            {others.map((m) =>
              m.kind === "video" || m.kind === "animation" ? (
                <video key={m.media_id} className="phone-video" src={m.url} muted />
              ) : (
                <div key={m.media_id} className="phone-file">
                  <span className="phone-file-icon">
                    <Icon name="file" size={16} />
                  </span>
                  <span className="grow" style={{ minWidth: 0 }}>
                    <div className="clamp-1">{m.filename}</div>
                    <div className="phone-sub">{fmtSize(m.size)}</div>
                  </span>
                </div>
              ),
            )}
            {text ? <TgHtml html={text} className="phone-text" /> : <div className="phone-text phone-placeholder">Текст поста появится здесь…</div>}
            <div className="phone-meta">
              {silent && <Icon name="bell" size={11} />}
              <Icon name="eye" size={11} /> 1
              <span>{time.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}</span>
            </div>
          </div>
          {visibleButtons.map((row, i) => (
            <div className="phone-buttons" key={i}>
              {row.map((b, j) => (
                <span className="phone-button" key={j}>
                  {b.text}
                  <Icon name="external" size={10} />
                </span>
              ))}
            </div>
          ))}
          {noPreview && /href=/.test(text) && <div className="phone-note">превью ссылок отключено</div>}
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ страница
export default function PostEditor() {
  const params = useParams();
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const isNew = !params.id;
  const { can } = useAuth();
  const { data: channels } = useChannels();
  const [post, setPost] = useState<Post | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);

  const [channelId, setChannelId] = useState<number | "">(sp.get("channel_id") ? Number(sp.get("channel_id")) : "");
  const [text, setText] = useState("");
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [buttons, setButtons] = useState<PostButton[][]>([]);
  const [silent, setSilent] = useState(false);
  const [protect, setProtect] = useState(false);
  const [noPreview, setNoPreview] = useState(false);
  const [when, setWhen] = useState(() => {
    const d = sp.get("date");
    if (!d) return "";
    const t = new Date(`${d}T10:00`);
    return t.getTime() > Date.now() + 5 * 60000 ? toLocalInput(t.toISOString()) : "";
  });
  const [aiOpen, setAiOpen] = useState(false);
  const [validation, setValidation] = useState<Validation | null>(null);
  const [uploading, setUploading] = useState<Uploading[]>([]);
  const [drag, setDrag] = useState(false);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  const [restore, setRestore] = useState<DraftState | null>(null);
  const [localSaved, setLocalSaved] = useState<number | null>(null);
  const editor = useRef<RichEditorHandle>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const { busy, run } = useAction();

  const load = (p: Post) => {
    setPost(p);
    setChannelId(p.channel_id);
    setText(p.text);
    setMedia(p.media);
    setButtons(p.buttons);
    setSilent(p.disable_notification);
    setProtect(p.protect_content);
    setNoPreview(p.disable_link_preview);
    setWhen(toLocalInput(p.scheduled_at));
    setDirty(false);
  };

  useEffect(() => {
    if (!isNew) api.get<Post>(`/posts/${params.id}`).then(load).catch(setLoadError);
  }, [params.id, isNew]);

  // предложить восстановить несохранённый черновик
  useEffect(() => {
    if (!isNew) return;
    try {
      const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null") as DraftState | null;
      if (d && (plain(d.text).trim() || d.media.length) && Date.now() - d.savedAt < 7 * 86400000) setRestore(d);
    } catch {
      /* повреждённые данные — игнорируем */
    }
  }, [isNew]);

  // автосохранение нового поста в браузере
  useEffect(() => {
    if (!isNew || !dirty) return;
    const t = setTimeout(() => {
      const d: DraftState = { channelId, text, media, buttons, silent, protect, noPreview, when, savedAt: Date.now() };
      localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
      setLocalSaved(d.savedAt);
    }, 800);
    return () => clearTimeout(t);
  }, [isNew, dirty, channelId, text, media, buttons, silent, protect, noPreview, when]);

  // предупреждение при закрытии вкладки с несохранёнными правками
  useEffect(() => {
    if (!dirty || isNew) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty, isNew]);

  // первый доступный канал
  useEffect(() => {
    if (isNew && channelId === "" && channels) {
      const first = channels.find((c) => can(c.id, "posts.write"));
      if (first) setChannelId(first.id);
    }
  }, [channels, isNew, channelId, can]);

  // серверная валидация (лимиты Telegram, разметка)
  useEffect(() => {
    const t = setTimeout(() => {
      api
        .post<Validation>("/posts/validate", { text, media: media.map((m) => ({ media_id: m.media_id })), buttons })
        .then(setValidation)
        .catch(() => undefined);
    }, 350);
    return () => clearTimeout(t);
  }, [text, media, buttons]);

  const touch = <T,>(setter: (v: T) => void) => (v: T) => {
    setter(v);
    setDirty(true);
  };
  const onText = useCallback((v: string) => {
    setText(v);
    setDirty(true);
  }, []);

  const published = post?.status === "published";
  const readOnly = !!((post && ["deleted", "publishing"].includes(post.status)) || (channelId !== "" && !can(channelId, "posts.write")));
  const writable = useMemo(() => (channels || []).filter((c) => can(c.id, "posts.write")), [channels, can]);
  const channel = channels?.find((c) => c.id === channelId);
  const over = !!validation && validation.length > validation.limit;
  const hasErrors = !!validation?.errors.length;
  const isEmpty = !plain(text).trim() && media.length === 0;
  const words = plain(text).trim().split(/\s+/).filter(Boolean).length;
  const st = post ? POST_STATUS[post.status] : null;
  const whenDate = when ? new Date(when) : null;
  const whenPast = !!whenDate && whenDate.getTime() < Date.now();
  const badLinks = buttons.flat().filter((b) => (b.text || b.url) && !/^(https?:\/\/|tg:\/\/)\S+$/i.test(b.url)).length;

  // ------------------------------------------------ медиа
  const upload = async (files: FileList | File[]) => {
    const list = Array.from(files).slice(0, 10 - media.length);
    await Promise.all(
      list.map(async (f, i) => {
        const key = `${Date.now()}-${i}-${f.name}`;
        const preview = f.type.startsWith("image/") ? URL.createObjectURL(f) : undefined;
        setUploading((u) => [...u, { key, name: f.name, pct: 0, preview }]);
        const fd = new FormData();
        fd.append("file", f);
        await run(async () => {
          const m = await uploadWithProgress<MediaItem>("/media", fd, (pct) => setUploading((u) => u.map((x) => (x.key === key ? { ...x, pct } : x))));
          setMedia((x) => [...x, m]);
          setDirty(true);
        });
        setUploading((u) => u.filter((x) => x.key !== key));
        if (preview) URL.revokeObjectURL(preview);
      }),
    );
  };

  const onDropFiles = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    setDrag(false);
    if (!published && !readOnly && e.dataTransfer.files.length) upload(e.dataTransfer.files);
  };

  const reorder = (to: number) => {
    if (dragIdx === null || dragIdx === to) return;
    const n = [...media];
    const [m] = n.splice(dragIdx, 1);
    n.splice(to, 0, m);
    setMedia(n);
    setDragIdx(to);
    setDirty(true);
  };

  // ------------------------------------------------ кнопки
  const setBtn = (r: number, b: number, patch: Partial<PostButton>) => {
    setButtons(buttons.map((row, ri) => (ri !== r ? row : row.map((x, bi) => (bi !== b ? x : { ...x, ...patch })))));
    setDirty(true);
  };
  const delBtn = (r: number, b: number) => {
    setButtons(buttons.map((row, ri) => (ri !== r ? row : row.filter((_, bi) => bi !== b))).filter((row) => row.length));
    setDirty(true);
  };

  // ------------------------------------------------ сохранение
  const body = (action: "draft" | "schedule" | "publish") => ({
    channel_id: channelId,
    text,
    media: media.map((m) => ({ media_id: m.media_id })),
    buttons: buttons.map((r) => r.filter((b) => b.text || b.url)).filter((r) => r.length),
    disable_notification: silent,
    protect_content: protect,
    disable_link_preview: noPreview,
    scheduled_at: action === "publish" ? null : fromLocalInput(when),
    action,
  });

  const submit = (action: "draft" | "schedule" | "publish") => {
    if (channelId === "") return;
    if (action === "publish" && !window.confirm(`Опубликовать пост в «${channel?.title}» сейчас?`)) return;
    const okMsg = { draft: "Черновик сохранён", schedule: `Пост запланирован на ${when ? fmtWhen(when) : ""}`, publish: "Пост опубликован" }[action];
    run(async () => {
      const p = isNew ? await api.post<Post>("/posts", body(action)) : await api.patch<Post>(`/posts/${post!.id}`, body(action));
      if (isNew) localStorage.removeItem(DRAFT_KEY);
      load(p);
      if (action === "publish" || action === "schedule") nav(`/channels/${p.channel_id}/${action === "publish" ? "feed" : "calendar"}`);
      else if (isNew) nav(`/posts/${p.id}`, { replace: true });
    }, okMsg);
  };

  const saveEdit = () => run(async () => load(await api.patch<Post>(`/posts/${post!.id}`, body("draft"))), "Изменения применены в Telegram");

  const canSubmit = !busy && !hasErrors && !isEmpty && channelId !== "" && uploading.length === 0 && badLinks === 0;

  // Ctrl+S — сохранить, Ctrl+Enter — опубликовать/запланировать
  const keys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keys.current = (e: KeyboardEvent) => {
    if (readOnly || !(e.ctrlKey || e.metaKey)) return;
    if (e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (published) {
        if (canSubmit) saveEdit();
      } else if (channelId !== "" && !busy) submit("draft");
    } else if (e.key === "Enter" && !published && canSubmit) {
      e.preventDefault();
      if (when && !whenPast) submit("schedule");
      else submit("publish");
    }
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  if (loadError) return <ErrorBox error={loadError} />;
  if (!isNew && !post) return <Loading />;

  // чек-лист готовности
  const checks: { ok: boolean; label: string; warn?: boolean }[] = [
    { ok: channelId !== "", label: "Выбран канал" },
    { ok: !isEmpty, label: "Есть текст или медиа" },
    { ok: !over, label: validation ? `Длина в пределах лимита (${validation.length}/${validation.limit})` : "Длина в пределах лимита" },
    { ok: !hasErrors || isEmpty, label: "Разметка без ошибок" },
    { ok: badLinks === 0, label: "Ссылки в кнопках корректны" },
    { ok: !channel || channel.can_post, label: "У бота есть право публикации" },
  ];
  if (when && !published) checks.push({ ok: !whenPast, label: "Время публикации в будущем" });

  return (
    <div className="pe">
      <div className="pe-head">
        <div className="grow" style={{ minWidth: 0 }}>
          <Link className="muted small row gap-sm" to={channelId ? `/channels/${channelId}/feed` : "/posts"}>
            <Icon name="chevronLeft" size={13} /> {channel ? channel.title : "Назад"}
          </Link>
          <div className="row gap-sm wrap" style={{ marginTop: 4 }}>
            <h1>{isNew ? "Новый пост" : published ? "Редактирование поста" : "Черновик поста"}</h1>
            {st && <Badge color={st.color}>{st.label}</Badge>}
            {isNew && localSaved && (
              <span className="muted small row gap-sm">
                <Icon name="check" size={12} /> черновик сохранён в браузере
              </span>
            )}
            {!isNew && dirty && <span className="badge badge-orange">есть несохранённые изменения</span>}
          </div>
          {post && (
            <div className="row gap-sm muted small wrap" style={{ marginTop: 4 }}>
              {post.published_at && <span>опубликован {fmtDate(post.published_at)}</span>}
              {post.created_by && <span>· автор: {post.created_by}</span>}
              {published && (
                <Link to={`/channels/${post.channel_id}/feed?post=${post.id}`}>
                  · <Icon name="message" size={12} /> комментарии ({post.comments_count})
                </Link>
              )}
            </div>
          )}
        </div>
        {!readOnly && channelId !== "" && (
          <button className={"btn " + (aiOpen ? "btn-soft" : "btn-ai")} onClick={() => setAiOpen(!aiOpen)}>
            <Icon name="sparkles" size={14} /> ИИ-помощник
          </button>
        )}
      </div>

      {restore && (
        <div className="alert alert-info">
          <Icon name="history" />
          <div className="grow">
            Найден несохранённый черновик от {new Date(restore.savedAt).toLocaleString("ru-RU", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}
            {plain(restore.text).trim() && <span className="muted"> — «{plain(restore.text).trim().slice(0, 60)}…»</span>}
          </div>
          <button
            className="btn btn-sm btn-primary"
            onClick={() => {
              setChannelId(restore.channelId);
              setText(restore.text);
              setMedia(restore.media);
              setButtons(restore.buttons);
              setSilent(restore.silent);
              setProtect(restore.protect);
              setNoPreview(restore.noPreview);
              setWhen(restore.when);
              setRestore(null);
              setDirty(true);
            }}
          >
            Восстановить
          </button>
          <button
            className="btn btn-sm btn-ghost"
            onClick={() => {
              localStorage.removeItem(DRAFT_KEY);
              setRestore(null);
            }}
          >
            Удалить
          </button>
        </div>
      )}
      {post?.error && (
        <div className="alert alert-error">
          <Icon name="alert" />
          <div>Ошибка публикации: {post.error}</div>
        </div>
      )}
      {published && (
        <div className="alert alert-info">
          <Icon name="alert" />
          <div>Пост уже в канале. Текст и кнопки можно изменить — правки сразу применятся в Telegram. Медиа и настройки уведомлений заменить нельзя.</div>
        </div>
      )}
      {channel && !channel.can_post && (
        <div className="alert alert-warn">
          <Icon name="alert" />
          <div>У бота нет права публикации в этом канале — публикация не пройдёт.</div>
        </div>
      )}

      <div className="editor">
        <div
          className={"stack" + (drag ? " pe-drag" : "")}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes("Files")) {
              e.preventDefault();
              setDrag(true);
            }
          }}
          onDragLeave={(e) => e.currentTarget === e.target && setDrag(false)}
          onDrop={onDropFiles}
        >
          {/* канал + текст */}
          <div className="card pe-card">
            <ChannelPicker channels={writable.length ? writable : channel ? [channel] : []} value={channelId} onChange={touch(setChannelId)} disabled={!isNew} />

            {aiOpen && channelId !== "" && (
              <AiAssistant
                channelId={channelId}
                text={text}
                onApply={(t) => {
                  setText(t);
                  setDirty(true);
                  editor.current?.focus();
                }}
                onClose={() => setAiOpen(false)}
              />
            )}

            <RichEditor
              ref={editor}
              value={text}
              onChange={onText}
              readOnly={readOnly}
              placeholder={media.length > 1 ? "Подпись к альбому…" : media.length ? "Подпись к файлу…" : "Что расскажем подписчикам? Выделите текст, чтобы отформатировать."}
              footer={
                <>
                  {!published && !readOnly && (
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => fileInput.current?.click()} disabled={media.length >= 10}>
                      <Icon name="paperclip" size={14} /> Прикрепить
                    </button>
                  )}
                  <span className="spacer" />
                  {words > 0 && (
                    <span className="muted small">
                      {words} {words % 10 === 1 && words % 100 !== 11 ? "слово" : [2, 3, 4].includes(words % 10) && ![12, 13, 14].includes(words % 100) ? "слова" : "слов"} · ~
                      {Math.max(1, Math.round(words / 180))} мин чтения
                    </span>
                  )}
                  {validation && <Ring value={validation.length} limit={validation.limit} />}
                </>
              }
            />
            {hasErrors && !isEmpty && (
              <ul className="errors">
                {validation!.errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            )}
          </div>

          {/* медиа */}
          <div className="card pe-card">
            <div className="pe-section-head">
              <span className="pe-section-icon">
                <Icon name="image" size={15} />
              </span>
              <b>Медиа</b>
              <span className="muted small">{media.length > 0 ? `${media.length} из 10${media.length > 1 ? " · альбом" : ""}` : "фото, видео, документы"}</span>
              <span className="spacer" />
              {media.length > 1 && !published && <span className="muted small">перетаскивайте, чтобы поменять порядок</span>}
            </div>
            <input ref={fileInput} type="file" multiple hidden onChange={(e) => { if (e.target.files) upload(e.target.files); e.target.value = ""; }} />
            {(media.length > 0 || uploading.length > 0) && (
              <div className="media-grid">
                {media.map((m, i) => (
                  <div
                    key={m.media_id}
                    className={"media-tile" + (dragIdx === i ? " dragging" : "")}
                    draggable={!published && !readOnly}
                    onDragStart={(e) => {
                      setDragIdx(i);
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onDragEnter={() => reorder(i)}
                    onDragOver={(e) => dragIdx !== null && e.preventDefault()}
                    onDragEnd={() => setDragIdx(null)}
                  >
                    {m.kind === "photo" ? (
                      <img src={m.url} alt="" />
                    ) : m.kind === "video" || m.kind === "animation" ? (
                      <video src={m.url} muted />
                    ) : (
                      <div className="media-tile-file">
                        <Icon name="file" size={22} />
                        <span className="clamp-2">{m.filename}</span>
                      </div>
                    )}
                    <span className="media-tile-n">{i + 1}</span>
                    <span className="media-tile-info">{fmtSize(m.size)}</span>
                    {!published && !readOnly && (
                      <button type="button" className="media-tile-del" title="Убрать" onClick={() => { setMedia(media.filter((_, j) => j !== i)); setDirty(true); }}>
                        <Icon name="x" size={13} strokeWidth={2.5} />
                      </button>
                    )}
                  </div>
                ))}
                {uploading.map((u) => (
                  <div key={u.key} className="media-tile uploading">
                    {u.preview && <img src={u.preview} alt="" />}
                    <div className="media-tile-progress">
                      <Spinner small />
                      <span>{u.pct}%</span>
                      <div className="progress" style={{ width: "70%" }}>
                        <span style={{ width: `${u.pct}%` }} />
                      </div>
                    </div>
                  </div>
                ))}
                {!published && !readOnly && media.length + uploading.length < 10 && (
                  <button type="button" className="media-tile media-tile-add" onClick={() => fileInput.current?.click()}>
                    <Icon name="plus" size={20} />
                    Добавить
                  </button>
                )}
              </div>
            )}
            {media.length === 0 && uploading.length === 0 && !published && !readOnly && (
              <div className={"dropzone" + (drag ? " drag" : "")} onClick={() => fileInput.current?.click()}>
                <Icon name="image" size={22} />
                <b>Перетащите файлы сюда или нажмите, чтобы выбрать</b>
                <span className="small">Фото до 10 МБ, видео и документы до 50 МБ · до 10 файлов в альбоме (подпись до 1024 символов)</span>
              </div>
            )}
            {media.length === 0 && published && <div className="muted small">Пост без медиа.</div>}
          </div>

          {/* кнопки */}
          <div className="card pe-card">
            <div className="pe-section-head">
              <span className="pe-section-icon">
                <Icon name="link" size={15} />
              </span>
              <b>Кнопки под постом</b>
              <span className="muted small">{media.length > 1 ? "у альбомов Telegram не поддерживает кнопки" : "ссылки на сайт, магазин, форму"}</span>
              <span className="spacer" />
              {!readOnly && media.length <= 1 && (
                <button type="button" className="btn btn-sm" onClick={() => { setButtons([...buttons, [{ text: "", url: "" }]]); setDirty(true); }}>
                  <Icon name="plus" size={13} /> Ряд кнопок
                </button>
              )}
            </div>
            {buttons.length === 0 && media.length <= 1 && <div className="muted small">Кнопок нет. Например: «Купить» → ссылка на товар.</div>}
            <div className="stack-sm">
              {buttons.map((row, r) => (
                <div className="btn-row-edit" key={r}>
                  <span className="muted small nowrap">Ряд {r + 1}</span>
                  {row.map((b, i) => {
                    const bad = (b.text || b.url) && !/^(https?:\/\/|tg:\/\/)\S+$/i.test(b.url);
                    return (
                      <div className="btn-edit" key={i}>
                        <input placeholder="Текст кнопки" value={b.text} maxLength={64} readOnly={readOnly} onChange={(e) => setBtn(r, i, { text: e.target.value })} />
                        <input
                          placeholder="https://…"
                          value={b.url}
                          readOnly={readOnly}
                          className={bad ? "invalid" : ""}
                          title={bad ? "Ссылка должна начинаться с https:// или tg://" : undefined}
                          onChange={(e) => setBtn(r, i, { url: e.target.value.trim() })}
                        />
                        {!readOnly && (
                          <button type="button" className="btn-icon" onClick={() => delBtn(r, i)} title="Удалить кнопку">
                            <Icon name="x" size={14} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {!readOnly && row.length < 4 && (
                    <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setButtons(buttons.map((x, ri) => (ri === r ? [...x, { text: "", url: "" }] : x))); setDirty(true); }}>
                      <Icon name="plus" size={13} /> в ряд
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* настройки */}
          <div className="card pe-card">
            <div className="pe-section-head">
              <span className="pe-section-icon">
                <Icon name="sliders" size={15} />
              </span>
              <b>Параметры публикации</b>
            </div>
            <div className="switches">
              <Switch icon="bell" checked={silent} disabled={published || readOnly} onChange={touch(setSilent)} label="Без звука" hint="Подписчики получат уведомление без звука" />
              <Switch icon="lock" checked={protect} disabled={published || readOnly} onChange={touch(setProtect)} label="Защита контента" hint="Запретить пересылку и сохранение" />
              <Switch icon="link" checked={noPreview} disabled={readOnly} onChange={touch(setNoPreview)} label="Без превью ссылок" hint="Не показывать карточку сайта под текстом" />
            </div>
          </div>
        </div>

        {/* правая колонка */}
        <div className="editor-preview">
          <PhonePreview channel={channel} text={text} media={media} uploading={uploading} buttons={buttons} silent={silent} noPreview={noPreview} when={when} />
          <div className="card pe-checks">
            <b className="small">Готовность к публикации</b>
            {checks.map((c) => (
              <div key={c.label} className={"pe-check" + (c.ok ? " ok" : "")}>
                <span className="pe-check-icon">
                  <Icon name={c.ok ? "check" : "x"} size={11} strokeWidth={3} />
                </span>
                {c.label}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* панель действий */}
      {!readOnly && (
        <div className="pe-bar">
          <div className="pe-bar-inner">
            <span className="muted small hide-mobile">
              <kbd>Ctrl</kbd>+<kbd>S</kbd> сохранить
              {!published && (
                <>
                  {" "}· <kbd>Ctrl</kbd>+<kbd>Enter</kbd> {when && !whenPast ? "запланировать" : "опубликовать"}
                </>
              )}
            </span>
            <span className="spacer" />
            {published ? (
              <button className="btn btn-primary" disabled={!canSubmit || !dirty} onClick={saveEdit}>
                <Icon name="check" size={14} /> Сохранить изменения в Telegram
              </button>
            ) : (
              <>
                <button className="btn btn-ghost" disabled={busy || channelId === ""} onClick={() => submit("draft")}>
                  Сохранить черновик
                </button>
                <Menu
                  up
                  trigger={(toggle) => (
                    <button className={"btn" + (when ? " btn-soft" : "")} onClick={toggle}>
                      <Icon name="clock" size={14} /> {when ? fmtWhen(when) : "Запланировать"} <Icon name="chevronDown" size={12} />
                    </button>
                  )}
                >
                  {(close) => (
                    <>
                      <div className="menu-label">Быстрый выбор</div>
                      {presets().map((p) => (
                        <button
                          key={p.label}
                          className="menu-item"
                          onClick={() => {
                            setWhen(toLocalInput(p.value.toISOString()));
                            setDirty(true);
                            close();
                          }}
                        >
                          <Icon name="clock" />
                          <span className="grow">{p.label}</span>
                          <span className="muted small">{p.value.toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                        </button>
                      ))}
                      <div className="menu-sep" />
                      <div className="menu-label">Своё время</div>
                      <div style={{ padding: "2px 8px 8px" }}>
                        <input type="datetime-local" style={{ width: "100%" }} value={when} min={toLocalInput(new Date().toISOString())} onChange={(e) => { setWhen(e.target.value); setDirty(true); }} />
                        <div className="muted small mt-sm">Часовой пояс: {Intl.DateTimeFormat().resolvedOptions().timeZone}</div>
                      </div>
                      {when && (
                        <button className="menu-item text-red" onClick={() => { setWhen(""); setDirty(true); close(); }}>
                          <Icon name="x" /> Убрать время
                        </button>
                      )}
                    </>
                  )}
                </Menu>
                {when && !whenPast ? (
                  <>
                    <button className="btn" disabled={!canSubmit} onClick={() => submit("publish")} title="Опубликовать прямо сейчас">
                      <Icon name="send" size={14} /> Сейчас
                    </button>
                    <button className="btn btn-primary" disabled={!canSubmit} onClick={() => submit("schedule")}>
                      <Icon name="calendar" size={14} /> Запланировать
                    </button>
                  </>
                ) : (
                  <button className="btn btn-primary" disabled={!canSubmit} onClick={() => submit("publish")}>
                    <Icon name="send" size={14} /> Опубликовать
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
