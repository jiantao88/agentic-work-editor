import type { DatabaseSync } from "node:sqlite";
import type { Message, Session } from "./domain";
import { terms, type Hit } from "./knowledge";
import { cosine, embed, embedModel } from "./embedding";
import { complete } from "./model";

export function historyStore(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, session TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, model TEXT, vector BLOB);
    CREATE INDEX IF NOT EXISTS messages_session ON messages(session,id);
    CREATE VIRTUAL TABLE IF NOT EXISTS message_index USING fts5(content,tokenize='trigram');
    CREATE TABLE IF NOT EXISTS diagnostics(id INTEGER PRIMARY KEY,session TEXT NOT NULL,lastMessage INTEGER,record TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS diagnostics_session ON diagnostics(session,id);
    CREATE TABLE IF NOT EXISTS summaries(session TEXT PRIMARY KEY, throughId INTEGER NOT NULL, text TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS maintenance(session TEXT PRIMARY KEY, epoch INTEGER NOT NULL DEFAULT 0);
  `);
  function append(s: Session) {
    for (const m of s.messages) {
      if (m.id) continue;
      const result = db
        .prepare("INSERT INTO messages(session,role,content) VALUES(?,?,?)")
        .run(s.id, m.role, m.content);
      m.id = Number(result.lastInsertRowid);
      db.prepare("INSERT INTO message_index(rowid,content) VALUES(?,?)").run(
        m.id,
        m.content,
      );
    }
  }
  function read(id: string): Message[] {
    return db
      .prepare(
        "SELECT id,role,content FROM messages WHERE session=? ORDER BY id",
      )
      .all(id)
      .map((r) => ({ ...r })) as Message[];
  }
  function trace(s: Session, from: number) {
    for (const turn of s.turns.slice(from)) {
      const lastMessage = s.messages.at(-1)?.id ?? null;
      db.prepare(
        "INSERT INTO diagnostics(session,lastMessage,record) VALUES(?,?,?)",
      ).run(s.id, lastMessage, JSON.stringify(turn));
    }
  }
  function traces(session: string): Session["turns"] {
    return db
      .prepare("SELECT record FROM diagnostics WHERE session=? ORDER BY id")
      .all(session)
      .map((r) => JSON.parse(String(r.record)));
  }
  function search(
    s: Session,
    query: string,
    vector?: Float32Array,
    before = s.messages.slice(-20)[0]?.id ?? 0,
  ): Hit[] {
    const words = terms(query),
      scores = new Map<number, number>();
    for (const word of words) {
      const long = [...word].length >= 3;
      const sql = long
        ? `SELECT m.id FROM message_index JOIN messages m ON m.id=message_index.rowid WHERE m.session=? AND m.id<? AND message_index MATCH ? ORDER BY rank,m.id DESC LIMIT 30`
        : "SELECT id FROM messages WHERE session=? AND id<? AND instr(content,?)>0 ORDER BY id DESC LIMIT 30";
      const rows = db
        .prepare(sql)
        .all(
          s.id,
          before,
          long ? '"' + word.replaceAll('"', '""') + '"' : word,
        );
      rows.forEach((r, i) =>
        scores.set(
          Number(r.id),
          (scores.get(Number(r.id)) ?? 0) + 1 / (61 + i),
        ),
      );
    }
    const ranks = new Map<number, { score: number; method: string }>();
    [...scores.entries()]
      .sort((a, b) => b[1] - a[1])
      .forEach(([id], i) =>
        ranks.set(id, { score: 1 / (61 + i), method: "文本" }),
      );
    if (vector) {
      const rows = db
        .prepare(
          "SELECT id,vector FROM messages WHERE session=? AND id<? AND model=? AND vector IS NOT NULL",
        )
        .all(s.id, before, embedModel());
      rows
        .map((r) => ({
          id: Number(r.id),
          sim: cosine(vector, r.vector as Uint8Array),
        }))
        .filter((v) => v.sim > 0.32)
        .sort((a, b) => b.sim - a.sim)
        .slice(0, 24)
        .forEach((v, i) => {
          const prev = ranks.get(v.id);
          ranks.set(v.id, {
            score: (prev?.score ?? 0) + 1 / (61 + i),
            method: prev ? "文本＋向量" : "向量",
          });
        });
    }
    return [...ranks.entries()]
      .sort((a, b) => b[1].score - a[1].score)
      .slice(0, 30)
      .map(([id, { method }], i) => {
        const row = db
          .prepare("SELECT role,content FROM messages WHERE session=? AND id=?")
          .get(s.id, id)!;
        return {
          id: "message-" + id,
          text:
            (row.role === "user"
              ? "玩家"
              : row.role === "event"
                ? "场景"
                : "角色") +
            "：" +
            row.content,
          title: "先前的对话",
          kind: "旧对话",
          method,
          rank: i + 1,
        };
      });
  }
  function summary(id: string) {
    return String(
      db.prepare("SELECT text FROM summaries WHERE session=?").get(id)?.text ??
        "",
    );
  }
  async function indexMessages(id: string) {
    const model = embedModel();
    if (!model) return;
    const rows = db
      .prepare(
        "SELECT id,content FROM messages WHERE session=? AND (model IS NULL OR model<>?) ORDER BY id LIMIT 48",
      )
      .all(id, model);
    for (let i = 0; i < rows.length; i += 12) {
      const batch = rows.slice(i, i + 12),
        v = await embed(batch.map((r) => String(r.content)));
      batch.forEach((r, j) =>
        db
          .prepare(
            "UPDATE messages SET model=?,vector=? WHERE session=? AND id=?",
          )
          .run(model, Buffer.from(v[j].buffer), id, r.id),
      );
    }
  }
  const running = new Set<string>();
  async function maintain(id: string, summarize = complete) {
    if (running.has(id)) return;
    const state = db
      .prepare("SELECT epoch FROM maintenance WHERE session=?")
      .get(id);
    if (!state) return;
    async function roll() {
      const cutoff = db
        .prepare(
          "SELECT id FROM messages WHERE session=? ORDER BY id DESC LIMIT 1 OFFSET 20",
        )
        .get(id);
      if (!cutoff) return;
      const previous = db
        .prepare("SELECT * FROM summaries WHERE session=?")
        .get(id);
      const rows = db
        .prepare(
          "SELECT id,role,content FROM messages WHERE session=? AND id>? AND id<=? ORDER BY id LIMIT 12",
        )
        .all(id, previous?.throughId ?? 0, cutoff.id);
      if (!rows.length) return;
      const reply = await summarize([
        {
          role: "system",
          content:
            "将旧摘要和新增对话合并为800字以内的剧情摘要，保留进展与待办。只输出摘要。",
        },
        {
          role: "user",
          content: JSON.stringify({
            summary: previous?.text ?? "",
            messages: rows.map((r) => ({
              ...r,
              content: String(r.content).slice(0, 1200),
            })),
          }),
        },
      ]);
      db.prepare(
        `INSERT INTO summaries SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM maintenance WHERE session=? AND epoch=?)
        ON CONFLICT(session) DO UPDATE SET throughId=excluded.throughId,text=excluded.text WHERE summaries.throughId<excluded.throughId`,
      ).run(id, rows.at(-1)!.id, reply.content.slice(0, 800), id, state!.epoch);
    }
    running.add(id);
    try {
      await Promise.allSettled([indexMessages(id), roll()]);
    } finally {
      running.delete(id);
    }
  }
  return {
    append,
    read,
    trace,
    traces,
    search,
    summary,
    maintain,
    indexMessages,
  };
}
