import { readFileSync } from "node:fs";
import { store } from "../lib/store";

async function main() {
  const db = store();
  try {
    const title = "合租手记 · 角色与记忆演示";
    let demo = db.list().find((v) => v.title === title);
    let rev = demo ? db.revision(demo.id) : db.create(title);
    if (!rev.work.characters.some((c) => c.id === "zhouhe")) {
      rev = db.edit(rev.id, {
        summary: "加入书店室友周禾",
        operations: [
          {
            op: "putCharacter",
            characterId: "zhouhe",
            character: {
              name: "周禾",
              persona:
                "你是周禾，在书店做陈列，与电台主播林晚合租。说话直率，会留意物件上的细节。",
            },
            opening: "你回来啦。帮我看看，窗台那只鸟是不是又转了个方向？",
          },
        ],
      });
    }
    for (const [file, visibleTo] of [
      ["合租手记", undefined],
      ["林晚的抽屉", ["lead"]],
    ] as const) {
      const source = rev.work.sources.find((s) => s.title === file);
      if (!source)
        rev = db.saveSource(
          rev.id,
          undefined,
          file,
          readFileSync("data/" + file + ".md", "utf8"),
          visibleTo ? [...visibleTo] : undefined,
        );
    }
    if (process.argv.includes("--enrich")) {
      for (const ref of rev.work.sources) {
        await db.knowledge.enrich(rev.work, ref.id);
        const d = db.knowledge.detail(rev.work, ref.id);
        console.log(
          ref.title,
          d.chunks.length + " 块",
          d.chunks.filter((c) => c.dim).length + " 个向量",
          d.chunks.filter((c) => c.tags).length + " 组关键词",
        );
        if (d.error) throw new Error(String(d.error));
      }
    }
    console.log(title, "V" + rev.number);
  } finally {
    db.close();
  }
}
main().catch((e) => {
  console.error(String(e));
  process.exitCode = 1;
});
