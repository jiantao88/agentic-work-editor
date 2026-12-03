"use client";
import { useEffect, useRef } from "react";
import type { Patch, Work } from "../lib/domain";
import { describeOperation } from "./describe";
import Icon from "./icons";

export type Proposal = { id: string; base: string; patch: Patch; result: Work };
export type Ask = {
  key: number;
  workId: string;
  selection: string;
  target: string;
  instruction: string;
  baseNumber: number;
  baseWork: Work;
  state: "pending" | "ready" | "failed" | "applied" | "dismissed" | "replaced";
  proposal?: Proposal;
  error?: string;
  applied?: number;
};

export default function Assistant({
  asks,
  latest,
  editable,
  busy,
  provider,
  target,
  draft,
  setDraft,
  send,
  apply,
  dismiss,
  retry,
  inputRef,
}: {
  asks: Ask[];
  latest: { id: string; number: number };
  editable: boolean;
  busy: boolean;
  provider: string;
  target: string;
  draft: string;
  setDraft: (value: string) => void;
  send: () => void;
  apply: (ask: Ask) => void;
  dismiss: (ask: Ask) => void;
  retry: (ask: Ask) => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const list = useRef<HTMLDivElement>(null);
  const pending = asks.some((a) => a.state === "pending");
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [asks.length, pending]);
  return (
    <section className="assistant">
      <header className="pane-head">
        <h2>让 AI 修改</h2>
        <small title="当前使用的模型">{provider}</small>
      </header>
      <div className="thread" ref={list}>
        {asks.length === 0 && (
          <div className="intro">
            <p>用平常的话说想怎么改，比如加一个场景、挪一个按钮、补一条设定。</p>
            <p>AI 会先列出要改的地方。你点「应用」后才会生成新版本，旧版本一直能试玩。</p>
          </div>
        )}
        {asks.map((ask) => (
          <div className="turn" key={ask.key}>
            <div className="ask">
              <small>
                改「{ask.target}」· 基于 V{ask.baseNumber}
              </small>
              <p>{ask.instruction}</p>
            </div>
            <Reply
              ask={ask}
              latest={latest}
              busy={busy}
              apply={apply}
              dismiss={dismiss}
              retry={retry}
            />
          </div>
        ))}
      </div>
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        {editable ? (
          <small>
            修改对象：<b>{target}</b>
          </small>
        ) : (
          <small className="warn">
            正在查看历史版本，只能试玩。切回 V{latest.number} 后可以继续修改。
          </small>
        )}
        <textarea
          ref={inputRef}
          value={draft}
          disabled={!editable}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              send();
            }
          }}
          maxLength={4000}
          placeholder="例如：把客厅里的「放下夜宵」按钮挪到茶几上"
          aria-label="修改要求"
        />
        <div className="composer-foot">
          <small>⌘ / Ctrl + Enter 发送</small>
          <button
            className="primary"
            disabled={!editable || pending || !draft.trim()}
          >
            {pending ? "AI 正在改…" : "发送"}
          </button>
        </div>
      </form>
    </section>
  );
}

function Reply({
  ask,
  latest,
  busy,
  apply,
  dismiss,
  retry,
}: {
  ask: Ask;
  latest: { id: string; number: number };
  busy: boolean;
  apply: (ask: Ask) => void;
  dismiss: (ask: Ask) => void;
  retry: (ask: Ask) => void;
}) {
  if (ask.state === "pending")
    return (
      <div className="reply muted" role="status">
        正在读作品并整理修改，通常要半分钟左右…
      </div>
    );
  if (ask.state === "failed")
    return (
      <div className="reply failed" role="alert">
        <p>这次没生成可用的修改，作品没有变化。</p>
        <p className="reason">{ask.error}</p>
        <button className="link" disabled={busy} onClick={() => retry(ask)}>
          在 V{latest.number} 上再试一次
        </button>
      </div>
    );
  const { proposal } = ask;
  if (!proposal) return null;
  const stale = proposal.base !== latest.id;
  return (
    <article className={"reply " + ask.state}>
      <p className="summary">{proposal.patch.summary}</p>
      <ol className="changes">
        {proposal.patch.operations.map((op, i) => {
          const change = describeOperation(ask.baseWork, proposal.result, op);
          return (
            <li key={i}>
              <strong>{change.title}</strong>
              {change.details.map((d, j) => (
                <span key={j}>{d}</span>
              ))}
            </li>
          );
        })}
      </ol>
      <details className="raw">
        <summary>查看修改数据</summary>
        <pre>{JSON.stringify(proposal.patch.operations, null, 2)}</pre>
      </details>
      {ask.state === "ready" && (
        <>
          {(stale || ask.error) && (
            <div className="notice" role="alert">
              {ask.error ? (
                <p>没能应用：{ask.error}</p>
              ) : (
                <p>
                  这条修改基于 V{ask.baseNumber}，但作品之后又改过（现在是 V
                  {latest.number}）。直接应用会被拒绝。
                </p>
              )}
              <button
                className="link"
                disabled={busy}
                onClick={() => retry(ask)}
              >
                按 V{latest.number} 重新生成
                <Icon name="arrow" />
              </button>
            </div>
          )}
          <div className="decide">
            <button
              className="primary"
              disabled={busy}
              onClick={() => apply(ask)}
            >
              应用
            </button>
            <button disabled={busy} onClick={() => dismiss(ask)}>
              不要了
            </button>
          </div>
        </>
      )}
      {ask.state === "applied" && (
        <p className="outcome">已应用，生成了 V{ask.applied}。试玩区已换成新版本。</p>
      )}
      {ask.state === "dismissed" && (
        <p className="outcome">已放弃，作品没有变化。</p>
      )}
      {ask.state === "replaced" && (
        <p className="outcome">已按最新版本重新生成，见下一条。这条不会再用。</p>
      )}
    </article>
  );
}
