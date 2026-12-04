"use client";
import { useEffect, useRef, useState } from "react";
import type { Element, Page, Revision, Session, Work } from "../lib/domain";
import { flagAction, missReason } from "./describe";
import { BACKDROP_POSITION, placeSpot, type Box } from "./scene";
import { post } from "./request";
import Icon from "./icons";

function linkTo(work: Work, elements: Element[], layout: Page["layout"]) {
  for (const e of elements) {
    if (e.kind !== "button") continue;
    const target = work.actions
      .find((a) => a.id === e.actionId)
      ?.effects.flatMap((fx) => (fx.kind === "navigate" ? [fx.pageId] : []))
      .map((id) => work.pages.find((p) => p.id === id))
      .find((p) => p?.layout === layout);
    if (target) return { element: e, page: target };
  }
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
  const [recalling,setRecalling]=useState(false);
  useEffect(()=>{
    if(!busy){setRecalling(false);return}
    let active=true;
    const timer=setInterval(()=>post<{recalling:boolean}>({type:"playStatus",id:session.id,sequence:session.sequence}).then(r=>active && setRecalling(r.recalling)).catch(()=>{}),1500);
    return ()=>{active=false;clearInterval(timer)};
  },[busy,session.id,session.sequence]);
  const [input, setInput] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const { work } = rev;
  const role = work.characters.find(c => c.id === session.characterId) ?? work.characters[0];
  const page = work.pages.find((p) => p.id === session.pageId)!;
  const last = session.messages.at(-1);
  useEffect(() => {
    if (end.current) end.current.scrollTop = end.current.scrollHeight;
  }, [session.sequence, page.id, busy]);
  const room =
    page.layout === "chat" ? linkTo(work, page.elements, "scene") : undefined;
  const roomLink = room?.element;
  const backLink =
    page.layout === "scene"
      ? linkTo(work, page.elements, "chat")?.element
      : undefined;
  const buttons = page.elements.filter(
    (e) => e.kind === "button" && e !== roomLink && e !== backLink,
  );
  return (
    <div className={"phone " + page.layout}>
      {page.layout === "chat" ? (
        <>
          <header className="app-bar">
            <span className="avatar" aria-hidden="true">
              {role.name.slice(-1)}
            </span>
            <div>
              <strong>{role.name}</strong>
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
                {recalling ? "她在回想…" : <><i /><i /><i /></>}
              </p>
            )}
          </div>
          {roomLink && (
            <button
              className="door"
              disabled={busy}
              onClick={() => perform(roomLink)}
              style={{ backgroundImage: "url(" + room.page.backdrop + ")" }}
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
              placeholder={"发消息给" + role.name}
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
          <Scene page={page} busy={busy} perform={perform} />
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

function useBackdrop(src: string | undefined) {
  const frame = useRef<HTMLDivElement>(null);
  const [frameBox, setFrameBox] = useState<Box>();
  const [image, setImage] = useState<{ src: string; box?: Box }>();
  useEffect(() => {
    const node = frame.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) =>
      setFrameBox({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      }),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!src) return;
    let live = true;
    const img = new Image();
    const done = (box?: Box) => live && setImage({ src, box });
    img.onload = () => done({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => done();
    img.src = src;
    return () => {
      live = false;
    };
  }, [src]);
  const ready = frameBox && image && image.src === src;
  return {
    frame,
    frameBox: ready ? frameBox : undefined,
    imageBox: ready ? (image.box ?? frameBox) : undefined,
  };
}

function Scene({
  page,
  busy,
  perform,
}: {
  page: Page;
  busy: boolean;
  perform: (e: Element) => void;
}) {
  const regions = page.regions ?? [];
  const { frame, frameBox, imageBox } = useBackdrop(page.backdrop);
  return (
    <div
      ref={frame}
      className="scene"
      role="img"
      aria-label={
        page.title + (regions.length ? "，有" + regions.map((r) => r.label).join("、") : "")
      }
      style={{
        backgroundImage: "url(" + page.backdrop + ")",
        backgroundPosition:
          BACKDROP_POSITION.x * 100 + "% " + BACKDROP_POSITION.y * 100 + "%",
      }}
    >
      {frameBox &&
        imageBox &&
        page.elements.map((e) => {
          const region =
            e.kind === "hotspot" && regions.find((r) => r.id === e.region);
          if (!region) return null;
          const spot = placeSpot(region, frameBox, imageBox);
          return (
            <button
              key={e.id}
              className={spot.end ? "spot end" : "spot"}
              style={{ left: spot.left, top: spot.top }}
              title={spot.clipped ? region.label + "在画面外，已移到边缘" : undefined}
              disabled={busy}
              onClick={() => perform(e)}
            >
              <i aria-hidden="true" />
              {e.label}
            </button>
          );
        })}
    </div>
  );
}

export function Trace({ rev, session }: { rev: Revision; session: Session }) {
  const { work } = rev;
  const role = work.characters.find(c => c.id === session.characterId) ?? work.characters[0];
  if (!session.turns.length)
    return (
      <section className="trace empty">
        <h2>AI 每轮读到的内容</h2>
        <p>
          给{role.name}发一条私信后，这里会列出她回复时读到的人设、刚发生的动作和世界书，以及哪些世界书没有用上。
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
        const omitted = turn.context.omitted ?? 0;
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
              <dd>
                带上了最近 {history} 条消息和场景事件
                {omitted > 0 && `，更早的 ${omitted} 条没有发给模型`}
              </dd>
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
