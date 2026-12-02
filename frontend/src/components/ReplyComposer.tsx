import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { Icon } from "../icons";
import { useTemplates } from "../pages/Templates";
import type { Comment } from "../types";
import { Menu, PersonAvatar, Spinner, useAction } from "../ui";

interface Props {
  /** Ответ на конкретный комментарий; без него сообщение уходит в ветку поста. */
  replyTo?: Comment | null;
  postId?: number | null;
  variant?: "inline" | "chat";
  onSent: (c: Comment) => void;
  onCancelReply?: () => void;
  autoFocus?: boolean;
  disabledReason?: string | null;
}

export default function ReplyComposer({ replyTo, postId, variant = "inline", onSent, onCancelReply, autoFocus, disabledReason }: Props) {
  const [text, setText] = useState("");
  const [variants, setVariants] = useState<string[] | null>(null);
  const [thinking, setThinking] = useState(false);
  const { busy, run } = useAction();
  const templates = useTemplates();
  const ta = useRef<HTMLTextAreaElement>(null);
  const target = replyTo?.id;

  // при смене адресата — новые варианты и фокус
  useEffect(() => {
    setVariants(null);
    if (target || autoFocus) ta.current?.focus();
  }, [target, autoFocus]);

  // автоматическая высота поля
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 220) + "px";
  }, [text]);

  const canSend = !!text.trim() && !busy && !disabledReason && (!!replyTo || !!postId);

  const send = () =>
    canSend &&
    run(async () => {
      const r = replyTo
        ? await api.post<Comment>(`/comments/${replyTo.id}/reply`, { text })
        : await api.post<Comment>("/comments/thread", { post_id: postId, text });
      setText("");
      setVariants(null);
      onSent(r);
    }, replyTo ? `Ответ для ${replyTo.author_name} отправлен` : "Сообщение отправлено в обсуждение");

  const suggest = async () => {
    if (!replyTo) return;
    setThinking(true);
    await run(async () => setVariants((await api.post<{ variants: string[] }>(`/comments/${replyTo.id}/suggest-reply`, {})).variants));
    setThinking(false);
  };

  return (
    <div className={"composer composer-" + variant}>
      {replyTo && variant === "chat" && (
        <div className="composer-quote">
          <Icon name="reply" size={14} className="text-violet" />
          <PersonAvatar name={replyTo.author_name} seed={replyTo.author_id} size={20} />
          <div className="grow" style={{ minWidth: 0 }}>
            <b className="small">Ответ для {replyTo.author_name}</b>
            <div className="muted small clamp-1">{replyTo.text || "[медиа]"}</div>
          </div>
          {onCancelReply && (
            <button className="btn-icon" onClick={onCancelReply} title="Писать в обсуждение поста, а не в ответ">
              <Icon name="x" size={14} />
            </button>
          )}
        </div>
      )}

      {variants && (
        <div className="suggestions">
          {variants.map((v, i) => (
            <button key={i} className="suggestion" onClick={() => { setText(v); ta.current?.focus(); }} title="Вставить в ответ">
              {v}
            </button>
          ))}
        </div>
      )}

      <div className="composer-box">
        <textarea
          ref={ta}
          rows={variant === "chat" ? 1 : 3}
          value={text}
          disabled={!!disabledReason}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              send();
            }
            if (e.key === "Escape") onCancelReply?.();
          }}
          placeholder={disabledReason || (replyTo ? `Ответ для ${replyTo.author_name}…` : "Написать в обсуждение поста…")}
          autoFocus={autoFocus}
        />
        <div className="composer-tools">
          {replyTo && (
            <button className="btn btn-sm btn-ai" disabled={thinking || !!disabledReason} onClick={suggest} title="ИИ предложит 3 варианта ответа">
              {thinking ? <Spinner small /> : <Icon name="sparkles" size={13} />} {variants ? "Ещё" : "ИИ-ответ"}
            </button>
          )}
          <Menu
            up={variant === "chat"}
            align="left"
            trigger={(toggle) => (
              <button className="btn btn-sm btn-ghost" onClick={toggle} disabled={!!disabledReason} title="Шаблоны ответов">
                <Icon name="bookmark" size={13} /> Шаблоны
              </button>
            )}
          >
            {(close) => (
              <>
                {!templates.data?.items.length && <div className="menu-label">Шаблонов нет</div>}
                {templates.data?.items.map((t, i) => (
                  <button key={i} className="menu-item" onClick={() => { setText(t.text); close(); ta.current?.focus(); }}>
                    <span className="grow">
                      {t.title}
                      <span className="menu-item-sub clamp-1">{t.text}</span>
                    </span>
                  </button>
                ))}
                <div className="menu-sep" />
                <Link to="/templates" className="menu-item">
                  <Icon name="sliders" /> Управлять шаблонами
                </Link>
              </>
            )}
          </Menu>
          <span className="spacer" />
          <span className="muted small hide-mobile">
            <kbd>Ctrl</kbd>+<kbd>Enter</kbd>
          </span>
          {variant === "inline" && onCancelReply && (
            <button className="btn btn-sm btn-ghost" onClick={onCancelReply}>
              Отмена
            </button>
          )}
          <button className="btn btn-sm btn-primary" disabled={!canSend} onClick={send}>
            {busy ? <Spinner small /> : <Icon name="send" size={13} />} Отправить
          </button>
        </div>
      </div>
    </div>
  );
}
