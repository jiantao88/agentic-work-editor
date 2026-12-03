"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Operation, Revision, Session } from "../lib/domain";
import Assistant, { type Ask, type Proposal } from "./assistant";
import Details from "./details";
import { pageKind } from "./describe";
import Player, { Trace } from "./player";
import Icon from "./icons";

type Version = Omit<Revision, "work"> & { title: string };
type Tab = "outline" | "play" | "assistant";

async function post<T>(data: object): Promise<T> {
  const res = await fetch("/api/studio", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await res.json();
  if (!res.ok) throw new Error(result.error || "请求失败");
  return result;
}
const message = (e: unknown) => (e instanceof Error ? e.message : "请求失败");

export default function Studio() {
  const [versions, setVersions] = useState<Version[]>([]);
  const [model, setModel] = useState({ provider: "", configured: false });
  const [rev, setRev] = useState<Revision>();
  const [session, setSession] = useState<Session>();
  const [selected, select] = useState("character");
  const [tab, setTab] = useState<Tab>("play");
  const [asks, setAsks] = useState<Ask[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState("");
  const [newTitle, setNewTitle] = useState<string | null>(null);
  const lock = useRef(false);
  const playLock = useRef(false);
  const sessionId = useRef<string>(undefined);
  const askKey = useRef(0);
  const input = useRef<HTMLTextAreaElement>(null);

  const run = useCallback(async (fn: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setError("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, []);
  const refresh = useCallback(async () => {
    const res = await fetch("/api/studio", { cache: "no-store" });
    if (!res.ok) throw new Error("读取本地作品库失败");
    const data: { revisions: Version[]; provider: string; configured: boolean } =
      await res.json();
    setVersions(data.revisions);
    setModel({ provider: data.provider, configured: data.configured });
    return data.revisions;
  }, []);
  const show = useCallback((s: Session) => {
    sessionId.current = s.id;
    setSession(s);
  }, []);
  const open = useCallback(
    async (id: string, keepSelection = false) => {
      const [r, s] = await Promise.all([
        post<Revision>({ type: "open", id }),
        post<Session>({ type: "start", id }),
      ]);
      setRev(r);
      show(s);
      select((current) => {
        const exists =
          current === "character" ||
          r.work.pages.some((p) => current === "page:" + p.id) ||
          r.work.lore.some((l) => current === "lore:" + l.id);
        return keepSelection && exists ? current : "page:" + r.work.startPageId;
      });
      return r;
    },
    [show],
  );
  useEffect(() => {
    void run(async () => {
      const list = await refresh();
      await open(list[0].id);
    });
  }, [open, refresh, run]);

  async function play(fn: () => Promise<Session>) {
    if (playLock.current) return false;
    playLock.current = true;
    const started = sessionId.current;
    setError("");
    setPlaying(true);
    try {
      const next = await fn();
      if (sessionId.current === started) show(next);
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      playLock.current = false;
      setPlaying(false);
    }
  }
  function update(key: number, patch: Partial<Ask>) {
    setAsks((list) => list.map((a) => (a.key === key ? { ...a, ...patch } : a)));
  }
  async function propose(
    base: Revision,
    instruction: string,
    selection: string,
    target: string,
  ) {
    const key = ++askKey.current;
    setAsks((list) => [
      ...list,
      {
        key,
        workId: base.workId,
        selection,
        target,
        instruction,
        baseNumber: base.number,
        baseWork: base.work,
        state: "pending",
      },
    ]);
    try {
      const proposal = await post<Proposal>({
        type: "propose",
        id: base.id,
        selection,
        instruction,
      });
      update(key, { state: "ready", proposal });
    } catch (e) {
      update(key, { state: "failed", error: message(e) });
    }
  }

  const works = [...new Set(versions.map((v) => v.workId))].map(
    (workId) => versions.find((v) => v.workId === workId)!,
  );
  const history = versions.filter((v) => v.workId === rev?.workId);
  const latest = history[0];
  const editable = !!rev && latest?.id === rev.id;
  const work = rev?.work;
  const page = work?.pages.find((p) => selected === "page:" + p.id);
  const lore = work?.lore.find((l) => selected === "lore:" + l.id);
  const target = page?.title ?? lore?.title ?? "角色与开场";
  const threadAsks = asks.filter((a) => a.workId === rev?.workId);
  const waiting = threadAsks.some((a) => a.state === "ready");

  function save(summary: string, edit: Operation) {
    void run(async () => {
      const r = await post<Revision>({
        type: "edit",
        id: rev!.id,
        patch: { summary, operations: [edit] },
      });
      await refresh();
      await open(r.id, true);
    });
  }
  function apply(ask: Ask) {
    void run(async () => {
      try {
        const r = await post<Revision>({
          type: "decide",
          id: ask.proposal!.id,
          accept: true,
        });
        update(ask.key, { state: "applied", applied: r.number, error: "" });
        await refresh();
        await open(r.id, true);
      } catch (e) {
        update(ask.key, { error: message(e) });
      }
    });
  }
  function dismiss(ask: Ask) {
    void run(async () => {
      await post({ type: "decide", id: ask.proposal!.id, accept: false }).catch(
        () => {},
      );
      update(ask.key, { state: "dismissed" });
    });
  }
  function retry(ask: Ask) {
    void run(async () => {
      const list = await refresh();
      const head = list.find((v) => v.workId === ask.workId)!;
      const base = rev?.id === head.id ? rev : await open(head.id, true);
      if (ask.state === "ready") update(ask.key, { state: "replaced" });
      void propose(base, ask.instruction, ask.selection, ask.target);
    });
  }
  function send() {
    if (!rev || !editable || !draft.trim()) return;
    if (asks.some((a) => a.state === "pending")) return;
    void propose(rev, draft.trim(), selected, target);
    setDraft("");
  }

  const item = (id: string, title: string, hint: string) => (
    <li key={id}>
      <button
        className={selected === id ? "item active" : "item"}
        aria-current={selected === id ? "true" : undefined}
        onClick={() => select(id)}
      >
        <span>{title}</span>
        <small>{hint}</small>
      </button>
    </li>
  );

  return (
    <div className="app">
      <header className="topbar">
        <span className="wordmark">幕间</span>
        {rev && (
          <div className="pickers">
            <label className="work-picker">
              <span className="sr">作品</span>
              <select
                value={rev.workId}
                disabled={busy}
                onChange={(e) =>
                  void run(async () => {
                    await open(works.find((w) => w.workId === e.target.value)!.id);
                  })
                }
              >
                {works.map((w) => (
                  <option key={w.workId} value={w.workId}>
                    {w.title}
                  </option>
                ))}
              </select>
              <Icon name="chevron" />
            </label>
            <label className="version-picker">
              <span className="sr">版本</span>
              <select
                value={rev.id}
                disabled={busy}
                onChange={(e) => void run(async () => void (await open(e.target.value, true)))}
              >
                {history.map((v) => (
                  <option key={v.id} value={v.id}>
                    V{v.number}
                    {v.id === latest?.id ? "（最新）" : ""} · {v.label}
                  </option>
                ))}
              </select>
              <Icon name="chevron" />
            </label>
          </div>
        )}
        <button
          className="new"
          onClick={() => setNewTitle(newTitle === null ? "" : null)}
          disabled={busy}
        >
          <Icon name="plus" />
          新建作品
        </button>
      </header>

      {newTitle !== null && (
        <form
          className="strip new-work"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const r = await post<Revision>({ type: "create", title: newTitle });
              await refresh();
              await open(r.id);
              setNewTitle(null);
              setTab("play");
            });
          }}
        >
          <label>
            新作品叫什么
            <input
              autoFocus
              value={newTitle}
              placeholder="比如：我的合租室友是主播"
              onChange={(e) => setNewTitle(e.target.value)}
              maxLength={200}
            />
          </label>
          <p>会从一个只有私信的初版开始，角色和开场白之后都能改。</p>
          <div>
            <button className="primary" disabled={busy || !newTitle.trim()}>
              创建
            </button>
            <button type="button" onClick={() => setNewTitle(null)}>
              取消
            </button>
          </div>
        </form>
      )}
      {error && (
        <div role="alert" className="strip error">
          <p>{error}</p>
          <button className="link" onClick={() => setError("")}>
            知道了
          </button>
        </div>
      )}
      {rev && !editable && latest && (
        <div className="strip old">
          <p>
            你在看 V{rev.number}，这是历史版本：可以试玩，不能修改。
          </p>
          <button
            className="link"
            disabled={busy}
            onClick={() => void run(async () => void (await open(latest.id, true)))}
          >
            回到最新的 V{latest.number}
          </button>
        </div>
      )}

      {rev && work && session && latest ? (
        <div className="workspace" data-tab={tab}>
          <aside className="outline">
            <nav aria-label="作品目录">
              <h3>角色</h3>
              <ul>
                {item("character", work.character.name, "人设和开场白")}
              </ul>
              <h3>页面</h3>
              <ul>
                {work.pages.map((p) =>
                  item(
                    "page:" + p.id,
                    p.title,
                    pageKind(p.layout) +
                      (p.id === work.startPageId ? " · 开场" : ""),
                  ),
                )}
              </ul>
              <h3>世界书</h3>
              {work.lore.length ? (
                <ul>
                  {work.lore.map((l) =>
                    item("lore:" + l.id, l.title, "提到「" + l.condition.contains + "」时"),
                  )}
                </ul>
              ) : (
                <p className="none">还没有条目，可以让 AI 加一条。</p>
              )}
            </nav>
            <Details
              key={rev.id + selected}
              work={work}
              selected={selected}
              editable={editable}
              busy={busy}
              save={save}
              ask={() => {
                setTab("assistant");
                requestAnimationFrame(() => input.current?.focus());
              }}
            />
          </aside>

          <main className="play">
            <header className="pane-head">
              <h2>
                试玩 <span>V{rev.number}</span>
              </h2>
              <button
                className="link"
                disabled={playing}
                onClick={() =>
                  void play(() => post<Session>({ type: "start", id: rev.id }))
                }
              >
                <Icon name="restart" />
                从头玩
              </button>
            </header>
            <div className="stage">
              <Player
                key={session.id}
                rev={rev}
                session={session}
                busy={playing}
                perform={(e) =>
                  void play(() =>
                    post<Session>({
                      type: "action",
                      id: session.id,
                      sequence: session.sequence,
                      elementId: e.id,
                    }),
                  )
                }
                chat={(text) =>
                  play(() =>
                    post<Session>({
                      type: "chat",
                      id: session.id,
                      sequence: session.sequence,
                      input: text,
                    }),
                  )
                }
              />
              {!model.configured && (
                <p className="model-off">
                  还没配置模型，私信暂时收不到回复。场景里的点击可以照常试。
                </p>
              )}
            </div>
            <Trace rev={rev} session={session} />
          </main>

          <Assistant
            asks={threadAsks}
            latest={latest}
            editable={editable}
            busy={busy}
            provider={model.provider}
            target={target}
            draft={draft}
            setDraft={setDraft}
            send={send}
            apply={apply}
            dismiss={dismiss}
            retry={retry}
            inputRef={input}
          />
        </div>
      ) : (
        <p className="loading">
          {error ? "作品库没打开，刷新页面再试一次。" : "正在打开作品库…"}
        </p>
      )}

      {rev && (
        <nav className="tabs" aria-label="切换视图">
          {(
            [
              ["outline", "目录"],
              ["play", "试玩"],
              ["assistant", "AI 修改"],
            ] as const
          ).map(([id, title]) => (
            <button
              key={id}
              aria-pressed={tab === id}
              onClick={() => setTab(id)}
            >
              {title}
              {id === "assistant" && waiting && <i aria-label="有待确认的修改" />}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}
