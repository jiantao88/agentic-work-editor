"use client";
import RoleVisibility from "./role-visibility";
import { useState } from "react";
import type { Operation, Work } from "../lib/domain";
import {
  actionText,
  conditionText,
  elementText,
  flagOptions,
  pageKind,
  scopeText,
} from "./describe";

const splitKeywords = (value: string) =>
  [...new Set(value.split(/[,，、\s]+/).map((k) => k.trim()))].filter(Boolean);

export default function Details({
  work,
  selected,
  backdrops,
  editable,
  busy,
  save,
  ask,
}: {
  work: Work;
  selected: string;
  backdrops: string[];
  editable: boolean;
  busy: boolean;
  save: (summary: string, edit: Operation) => void;
  ask: () => void;
}) {
  const page = work.pages.find((p) => selected === "page:" + p.id);
  const lore = work.lore.find((l) => selected === "lore:" + l.id);
  const creating = selected === "new-role";
  const role =
    work.characters.find((c) => selected === "role:" + c.id) ??
    work.characters[0];
  const [newRoleId] = useState(
    () => "role_" + crypto.randomUUID().slice(0, 8),
  );
  const [visibleTo, setVisibleTo] = useState(lore?.visibleTo);
  const [name, setName] = useState(
    page?.title ?? lore?.title ?? (creating ? "" : role.name),
  );
  const [backdrop, setBackdrop] = useState(page?.backdrop ?? "");
  const [persona, setPersona] = useState(creating ? "" : role.persona);
  const [opening, setOpening] = useState(creating ? "" : role.opening);
  const [text, setText] = useState(lore?.text ?? "");
  const [keywords, setKeywords] = useState(
    lore?.condition.keywords.join("、") ?? "",
  );
  const [depth, setDepth] = useState(lore?.condition.depth ?? 1);
  const [flag, setFlag] = useState(lore?.condition.flag ?? "");

  let edit: Operation;
  let changed: boolean;
  if (page) {
    edit = {
      op: "putPage",
      page: { ...page, title: name, backdrop: page.backdrop && backdrop },
    };
    changed = name !== page.title || backdrop !== (page.backdrop ?? "");
  } else if (lore) {
    const condition = {
      keywords: splitKeywords(keywords),
      depth: depth > 1 ? depth : undefined,
      flag: flag || undefined,
    };
    edit = {
      op: "putLore",
      entry: {
        ...lore,
        visibleTo: visibleTo ?? null,
        title: name,
        text,
        condition,
      },
    };
    changed =
      JSON.stringify(visibleTo) !== JSON.stringify(lore.visibleTo) ||
      name !== lore.title ||
      text !== lore.text ||
      condition.keywords.join("、") !== lore.condition.keywords.join("、") ||
      depth !== (lore.condition.depth ?? 1) ||
      flag !== (lore.condition.flag ?? "");
  } else {
    edit = {
      op: "putCharacter",
      characterId: creating ? newRoleId : role.id,
      character: { name, persona },
      opening,
    };
    changed = creating
      ? Boolean(name.trim() && persona.trim() && opening.trim())
      : name !== role.name ||
        persona !== role.persona ||
        opening !== role.opening;
  }
  const heading = page
    ? pageKind(page.layout) + "页"
    : lore
      ? "世界书"
      : creating
        ? "新增角色"
        : "角色与开场";

  return (
    <form
      className="details"
      onSubmit={(e) => {
        e.preventDefault();
        save(
          page || lore
            ? "编辑「" + name + "」"
            : (creating ? "新增角色「" : "编辑角色「") + name + "」",
          edit,
        );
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
        {page?.layout === "scene" && (
          <label>
            背景图
            <select
              value={backdrop}
              onChange={(e) => setBackdrop(e.target.value)}
            >
              {[...new Set([backdrop, ...backdrops])].map((b) => (
                <option key={b} value={b}>
                  {b.replace(/^\/art\//, "")}
                </option>
              ))}
            </select>
            <small>
              图片放进 public/art 就能在这里选。可点区域：
              {(page.regions ?? []).map((r) => r.label).join("、") || "无"}
            </small>
          </label>
        )}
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
            <RoleVisibility
              roles={work.characters}
              selected={visibleTo}
              change={setVisibleTo}
            />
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
                看玩家
                <select
                  value={depth}
                  onChange={(e) => setDepth(Number(e.target.value))}
                >
                  {[1, 3, 5].map((n) => (
                    <option key={n} value={n}>
                      {scopeText(n)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                里提到任一词（用顿号分开）
                <input
                  value={keywords}
                  onChange={(e) => setKeywords(e.target.value)}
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
                  keywords: splitKeywords(keywords).length
                    ? splitKeywords(keywords)
                    : ["…"],
                  depth,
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
                  <strong>{elementText(e, page)}</strong>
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
