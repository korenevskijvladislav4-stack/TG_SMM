import { useEffect, useState } from "react";
import { api } from "../api";
import { useAuth } from "../auth";
import { Icon } from "../icons";
import { Empty, ErrorBox, Loading, PageHeader, useAction, useFetch } from "../ui";

export interface ReplyTemplate {
  title: string;
  text: string;
}

const EXAMPLES: ReplyTemplate[] = [
  { title: "Спасибо за отзыв", text: "Спасибо за обратную связь! Нам очень важно ваше мнение 🙏" },
  { title: "Уточним и вернёмся", text: "Спасибо, что написали! Уточним информацию и вернёмся с ответом в ближайшее время." },
  { title: "Напишите в поддержку", text: "Сожалеем, что так вышло. Напишите, пожалуйста, в поддержку — разберёмся с вашим вопросом лично." },
];

export function useTemplates() {
  return useFetch<{ items: ReplyTemplate[] }>("/reply-templates");
}

export default function Templates() {
  const { canAny } = useAuth();
  const { data, error, setData } = useTemplates();
  const [items, setItems] = useState<ReplyTemplate[]>([]);
  const [dirty, setDirty] = useState(false);
  const { busy, run } = useAction();
  const editable = canAny("comments.moderate");

  useEffect(() => {
    if (data) setItems(data.items);
  }, [data]);

  const update = (next: ReplyTemplate[]) => {
    setItems(next);
    setDirty(true);
  };
  const save = () =>
    run(async () => {
      const r = await api.put<{ items: ReplyTemplate[] }>("/reply-templates", { items: items.filter((t) => t.title.trim() && t.text.trim()) });
      setData(r);
      setDirty(false);
    }, "Шаблоны сохранены");

  if (error) return <ErrorBox error={error} />;
  if (!data) return <Loading />;

  return (
    <div className="stack page-narrow">
      <PageHeader
        icon="bookmark"
        title="Шаблоны ответов"
        subtitle="Готовые фразы для быстрых ответов на комментарии. Общие для всей команды — появляются в окне ответа."
        actions={
          editable && (
            <>
              <button className="btn" onClick={() => update([...items, { title: "", text: "" }])}>
                <Icon name="plus" /> Добавить
              </button>
              <button className="btn btn-primary" disabled={busy || !dirty} onClick={save}>
                <Icon name="check" /> Сохранить
              </button>
            </>
          )
        }
      />
      {items.length === 0 ? (
        <Empty
          icon="bookmark"
          title="Шаблонов пока нет"
          action={
            editable && (
              <button className="btn btn-soft" onClick={() => update(EXAMPLES)}>
                <Icon name="sparkles" /> Добавить примеры
              </button>
            )
          }
        >
          Создайте фразы, которые часто используете в ответах подписчикам.
        </Empty>
      ) : (
        <div className="card tpl-list">
          {items.map((t, i) => (
            <div className="tpl" key={i}>
              <input placeholder="Название" value={t.title} maxLength={80} readOnly={!editable} onChange={(e) => update(items.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
              <textarea rows={2} placeholder="Текст ответа" value={t.text} maxLength={4096} readOnly={!editable} onChange={(e) => update(items.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
              {editable && (
                <button className="btn-icon" title="Удалить" onClick={() => update(items.filter((_, j) => j !== i))}>
                  <Icon name="trash" />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {dirty && (
        <div className="alert alert-info">
          <Icon name="alert" />
          <div className="grow">Есть несохранённые изменения.</div>
          <button className="btn btn-sm btn-primary" disabled={busy} onClick={save}>
            Сохранить
          </button>
        </div>
      )}
    </div>
  );
}
