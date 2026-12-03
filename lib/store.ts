import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  applyPatch,
  validate,
  type Patch,
  type Revision,
  type Session,
} from "./domain";
import { initial, examples } from "./example";
import recordedWork from "../data/recorded-work.json";

export class Conflict extends Error {}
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
      work: JSON.parse(String(row.content)),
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
  function create(title: string) {
    return insert(randomUUID(), 1, "初始私信", initial(title));
  }
  function save(baseId: string, patch: Patch) {
    const base = revision(baseId);
    const latest = db
      .prepare("SELECT MAX(number) AS n FROM revisions WHERE workId=?")
      .get(base.workId);
    if (latest?.n !== base.number)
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
  function proposal(base: string, patch: Patch) {
    const result = applyPatch(revision(base).work, patch);
    const id = randomUUID();
    db.prepare("INSERT INTO proposals VALUES(?,?,?,'pending')").run(
      id,
      base,
      JSON.stringify(patch),
    );
    return { id, base, patch, result };
  }
  function decide(id: string, accept: boolean) {
    return transaction(() => {
      const row = db.prepare("SELECT * FROM proposals WHERE id=?").get(id);
      if (!row || row.status !== "pending")
        throw new Conflict("这条修改已经处理过了");
      const next = accept
        ? save(String(row.base), JSON.parse(String(row.patch)))
        : null;
      db.prepare("UPDATE proposals SET status=? WHERE id=?").run(
        accept ? "accepted" : "rejected",
        id,
      );
      return next;
    });
  }
  function start(revisionId: string) {
    const { work } = revision(revisionId);
    const session: Session = {
      id: randomUUID(),
      revisionId,
      pageId: work.startPageId,
      flags: {},
      messages: [{ role: "assistant", content: work.opening }],
      turns: [],
      sequence: 0,
    };
    db.prepare("INSERT INTO sessions VALUES(?,0,?)").run(
      session.id,
      JSON.stringify(session),
    );
    return session;
  }
  function session(id: string, sequence: number): Session {
    const row = db.prepare("SELECT * FROM sessions WHERE id=?").get(id);
    if (!row) throw new Error("试玩会话不存在");
    if (row.sequence !== sequence)
      throw new Conflict("这局试玩已在别处继续，请从头再玩");
    return JSON.parse(String(row.content));
  }
  function persist(next: Session) {
    const previous = next.sequence;
    const updated = { ...next, sequence: previous + 1 };
    const changed = db
      .prepare(
        "UPDATE sessions SET sequence=?,content=? WHERE id=? AND sequence=?",
      )
      .run(updated.sequence, JSON.stringify(updated), next.id, previous);
    if (!changed.changes) throw new Conflict("这局试玩已在别处继续，请从头再玩");
    return updated;
  }
  transaction(() => {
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
    list,
    revision,
    create,
    proposal,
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
