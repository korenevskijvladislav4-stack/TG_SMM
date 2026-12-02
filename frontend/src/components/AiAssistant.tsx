import { useState } from "react";
import { api } from "../api";
import { Icon, type IconName } from "../icons";
import { Spinner, TgHtml, useAction } from "../ui";

type Mode = "improve" | "shorten" | "expand" | "fix" | "emoji" | "formal" | "friendly" | "generate" | "ideas";

const EDIT_MODES: { mode: Mode; label: string; icon: IconName }[] = [
  { mode: "improve", label: "Улучшить", icon: "wand" },
  { mode: "shorten", label: "Сократить", icon: "arrowUp" },
  { mode: "expand", label: "Расширить", icon: "plus" },
  { mode: "fix", label: "Исправить ошибки", icon: "check" },
  { mode: "emoji", label: "Эмодзи и абзацы", icon: "smile" },
  { mode: "friendly", label: "Дружелюбнее", icon: "message" },
  { mode: "formal", label: "Официальнее", icon: "file" },
];

interface Result {
  text?: string;
  note?: string;
  warnings?: string[];
  ideas?: { title: string; text: string }[];
}

export default function AiAssistant({ channelId, text, onApply, onClose }: { channelId: number; text: string; onApply: (t: string) => void; onClose: () => void }) {
  const [prompt, setPrompt] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [pending, setPending] = useState<Mode | null>(null);
  const { run } = useAction();
  const hasText = text.trim().length > 0;

  const go = async (mode: Mode) => {
    setPending(mode);
    setResult(null);
    await run(async () => setResult(await api.post<Result>("/posts/ai-assist", { channel_id: channelId, mode, text, prompt })));
    setPending(null);
  };

  return (
    <div className="ai-panel">
      <div className="ai-panel-head">
        <Icon name="sparkles" /> ИИ-помощник
        <span className="spacer" />
        <button className="btn-icon" onClick={onClose} aria-label="Закрыть помощник">
          <Icon name="x" />
        </button>
      </div>
      <div className="row gap-sm">
        <input
          className="grow"
          placeholder={hasText ? "Пожелание (необязательно): например, «для молодёжной аудитории»" : "О чём написать? Например: анонс вебинара по SMM 15 мая"}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), go(hasText && !prompt ? "improve" : "generate"))}
        />
        <button className="btn btn-ai" disabled={!!pending || (!prompt.trim() && !hasText)} onClick={() => go("generate")}>
          {pending === "generate" ? <Spinner small /> : <Icon name="pencil" size={14} />} Написать
        </button>
      </div>
      <div className="ai-actions">
        {EDIT_MODES.map((m) => (
          <button key={m.mode} className="ai-chip" disabled={!!pending || !hasText} onClick={() => go(m.mode)} title={hasText ? undefined : "Сначала напишите текст"}>
            {pending === m.mode ? <Spinner small /> : <Icon name={m.icon} size={13} />} {m.label}
          </button>
        ))}
        <button className="ai-chip" disabled={!!pending} onClick={() => go("ideas")}>
          {pending === "ideas" ? <Spinner small /> : <Icon name="bulb" size={13} />} Идеи постов
        </button>
      </div>

      {pending && !result && (
        <div className="muted small row gap-sm">
          <Spinner small /> Модель думает… обычно 5–20 секунд.
        </div>
      )}

      {result?.text && (
        <>
          <div className="ai-result">
            <TgHtml html={result.text} />
          </div>
          {result.note && (
            <div className="muted small row gap-sm">
              <Icon name="sparkles" size={12} /> {result.note}
            </div>
          )}
          {!!result.warnings?.length && <div className="text-red small">Проверьте разметку: {result.warnings.join("; ")}</div>}
          <div className="row gap-sm">
            <button className="btn btn-primary btn-sm" onClick={() => { onApply(result.text!); setResult(null); }}>
              <Icon name="check" size={13} /> Заменить текст
            </button>
            {hasText && (
              <button className="btn btn-sm" onClick={() => { onApply(text.trimEnd() + "\n\n" + result.text); setResult(null); }}>
                Добавить в конец
              </button>
            )}
            <button className="btn btn-sm btn-ghost" onClick={() => setResult(null)}>
              Отклонить
            </button>
          </div>
        </>
      )}

      {result?.ideas && (
        <div className="ideas">
          <div className="muted small">Нажмите на идею, чтобы взять её черновик в редактор:</div>
          {result.ideas.map((i, n) => (
            <button key={n} className="idea" onClick={() => { onApply(i.text); setResult(null); }}>
              <b>{i.title}</b>
              <div className="muted small clamp-2 mt-sm">{i.text.replace(/<[^>]+>/g, "")}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
