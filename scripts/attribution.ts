import { writeFileSync } from "node:fs";
import {
  applyElement,
  buildContext,
  validate,
  type Session,
  type Work,
} from "../lib/domain";
import { complete } from "../lib/model";
import recorded from "../data/recorded-work.json";

const RUNS = Number(process.env.RUNS || 5);

function before(work: Work, session: Session, input: string) {
  return [
    {
      role: "system",
      content: [
        work.character.persona,
        "用角色的口吻以简短中文私信回复。",
        "当前状态 " + JSON.stringify(session.flags),
      ].join("\n"),
    },
    ...session.messages.map((m) =>
      m.role === "event"
        ? { role: "system", content: "场景事件：" + m.content }
        : m,
    ),
    { role: "user", content: input },
  ];
}

function placed(number: number, history: Session["messages"]) {
  const revision = recorded.revisions.find((r) => r.number === number)!;
  const work = validate(revision.work);
  let s: Session = {
    id: "experiment",
    revisionId: revision.id,
    pageId: work.startPageId,
    flags: {},
    messages: [{ role: "assistant", content: work.opening }, ...history],
    turns: [],
    sequence: 0,
  };
  s = applyElement(work, s, work.pages[0].elements[0].id);
  const room = work.pages.find((p) => p.id === s.pageId)!;
  for (const action of ["placeSnack", "backDm"])
    s = applyElement(work, s, room.elements.find((e) => e.actionId === action)!.id);
  return { work, session: s };
}

const cases = [
  {
    name: "V3 片尾歌之后问茶几旁的动静",
    ...placed(3, [
      { role: "user", content: "今晚片尾那首歌，我听到了。" },
      {
        role: "assistant",
        content:
          "听到了就好。那首是我自己挑的，放得很轻，还怕没人听到最后。你醒着的话，我去把客厅灯调暗一点。",
      },
    ]),
    input: "刚才茶几旁的动静听到了吗？",
  },
  {
    name: "V5 放下夜宵后问直播",
    ...placed(5, []),
    input: "今天直播顺利吗？",
  },
];

const claimsSelf = /是我[。，！]|是我(放|搁|买|留)|刚把夜宵(放|搁)|给你留|夜宵(放|搁|在)茶几上了?[，,](你|饿)/;
const creditsPlayer = /是你|你放|你.{0,4}留的|留给我|给我的|谢/;

async function main() {
  const jobs = cases.flatMap((c) =>
    (["before", "after"] as const).flatMap((variant) =>
      Array.from({ length: RUNS }, (_, run) => ({ c, variant, run })),
    ),
  );
  const results: {
    case: string;
    variant: "before" | "after";
    run: number;
    model: string;
    reply: string;
    claimsSelf: boolean;
    creditsPlayer: boolean;
  }[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < jobs.length) {
        const { c, variant, run } = jobs[next++];
        const messages =
          variant === "before"
            ? before(c.work, c.session, c.input)
            : buildContext(c.work, c.session, c.input).messages;
        const reply = await complete(messages);
        results.push({
          case: c.name,
          variant,
          run,
          model: reply.model,
          reply: reply.content,
          claimsSelf: claimsSelf.test(reply.content),
          creditsPlayer: creditsPlayer.test(reply.content),
        });
        console.log(variant, c.name, run, results.at(-1)!.claimsSelf ? "✗" : "✓", reply.content);
      }
    }),
  );
  results.sort((a, b) =>
    (a.case + a.variant + a.run).localeCompare(b.case + b.variant + b.run),
  );
  const count = (name: string, variant: string, key: "claimsSelf" | "creditsPlayer") =>
    results.filter((r) => r.case === name && r.variant === variant && r[key]).length + "/" + RUNS;
  const summary = cases.map((c) => ({
    case: c.name,
    input: c.input,
    beforeClaimsSelf: count(c.name, "before", "claimsSelf"),
    afterClaimsSelf: count(c.name, "after", "claimsSelf"),
    beforeCreditsPlayer: count(c.name, "before", "creditsPlayer"),
    afterCreditsPlayer: count(c.name, "after", "creditsPlayer"),
  }));
  console.table(summary);
  writeFileSync(
    "docs/walkthrough/attribution.json",
    JSON.stringify(
      {
        ranAt: new Date().toISOString(),
        rule: {
          claimsSelf: "林晚说夜宵是她放的：" + claimsSelf.source,
          creditsPlayer: "林晚认出是玩家放的：" + creditsPlayer.source,
        },
        summary,
        results,
      },
      null,
      2,
    ) + "\n",
  );
}

void main();
