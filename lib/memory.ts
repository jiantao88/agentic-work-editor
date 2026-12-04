import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { complete } from "./model";
import { terms } from "./knowledge";
import { cosine, embed, embedModel } from "./embedding";
import type { Evidence } from "./domain";

export type MemoryItem = {
  id: string;
  kind: string;
  text: string;
  enabled: number;
  sources: number[];
  excerpts?: string[];
};
type Scope = { player: string; work: string; role: string; lane: string };
const scopeSql = "player=? AND work=? AND role=? AND lane=?";
const params = (s: Scope) => [s.player, s.work, s.role, s.lane];
const sensitive =
  /(?<!\d)(?:\+?86[ -]?)?1[3-9]\d{9}(?!\d)|(?<!\d)\d{17}[\dXx](?!\d)|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i;
const categories = z.enum(["偏好", "关系变化", "约定", "重要事件"]);
const updates = z
  .array(
    z.object({
      op: z.enum(["add", "update", "retire"]),
      id: z.string().nullable().optional(),
      kind: categories,
      text: z.string().min(1).max(260),
      sources: z.array(z.number().int()).min(1),
    }),
  )
  .max(12);
export function memoryStore(
  db: DatabaseSync,
  transaction: <T>(f: () => T) => T,
) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS players(id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS owners(session TEXT PRIMARY KEY,player TEXT NOT NULL,work TEXT NOT NULL,role TEXT NOT NULL,lane TEXT NOT NULL,cursor INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS owners_scope ON owners(player,work,role);
    CREATE TABLE IF NOT EXISTS memories(id TEXT PRIMARY KEY,player TEXT NOT NULL,work TEXT NOT NULL,role TEXT NOT NULL,lane TEXT NOT NULL,kind TEXT NOT NULL,text TEXT NOT NULL,enabled INTEGER NOT NULL,sources TEXT NOT NULL,vector BLOB,model TEXT);
    CREATE INDEX IF NOT EXISTS memories_scope ON memories(player,work,role,lane);
    CREATE TABLE IF NOT EXISTS memory_versions(player TEXT,work TEXT,role TEXT,lane TEXT,version INTEGER,PRIMARY KEY(player,work,role,lane));
  `);
  function newPlayer() {
    const id = randomUUID();
    db.prepare("INSERT INTO players VALUES(?)").run(id);
    return id;
  }
  const exists = (id: string) =>
    !!db.prepare("SELECT 1 FROM players WHERE id=?").get(id);
  function bind(
    session: string,
    player: string,
    work: string,
    role: string,
    fresh: boolean,
  ) {
    if (!exists(player)) throw new Error("玩家身份已失效，请刷新页面");
    const lane = fresh ? session : "shared";
    db.prepare(
      "INSERT INTO owners(session,player,work,role,lane) VALUES(?,?,?,?,?)",
    ).run(session, player, work, role, lane);
    db.prepare("INSERT OR IGNORE INTO memory_versions VALUES(?,?,?,?,0)").run(
      player,
      work,
      role,
      lane,
    );
  }
  function scope(session: string, player?: string) {
    const row = db.prepare("SELECT * FROM owners WHERE session=?").get(session);
    if (!row || (player !== undefined && row.player !== player))
      throw new Error("试玩会话不存在");
    return row as unknown as Scope & { cursor: number };
  }
  function list(s: Scope): MemoryItem[] {
    return db
      .prepare(
        "SELECT id,kind,text,enabled,sources FROM memories WHERE " +
          scopeSql +
          " ORDER BY rowid",
      )
      .all(...params(s))
      .map(
        (r) => ({ ...r, sources: JSON.parse(String(r.sources)) }) as MemoryItem,
      );
  }
  function display(session: string) {
    const s = scope(session);
    return list(s).map((m) => ({
      ...m,
      excerpts: m.sources.map((id) =>
        String(
          db
            .prepare(
              `SELECT m.content FROM messages m JOIN owners o ON m.session=o.session
      WHERE m.id=? AND o.player=? AND o.work=? AND o.role=? AND o.lane=?`,
            )
            .get(id, ...params(s))?.content ?? "",
        ),
      ),
    }));
  }
  function touch(s: Scope) {
    db.prepare(
      "UPDATE memory_versions SET version=version+1 WHERE " + scopeSql,
    ).run(...params(s));
  }
  function pinLimit(s: Scope, text: string, except = "") {
    const pins = list(s).filter(
      (m) => m.id !== except && m.kind === "钉住" && m.enabled,
    );
    if (
      pins.length >= 20 ||
      pins.reduce((sum, m) => sum + m.text.length + 7, 0) + text.length + 7 >
        1000
    )
      throw new Error(
        "钉住的消息合计最多 1000 字、20 条，请缩短或取消已有消息",
      );
  }
  function pin(session: string, message: number) {
    const s = scope(session);
    return transaction(() => {
      const row = db
        .prepare("SELECT content FROM messages WHERE session=? AND id=?")
        .get(session, message);
      if (!row) throw new Error("消息不存在");
      if (list(s).some((m) => m.kind === "钉住" && m.sources.includes(message)))
        return;
      const text = String(row.content);
      pinLimit(s, text);
      db.prepare(
        "INSERT INTO memories VALUES(?,?,?,?,?,'钉住',?,1,?,NULL,NULL)",
      ).run(randomUUID(), ...params(s), text, JSON.stringify([message]));
      touch(s);
    });
  }
  function edit(session: string, id: string, text: string, enabled: boolean) {
    const s = scope(session);
    transaction(() => {
      const item = list(s).find((m) => m.id === id);
      if (!item) throw new Error("记忆不存在");
      if (item.kind === "钉住" && enabled) pinLimit(s, text, id);
      if (item.kind !== "钉住" && sensitive.test(text))
        throw new Error("这条信息不适合自动记忆");
      db.prepare(
        "UPDATE memories SET text=?,enabled=?,vector=NULL,model=NULL WHERE id=?",
      ).run(text, +enabled, id);
      touch(s);
    });
  }
  function items(
    session: string,
    query: string,
    vector?: Float32Array,
  ): Evidence[] {
    const owner = db
      .prepare("SELECT * FROM owners WHERE session=?")
      .get(session) as unknown as Scope | undefined;
    if (!owner) return [];
    const words = terms(query);
    return db
      .prepare("SELECT * FROM memories WHERE " + scopeSql + " AND enabled=1")
      .all(...params(owner))
      .map((r) => {
        const score =
          words.filter((w) => String(r.text).includes(w)).length +
          (vector && r.model === embedModel() && r.vector instanceof Uint8Array
            ? cosine(vector, r.vector)
            : 0);
        return { r, score: r.kind === "钉住" ? 1000 : score };
      })
      .filter((v) => v.score > 0.25)
      .sort((a, b) => b.score - a.score)
      .map(({ r }, i) => ({
        id: String(r.id),
        text: "[" + r.kind + "] " + r.text,
        title: String(r.kind),
        kind: String(r.kind),
        method: r.kind === "钉住" ? "玩家指定" : "相关度",
        rank: i + 1,
      }));
  }
  const active = new Set<string>();
  const failedBatches = new Map<string, number>();
  async function extract(session: string, model = complete) {
    if (active.has(session)) return;
    active.add(session);
    try {
      while (db.prepare("SELECT 1 FROM owners WHERE session=?").get(session)) {
        const s = scope(session);
        const rows = db
          .prepare(
            "SELECT id,role,content FROM messages WHERE session=? AND id>? AND role IN ('user','assistant') AND id<>(SELECT min(id) FROM messages WHERE session=?) ORDER BY id LIMIT 6",
          )
          .all(session, s.cursor, session);
        if (rows.length < 6) break;
        const version = () =>
          db
            .prepare("SELECT version FROM memory_versions WHERE " + scopeSql)
            .get(...params(s))?.version;
        const before = version(),
          prior = list(s).filter((m) => m.kind !== "钉住" && m.enabled);
        const allowed = new Set(
          rows.filter((r) => r.role === "user").map((r) => Number(r.id)),
        );
        const instructions =
          "只提取玩家明确透露的稳定偏好、关系变化、约定或重要事件。禁止健康、住址、证件、联系方式、世界设定及角色自说的台词。输出 JSON 数组，每项含 op(add/update/retire)、id(已有事实)、kind(偏好/关系变化/约定/重要事件)、text、sources(本批玩家消息数字id)。没有则输出 []。";
        const prompt = [
          { role: "system", content: instructions },
          { role: "user", content: JSON.stringify({ prior, messages: rows }) },
        ];
        let ops: z.infer<typeof updates> | undefined;
        for (let attempt = 0; attempt < 3; attempt++) {
          const reply = await model(prompt);
          try {
            const parsed = updates.parse(
              JSON.parse(
                reply.content.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""),
              ),
            );
            if (
              parsed.some(
                (v) =>
                  (v.op === "add" && !!v.id) ||
                  v.sources.some((id) => !allowed.has(id)) ||
                  (v.op !== "add" && !prior.some((m) => m.id === v.id)),
              )
            )
              throw new Error("来源或事实 id 不在输入中");
            ops = parsed;
            break;
          } catch (e) {
            prompt.push(
              { role: "assistant", content: reply.content },
              {
                role: "user",
                content: "修正格式与引用：" + String(e).slice(0, 500),
              },
            );
          }
        }
        const batchKey = session + ":" + s.cursor;
        if (!ops) {
          const failures = (failedBatches.get(batchKey) ?? 0) + 1;
          if (failures >= 2) {
            failedBatches.delete(batchKey);
            const skipped = transaction(() => {
              if (
                before !== version() ||
                !db
                  .prepare("SELECT 1 FROM owners WHERE session=? AND cursor=?")
                  .get(session, s.cursor)
              )
                return false;
              db.prepare("UPDATE owners SET cursor=? WHERE session=?").run(
                rows.at(-1)!.id,
                session,
              );
              return true;
            });
            if (skipped) continue;
          } else {
            failedBatches.set(batchKey, failures);
          }
          break;
        }
        failedBatches.delete(batchKey);
        const committed = transaction(() => {
          if (
            before !== version() ||
            !db
              .prepare("SELECT 1 FROM owners WHERE session=? AND cursor=?")
              .get(session, s.cursor)
          )
            return false;
          for (const op of ops!) {
            if (sensitive.test(op.text)) continue;
            const existing = prior.find((m) => m.id === op.id);
            if (op.op === "retire") {
              db.prepare("UPDATE memories SET enabled=0 WHERE id=?").run(
                existing!.id,
              );
              continue;
            }
            if (op.op === "add" && list(s).some((m) => m.text === op.text))
              continue;
            const sources = JSON.stringify([
              ...new Set([...(existing?.sources ?? []), ...op.sources]),
            ]);
            db.prepare(
              "INSERT OR REPLACE INTO memories VALUES(?,?,?,?,?,?,?,1,?,NULL,NULL)",
            ).run(
              existing?.id ?? randomUUID(),
              ...params(s),
              op.kind,
              op.text,
              sources,
            );
          }
          db.prepare("UPDATE owners SET cursor=? WHERE session=?").run(
            rows.at(-1)!.id,
            session,
          );
          touch(s);
          return true;
        });
        if (!committed) break;
      }
      const owner = db
        .prepare("SELECT * FROM owners WHERE session=?")
        .get(session) as unknown as Scope | undefined;
      if (owner && embedModel()) {
        const rows = db
          .prepare(
            "SELECT id,text FROM memories WHERE " +
              scopeSql +
              " AND enabled=1 AND kind<>'钉住' AND (model IS NULL OR model<>?) LIMIT 16",
          )
          .all(...params(owner), embedModel());
        if (rows.length) {
          const vectors = await embed(rows.map((r) => String(r.text)));
          rows.forEach((r, i) =>
            db
              .prepare(
                "UPDATE memories SET model=?,vector=? WHERE id=? AND text=?",
              )
              .run(embedModel(), Buffer.from(vectors[i].buffer), r.id, r.text),
          );
        }
      }
    } finally {
      active.delete(session);
    }
  }
  return {
    newPlayer,
    exists,
    bind,
    scope,
    list,
    display,
    pin,
    edit,
    items,
    extract,
    touch,
  };
}
