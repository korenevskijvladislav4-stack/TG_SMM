import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../auth";
import { Icon } from "../icons";
import ReplyComposer from "./ReplyComposer";
import type { Comment, CommentStatus } from "../types";
import {
  Badge,
  CATEGORY_COLORS,
  CATEGORY_LABELS,
  COMMENT_STATUS,
  Menu,
  PRIORITY_LABELS,
  PersonAvatar,
  SENTIMENT_COLORS,
  SENTIMENT_LABELS,
  fmtDate,
  fmtRel,
  useAction,
} from "../ui";

interface Props {
  c: Comment;
  channelTitle?: string;
  compact?: boolean;
  /** Комментарий показан под своим постом — ссылка на пост не нужна. */
  inThread?: boolean;
  selected?: boolean;
  onSelect?: (v: boolean) => void;
  onChange?: (c: Comment | null) => void;
  /** Ответ пишется во внешнем поле (панель комментариев под постом). */
  onReply?: (c: Comment) => void;
  replying?: boolean;
}

export default function CommentCard({ c, channelTitle, compact, inThread, selected, onSelect, onChange, onReply, replying: replyingOutside }: Props) {
  const { can } = useAuth();
  const mod = can(c.channel_id, "comments.moderate");
  const { busy, run } = useAction();
  const [replying, setReplying] = useState(false);
  const [thread, setThread] = useState<Comment[] | null>(null);

  const setStatus = (status: CommentStatus) => run(async () => onChange?.(await api.patch<Comment>(`/comments/${c.id}`, { status })));

  const del = () =>
    window.confirm("Удалить комментарий в Telegram?") &&
    run(async () => {
      await api.post(`/comments/${c.id}/delete`);
      onChange?.(null);
    }, "Комментарий удалён");

  const ban = () =>
    window.confirm(`Заблокировать «${c.author_name}» в группе обсуждения и удалить все его сообщения?`) &&
    run(async () => {
      await api.post(`/comments/${c.id}/ban`, { delete_messages: true });
      onChange?.(null);
    }, "Автор заблокирован");

  const loadThread = () =>
    thread
      ? setThread(null)
      : run(async () => {
          const r = await api.get<{ related: Comment[] }>(`/comments/${c.id}/thread`);
          setThread(r.related);
        });

  const ai = c.ai;
  const cls = ["comment", `comment-${c.status}`, ai?.priority === "high" && c.status !== "answered" ? "comment-urgent" : "", replyingOutside ? "comment-target" : ""].join(" ");
  const statusColor = c.status === "new" ? "blue" : c.status === "answered" ? "green" : "gray";

  return (
    <div className={cls}>
      <div className="comment-head">
        {onSelect && <input type="checkbox" checked={!!selected} onChange={(e) => onSelect(e.target.checked)} aria-label="Выбрать" />}
        <PersonAvatar name={c.author_name} seed={c.author_id} />
        <div className="comment-who grow">
          <span className="comment-author clamp-1">
            {c.author_name}
            {c.author_username && <span className="muted" style={{ fontWeight: 400 }}> @{c.author_username}</span>}
          </span>
          <span className="muted small" title={fmtDate(c.date)}>
            {fmtRel(c.date)}
            {c.edited_at && " · изменён"}
            {channelTitle && ` · ${channelTitle}`}
          </span>
        </div>
        <Badge color={statusColor}>{COMMENT_STATUS[c.status]}</Badge>
        {!compact && (mod || c.link) && (
          <Menu
            trigger={(toggle) => (
              <button className="btn-icon" onClick={toggle} aria-label="Действия">
                <Icon name="dots" />
              </button>
            )}
          >
            {(close) => (
              <>
                {mod && c.status !== "deleted" && (
                  <>
                    {c.status !== "read" && c.status !== "answered" && (
                      <button className="menu-item" onClick={() => { close(); setStatus("read"); }}>
                        <Icon name="eye" /> Отметить прочитанным
                      </button>
                    )}
                    {c.status !== "ignored" && (
                      <button className="menu-item" onClick={() => { close(); setStatus("ignored"); }}>
                        <Icon name="x" /> Игнорировать
                      </button>
                    )}
                    {c.status !== "new" && (
                      <button className="menu-item" onClick={() => { close(); setStatus("new"); }}>
                        <Icon name="refresh" /> Вернуть в новые
                      </button>
                    )}
                  </>
                )}
                {c.link && (
                  <a className="menu-item" href={c.link} target="_blank" rel="noreferrer" onClick={close}>
                    <Icon name="external" /> Открыть в Telegram
                  </a>
                )}
                {mod && c.status !== "deleted" && (
                  <>
                    <div className="menu-sep" />
                    <button className="menu-item text-red" onClick={() => { close(); del(); }}>
                      <Icon name="trash" /> Удалить в Telegram
                    </button>
                    {c.author_id && (
                      <button className="menu-item text-red" onClick={() => { close(); ban(); }}>
                        <Icon name="ban" /> Заблокировать автора
                      </button>
                    )}
                  </>
                )}
              </>
            )}
          </Menu>
        )}
      </div>

      {c.post_id && !compact && !inThread && (
        <Link className="comment-post" to={`/channels/${c.channel_id}/feed?post=${c.post_id}`}>
          <Icon name="reply" size={12} style={{ transform: "scaleX(-1)" }} /> {c.post_snippet || `пост #${c.post_id}`}
        </Link>
      )}

      <div className="comment-text">
        {c.text || <i className="muted">[{c.media_type || "медиа"}]</i>}
        {c.media_type && c.text && <span className="muted"> [{c.media_type}]</span>}
      </div>

      {ai ? (
        <div className="comment-ai">
          {ai.category && <Badge color={CATEGORY_COLORS[ai.category]}>{CATEGORY_LABELS[ai.category] || ai.category}</Badge>}
          {ai.sentiment && ai.sentiment !== "neutral" && <Badge color={SENTIMENT_COLORS[ai.sentiment]}>{SENTIMENT_LABELS[ai.sentiment]}</Badge>}
          {ai.priority === "high" && <Badge color="red">{PRIORITY_LABELS.high}</Badge>}
          {ai.needs_reply && c.status !== "answered" && <Badge color="violet">Нужен ответ</Badge>}
          {ai.toxic && <Badge color="red">Токсично</Badge>}
          {ai.summary && (
            <span className="comment-summary">
              <Icon name="sparkles" size={12} /> {ai.summary}
            </span>
          )}
        </div>
      ) : (
        !c.is_ours && (
          <div className="comment-summary">
            <Icon name="clock" size={12} /> ИИ-разметка ещё не выполнена
          </div>
        )
      )}

      {!compact && (mod || c.reply_to_message_id || c.status === "answered") && !replying && (
        <div className="comment-actions">
          {mod && c.status !== "deleted" && (
            <>
              <button className="btn btn-sm btn-soft" onClick={() => (onReply ? onReply(c) : setReplying(true))}>
                <Icon name="reply" size={13} /> Ответить
              </button>
              {c.status !== "answered" && (
                <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => setStatus("answered")}>
                  <Icon name="check" size={13} /> Отвечено
                </button>
              )}
            </>
          )}
          {(c.reply_to_message_id || c.status === "answered") && (
            <button className="btn btn-sm btn-ghost" onClick={loadThread}>
              <Icon name="message" size={13} /> {thread ? "Скрыть ветку" : "Ветка"}
            </button>
          )}
          <span className="spacer" />
          {c.answered_by && <span className="muted small">ответил: {c.answered_by}</span>}
        </div>
      )}

      {replying && (
        <ReplyComposer
          replyTo={c}
          autoFocus
          onCancelReply={() => setReplying(false)}
          onSent={(r) => {
            setReplying(false);
            onChange?.(r);
          }}
        />
      )}

      {thread && (
        <div className="comment-thread">
          {thread.length === 0 && <div className="muted small">Связанных сообщений нет</div>}
          {thread.map((t) => (
            <div key={t.id} className={"thread-item" + (t.is_ours ? " thread-ours" : "")}>
              <b>{t.author_name}</b> <span className="muted small">{fmtRel(t.date)}</span>
              <div>{t.text}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
