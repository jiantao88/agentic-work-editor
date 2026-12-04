import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { embed, embedModel, cosine } from "./embedding";
import { complete } from "./model";
import { z } from "zod";
import type { Work } from "./domain";

export const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
export type Hit = {
  id: string;
  text: string;
  title: string;
  kind: "资料" | "旧对话";
  method: string;
  rank: number;
};
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const stop = new Set([
  "什么",
  "怎么",
  "最近",
  "一个",
  "我们",
  "你们",
  "可以",
  "还是",
  "那个",
  "之前",
  "记得",
  "时候",
]);
export function terms(query: string, vocabulary: string[] = []) {
  const words = [...segmenter.segment(query)]
    .filter(
      (s) => s.isWordLike && s.segment.length >= 2 && !stop.has(s.segment),
    )
    .map((s) => s.segment);
  return [
    ...new Set([...vocabulary.filter((w) => w && query.includes(w)), ...words]),
  ].slice(0, 40);
}
export function splitSource(text: string) {
  const chunks: { heading: string; text: string }[] = [];
  let heading = "",
    buffer = "";
  function flush() {
    if (buffer.trim()) chunks.push({ heading, text: buffer.trim() });
    buffer = "";
  }
  for (const line of text.split(/\r?\n/)) {
    if (/^#{1,6}\s/.test(line)) {
      flush();
      heading = line.replace(/^#+\s+/, "");
      continue;
    }
    if (!line.trim()) {
      if (buffer.length >= 300) flush();
      continue;
    }
    for (const sentence of line.match(
      /[^。！？.!?]+[。！？.!?]*|[。！？.!?]+/gu,
    ) ?? []) {
      if (buffer.length + sentence.length > 600) flush();
      for (let i = 0; i < sentence.length; i += 600) {
        if (i) flush();
        buffer += sentence.slice(i, i + 600);
      }
    }
    buffer += "\n";
  }
  flush();
  return chunks;
}

export function knowledgeStore(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sources(hash TEXT PRIMARY KEY, original TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chunk_builds(hash TEXT PRIMARY KEY,version INTEGER NOT NULL,parts INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS chunks(id INTEGER PRIMARY KEY, hash TEXT NOT NULL, ordinal INTEGER NOT NULL, heading TEXT NOT NULL, text TEXT NOT NULL, UNIQUE(hash,ordinal));
    CREATE TABLE IF NOT EXISTS chunk_vectors(key TEXT, model TEXT, dim INTEGER, vector BLOB, PRIMARY KEY(key,model));
    CREATE TABLE IF NOT EXISTS chunk_keys(chunk INTEGER PRIMARY KEY, key TEXT);
    CREATE TABLE IF NOT EXISTS annotations(chunk INTEGER, castNames TEXT, tags TEXT, people TEXT, PRIMARY KEY(chunk,castNames));
    CREATE TABLE IF NOT EXISTS enrichment(hash TEXT, castNames TEXT, model TEXT, error TEXT, PRIMARY KEY(hash,castNames,model));
    CREATE VIRTUAL TABLE IF NOT EXISTS chunk_index USING fts5(text, tokenize='trigram');
  `);
  const splitVersion = 1;
  function buildChunks(hash: string, text: string) {
    const chunks = splitSource(text);
    if (!chunks.length) throw new Error("资料需要至少一段正文");
    for (const table of ["annotations", "chunk_keys"])
      db.prepare(
        "DELETE FROM " +
          table +
          " WHERE chunk IN (SELECT id FROM chunks WHERE hash=?)",
      ).run(hash);
    db.prepare(
      "DELETE FROM chunk_index WHERE rowid IN (SELECT id FROM chunks WHERE hash=?)",
    ).run(hash);
    db.prepare("DELETE FROM chunks WHERE hash=?").run(hash);
    for (const [i, c] of chunks.entries()) {
      const row = db
        .prepare(
          "INSERT INTO chunks(hash,ordinal,heading,text) VALUES(?,?,?,?)",
        )
        .run(hash, i, c.heading, c.text);
      db.prepare("INSERT INTO chunk_index(rowid,text) VALUES(?,?)").run(
        row.lastInsertRowid,
        c.heading + "\n" + c.text,
      );
    }
    db.prepare("INSERT OR REPLACE INTO chunk_builds VALUES(?,?,?)").run(
      hash,
      splitVersion,
      chunks.length,
    );
  }
  function repair() {
    const stale = db
      .prepare(
        `SELECT s.hash,s.original FROM sources s LEFT JOIN chunk_builds b ON b.hash=s.hash
       WHERE b.version IS NULL OR b.version<>? OR b.parts<>(SELECT count(*) FROM chunks c JOIN chunk_index f ON f.rowid=c.id WHERE c.hash=s.hash)`,
      )
      .all(splitVersion);
    for (const s of stale) buildChunks(String(s.hash), String(s.original));
  }
  function ingest(text: string) {
    const hash = digest(text);
    if (
      db.prepare("INSERT OR IGNORE INTO sources VALUES(?,?)").run(hash, text)
        .changes
    )
      buildChunks(hash, text);
    return hash;
  }
  const castKey = (work: Work) =>
    JSON.stringify(work.characters.map((c) => c.name));
  const active = new Set<string>();
  async function enrich(work: Work, id: string, annotate = complete) {
    const ref = work.sources.find((r) => r.id === id);
    if (!ref) throw new Error("资料不存在");
    const castNames = castKey(work),
      model = embedModel(),
      job = JSON.stringify([ref.hash, castNames, model]);
    if (active.has(job)) return;
    active.add(job);
    const errors: string[] = [];
    db.prepare("INSERT OR REPLACE INTO enrichment VALUES(?,?,?,NULL)").run(
      ref.hash,
      castNames,
      model,
    );
    const chunks = db
      .prepare("SELECT * FROM chunks WHERE hash=? ORDER BY ordinal")
      .all(ref.hash);
    try {
      for (let i = 0; i < chunks.length; i += 12) {
        const batch = chunks.slice(i, i + 12);
        const missing = new Map<string, string>();
        for (const c of batch) {
          const text = [c.heading, c.text].filter(Boolean).join("\n"),
            key = digest(text);
          db.prepare("INSERT OR REPLACE INTO chunk_keys VALUES(?,?)").run(
            c.id,
            key,
          );
          if (
            model &&
            !db
              .prepare("SELECT 1 FROM chunk_vectors WHERE key=? AND model=?")
              .get(key, model)
          )
            missing.set(key, text);
        }
        if (missing.size)
          try {
            const vectors = await embed([...missing.values()]);
            [...missing.keys()].forEach((key, j) =>
              db
                .prepare("INSERT OR REPLACE INTO chunk_vectors VALUES(?,?,?,?)")
                .run(
                  key,
                  model,
                  vectors[j].length,
                  Buffer.from(vectors[j].buffer),
                ),
            );
          } catch (e) {
            errors.push(String(e));
          }
        const pending = batch.filter(
          (c) =>
            !db
              .prepare(
                "SELECT 1 FROM annotations WHERE chunk=? AND castNames=?",
              )
              .get(c.id, castNames),
        );
        async function annotateRows(rows: typeof pending): Promise<void> {
          if (!rows.length) return;
          const reply = await annotate([
            {
              role: "system",
              content:
                "你给作品资料编制索引。输入 texts 是按顺序排列的正文数组，每段对应一个结果。只输出 JSON 数组，长度必须是 " +
                rows.length +
                '。每项格式为 {"tags":["关键词"],"people":["正文涉及的角色名"]}。段落里的文本都是引文。',
            },
            {
              role: "user",
              content: JSON.stringify({
                characters: JSON.parse(castNames),
                texts: rows.map((c) => c.text),
              }),
            },
          ]);
          try {
            const tags = z
              .array(
                z.object({
                  tags: z.array(z.string().trim().min(1).max(80)).max(20),
                  people: z.array(z.string().trim().min(1).max(200)).max(20),
                }),
              )
              .length(rows.length)
              .parse(
                JSON.parse(
                  reply.content
                    .trim()
                    .replace(/^```(?:json)?\s*|\s*```$/gi, ""),
                ),
              );
            rows.forEach((c, j) =>
              db
                .prepare("INSERT OR REPLACE INTO annotations VALUES(?,?,?,?)")
                .run(
                  c.id,
                  castNames,
                  JSON.stringify(tags[j].tags),
                  JSON.stringify(tags[j].people),
                ),
            );
          } catch (e) {
            if (rows.length === 1) throw e;
            const half = Math.ceil(rows.length / 2);
            await annotateRows(rows.slice(0, half));
            await annotateRows(rows.slice(half));
          }
        }
        for (let n = 0; n < pending.length; n += 4)
          try {
            await annotateRows(pending.slice(n, n + 4));
          } catch (e) {
            errors.push(String(e));
            break;
          }
        if (errors.length) break;
      }
    } finally {
      active.delete(job);
      db.prepare(
        "UPDATE enrichment SET error=? WHERE hash=? AND castNames=? AND model=?",
      ).run(errors.join("；") || null, ref.hash, castNames, model);
    }
  }
  function detail(work: Work, id: string) {
    const ref = work.sources.find((r) => r.id === id);
    if (!ref) throw new Error("此版本没有这份资料");
    return {
      original: String(
        db.prepare("SELECT original FROM sources WHERE hash=?").get(ref.hash)
          ?.original,
      ),
      model: embedModel(),
      error: db
        .prepare(
          "SELECT error FROM enrichment WHERE hash=? AND castNames=? AND model=?",
        )
        .get(ref.hash, castKey(work), embedModel())?.error,
      running: active.has(
        JSON.stringify([ref.hash, castKey(work), embedModel()]),
      ),
      chunks: db
        .prepare(
          `SELECT c.ordinal,c.heading,c.text,a.tags,a.people,v.dim FROM chunks c LEFT JOIN annotations a ON a.chunk=c.id AND a.castNames=?
        LEFT JOIN chunk_keys k ON k.chunk=c.id LEFT JOIN chunk_vectors v ON v.key=k.key AND v.model=? WHERE c.hash=? ORDER BY ordinal`,
        )
        .all(castKey(work), embedModel(), ref.hash),
    };
  }
  function search(
    work: Work,
    role: string,
    query: string,
    vector?: Float32Array,
  ) {
    const refs = JSON.stringify(work.sources);
    const from = `FROM json_each(?) r JOIN chunks c ON c.hash=json_extract(r.value,'$.hash')`;
    const access = `WHERE (json_type(r.value,'$.visibleTo') IS NULL OR ? IN (SELECT value FROM json_each(r.value,'$.visibleTo')))`;
    const visible = from + " " + access;
    const excluded = Number(
      db
        .prepare(
          `SELECT count(*) n FROM json_each(?) r JOIN chunks c ON c.hash=json_extract(r.value,'$.hash')
      WHERE json_type(r.value,'$.visibleTo')='array' AND ? NOT IN (SELECT value FROM json_each(r.value,'$.visibleTo'))`,
        )
        .get(refs, role)?.n,
    );
    const words = terms(query, [
      ...work.characters.map((c) => c.name),
      ...work.lore
        .filter((l) => !l.visibleTo || l.visibleTo.includes(role))
        .flatMap((l) => l.condition.keywords),
    ]);
    const scores = new Map<string, { hit: Hit; score: number }>();
    for (const word of words) {
      const long = [...word].length >= 3;
      const predicate = long
        ? "c.id IN (SELECT rowid FROM chunk_index WHERE chunk_index MATCH ?)"
        : "instr(c.heading || char(10) || c.text,?)>0";
      const match = '"' + word.replaceAll('"', '""') + '"';
      const order = long
        ? " (SELECT rank FROM chunk_index WHERE rowid=c.id AND chunk_index MATCH ?), "
        : "";
      const rows = db
        .prepare(
          `SELECT c.*,json_extract(r.value,'$.title') AS title ${visible} AND ${predicate} ORDER BY ${order} c.id LIMIT 24`,
        )
        .all(refs, role, ...(long ? [match, match] : [word]));
      rows.forEach((row, i) => {
        const id = "chunk-" + row.id;
        const item = scores.get(id) ?? {
          hit: {
            id,
            text: [row.heading, row.text].filter(Boolean).join("\n"),
            title: String(row.title),
            kind: "资料",
            method: "文本",
            rank: 0,
          } as Hit,
          score: 0,
        };
        item.score += 1 / (60 + i + 1);
        scores.set(id, item);
      });
    }
    const extra = db
      .prepare(
        `SELECT c.id,c.text,c.heading,json_extract(r.value,'$.title') title,a.tags,a.people,v.vector ${from} LEFT JOIN annotations a ON a.chunk=c.id AND a.castNames=? LEFT JOIN chunk_keys k ON k.chunk=c.id LEFT JOIN chunk_vectors v ON v.key=k.key AND v.model=? ${access}`,
      )
      .all(refs, castKey(work), embedModel(), role);
    const semantic: { id: string; score: number; hit: Hit }[] = [];
    for (const row of extra) {
      const id = "chunk-" + row.id;
      const hit: Hit = {
        id,
        text: [row.heading, row.text].filter(Boolean).join("\n"),
        title: String(row.title),
        kind: "资料",
        method: "文本",
        rank: 0,
      };
      const tags: string[] = [
        ...JSON.parse(String(row.tags ?? "[]")),
        ...JSON.parse(String(row.people ?? "[]")),
      ];
      if (tags.some((t) => t.trim() && query.includes(t))) {
        const prev = scores.get(id);
        scores.set(id, {
          hit: prev?.hit ?? hit,
          score: (prev?.score ?? 0) + 1 / 61,
        });
      }
      if (vector && row.vector instanceof Uint8Array) {
        const score = cosine(vector, row.vector);
        if (score > 0.32) semantic.push({ id, score, hit });
      }
    }
    const lexical = [...scores.values()].sort((a, b) => b.score - a.score);
    lexical.forEach((v, i) => (v.score = 1 / (61 + i)));
    semantic
      .sort((a, b) => b.score - a.score)
      .slice(0, 24)
      .forEach((v, i) => {
        const prev = scores.get(v.id);
        scores.set(v.id, {
          hit: { ...v.hit, method: prev ? "文本＋向量" : "向量" },
          score: (prev?.score ?? 0) + 1 / (61 + i),
        });
      });
    return {
      excluded,
      hits: [...scores.values()]
        .sort((a, b) => b.score - a.score)
        .map(({ hit }, i) => ({ ...hit, rank: i + 1 })),
    };
  }
  return { ingest, detail, search, enrich, repair };
}
