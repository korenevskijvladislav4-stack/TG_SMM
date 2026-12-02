import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, qs } from "../api";
import { useAuth } from "../auth";
import { Icon } from "../icons";
import CommentCard from "../components/CommentCard";
import ReplyComposer from "../components/ReplyComposer";
import type { Channel, Comment, Page, Post } from "../types";
import { Badge, ChannelAvatar, ErrorBox, Loading, POST_STATUS, Spinner, TgHtml, fmtDate, plain, useAction, useChannels } from "../ui";

const FILTERS: [string, string][] = [
  ["published", "Опубликованные"],
  ["scheduled", "Запланированные"],
  ["draft", "Черновики"],
  ["failed", "С ошибкой"],
];
const LIMIT = 30;

const dayKey = (s: string) => new Date(s).toDateString();
const dayLabel = (s: string) => {
  const d = new Date(s);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return "Сегодня";
  if (d.toDateString() === yesterday.toDateString()) return "Вчера";
  return d.toLocaleDateString("ru-RU", { day: "numeric", month: "long", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
};
const timeOf = (s: string | null) => (s ? new Date(s).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) : "");
const postDate = (p: Post) => p.published_at || p.scheduled_at || p.created_at;
const commentsWord = (n: number) => {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return "комментарий";
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return "комментария";
  return "комментариев";
};

// ------------------------------------------------------------------ пост в ленте
function PostBubble({
  p,
  ch,
  active,
  onComments,
  onChanged,
}: {
  p: Post;
  ch: Channel;
  active: boolean;
  onComments: () => void;
  onChanged: () => void;
}) {
  const nav = useNavigate();
  const { can } = useAuth();
  const { busy, run } = useAction();
  const w = can(p.channel_id, "posts.write");
  const st = POST_STATUS[p.status];
  const published = p.status === "published";
  const act = (fn: () => Promise<unknown>, ok: string) =>
    run(async () => {
      await fn();
      onChanged();
    }, ok);

  const photos = p.media.filter((m) => m.kind === "photo");
  const others = p.media.filter((m) => m.kind !== "photo");
  const reactions = Object.entries(p.reactions).filter(([, n]) => n > 0);

  return (
    <div className={"fp" + (active ? " fp-active" : "")} id={`post-${p.id}`}>
      <div className="fp-bubble">
        <div className="fp-actions">
          {w && p.status !== "publishing" && p.status !== "deleted" && (
            <button className="fp-act" title={published ? "Редактировать текст и кнопки" : "Открыть в редакторе"} onClick={() => nav(`/posts/${p.id}`)}>
              <Icon name="pencil" size={14} />
            </button>
          )}
          {w && (
            <button
              className="fp-act"
              title="Создать копию как черновик"
              disabled={busy}
              onClick={() => run(async () => nav(`/posts/${(await api.post<Post>(`/posts/${p.id}/duplicate`)).id}`))}
            >
              <Icon name="copy" size={14} />
            </button>
          )}
          {w && p.status !== "publishing" && (
            <button
              className="fp-act fp-act-danger"
              title={published ? "Удалить из канала" : "Удалить"}
              disabled={busy}
              onClick={() =>
                window.confirm(published ? "Удалить пост из канала в Telegram?" : "Удалить черновик?") && act(() => api.del(`/posts/${p.id}`), "Удалено")
              }
            >
              <Icon name="trash" size={14} />
            </button>
          )}
        </div>

        {photos.length > 0 && (
          <div className={`tg-media tg-media-${Math.min(photos.length, 4)}`}>
            {photos.slice(0, 4).map((m) => (
              <img key={m.media_id} src={m.url} alt="" loading="lazy" />
            ))}
          </div>
        )}
        {others.map((m) =>
          m.kind === "video" || m.kind === "animation" ? (
            <video key={m.media_id} className="fp-video" src={m.url} controls muted preload="metadata" />
          ) : (
            <div key={m.media_id} className="tg-file">
              <Icon name="paperclip" size={14} /> {m.filename}
            </div>
          ),
        )}
        {p.tg_media_note && p.media.length === 0 && <div className="fp-note"><Icon name="paperclip" size={14} /> {p.tg_media_note}</div>}

        {p.text ? <TgHtml html={p.text} /> : !p.media.length && !p.tg_media_note && <i className="muted">пустой пост</i>}

        {p.buttons.length > 0 && (
          <div className="fp-buttons">
            {p.buttons.map((row, i) => (
              <div className="tg-buttons" key={i}>
                {row.map((b, j) => (
                  <a className="tg-button" key={j} href={b.url} target="_blank" rel="noreferrer">
                    {b.text}
                  </a>
                ))}
              </div>
            ))}
          </div>
        )}

        {p.error && <div className="fp-error"><Icon name="alert" size={14} /> {p.error}</div>}

        <div className="fp-meta">
          {reactions.map(([e, n]) => (
            <span className="fp-reaction" key={e}>
              {e === "paid" ? "⭐" : e === "custom" ? "✨" : e} {n}
            </span>
          ))}
          <span className="spacer" />
          {!published && <Badge color={st.color}>{st.label}</Badge>}
          {p.source === "telegram" && <span title="Опубликован напрямую в Telegram">из Telegram ·</span>}
          {p.created_by && <span>{p.created_by} ·</span>}
          <span title={fmtDate(postDate(p))}>{p.status === "scheduled" ? `на ${fmtDate(p.scheduled_at)}` : timeOf(postDate(p))}</span>
        </div>

        {published && (
          <button className="fp-comments" onClick={onComments}>
            <Icon name="message" size={16} />
            <span className="grow">
              {p.comments_count ? `${p.comments_count} ${commentsWord(p.comments_count)}` : ch.discussion_chat_id ? "Комментариев нет" : "Обсуждение не подключено"}
            </span>
            <span>›</span>
          </button>
        )}
      </div>

      {!published && w && ["draft", "scheduled", "failed"].includes(p.status) && (
        <div className="fp-under">
          {p.status === "scheduled" && (
            <button className="btn btn-sm" disabled={busy} onClick={() => act(() => api.post(`/posts/${p.id}/unschedule`), "Перенесено в черновики")}>
              В черновики
            </button>
          )}
          <button
            className="btn btn-sm btn-primary"
            disabled={busy}
            onClick={() => window.confirm(`Опубликовать в «${ch.title}» сейчас?`) && act(() => api.post(`/posts/${p.id}/publish`), "Опубликовано")}
          >
            Опубликовать сейчас
          </button>
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ комментарии к посту
function PostComments({ post, ch, onClose, onCount }: { post: Post; ch: Channel; onClose: () => void; onCount: () => void }) {
  const { can } = useAuth();
  const [items, setItems] = useState<Comment[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [replyTo, setReplyTo] = useState<Comment | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const mod = can(ch.id, "comments.moderate");
  const first = useRef(true);

  const load = useCallback(() => {
    api
      .get<Page<Comment>>("/comments" + qs({ channel_id: post.channel_id, post_id: post.id, include_ours: "true", limit: 200 }))
      .then((r) => {
        setItems(r.items.slice().reverse());
        setError(null);
      })
      .catch(setError);
  }, [post.id, post.channel_id]);

  useEffect(() => {
    first.current = true;
    setItems(null);
    load();
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (items && first.current) {
      first.current = false;
      end.current?.scrollIntoView({ block: "end" });
    }
  }, [items]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);

  const theirs = items?.filter((c) => !c.is_ours) || [];
  // без выбранного комментария сообщение уходит в ветку поста
  const disabledReason = !ch.discussion_chat_id
    ? "У канала нет группы обсуждения"
    : !ch.bot_in_discussion
      ? "Бот не состоит в группе обсуждения — добавьте его администратором"
      : !replyTo && !post.has_discussion
        ? "Выберите комментарий, чтобы ответить (ветка поста боту пока неизвестна)"
        : null;

  return (
    <aside className="drawer">
      <div className="drawer-head">
        <div className="grow">
          <b>Комментарии</b>
          <div className="muted small clamp-1">{plain(post.text) || post.tg_media_note || `Пост #${post.id}`}</div>
        </div>
        <button className="btn-icon" onClick={onClose} aria-label="Закрыть">
          <Icon name="x" />
        </button>
      </div>
      <div className="drawer-tools">
        <span className="muted small">
          {items ? `${theirs.length} ${commentsWord(theirs.length)}` : "…"}
          {theirs.filter((c) => c.status === "new").length > 0 && ` · новых: ${theirs.filter((c) => c.status === "new").length}`}
        </span>
        <span className="spacer" />
        {can(ch.id, "reports.create") && theirs.length > 0 && (
          <Link className="btn btn-sm" to={`/channels/${ch.id}/reports?post_id=${post.id}`}>
            <Icon name="sparkles" size={13} /> Сводка по посту
          </Link>
        )}
      </div>
      <div className="drawer-body">
        <ErrorBox error={error} />
        {!items && !error && <Loading />}
        {items && items.length === 0 && (
          <div className="drawer-empty">
            {ch.discussion_chat_id ? (
              <>
                Под этим постом пока нет комментариев.
                <div className="muted small mt-sm">Бот собирает комментарии с момента добавления в группу обсуждения.</div>
              </>
            ) : (
              <>
                У канала нет группы обсуждения, поэтому комментариев нет.
                <div className="mt-sm">
                  <Link to={`/channels/${ch.id}/settings`}>Как подключить →</Link>
                </div>
              </>
            )}
          </div>
        )}
        {items?.map((c) =>
          c.is_ours ? (
            <div className="our-reply" key={c.id}>
              <div className="our-reply-head">
                <ChannelAvatar ch={ch} size={20} /> <b>Ответ из админки</b>
                {c.answered_by && <span className="muted"> · {c.answered_by}</span>}
                <span className="spacer" />
                <span className="muted">{fmtDate(c.date)}</span>
              </div>
              <div className="comment-text">{c.text}</div>
            </div>
          ) : (
            <CommentCard
              key={c.id}
              c={c}
              inThread
              onReply={mod ? (x) => setReplyTo(x) : undefined}
              replying={replyTo?.id === c.id}
              onChange={(n) => {
                if (n) setItems((x) => x && x.map((y) => (y.id === c.id ? n : y)));
                load();
                onCount();
              }}
            />
          ),
        )}
        <div ref={end} />
      </div>
      {mod && (
        <div className="drawer-composer">
          <ReplyComposer
            variant="chat"
            replyTo={replyTo}
            postId={post.id}
            disabledReason={disabledReason}
            onCancelReply={() => setReplyTo(null)}
            onSent={() => {
              setReplyTo(null);
              first.current = true;
              load();
              onCount();
            }}
          />
        </div>
      )}
    </aside>
  );
}

// ------------------------------------------------------------------ лента
export default function Feed({ ch }: { ch: Channel }) {
  const [sp, setSp] = useSearchParams();
  const { can } = useAuth();
  const channels = useChannels();
  const status = sp.get("status") || "published";
  const openId = sp.get("post") ? Number(sp.get("post")) : null;
  const [q, setQ] = useState(sp.get("q") || "");
  const [items, setItems] = useState<Post[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<unknown>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const keepScroll = useRef<number | null>(null);
  const stickBottom = useRef(true);
  const count = useRef(LIMIT);

  const search = sp.get("q");
  const query = useCallback(
    (limit: number, offset: number) => api.get<Page<Post>>("/posts" + qs({ channel_id: ch.id, status, q: search, limit, offset })),
    [ch.id, status, search],
  );

  // первая страница при смене фильтра
  useEffect(() => {
    let alive = true;
    setItems(null);
    setError(null);
    count.current = LIMIT;
    stickBottom.current = true;
    query(LIMIT, 0)
      .then((r) => {
        if (!alive) return;
        setItems(r.items.slice().reverse());
        setTotal(r.total);
      })
      .catch((e) => alive && setError(e));
    return () => {
      alive = false;
    };
  }, [query]);

  // обновление уже загруженного (счётчики комментариев, реакции, статусы)
  const refresh = useCallback(() => {
    const el = scroller.current;
    stickBottom.current = !!el && el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    query(Math.min(Math.max(count.current, LIMIT), 200), 0)
      .then((r) => {
        setItems(r.items.slice().reverse());
        setTotal(r.total);
      })
      .catch(() => undefined);
  }, [query]);

  useEffect(() => {
    const t = setInterval(refresh, 30000);
    return () => clearInterval(t);
  }, [refresh]);

  const loadOlder = () => {
    if (!items) return;
    setLoadingMore(true);
    const el = scroller.current;
    keepScroll.current = el ? el.scrollHeight - el.scrollTop : null;
    stickBottom.current = false;
    query(LIMIT, items.length)
      .then((r) => {
        count.current = items.length + r.items.length;
        setItems([...r.items.slice().reverse(), ...items]);
        setTotal(r.total);
      })
      .catch(setError)
      .finally(() => setLoadingMore(false));
  };

  // прокрутка: при первой загрузке — к последнему посту, при подгрузке старых — сохраняем позицию
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !items) return;
    if (keepScroll.current !== null) {
      el.scrollTop = el.scrollHeight - keepScroll.current;
      keepScroll.current = null;
    } else if (stickBottom.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [items]);

  const setParam = (k: string, v: string | null) => {
    const n = new URLSearchParams(sp);
    v ? n.set(k, v) : n.delete(k);
    setSp(n, { replace: k === "post" });
  };

  const open = items?.find((p) => p.id === openId) || null;

  return (
    <div className={"feed" + (open ? " feed-with-drawer" : "")}>
      <div className="feed-main">
        <div className="feed-toolbar">
          <div className="tabs">
            {FILTERS.map(([k, l]) => (
              <button
                key={k}
                className={"tab" + (status === k ? " active" : "")}
                onClick={() => {
                  const n = new URLSearchParams(sp);
                  k === "published" ? n.delete("status") : n.set("status", k);
                  n.delete("post");
                  setSp(n);
                }}
              >
                {l}
                {k === "scheduled" && ch.stats?.scheduled ? ` (${ch.stats.scheduled})` : ""}
              </button>
            ))}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setParam("q", q || null);
            }}
          >
            <input type="search" placeholder="Поиск по постам" value={q} onChange={(e) => setQ(e.target.value)} />
          </form>
        </div>

        <div className="feed-scroll tg-bg" ref={scroller}>
          <div className="feed-inner">
            <ErrorBox error={error} />
            {!items && !error && <Loading />}
            {items && items.length < total && (
              <div className="center">
                <button className="day-chip day-chip-btn" disabled={loadingMore} onClick={loadOlder}>
                  {loadingMore ? <Spinner small /> : "↑"} Показать более ранние ({total - items.length})
                </button>
              </div>
            )}
            {items && items.length === 0 && (
              <div className="feed-empty">
                <ChannelAvatar ch={ch} size={64} />
                <div>
                  {sp.get("q")
                    ? "Ничего не найдено"
                    : { published: "В ленте пока нет постов", scheduled: "Запланированных постов нет", draft: "Черновиков нет", failed: "Постов с ошибками нет" }[status]}
                </div>
                {can(ch.id, "posts.write") && !sp.get("q") && (
                  <Link className="btn btn-primary" to={`/posts/new?channel_id=${ch.id}`}>
                    Написать пост
                  </Link>
                )}
              </div>
            )}
            {items?.map((p, i) => {
              const d = postDate(p);
              const newDay = i === 0 || dayKey(postDate(items[i - 1])) !== dayKey(d);
              return (
                <Fragment key={p.id}>
                  {newDay && (
                    <div className="center">
                      <span className="day-chip">{dayLabel(d)}</span>
                    </div>
                  )}
                  <PostBubble
                    p={p}
                    ch={ch}
                    active={p.id === openId}
                    onComments={() => setParam("post", p.id === openId ? null : String(p.id))}
                    onChanged={() => {
                      refresh();
                      channels.reload();
                    }}
                  />
                </Fragment>
              );
            })}
          </div>
        </div>
      </div>
      {open && (
        <PostComments
          post={open}
          ch={ch}
          onClose={() => setParam("post", null)}
          onCount={() => {
            refresh();
            channels.reload();
          }}
        />
      )}
    </div>
  );
}
