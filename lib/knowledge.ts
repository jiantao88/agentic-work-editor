import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import type { Work } from "./domain";

export const digest = (text: string) => createHash("sha256").update(text).digest("hex");
export type Hit = { id: string; text: string; title: string; kind: "资料" | "旧对话"; method: string; rank: number };
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
const stop = new Set(["什么", "怎么", "最近", "一个", "我们", "你们", "可以", "还是", "那个", "之前", "记得", "时候"]);
export function terms(query: string, vocabulary: string[] = []) {
  const words = [...segmenter.segment(query)].filter(s => s.isWordLike && s.segment.length >= 2 && !stop.has(s.segment)).map(s => s.segment);
  return [...new Set([...vocabulary.filter(w => w && query.includes(w)), ...words])].slice(0, 40);
}
export function splitSource(text: string) {
  const chunks: { heading: string; text: string }[] = [];
  let heading = "", buffer = "";
  function flush() {
    if (buffer.trim()) chunks.push({ heading, text: buffer.trim() });
    buffer = "";
  }
  for (const line of text.split(/\r?\n/)) {
    if (/^#{1,6}\s/.test(line)) { flush(); heading = line.replace(/^#+\s+/, ""); continue; }
    if (!line.trim()) { if (buffer.length >= 300) flush(); continue; }
    for (const sentence of line.match(/[^。！？.!?]+[。！？.!?]*|[。！？.!?]+/gu) ?? []) {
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
    CREATE TABLE IF NOT EXISTS chunks(id INTEGER PRIMARY KEY, hash TEXT NOT NULL, ordinal INTEGER NOT NULL, heading TEXT NOT NULL, text TEXT NOT NULL, UNIQUE(hash,ordinal));
    CREATE VIRTUAL TABLE IF NOT EXISTS chunk_index USING fts5(text, tokenize='trigram');
  `);
  function ingest(text: string) {
    const hash = digest(text);
    if (db.prepare("INSERT OR IGNORE INTO sources VALUES(?,?)").run(hash, text).changes) {
      const chunks = splitSource(text);
      if (!chunks.length) throw new Error("资料需要至少一段正文");
      for (const [i, c] of chunks.entries()) {
        const row = db.prepare("INSERT INTO chunks(hash,ordinal,heading,text) VALUES(?,?,?,?)").run(hash,i,c.heading,c.text);
        db.prepare("INSERT INTO chunk_index(rowid,text) VALUES(?,?)").run(row.lastInsertRowid,c.heading+"\n"+c.text);
      }
    }
    return hash;
  }
  function detail(work: Work, id: string) {
    const ref = work.sources.find(r => r.id === id);
    if (!ref) throw new Error("此版本没有这份资料");
    return { original: String(db.prepare("SELECT original FROM sources WHERE hash=?").get(ref.hash)?.original),
      chunks: db.prepare("SELECT ordinal,heading,text FROM chunks WHERE hash=? ORDER BY ordinal").all(ref.hash) };
  }
  function search(work: Work, role: string, query: string) {
    const refs = JSON.stringify(work.sources);
    const visible = `FROM json_each(?) r JOIN chunks c ON c.hash=json_extract(r.value,'$.hash')
      WHERE (json_type(r.value,'$.visibleTo') IS NULL OR ? IN (SELECT value FROM json_each(r.value,'$.visibleTo')))`;
    const excluded = Number(db.prepare(`SELECT count(*) n FROM json_each(?) r JOIN chunks c ON c.hash=json_extract(r.value,'$.hash')
      WHERE json_type(r.value,'$.visibleTo')='array' AND ? NOT IN (SELECT value FROM json_each(r.value,'$.visibleTo'))`).get(refs,role)?.n);
    const words = terms(query,[...work.characters.map(c=>c.name),...work.lore.filter(l=>!l.visibleTo || l.visibleTo.includes(role)).flatMap(l=>l.condition.keywords)]);
    const scores = new Map<string,{hit:Hit;score:number}>();
    for (const word of words) {
      const long = [...word].length >= 3;
      const predicate = long ? "c.id IN (SELECT rowid FROM chunk_index WHERE chunk_index MATCH ?)" : "instr(c.heading || c.text,?)>0";
      const match = '"'+word.replaceAll('"','""')+'"';
      const order = long ? " (SELECT rank FROM chunk_index WHERE rowid=c.id AND chunk_index MATCH ?), " : "";
      const rows = db.prepare(`SELECT c.*,json_extract(r.value,'$.title') AS title ${visible} AND ${predicate} ORDER BY ${order} c.id LIMIT 24`).all(refs,role,...(long?[match,match]:[word]));
      rows.forEach((row,i) => {
        const id = "chunk-"+row.id;
        const item = scores.get(id) ?? {hit:{ id, text:[row.heading,row.text].filter(Boolean).join("\n"), title:String(row.title),kind:"资料",method:"文本",rank:0} as Hit,score:0};
        item.score += 1/(60+i+1); scores.set(id,item);
      });
    }
    return { excluded, hits:[...scores.values()].sort((a,b)=>b.score-a.score).map(({hit},i)=>({...hit,rank:i+1})) };
  }
  return { ingest,detail,search };
}
