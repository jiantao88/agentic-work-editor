"use client";
import { useState } from "react";
import type { Operation, Work } from "../lib/domain";
import {
  actionText,
  conditionText,
  elementText,
  flagOptions,
  pageKind,
} from "./describe";

export default function Details({
  work,
  selected,
  editable,
  busy,
  save,
  ask,
}: {
  work: Work;
  selected: string;
  editable: boolean;
  busy: boolean;
  save: (summary: string, edit: Operation) => void;
  ask: () => void;
}) {
  const page = work.pages.find((p) => selected === "page:" + p.id);
  const lore = work.lore.find((l) => selected === "lore:" + l.id);
  const [name, setName] = useState(
    page?.title ?? lore?.title ?? work.character.name,
  );
  const [persona, setPersona] = useState(work.character.persona);
  const [opening, setOpening] = useState(work.opening);
  const [text, setText] = useState(lore?.text ?? "");
  const [keyword, setKeyword] = useState(lore?.condition.contains ?? "");
  const [flag, setFlag] = useState(lore?.condition.flag ?? "");

  let edit: Operation;
  let changed: boolean;
  if (page) {
    edit = { op: "putPage", page: { ...page, title: name } };
    changed = name !== page.title;
  } else if (lore) {
    const condition = { contains: keyword, flag: flag || undefined };
    edit = { op: "putLore", entry: { ...lore, title: name, text, condition } };
    changed =
      name !== lore.title ||
      text !== lore.text ||
      keyword !== lore.condition.contains ||
      flag !== (lore.condition.flag ?? "");
  } else {
    edit = {
      op: "putCharacter",
      character: { name, persona },
      opening,
    };
    changed =
      name !== work.character.name ||
      persona !== work.character.persona ||
      opening !== work.opening;
  }
  const heading = page
    ? pageKind(page.layout) + "页"
    : lore
      ? "世界书"
      : "角色与开场";

  return (
    <form
      className="details"
      onSubmit={(e) => {
        e.preventDefault();
        save("编辑" + (page || lore ? "「" + name + "」" : "角色与开场"), edit);
      }}
    >
      <div className="details-head">
        <span>{heading}</span>
        <button type="button" className="link" onClick={ask}>
          让 AI 改这里
        </button>
      </div>
      <fieldset disabled={!editable || busy}>
        <label>
          {page ? "页面名称" : lore ? "条目名称" : "角色名"}
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={200}
          />
        </label>
        {!page && !lore && (
          <>
            <label>
              人设
              <textarea
                value={persona}
                onChange={(e) => setPersona(e.target.value)}
                required
                maxLength={4000}
              />
              <small>告诉 AI 这个角色是谁、怎么说话。玩家看不到。</small>
            </label>
            <label>
              开场白
              <textarea
                className="short"
                value={opening}
                onChange={(e) => setOpening(e.target.value)}
                required
                maxLength={4000}
              />
              <small>玩家打开私信时看到的第一句话。</small>
            </label>
          </>
        )}
        {lore && (
          <>
            <label>
              设定内容
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                required
                maxLength={4000}
              />
            </label>
            <div className="condition">
              <span>什么时候让 AI 读到</span>
              <label>
                玩家这句话提到
                <input
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  required
                  maxLength={200}
                />
              </label>
              <label>
                并且
                <select value={flag} onChange={(e) => setFlag(e.target.value)}>
                  <option value="">不限</option>
                  {flagOptions(work).map((o) => (
                    <option key={o.key} value={o.key}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              <small>
                {conditionText(work, {
                  contains: keyword || "…",
                  flag: flag || undefined,
                })}
                。没满足时不会发给 AI。
              </small>
            </div>
          </>
        )}
      </fieldset>
      {page && (
        <div className="elements">
          <span>页面上能点的</span>
          {page.elements.length ? (
            <ul>
              {page.elements.map((e) => (
                <li key={e.id}>
                  <strong>{elementText(e)}</strong>
                  <small>点击后：{actionText(work, e.actionId)}</small>
                </li>
              ))}
            </ul>
          ) : (
            <p>
              还没有可点的东西。
              {page.layout === "chat" && "玩家只能在这里发消息。"}
            </p>
          )}
        </div>
      )}
      {editable && (
        <button className="primary" disabled={busy || !changed}>
          保存为新版本
        </button>
      )}
    </form>
  );
}
