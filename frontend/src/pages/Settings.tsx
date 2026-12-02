import { Icon } from "../icons";
import { useEffect, useState } from "react";
import { api } from "../api";
import type { BotInfo } from "../types";
import { Badge, ErrorBox, Loading, Stat, fmtDate, useAction, useFetch } from "../ui";

interface Runtime {
  ai_model_classify: string;
  ai_model_report: string;
  auto_classify: boolean;
  classify_interval_min: number;
  report_hour: number;
  report_max_comments: number;
  ai_global_context: string;
  report_notify_chat_id: string;
  anonymize_authors: boolean;
}
interface Usage {
  requests: number;
  prompt_tokens: number;
  completion_tokens: number;
  cost_usd: number;
}
interface SettingsResp {
  runtime: Runtime;
  env: { bot_configured: boolean; telegram_mode: string; ai_configured: boolean; public_url: string; timezone: string; database: string };
  ai_usage: { day: Usage; month: Usage };
}
interface Model {
  id: string;
  name: string;
  context: number;
  prompt_price: string;
  completion_price: string;
}

const price = (p?: string) => (p ? `$${(Number(p) * 1e6).toFixed(2)}/1M` : "");

export default function Settings() {
  const { data, error, reload } = useFetch<SettingsResp>("/settings");
  const { data: bot } = useFetch<BotInfo>("/bot");
  const [models, setModels] = useState<Model[]>([]);
  const [rt, setRt] = useState<Runtime | null>(null);
  const [test, setTest] = useState<Record<string, { ok: boolean; model: string; error?: string }> | null>(null);
  const { busy, run } = useAction();

  useEffect(() => {
    if (data) setRt(data.runtime);
  }, [data]);
  useEffect(() => {
    api.get<Model[]>("/models").then(setModels).catch(() => undefined);
  }, []);

  if (error) return <ErrorBox error={error} />;
  if (!data || !rt) return <Loading />;
  const set = <K extends keyof Runtime>(k: K, v: Runtime[K]) => setRt({ ...rt, [k]: v });
  const modelInfo = (id: string) => models.find((m) => m.id === id);

  return (
    <div className="stack">
      <div className="page-head">
        <div className="ph-title"><span className="ph-icon"><Icon name="sliders" size={20} /></span><h1>Настройки</h1></div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h3>Telegram-бот</h3>
          {!bot ? (
            <Loading />
          ) : !bot.configured ? (
            <div className="alert alert-error">BOT_TOKEN не задан в .env</div>
          ) : !bot.ok ? (
            <div className="alert alert-error">{bot.error}</div>
          ) : (
            <table className="table kv">
              <tbody>
                <tr><td>Бот</td><td><a href={`https://t.me/${bot.username}`} target="_blank" rel="noreferrer">@{bot.username}</a> ({bot.name})</td></tr>
                <tr><td>Режим получения обновлений</td><td>{bot.mode} {bot.running ? <Badge color="green">работает</Badge> : <Badge color="red">остановлен</Badge>}</td></tr>
                <tr><td>Последнее обновление</td><td>{fmtDate(bot.last_update_at)}</td></tr>
                <tr><td>Privacy mode</td><td>{bot.can_read_all_group_messages ? "выключен (бот видит все сообщения групп)" : "включён — бот должен быть админом группы обсуждения"}</td></tr>
                {bot.last_error && <tr><td>Ошибка</td><td className="text-red">{bot.last_error}</td></tr>}
              </tbody>
            </table>
          )}
          <h3 className="mt">Окружение</h3>
          <table className="table kv">
            <tbody>
              <tr><td>OpenRouter</td><td>{data.env.ai_configured ? <Badge color="green">ключ задан</Badge> : <Badge color="red">OPENROUTER_API_KEY не задан</Badge>}</td></tr>
              <tr><td>Публичный адрес</td><td>{data.env.public_url}</td></tr>
              <tr><td>Часовой пояс отчётов</td><td>{data.env.timezone}</td></tr>
              <tr><td>База данных</td><td>{data.env.database}</td></tr>
            </tbody>
          </table>
          <p className="muted small">Секреты (токен бота, ключ OpenRouter) задаются только в файле .env на сервере и не хранятся в БД.</p>
        </div>

        <div className="card">
          <h3>Расходы на ИИ</h3>
          <div className="stats-row">
            <Stat label="за 24 ч, $" value={data.ai_usage.day.cost_usd.toFixed(3)} hint={`${data.ai_usage.day.requests} запросов`} />
            <Stat label="за 30 дней, $" value={data.ai_usage.month.cost_usd.toFixed(2)} hint={`${data.ai_usage.month.requests} запросов`} />
          </div>
          <div className="muted small">
            Токены за 30 дней: {data.ai_usage.month.prompt_tokens.toLocaleString("ru")} вход / {data.ai_usage.month.completion_tokens.toLocaleString("ru")} выход
          </div>
          <button
            className="btn mt"
            disabled={busy || !data.env.ai_configured}
            onClick={() => run(async () => setTest(await api.post("/settings/test-ai")))}
          >
            Проверить подключение к OpenRouter
          </button>
          {test &&
            Object.entries(test).map(([k, v]) => (
              <div key={k} className={v.ok ? "text-green small" : "text-red small"}>
                {v.model}: {v.ok ? "OK" : v.error}
              </div>
            ))}
        </div>
      </div>

      <div className="card form">
        <h3>ИИ-аналитика</h3>
        <datalist id="models">
          {models.map((m) => (
            <option key={m.id} value={m.id}>{`${m.name} · ${price(m.prompt_price)} вх / ${price(m.completion_price)} вых`}</option>
          ))}
        </datalist>
        <div className="grid-2">
          <label>
            Модель для классификации комментариев (дешёвая и быстрая)
            <input list="models" value={rt.ai_model_classify} onChange={(e) => set("ai_model_classify", e.target.value)} />
            {modelInfo(rt.ai_model_classify) && <small className="muted">{price(modelInfo(rt.ai_model_classify)!.prompt_price)} вход</small>}
          </label>
          <label>
            Модель для сводных отчётов (качественная)
            <input list="models" value={rt.ai_model_report} onChange={(e) => set("ai_model_report", e.target.value)} />
            {modelInfo(rt.ai_model_report) && <small className="muted">{price(modelInfo(rt.ai_model_report)!.prompt_price)} вход</small>}
          </label>
        </div>
        <div className="grid-2">
          <label className="checkbox">
            <input type="checkbox" checked={rt.auto_classify} onChange={(e) => set("auto_classify", e.target.checked)} />
            Автоматически размечать новые комментарии
          </label>
          <label>
            Интервал авторазметки, минут
            <input type="number" min={1} max={1440} value={rt.classify_interval_min} onChange={(e) => set("classify_interval_min", Number(e.target.value))} />
          </label>
        </div>
        <div className="grid-2">
          <label>
            Час формирования ежедневных отчётов ({data.env.timezone})
            <input type="number" min={0} max={23} value={rt.report_hour} onChange={(e) => set("report_hour", Number(e.target.value))} />
          </label>
          <label>
            Максимум комментариев в одном отчёте
            <input type="number" min={50} max={10000} value={rt.report_max_comments} onChange={(e) => set("report_max_comments", Number(e.target.value))} />
          </label>
        </div>
        <label>
          Чат Telegram для доставки ежедневных сводок (ID пользователя/группы)
          <div className="row gap-sm">
            <input className="grow" value={rt.report_notify_chat_id} onChange={(e) => set("report_notify_chat_id", e.target.value)} placeholder="например 123456789 — узнать свой ID можно у @userinfobot" />
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => run(async () => { await api.put("/settings", rt); await api.post("/settings/test-notify"); }, "Тестовое сообщение отправлено")}
            >
              Тест
            </button>
          </div>
          <small className="muted">Получатель должен сначала написать боту /start (для группы — добавить бота в группу).</small>
        </label>
        <label>
          Общий контекст бизнеса для ИИ
          <textarea rows={3} value={rt.ai_global_context} onChange={(e) => set("ai_global_context", e.target.value)} placeholder="Кто мы, чем занимаемся, что важно отслеживать в отзывах" />
        </label>
        <label className="checkbox">
          <input type="checkbox" checked={rt.anonymize_authors} onChange={(e) => set("anonymize_authors", e.target.checked)} />
          Не передавать имена авторов в ИИ (заменять на U1, U2…)
        </label>
        <div>
          <button className="btn btn-primary" disabled={busy} onClick={() => run(async () => { await api.put("/settings", rt); reload(); }, "Настройки сохранены")}>
            Сохранить
          </button>
        </div>
      </div>
    </div>
  );
}
