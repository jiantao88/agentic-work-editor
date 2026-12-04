// Run with node --env-file=.env.local --import tsx scripts/recall-experiment.ts
import { openStore } from "../lib/store";
import { converse, retrieve } from "../lib/conversation";
import { complete } from "../lib/model";
import { embedModel } from "../lib/embedding";
import { writeFileSync } from "node:fs";
async function main() {
  const db = openStore(":memory:");
  try {
    const rev = db.create("旧事回忆实验");
    let s = db.start(rev.id);
    function exchange(user: string, assistant: string) {
      s.messages.push(
        { role: "user", content: user },
        { role: "assistant", content: assistant },
      );
      s = db.persist(s);
    }
    exchange("我们给黄铜罗盘起的暗语是柚青七号。", "记下这个暗语了。");
    for (let i = 0; i < 42; i++)
      exchange(
        "第" +
          (i + 1) +
          "张寄存凭据是在老地方收到的。我把写着字的纸取出来晾干，收回当天的登记簿。",
        "老地方寄存凭据上的字要看原件，这张的记录收好了。",
      );
    exchange(
      "老地方那份特殊凭据上写的是我们给黄铜罗盘起的暗语。别和日常登记混了。",
      "好，我知道你说的是哪里。",
    );
    // Precompute historical vectors as the production background task does.
    await db.history.indexMessages(s.id);
    await db.history.indexMessages(s.id);
    const input = "老地方那份寄存凭据上，到底写着哪几个字？";
    const times: number[] = [];
    for (let i = 0; i < 7; i++) {
      const t = performance.now();
      await retrieve(db, rev.work, s, input);
      times.push(Math.round(performance.now() - t));
    }
    const calls: { model: string; output: string; hadAnswer: boolean }[] = [];
    const next = await converse(db, rev.work, s, input, async (messages) => {
      const r = await complete(messages);
      calls.push({
        model: r.model,
        output: r.content,
        hadAnswer: messages.some((m) => m.content.includes("柚青七号")),
      });
      return r;
    });
    const turn = next.turns.at(-1)!;
    const record = {
      input,
      calls,
      embedding: embedModel(),
      query: turn.recall?.query ?? null,
      results: turn.recall?.hits.slice(0, 4),
      timings: turn.context.ledger.timings,
      retrievalMs: times,
      medianMs: [...times].sort((a, b) => a - b)[3],
      answered: turn.reply.includes("柚青七号"),
      recalled: !!turn.recall,
    };
    writeFileSync(
      "docs/walkthrough/recall.json",
      JSON.stringify(record, null, 2) + "\n",
    );
    console.log(JSON.stringify(record, null, 2));
    if (
      !record.answered ||
      !record.recalled ||
      calls[0].hadAnswer ||
      record.medianMs > 500
    )
      process.exitCode = 1;
  } finally {
    db.close();
  }
}
main().catch((e) => {
  console.error(String(e));
  process.exitCode = 1;
});
