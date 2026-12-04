"use client";
import { useEffect, useRef } from "react";
import type { ProposalView } from "../lib/store";
import { describeOperation, targetOf } from "./describe";
import Icon from "./icons";

export default function Assistant({
  proposals,
  errors,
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
  proposals: ProposalView[];
  errors: Record<string, string>;
  latest: { id: string; number: number };
  editable: boolean;
  busy: boolean;
  provider: string;
  target: string;
  draft: string;
  setDraft: (value: string) => void;
  send: () => void;
  apply: (p: ProposalView) => void;
  dismiss: (p: ProposalView) => void;
  retry: (p: ProposalView) => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const list = useRef<HTMLDivElement>(null);
  const generating = proposals.some((p) => p.status === "generating");
  const settled = proposals.filter((p) => p.status !== "generating").length;
  useEffect(() => {
    list.current?.scrollTo({ top: list.current.scrollHeight });
  }, [proposals.length, settled]);
  return (
    <section className="assistant">
      <header className="pane-head">
        <h2>让 AI 修改</h2>
        <small title="当前使用的模型">{provider}</small>
      </header>
      <div className="thread" ref={list}>
        {proposals.length === 0 && (
          <div className="intro">
            <p>用平常的话说想怎么改，比如加一个场景、挪一个按钮、补一条设定。</p>
            <p>AI 会先列出要改的地方。你点「应用」后才会生成新版本，旧版本一直能试玩。</p>
          </div>
        )}
        {proposals.map((p) => (
          <div className="turn" key={p.id}>
            <div className="ask">
              <small>
                改「{targetOf(p.baseWork, p.selection)}」· 基于 V{p.baseNumber}
              </small>
              <p>{p.instruction}</p>
            </div>
            <Reply
              proposal={p}
              error={errors[p.id]}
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
            disabled={!editable || generating || !draft.trim()}
          >
            {generating ? "AI 正在改…" : "发送"}
          </button>
        </div>
      </form>
    </section>
  );
}

function Attempts({ proposal }: { proposal: ProposalView }) {
  const { attempts } = proposal;
  if (!attempts.length) return null;
  const repaired = attempts.filter((a) => a.error).length;
  return (
    <details className="raw attempts">
      <summary>
        AI 的回复记录（{attempts.length} 次
        {repaired > 0 && proposal.status !== "failed"
          ? "，前 " + repaired + " 次不合格已自动退回重写"
          : ""}
        ）
      </summary>
      <ol>
        {attempts.map((a, i) => (
          <li key={i}>
            <small>
              第 {i + 1} 次 · {a.model}
              {a.error ? " · 不合格" : " · 通过校验"}
            </small>
            {a.error && <p className="reason">退回原因：{a.error}</p>}
            <pre>{a.output}</pre>
          </li>
        ))}
      </ol>
    </details>
  );
}

function Reply({
  proposal,
  error,
  latest,
  busy,
  apply,
  dismiss,
  retry,
}: {
  proposal: ProposalView;
  error?: string;
  latest: { id: string; number: number };
  busy: boolean;
  apply: (p: ProposalView) => void;
  dismiss: (p: ProposalView) => void;
  retry: (p: ProposalView) => void;
}) {
  const { status, patch, result } = proposal;
  if (status === "generating")
    return (
      <div className="reply muted" role="status">
        正在读作品并整理修改，通常要半分钟左右。刷新页面也不会丢。
      </div>
    );
  if (status === "failed")
    return (
      <div className="reply failed" role="alert">
        <p>这次没生成可用的修改，作品没有变化。</p>
        <p className="reason">{proposal.error}</p>
        <Attempts proposal={proposal} />
        <div className="decide">
          <button className="link" disabled={busy} onClick={() => retry(proposal)}>
            在 V{latest.number} 上再试一次
          </button>
          <button className="link" disabled={busy} onClick={() => dismiss(proposal)}>
            不要了
          </button>
        </div>
      </div>
    );
  if (!patch) {
    if (status === "superseded")
      return <p className="outcome">已重新生成，见下一条。</p>;
    return <p className="outcome">已放弃，作品没有变化。</p>;
  }
  const stale = proposal.base !== latest.id;
  return (
    <article className={"reply " + (status === "pending" ? "ready" : status)}>
      <p className="summary">{patch.summary}</p>
      <ol className="changes">
        {patch.operations.map((op, i) => {
          const change = describeOperation(proposal.baseWork, result, op);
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
      {status === "pending" && proposal.outside.length > 0 && (
        <p className="scope" role="note">
          注意：你选的是「{targetOf(proposal.baseWork, proposal.selection)}」，这条修改还动了
          {proposal.outside.join("、")}。确认是你想要的再应用。
        </p>
      )}
      <Attempts proposal={proposal} />
      <details className="raw">
        <summary>查看修改数据</summary>
        <pre>{JSON.stringify(patch.operations, null, 2)}</pre>
      </details>
      {status === "pending" && (
        <>
          {(stale || error) && (
            <div className="notice" role="alert">
              {error ? (
                <p>没能应用：{error}</p>
              ) : (
                <p>
                  这条修改基于 V{proposal.baseNumber}，但作品之后又改过（现在是 V
                  {latest.number}）。直接应用会被拒绝。
                </p>
              )}
              <button
                className="link"
                disabled={busy}
                onClick={() => retry(proposal)}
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
              onClick={() => apply(proposal)}
            >
              应用
            </button>
            <button disabled={busy} onClick={() => dismiss(proposal)}>
              不要了
            </button>
          </div>
        </>
      )}
      {status === "accepted" && (
        <p className="outcome">
          已应用，生成了 V{proposal.appliedNumber}。试玩区已换成新版本。
        </p>
      )}
      {status === "rejected" && <p className="outcome">已放弃，作品没有变化。</p>}
      {status === "superseded" && (
        <p className="outcome">已按最新版本重新生成，见下一条。这条不会再用。</p>
      )}
    </article>
  );
}
