"use client";
import { useEffect, useState } from "react";
import type { Revision } from "../lib/domain";
import RoleVisibility from "./role-visibility";
import { post } from "./request";

type Detail = {
  original: string;
  running: boolean;
  error?: string;
  model: string;
  chunks: {
    ordinal: number;
    tags?: string;
    people?: string;
    dim?: number;
    heading: string;
    text: string;
  }[];
};
export default function SourceEditor({
  rev,
  id,
  editable,
  busy: outerBusy,
  onSave,
}: {
  rev: Revision;
  id: string;
  editable: boolean;
  busy: boolean;
  onSave: (payload: {
    sourceId?: string;
    title: string;
    text: string;
    visibleTo?: string[];
  }) => Promise<void>;
}) {
  const ref = rev.work.sources.find((s) => s.id === id);
  const [title, setTitle] = useState(ref?.title ?? "");
  const [text, setText] = useState("");
  const [roles, setRoles] = useState(ref?.visibleTo ?? []);
  const [detail, setDetail] = useState<Detail>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    if (ref)
      post<Detail>({ type: "source", id: rev.id, sourceId: id })
        .then((d) => {
          if (active) {
            setText(d.original);
            setDetail(d);
          }
        })
        .catch((e) => active && setError(e.message));
    return () => {
      active = false;
    };
  }, [id, ref, rev.id]);
  const unfinished =
    !!detail &&
    detail.chunks.some((c) => !c.tags || (!!detail.model && !c.dim));
  useEffect(() => {
    if (!detail?.running) return;
    let active = true;
    const timer = setInterval(
      () =>
        post<Detail>({ type: "source", id: rev.id, sourceId: id })
          .then((d) => active && setDetail(d))
          .catch((e) => active && setError(String(e))),
      2000,
    );
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [detail?.running, id, rev.id]);
  return (
    <form
      className="details"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        try {
          await onSave({
            sourceId: ref?.id,
            title,
            text,
            visibleTo: roles.length ? roles : undefined,
          });
        } catch (e) {
          setError(String(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset disabled={!editable || busy || outerBusy || (!!ref && !detail)}>
        <label>
          资料名称
          <input
            required
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
        <label>
          读取文本文件
          <input
            type="file"
            accept=".txt,.md"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              try {
                const value = await file.text();
                if (value.length > 200000)
                  throw new Error("单份资料最多 20 万字");
                setText(value);
                if (!title) setTitle(file.name.replace(/\.(txt|md)$/i, ""));
              } catch (e) {
                setError(String(e));
              }
            }}
          />
        </label>
        <label>
          原文
          <textarea
            required
            maxLength={200000}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <RoleVisibility
          roles={rev.work.characters}
          selected={roles.length ? roles : undefined}
          change={(ids) => setRoles(ids ?? [])}
        />
        {editable && <button className="primary">保存为新版本</button>}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {detail && (
        <p>
          关键词 {detail.chunks.filter((c) => c.tags).length}/
          {detail.chunks.length} ·{" "}
          {detail.model
            ? "向量 " +
              detail.chunks.filter((c) => c.dim).length +
              "/" +
              detail.chunks.length
            : "未配置向量服务"}
        </p>
      )}
      {detail && unfinished && !detail.running && (
        <button
          type="button"
          onClick={async () => {
            try {
              await post({ type: "retrySource", id: rev.id, sourceId: id });
              setDetail({ ...detail, error: undefined, running: true });
            } catch (e) {
              setError(String(e));
            }
          }}
        >
          继续补充
        </button>
      )}
      {detail?.error && <p role="alert">{detail.error}</p>}
      {detail && (
        <details>
          <summary>检索片段 · {detail.chunks.length}</summary>
          {detail.chunks.map((c) => (
            <p key={c.ordinal}>
              <b>{c.heading}</b> {c.text}
              <small>
                {[
                  ...JSON.parse(c.tags ?? "[]"),
                  ...JSON.parse(c.people ?? "[]"),
                ].join(" · ")}
              </small>
            </p>
          ))}
        </details>
      )}
    </form>
  );
}
