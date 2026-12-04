"use client";
import { useEffect, useState, useRef } from "react";
import type { MemoryItem } from "../lib/memory";
import type { Session } from "../lib/domain";
import { post } from "./request";
export default function MemoryPanel({
  session,
  roleName,
  fresh,
  onChange,
}: {
  session: Session;
  roleName: string;
  fresh: boolean;
  onChange: (s: Session) => void;
}) {
  const [rows, setRows] = useState<MemoryItem[]>([]),
    [error, setError] = useState(""),
    [open, setOpen] = useState(false);
  const [pending, setPending] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef({ session, fresh });
  latest.current = { session, fresh };
  useEffect(() => () => clearTimeout(timer.current), []);
  function forget(
    target: { kind: "turn"; message: number } | { kind: "memory"; id: string } | { kind: "character" | "player" },
    label: string,
  ) {
    clearTimeout(timer.current);
    setPending(label);
    timer.current = setTimeout(async () => {
      try {
        const res = await post<Session & { warning?: string }>({
          type: "forget",
          id: session.id,
          sequence: latest.current.session.sequence,
          fresh: latest.current.fresh,
          target,
        });
        const { warning, ...next } = res;
        setError(warning ?? "");
        if (target.kind === "character" || target.kind === "player")
          setRows([]);
        onChange(next);
      } catch (e) {
        setError(String(e));
      } finally {
        setPending("");
      }
    }, 5000);
  }
  const args = { id: session.id, sequence: session.sequence };
  useEffect(() => {
    if (!open) return;
    let active = true;
    const load = () =>
      post<MemoryItem[]>({ type: "memories", ...args })
        .then((r) => active && setRows(r))
        .catch((e) => active && setError(String(e)));
    void load();
    const timer = setInterval(load, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [open, args.id, args.sequence]);
  async function submit(data: object) {
    try {
      setError("");
      setRows(await post<MemoryItem[]>({ ...args, ...data }));
    } catch (e) {
      setError(String(e));
    }
  }
  return (
    <details
      className="memory-panel"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>{roleName}记得 · 管理记忆</summary>
      {rows.map((m) => (
        <form
          key={m.id + ":" + m.text + ":" + m.enabled}
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            void submit({
              type: "editMemory",
              memoryId: m.id,
              text: data.get("text"),
              enabled: data.has("enabled"),
            });
          }}
        >
          <b>{m.kind}</b>
          <textarea name="text" defaultValue={m.text} required />
          <label>
            <input
              type="checkbox"
              name="enabled"
              defaultChecked={!!m.enabled}
            />{" "}
            使用
          </label>
          <button>保存</button>
          <button
            type="button"
            onClick={() => forget({ kind: "memory", id: m.id }, "删除这条记忆")}
          >
            删除
          </button>
          <small>来源 {m.excerpts?.join("、")}</small>
        </form>
      ))}
      {!rows.length && <p>还没有钉住的消息或提取的事实。</p>}
      <label>
        记住这句
        <select
          defaultValue=""
          onChange={(e) => {
            if (e.target.value)
              void submit({ type: "pin", message: Number(e.target.value) });
            e.target.value = "";
          }}
        >
          <option value="">选择一条消息</option>
          {session.messages
            .filter((m) => m.role !== "event")
            .map((m) => (
              <option key={m.id} value={m.id}>
                {m.content.slice(0, 50)}
              </option>
            ))}
        </select>
      </label>
      <label>
        删除一个回合
        <select
          defaultValue=""
          onChange={(e) => {
            if (e.target.value)
              forget(
                { kind: "turn", message: Number(e.target.value) },
                "删除一个回合",
              );
            e.target.value = "";
          }}
        >
          <option value="">选择玩家消息</option>
          {session.messages
            .filter((m) => m.role === "user")
            .map((m) => (
              <option key={m.id} value={m.id}>
                {m.content.slice(0, 50)}
              </option>
            ))}
        </select>
      </label>
      <div className="privacy-actions">
        <button
          onClick={() =>
            forget({ kind: "character" }, "让" + roleName + "忘了我")
          }
        >
          让{roleName}忘了我
        </button>
        <button onClick={() => forget({ kind: "player" }, "删除我的全部数据")}>
          删除我的全部数据
        </button>
      </div>
      {pending && (
        <p role="status">
          5 秒后{pending}{" "}
          <button
            onClick={() => {
              clearTimeout(timer.current);
              setPending("");
            }}
          >
            撤销
          </button>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
