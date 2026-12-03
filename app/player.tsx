"use client";
import { useEffect, useRef, useState } from "react";
import type { Element, Revision, Session, Work } from "../lib/domain";
import { flagAction, missReason } from "./describe";
import Icon from "./icons";

function linkTo(work: Work, elements: Element[], layout: "chat" | "lounge") {
  return elements.find((e) =>
    work.actions
      .find((a) => a.id === e.actionId)
      ?.effects.some(
        (fx) =>
          fx.kind === "navigate" &&
          work.pages.some((p) => p.id === fx.pageId && p.layout === layout),
      ),
  );
}

export default function Player({
  rev,
  session,
  busy,
  perform,
  chat,
}: {
  rev: Revision;
  session: Session;
  busy: boolean;
  perform: (e: Element) => void;
  chat: (input: string) => Promise<boolean>;
}) {
  const [input, setInput] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const { work } = rev;
  const page = work.pages.find((p) => p.id === session.pageId)!;
  const last = session.messages.at(-1);
  useEffect(() => {
    if (end.current) end.current.scrollTop = end.current.scrollHeight;
  }, [session.sequence, page.id, busy]);
  const roomLink =
    page.layout === "chat" ? linkTo(work, page.elements, "lounge") : undefined;
  const backLink =
    page.layout === "lounge" ? linkTo(work, page.elements, "chat") : undefined;
  const buttons = page.elements.filter(
    (e) => e.kind === "button" && e !== roomLink && e !== backLink,
  );
  return (
    <div className={"phone " + page.layout}>
      {page.layout === "chat" ? (
        <>
          <header className="app-bar">
            <span className="avatar" aria-hidden="true">
              {work.character.name.slice(-1)}
            </span>
            <div>
              <strong>{work.character.name}</strong>
              <small>{page.title}</small>
            </div>
          </header>
          <div className="messages" ref={end}>
            {session.messages.map((m, i) => (
              <p className={"msg " + m.role} key={i}>
                {m.content}
              </p>
            ))}
            {busy && (
              <p className="msg assistant typing" aria-label="对方正在输入">
                <i />
                <i />
                <i />
              </p>
            )}
          </div>
          {roomLink && (
            <button
              className="door"
              disabled={busy}
              onClick={() => perform(roomLink)}
            >
              <span>
                {roomLink.label}
                <Icon name="arrow" />
              </span>
            </button>
          )}
          {buttons.length > 0 && (
            <div className="quick">
              {buttons.map((e) => (
                <button key={e.id} disabled={busy} onClick={() => perform(e)}>
                  {e.label}
                </button>
              ))}
            </div>
          )}
          <form
            className="compose"
            onSubmit={async (e) => {
              e.preventDefault();
              if (input.trim() && (await chat(input))) setInput("");
            }}
          >
            <input
              aria-label="私信内容"
              placeholder={"发消息给" + work.character.name}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              maxLength={4000}
            />
            <button disabled={busy || !input.trim()} aria-label="发送">
              <Icon name="send" />
            </button>
          </form>
        </>
      ) : (
        <>
          <header className="app-bar overlay">
            {backLink && (
              <button
                className="back"
                disabled={busy}
                onClick={() => perform(backLink)}
                aria-label={backLink.label}
              >
                <Icon name="back" />
                {backLink.label}
              </button>
            )}
            <strong>{page.title}</strong>
          </header>
          <div className="scene" role="img" aria-label="客厅，窗前有沙发和茶几">
            {page.elements
              .filter((e) => e.kind === "hotspot")
              .map((e) => (
                <button
                  key={e.id}
                  className={"spot " + (e.kind === "hotspot" ? e.region : "")}
                  disabled={busy}
                  onClick={() => perform(e)}
                >
                  <i aria-hidden="true" />
                  {e.label}
                </button>
              ))}
          </div>
          <div className="sheet">
            {last?.role === "event" ? (
              <p role="status" key={session.sequence}>
                {last.content}
              </p>
            ) : (
              <p className="hint">点画面里亮着的地方，或下面的选项。</p>
            )}
            {buttons.length > 0 && (
              <div className="quick">
                {buttons.map((e) => (
                  <button key={e.id} disabled={busy} onClick={() => perform(e)}>
                    {e.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function Trace({ rev, session }: { rev: Revision; session: Session }) {
  const { work } = rev;
  if (!session.turns.length)
    return (
      <section className="trace empty">
        <h2>AI 每轮读到的内容</h2>
        <p>
          给{work.character.name}发一条私信后，这里会列出她回复时读到的人设、刚发生的动作和世界书，以及哪些世界书没有用上。
        </p>
      </section>
    );
  const turns = session.turns.map((turn, i) => ({ turn, i })).reverse();
  return (
    <section className="trace">
      <h2>
        AI 每轮读到的内容 <small>共 {session.turns.length} 轮</small>
      </h2>
      {turns.map(({ turn, i }, n) => {
        const flags = Object.entries(turn.context.flags)
          .filter(([, on]) => on)
          .map(([key]) => flagAction(work, key) ?? key);
        const history = turn.context.messages.length - 2;
        return (
          <details key={i} open={n === 0}>
            <summary>
              <span>第 {i + 1} 轮</span>「{turn.input}」
            </summary>
            <dl>
              <dt>世界书</dt>
              <dd>
                {turn.context.matches.length ? (
                  <ul>
                    {turn.context.matches.map((m) => {
                      const entry = work.lore.find((l) => l.id === m.id);
                      return (
                        <li key={m.id} className={m.hit ? "hit" : "miss"}>
                          <b>{m.hit ? "用上了" : "没用上"}</b>
                          {m.title}
                          {!m.hit && entry && (
                            <span>
                              {missReason(work, entry.condition, m)}
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  "这个版本还没有世界书"
                )}
              </dd>
              <dt>已发生</dt>
              <dd>
                {flags.length
                  ? flags.map((f) => "「" + f + "」").join("、")
                  : "还没有做过任何动作"}
              </dd>
              <dt>对话记录</dt>
              <dd>带上了之前的 {history} 条消息和场景事件</dd>
              <dt>模型</dt>
              <dd>{turn.model}</dd>
            </dl>
            <details className="raw">
              <summary>查看实际发给模型的原文</summary>
              <pre>
                {turn.sdkPrompt ||
                  JSON.stringify(turn.context.messages, null, 2)}
              </pre>
            </details>
          </details>
        );
      })}
    </section>
  );
}
