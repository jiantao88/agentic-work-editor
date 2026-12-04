import { privacyStore } from "./privacy";
import { memoryStore } from "./memory";
import { historyStore } from "./history";
import { knowledgeStore } from "./knowledge";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  applyPatch,
  outsideSelection,
  upgradePatch,
  upgradeWork,
  validate,
  type Patch,
  type Revision,
  type Session,
  type Work,
} from "./domain";
import type { Attempt } from "./model";
import { initial, examples } from "./example";
import recordedWork from "../data/recorded-work.json";

export class Conflict extends Error {}
export type ProposalStatus =
  | "generating"
  | "pending"
  | "failed"
  | "accepted"
  | "rejected"
  | "superseded";
export type ProposalView = {
  id: string;
  workId: string;
  base: string;
  baseNumber: number;
  baseWork: Work;
  instruction: string;
  selection: string;
  status: ProposalStatus;
  patch?: Patch;
  result?: Work;
  outside: string[];
  attempts: Attempt[];
  error?: string;
  appliedNumber?: number;
};

export function openStore(path: string) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS revisions (
      id TEXT PRIMARY KEY, workId TEXT NOT NULL, number INTEGER NOT NULL, label TEXT NOT NULL,
      content TEXT NOT NULL, UNIQUE(workId, number)
    );
    CREATE TABLE IF NOT EXISTS proposals (id TEXT PRIMARY KEY, base TEXT NOT NULL, patch TEXT NOT NULL, status TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, sequence INTEGER NOT NULL, content TEXT NOT NULL);
  `);
  const memory = memoryStore(db, transaction);
  const history = historyStore(db);
  const privacy = privacyStore(db, memory, transaction);
  const epoch = (session: string) =>
    db.prepare("SELECT epoch FROM maintenance WHERE session=?").get(session)
      ?.epoch;
  const knowledge = knowledgeStore(db);
  const columns = new Set(
    db
      .prepare("PRAGMA table_info(proposals)")
      .all()
      .map((c) => String(c.name)),
  );
  for (const [name, type] of [
    ["instruction", "TEXT NOT NULL DEFAULT ''"],
    ["selection", "TEXT NOT NULL DEFAULT ''"],
    ["attempts", "TEXT NOT NULL DEFAULT '[]'"],
    ["error", "TEXT"],
    ["revision", "TEXT"],
    ["created", "INTEGER NOT NULL DEFAULT 0"],
  ])
    if (!columns.has(name))
      db.exec(`ALTER TABLE proposals ADD COLUMN ${name} ${type}`);
  db.prepare(
    "UPDATE proposals SET status='failed', error=? WHERE status='generating'",
  ).run("服务重启，这次生成被中断了");

  function transaction<T>(fn: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      db.exec("COMMIT");
      return value;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function insert(
    workId: string,
    number: number,
    label: string,
    data: unknown,
    id: string = randomUUID(),
  ): Revision {
    const work = validate(data);
    db.prepare("INSERT INTO revisions VALUES(?,?,?,?,?)").run(
      id,
      workId,
      number,
      label,
      JSON.stringify(work),
    );
    return { id, workId, number, label, work };
  }
  function revision(id: string): Revision {
    const row = db.prepare("SELECT * FROM revisions WHERE id=?").get(id);
    if (!row) throw new Error("版本不存在");
    return {
      id,
      workId: String(row.workId),
      number: Number(row.number),
      label: String(row.label),
      work: upgradeWork(JSON.parse(String(row.content))),
    };
  }
  function list() {
    return db
      .prepare(
        "SELECT id,workId,number,label,json_extract(content,'$.title') AS title FROM revisions ORDER BY rowid DESC",
      )
      .all() as {
      id: string;
      workId: string;
      number: number;
      label: string;
      title: string;
    }[];
  }
  function latest(workId: string) {
    const row = db
      .prepare(
        "SELECT id FROM revisions WHERE workId=? ORDER BY number DESC LIMIT 1",
      )
      .get(workId);
    if (!row) throw new Error("作品不存在");
    return revision(String(row.id));
  }
  function create(title: string) {
    return insert(randomUUID(), 1, "初始私信", initial(title));
  }
  function save(baseId: string, patch: Patch) {
    const base = revision(baseId);
    if (latest(base.workId).id !== base.id)
      throw new Conflict(
        "这条修改生成之后作品又更新过，已拒绝应用。请按最新版本重新生成。",
      );
    return insert(
      base.workId,
      base.number + 1,
      patch.summary,
      applyPatch(base.work, patch),
    );
  }

  function view(row: Record<string, unknown>): ProposalView {
    const base = revision(String(row.base));
    const raw = String(row.patch);
    const patch = raw ? (upgradePatch(JSON.parse(raw)) as Patch) : undefined;
    let result: Work | undefined;
    try {
      result = patch && applyPatch(base.work, patch);
    } catch {}
    const applied = row.revision
      ? db
          .prepare("SELECT number FROM revisions WHERE id=?")
          .get(String(row.revision))
      : undefined;
    const selection = String(row.selection);
    return {
      id: String(row.id),
      workId: base.workId,
      base: base.id,
      baseNumber: base.number,
      baseWork: base.work,
      instruction: String(row.instruction),
      selection,
      status: String(row.status) as ProposalStatus,
      patch,
      result,
      outside: patch ? outsideSelection(base.work, selection, patch) : [],
      attempts: JSON.parse(String(row.attempts)),
      error: row.error ? String(row.error) : undefined,
      appliedNumber: applied ? Number(applied.number) : undefined,
    };
  }
  function proposalRow(id: string) {
    const row = db.prepare("SELECT * FROM proposals WHERE id=?").get(id);
    if (!row) throw new Error("修改不存在");
    return row;
  }
  function getProposal(id: string) {
    return view(proposalRow(id));
  }
  function proposals(workId: string) {
    return db
      .prepare(
        "SELECT p.* FROM proposals p JOIN revisions r ON r.id=p.base WHERE r.workId=? ORDER BY p.created, p.rowid",
      )
      .all(workId)
      .map(view);
  }
  function startProposal(base: string, instruction: string, selection: string) {
    revision(base);
    const id = randomUUID();
    db.prepare(
      "INSERT INTO proposals(id,base,patch,status,instruction,selection,created) VALUES(?,?,'','generating',?,?,?)",
    ).run(id, base, instruction, selection, Date.now());
    return id;
  }
  function finishProposal(id: string, patch: Patch, attempts: Attempt[] = []) {
    const row = proposalRow(id);
    applyPatch(revision(String(row.base)).work, patch);
    db.prepare(
      "UPDATE proposals SET patch=?, attempts=?, status='pending' WHERE id=?",
    ).run(JSON.stringify(patch), JSON.stringify(attempts), id);
    return getProposal(id);
  }
  function failProposal(id: string, error: string, attempts: Attempt[] = []) {
    db.prepare(
      "UPDATE proposals SET error=?, attempts=?, status='failed' WHERE id=?",
    ).run(error, JSON.stringify(attempts), id);
    return getProposal(id);
  }
  function proposal(base: string, patch: Patch, selection = "") {
    applyPatch(revision(base).work, patch);
    return finishProposal(startProposal(base, patch.summary, selection), patch);
  }
  function supersede(id: string) {
    db.prepare(
      "UPDATE proposals SET status='superseded' WHERE id=? AND status IN ('pending','failed','rejected')",
    ).run(id);
  }
  function decide(id: string, accept: boolean) {
    return transaction(() => {
      const row = proposalRow(id);
      const open = accept
        ? row.status === "pending"
        : row.status === "pending" || row.status === "failed";
      if (!open) throw new Conflict("这条修改已经处理过了");
      const next = accept
        ? save(String(row.base), upgradePatch(JSON.parse(String(row.patch))))
        : null;
      db.prepare("UPDATE proposals SET status=?, revision=? WHERE id=?").run(
        accept ? "accepted" : "rejected",
        next?.id ?? null,
        id,
      );
      return next;
    });
  }

  function start(
    revisionId: string,
    characterId?: string,
    player?: string,
    fresh = false,
  ) {
    const { work } = revision(revisionId);
    const startPage = characterId
      ? work.pages.find(
          (p) => p.layout === "chat" && p.characterId === characterId,
        )
      : work.pages.find((p) => p.id === work.startPageId);
    const role = work.characters.find((c) => c.id === startPage?.characterId);
    if (!role || !startPage) throw new Error("找不到角色私信页");
    const session: Session = {
      characterId: role.id,
      id: randomUUID(),
      revisionId,
      pageId: startPage.id,
      flags: {},
      messages: [{ role: "assistant", content: role.opening }],
      turns: [],
      sequence: 0,
    };
    transaction(() => {
      memory.bind(
        session.id,
        player ?? memory.newPlayer(),
        revision(revisionId).workId,
        role.id,
        fresh,
      );
      history.append(session);
      db.prepare("INSERT INTO sessions VALUES(?,0,?)").run(
        session.id,
        JSON.stringify({ ...session, messages: [], turns: [] }),
      );
      db.prepare("INSERT INTO maintenance(session) VALUES(?)").run(session.id);
    });
    return session;
  }
  function sessionState(id: string, sequence: number) {
    const row = db.prepare("SELECT * FROM sessions WHERE id=?").get(id);
    if (!row) throw new Error("试玩会话不存在");
    if (row.sequence !== sequence)
      throw new Conflict("这局试玩已在别处继续，请从头再玩");
    return JSON.parse(String(row.content)) as Session;
  }
  function session(id: string, sequence: number): Session {
    return {
      ...sessionState(id, sequence),
      messages: history.read(id),
      turns: history.traces(id),
    };
  }
  function authorizeSession(id: string, sequence: number, player: string) {
    const state = sessionState(id, sequence);
    // Before anonymous identities existed the unguessable session ID was the access credential.
    if (!db.prepare("SELECT 1 FROM owners WHERE session=?").get(id))
      transaction(() => {
        if (!db.prepare("SELECT 1 FROM owners WHERE session=?").get(id)) {
          const rev = revision(state.revisionId);
          memory.bind(
            id,
            player,
            rev.workId,
            state.characterId ?? rev.work.characters[0].id,
            false,
          );
        }
      });
    memory.scope(id, player);
  }
  function persist(next: Session) {
    return transaction(() => {
      const previous = next.sequence;
      const updated = { ...next, sequence: previous + 1 };
      const changed = db
        .prepare(
          "UPDATE sessions SET sequence=?,content=? WHERE id=? AND sequence=?",
        )
        .run(
          updated.sequence,
          JSON.stringify({ ...updated, messages: [], turns: [] }),
          next.id,
          previous,
        );
      if (!changed.changes)
        throw new Conflict("这局试玩已在别处继续，请从头再玩");
      history.append(updated);
      const count = Number(
        db
          .prepare("SELECT count(*) n FROM diagnostics WHERE session=?")
          .get(next.id)?.n,
      );
      history.trace(updated, count);
      return updated;
    });
  }
  transaction(() => {
    for (const row of db
      .prepare(
        "SELECT * FROM sessions WHERE json_array_length(content,'$.messages')>0",
      )
      .all()) {
      const old: Session = JSON.parse(String(row.content));
      old.characterId ??= revision(old.revisionId).work.characters[0].id;
      history.append(old);
      let index = 0;
      for (const turn of old.turns) {
        const found = old.messages.findIndex(
          (m, i) =>
            i >= index && m.role === "user" && m.content === turn.input,
        );
        if (found >= 0) {
          const replyIndex =
            old.messages[found + 1]?.role === "assistant" ? found + 1 : found;
          index = replyIndex + 1;
          history.trace(
            {
              ...old,
              turns: [turn],
              messages: old.messages.slice(0, replyIndex + 1),
            },
            0,
          );
        } else {
          history.trace({ ...old, turns: [turn], messages: [] }, 0);
        }
      }
      db.prepare("UPDATE sessions SET content=? WHERE id=?").run(
        JSON.stringify({ ...old, messages: [], turns: [] }),
        old.id,
      );
      db.prepare("INSERT OR IGNORE INTO maintenance(session) VALUES(?)").run(
        old.id,
      );
    }
    knowledge.repair();
    if (list().length) return;
    let demo = insert(
      randomUUID(),
      1,
      "示例 · 初始私信",
      initial("我的合租室友是主播"),
    );
    for (const patch of examples)
      demo = save(demo.id, { ...patch, summary: "示例 · " + patch.summary });
    for (const revision of recordedWork.revisions) {
      insert(
        recordedWork.workId,
        revision.number,
        revision.label,
        revision.work,
        revision.id,
      );
    }
  });
  return {
    roleWork(revisionId: string, role?: string) {
      const { work } = revision(revisionId);
      const roleId = role ?? work.characters[0].id;
      const lore = db
        .prepare(
          `SELECT j.value FROM json_each(?) j WHERE json_type(j.value,'$.visibleTo') IS NULL OR ? IN (SELECT value FROM json_each(j.value,'$.visibleTo'))`,
        )
        .all(JSON.stringify(work.lore), roleId)
        .map((row) => JSON.parse(String(row.value)) as Work["lore"][number]);
      return { ...work, lore };
    },
    authorizeSession,
    epoch,
    privacy,
    memory,
    history,
    knowledge,
    saveSource: (
      baseId: string,
      sourceId: string | undefined,
      title: string,
      text: string,
      visibleTo?: string[],
    ) =>
      transaction(() => {
        const base = revision(baseId);
        if (latest(base.workId).id !== baseId)
          throw new Conflict("作品版本已更新");
        if (sourceId && !base.work.sources.some((s) => s.id === sourceId))
          throw new Error("资料不存在");
        const ref = {
          id: sourceId ?? "s_" + randomUUID(),
          title,
          hash: knowledge.ingest(text),
          visibleTo,
        };
        const sources = sourceId
          ? base.work.sources.map((s) => (s.id === sourceId ? ref : s))
          : [...base.work.sources, ref];
        return insert(
          base.workId,
          base.number + 1,
          "保存资料「" + title + "」",
          { ...base.work, sources },
        );
      }),
    list,
    revision,
    latest,
    create,
    proposal,
    proposals,
    getProposal,
    startProposal,
    finishProposal,
    failProposal,
    supersede,
    decide,
    edit: (id: string, patch: Patch) => transaction(() => save(id, patch)),
    start,
    session,
    persist,
    close: () => db.close(),
  };
}
let instance: ReturnType<typeof openStore>;
export function store() {
  if (!instance) {
    const directory =
      process.env.STUDIO_DATA_DIR || join(process.cwd(), ".local");
    mkdirSync(directory, { recursive: true });
    instance = openStore(join(directory, "studio.sqlite"));
  }
  return instance;
}
