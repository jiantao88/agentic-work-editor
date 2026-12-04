"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Operation, Revision, Session } from "../lib/domain";
import type { ProposalView } from "../lib/store";
import { post } from "./request";
import MemoryPanel from "./memory-panel";
import SourceEditor from "./source-editor";
import Assistant from "./assistant";
import Details from "./details";
import { loreHint, pageKind, targetOf } from "./describe";
import Player, { Trace } from "./player";
import Icon from "./icons";

type Version = Omit<Revision, "work"> & { title: string };
type Tab = "outline" | "play" | "assistant";

const message = (e: unknown) => (e instanceof Error ? e.message : "请求失败");

export default function Studio() {
  const [versions, setVersions] = useState<Version[]>([]);
  const [model, setModel] = useState({ provider: "", configured: false });
  const [backdrops, setBackdrops] = useState<string[]>([]);
  const [rev, setRev] = useState<Revision>();
  const [session, setSession] = useState<Session>();
  const [selected, select] = useState("character");
  const [tab, setTab] = useState<Tab>("play");
  const [proposals, setProposals] = useState<ProposalView[]>([]);
  const [applyErrors, setApplyErrors] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState("");
  const [newTitle, setNewTitle] = useState<string | null>(null);
  const lock = useRef(false);
  const playLock = useRef(false);
  const sessionId = useRef<string>(undefined);
  const input = useRef<HTMLTextAreaElement>(null);
  const generation = useRef(0);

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
    const data: {
      revisions: Version[];
      backdrops: string[];
      provider: string;
      configured: boolean;
    } = await res.json();
    setVersions(data.revisions);
    setBackdrops(data.backdrops);
    setModel({ provider: data.provider, configured: data.configured });
    return data.revisions;
  }, []);
  const show = useCallback((s: Session) => {
    sessionId.current = s.id;
    setSession(s);
  }, []);
  const open = useCallback(
    async (id: string, keepSelection = false) => {
      const ticket = ++generation.current;
      const [r, s] = await Promise.all([
        post<Revision>({ type: "open", id }),
        post<Session>({ type: "start", id }),
      ]);
      if (ticket !== generation.current) return r;
      setRev(r);
      show(s);
      select((current) => {
        const exists =
          r.work.sources.some((s) => current === "source:" + s.id) ||
          current === "character" ||
          r.work.characters.some((c) => current === "role:" + c.id) ||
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
    const ticket = ++generation.current;
    const started = sessionId.current;
    setError("");
    setPlaying(true);
    try {
      const next = await fn();
      if (ticket === generation.current && sessionId.current === started)
        show(next);
      return ticket === generation.current;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      playLock.current = false;
      setPlaying(false);
    }
  }
  const workId = rev?.workId;
  const shownWork = useRef<string>(undefined);
  shownWork.current = workId;
  const loadProposals = useCallback(async (id: string) => {
    const list = await post<ProposalView[]>({ type: "proposals", workId: id });
    if (shownWork.current === id) setProposals(list);
    return list;
  }, []);
  const generating = proposals.some((p) => p.status === "generating");
  useEffect(() => {
    if (!workId) return;
    setProposals([]);
    void loadProposals(workId).catch((e) => setError(message(e)));
  }, [workId, loadProposals]);
  useEffect(() => {
    if (!workId || !generating) return;
    const timer = setInterval(
      () => void loadProposals(workId).catch(() => {}),
      2000,
    );
    return () => clearInterval(timer);
  }, [workId, generating, loadProposals]);

  const works = [...new Set(versions.map((v) => v.workId))].map(
    (workId) => versions.find((v) => v.workId === workId)!,
  );
  const history = versions.filter((v) => v.workId === rev?.workId);
  const latest = history[0];
  const editable = !!rev && latest?.id === rev.id;
  const work = rev?.work;
  const page = work?.pages.find((p) => selected === "page:" + p.id);
  const lore = work?.lore.find((l) => selected === "lore:" + l.id);
  const target = work ? targetOf(work, selected) : "";
  const waiting = proposals.some((p) => p.status === "pending");

  function save(summary: string, edit: Operation) {
    void run(async () => {
      const r = await post<Revision>({
        type: "edit",
        id: rev!.id,
        patch: { summary, operations: [edit] },
      });
      await refresh();
      await open(r.id, true);
      if (
        edit.op === "putCharacter" &&
        edit.characterId &&
        !rev?.work.characters.some((c) => c.id === edit.characterId)
      )
        select("role:" + edit.characterId);
    });
  }
  function saveSource(payload: {
    sourceId?: string;
    title: string;
    text: string;
    visibleTo?: string[];
  }) {
    return run(async () => {
      const r = await post<Revision>({
        type: "saveSource",
        id: rev!.id,
        ...payload,
      });
      await refresh();
      await open(r.id, true);
      const targetId =
        payload.sourceId ??
        r.work.sources.find(
          (s) => !rev?.work.sources.some((old) => old.id === s.id),
        )?.id;
      if (targetId) select("source:" + targetId);
    });
  }
  function apply(p: ProposalView) {
    void run(async () => {
      try {
        const r = await post<Revision>({
          type: "decide",
          id: p.id,
          accept: true,
        });
        setApplyErrors(({ [p.id]: _, ...rest }) => rest);
        await refresh();
        await open(r.id, true);
      } catch (e) {
        setApplyErrors((all) => ({ ...all, [p.id]: message(e) }));
        await refresh();
      }
      await loadProposals(p.workId);
    });
  }
  function dismiss(p: ProposalView) {
    void run(async () => {
      await post({ type: "decide", id: p.id, accept: false }).catch(() => {});
      await loadProposals(p.workId);
    });
  }
  function retry(p: ProposalView) {
    void run(async () => {
      const list = await refresh();
      const head = list.find((v) => v.workId === p.workId)!;
      if (rev?.id !== head.id) await open(head.id, true);
      await post({ type: "retry", id: p.id });
      await loadProposals(p.workId);
    });
  }
  function send() {
    if (!rev || !editable || !draft.trim() || generating) return;
    const instruction = draft.trim();
    void run(async () => {
      await post({
        type: "propose",
        id: rev.id,
        selection: selected,
        instruction,
      });
      setDraft("");
      await loadProposals(rev.workId);
    });
  }

  const item = (id: string, title: string, hint: string) => (
    <li key={id}>
      <button
        className={selected === id ? "item active" : "item"}
        aria-current={selected === id ? "true" : undefined}
        onClick={() => select(id)}
      >
        <span title={title}>{title}</span>
        <small title={hint}>{hint}</small>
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
                    await open(
                      works.find((w) => w.workId === e.target.value)!.id,
                    );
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
                onChange={(e) =>
                  void run(async () => void (await open(e.target.value, true)))
                }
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
              const r = await post<Revision>({
                type: "create",
                title: newTitle,
              });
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
          <p>你在看 V{rev.number}，这是历史版本：可以试玩，不能修改。</p>
          <button
            className="link"
            disabled={busy}
            onClick={() =>
              void run(async () => void (await open(latest.id, true)))
            }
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
                {work.characters.map((c, i) =>
                  item(
                    i ? "role:" + c.id : "character",
                    c.name,
                    "人设和开场白",
                  ),
                )}
                {editable && item("new-role", "＋ 添加角色", "新建私信")}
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
                    item("lore:" + l.id, l.title, loreHint(l.condition)),
                  )}
                </ul>
              ) : (
                <p className="none">还没有条目，可以让 AI 加一条。</p>
              )}
              <h3>资料</h3>
              <ul>
                {work.sources.map((s) =>
                  item(
                    "source:" + s.id,
                    s.title,
                    s.visibleTo ? "指定角色" : "全员可见",
                  ),
                )}
                {editable && item("source:new", "＋ 导入资料", "粘贴或上传")}
              </ul>
            </nav>
            {selected.startsWith("source:") ? (
              <SourceEditor
                key={rev.id + selected}
                rev={rev}
                id={selected.slice(7)}
                editable={editable}
                busy={busy}
                onSave={saveSource}
              />
            ) : (
              <Details
                key={rev.id + selected}
                work={work}
                selected={selected}
                backdrops={backdrops}
                editable={editable}
                busy={busy}
                save={save}
                ask={() => {
                  setTab("assistant");
                  requestAnimationFrame(() => input.current?.focus());
                }}
              />
            )}
          </aside>

          <main className="play">
            <header className="pane-head">
              <h2>
                试玩 <span>V{rev.number}</span>
              </h2>
              <label className="fresh-choice">
                <input
                  type="checkbox"
                  checked={fresh}
                  onChange={(e) => setFresh(e.target.checked)}
                />{" "}
                新局独立记忆
              </label>
              {work.characters.length > 1 && (
                <span className="role-picker">
                  <select
                    aria-label="试玩角色"
                    disabled={playing}
                    value={session.characterId}
                    onChange={(e) =>
                      void play(() =>
                        post<Session>({
                          type: "start",
                          id: rev.id,
                          fresh,
                          characterId: e.target.value,
                        }),
                      )
                    }
                  >
                    {work.characters.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <Icon name="chevron" />
                </span>
              )}
              <button
                className="link"
                disabled={playing}
                onClick={() =>
                  void play(() =>
                    post<Session>({
                      type: "start",
                      id: rev.id,
                      fresh,
                      characterId: session.characterId,
                    }),
                  )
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
            <div className="play-notes">
              <MemoryPanel
                key={session.id}
                session={session}
                roleName={
                  (
                    work.characters.find((c) => c.id === session.characterId) ??
                    work.characters[0]
                  ).name
                }
                fresh={fresh}
                onChange={(s) => {
                  ++generation.current;
                  show(s);
                }}
              />
              <Trace rev={rev} session={session} />
            </div>
          </main>

          <Assistant
            proposals={proposals}
            errors={applyErrors}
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
              {id === "assistant" && waiting && (
                <i aria-label="有待确认的修改" />
              )}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}
