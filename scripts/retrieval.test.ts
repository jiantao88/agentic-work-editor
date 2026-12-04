import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "../lib/store";
import { buildContext } from "../lib/domain";
import { converse } from "../lib/conversation";

delete process.env.EMBED_BASE_URL;
type Store = ReturnType<typeof openStore>;
function cast(db: Store) {
  const v1 = db.create("资料和记忆验收");
  return db.edit(v1.id, {
    summary: "加入周禾",
    operations: [
      {
        op: "putCharacter",
        characterId: "zhou",
        character: { name: "周禾", persona: "我是室友。" },
        opening: "刚回来？",
      },
    ],
  });
}
const fake = async () => ({ model: "fixture", content: "好，听到了。" });
test("三万字立即可查、两字和人名、快照与角色隔离，重试复用块向量", async (t) => {
  const db = openStore(":memory:");
  try {
    const rev = cast(db),
      text =
        "# 旧街\n" +
        ("穿过长街才能看见钟楼。".repeat(28) + "\n\n").repeat(110) +
        "\n# 收件人\n周禾的饭团放在三角盒里。";
    const next = db.saveSource(rev.id, undefined, "手记", text);
    const secret = db.saveSource(
      next.id,
      undefined,
      "抽屉",
      "欠房租的那张纸上写着青色石榴。",
      ["lead"],
    );
    const ref = next.work.sources[0];
    assert.ok(text.length >= 30000);
    assert.ok(
      db.knowledge
        .search(next.work, "zhou", "饭团")
        .hits[0].text.includes("三角盒"),
    );
    assert.ok(db.knowledge.search(next.work, "zhou", "周禾").hits.length);
    assert.ok(db.knowledge.search(next.work, "zhou", "钟楼").hits.length);
    const privateResult = db.knowledge.search(secret.work, "zhou", "房租");
    assert.equal(privateResult.excluded, 1);
    assert.deepEqual(privateResult.hits, []);
    assert.ok(db.knowledge.search(secret.work, "lead", "房租").hits.length);
    assert.equal(db.revision(rev.id).work.sources.length, 0);
    assert.equal(
      db.knowledge.detail(db.revision(next.id).work, ref.id).original,
      text,
    );
    const source = db.saveSource(
      secret.id,
      undefined,
      "小记",
      "# 岸边\n码头边留了一把铜钥匙。\n# 邻居\n住在对面的表妹收集贝壳。",
    );
    const id = source.work.sources.at(-1)!.id;
    process.env.EMBED_BASE_URL = "https://fixture.invalid/v1";
    process.env.EMBED_MODEL = "test";
    let embedded = 0;
    t.mock.method(
      globalThis,
      "fetch",
      async (_url: unknown, init: RequestInit) => {
        const batch: string[] = JSON.parse(String(init.body)).input;
        embedded += batch.length;
        return Response.json({
          data: batch.map((s, index) => ({
            index,
            embedding: s.includes("钥匙") ? [1, 0] : [0, 1],
          })),
        });
      },
    );
    const annotate = async (messages: { role: string; content: string }[]) => ({
      model: "fixture",
      content: JSON.stringify(
        JSON.parse(messages[1].content).texts.map(() => ({
          tags: ["青铜器"],
          people: [],
        })),
      ),
    });
    await db.knowledge.enrich(source.work, id, annotate);
    assert.equal(embedded, 2);
    assert.ok(
      db.knowledge
        .search(source.work, "lead", "海岸边", new Float32Array([1, 0]))
        .hits.some((h) => h.method.includes("向量")),
    );
    assert.ok(db.knowledge.search(source.work, "lead", "青铜器").hits.length);
    const updated = db.saveSource(
      source.id,
      id,
      "小记",
      db.knowledge.detail(source.work, id).original + "另外还有一只木碗。",
    );
    await db.knowledge.enrich(updated.work, id, annotate);
    assert.equal(embedded, 3);
    assert.equal(
      db.knowledge.detail(updated.work, id).chunks.filter((c) => c.dim).length,
      2,
    );
  } finally {
    delete process.env.EMBED_BASE_URL;
    delete process.env.EMBED_MODEL;
    db.close();
  }
});
test("两百轮在预算以内，第五轮细节在最后一轮返回；回忆最多调用一次", async () => {
  const db = openStore(":memory:");
  try {
    const rev = cast(db);
    let s = db.start(rev.id);
    let calls = 0;
    for (let i = 1; i <= 200; i++) {
      const input =
        i === 5
          ? "纸鸢的暗号叫金盏四号"
          : i === 200
            ? "还记得纸鸢的暗号吗？"
            : "第" + i + "天照常给窗台浇水。";
      s = await converse(db, rev.work, s, input, async (messages) => {
        if (i === 200 && ++calls === 1)
          return { model: "fixture", content: '{"recall":"纸鸢 暗号"}' };
        if (i === 200)
          assert.ok(messages.some((m) => m.content.includes("金盏四号")));
        return fake();
      });
      const c = s.turns.at(-1)!.context,
        used = c.messages.reduce((a, m) => a + m.content.length, 0);
      assert.ok(used <= c.ledger.budget);
      assert.equal(
        used,
        Object.values(c.ledger.usage).reduce((a, b) => a + b, 0),
      );
    }
    assert.equal(calls, 2);
    assert.equal(db.history.read(s.id).length, 401);
    await db.history.maintain(s.id, async () => ({
      model: "fixture",
      content: "玩家每天照看窗台。",
    }));
    assert.ok(db.history.summary(s.id).includes("窗台"));
    assert.ok(
      s.turns.at(-1)?.recall?.hits.some((h) => h.text.includes("金盏四号")),
    );
  } finally {
    db.close();
  }
});
test("玩家、角色、作品、新局分离，六条消息的事实来源与用户编辑", async () => {
  const db = openStore(":memory:");
  try {
    const rev = cast(db),
      player = db.memory.newPlayer();
    let s = db.start(rev.id, "lead", player);
    const bob = db.start(rev.id, "zhou", player),
      fresh = db.start(rev.id, "lead", player, true);
    for (const input of ["我喜欢青梅。", "晚上好", "明天见"])
      s = await converse(db, rev.work, s, input, fake);
    const source = s.messages[1].id!;
    let calls = 0;
    await db.memory.extract(s.id, async () => ({
      model: "fixture",
      content:
        ++calls === 1
          ? "bad"
          : JSON.stringify([
              { op: "add", kind: "偏好", text: "喜欢青梅", sources: [source] },
            ]),
    }));
    assert.equal(calls, 2);
    db.memory.pin(s.id, source);
    const list = db.memory.list(db.memory.scope(s.id));
    assert.equal(list.length, 2);
    const fact = list.find((m) => m.kind === "偏好")!;
    assert.deepEqual(fact.sources, [source]);
    assert.throws(() => db.memory.scope(s.id, db.memory.newPlayer()));
    for (const other of [
      bob,
      fresh,
      db.start(rev.id, "lead", db.memory.newPlayer()),
      db.start(db.create("另一作品").id, "lead", player),
    ])
      assert.deepEqual(db.memory.items(other.id, "青梅"), []);
    const continued = db.start(rev.id, "lead", player);
    assert.equal(db.memory.items(continued.id, "青梅").length, 2);
    db.memory.edit(s.id, fact.id, "喜欢乌梅", false);
    assert.equal(
      db.memory.items(s.id, "乌梅").some((m) => m.id === fact.id),
      false,
    );
  } finally {
    db.close();
  }
});
test("删除清除消息、FTS、派生事实、摘要、诊断、磁盘和 WAL，维持其他角色数据", async () => {
  const dir = mkdtempSync(join(tmpdir(), "studio-erasure-")),
    file = join(dir, "test.sqlite");
  const db = openStore(file);
  try {
    const rev = cast(db),
      player = db.memory.newPlayer();
    let s = db.start(rev.id, "lead", player);
    const other = db.start(rev.id, "zhou", player);
    const marker = "UniqueErasureMarkerQFK778";
    s = await converse(db, rev.work, s, marker, fake);
    const id = s.messages[1].id!;
    db.memory.pin(s.id, id);
    for (let i = 0; i < 12; i++)
      s = await converse(db, rev.work, s, "傍晚好" + i, fake);
    await db.history.maintain(s.id, async () => ({
      model: "fixture",
      content: "旧事 " + marker,
    }));
    await db.memory.extract(s.id, async (messages) => ({
      model: "fixture",
      content: messages[1].content.includes(marker)
        ? JSON.stringify([
            { op: "add", kind: "约定", text: marker, sources: [id] },
          ])
        : "[]",
    }));
    const oldEpoch = db.epoch(s.id);
    db.privacy.remove(s.id, s.sequence, player, { kind: "turn", message: id });
    s = db.session(s.id, s.sequence + 1);
    assert.notEqual(db.epoch(s.id), oldEpoch);
    assert.ok(s.turns.some((t) => t.redacted));
    assert.equal(JSON.stringify(s).includes(marker), false);
    assert.equal(db.history.summary(s.id), "");
    assert.equal(db.memory.list(db.memory.scope(s.id)).length, 0);
    const inspect = new DatabaseSync(file);
    try {
      for (const { name } of inspect
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all()) {
        for (const row of inspect
          .prepare('SELECT * FROM "' + String(name).replaceAll('"', '""') + '"')
          .iterate()) {
          assert.ok(
            !JSON.stringify(row, (_, v) =>
              typeof v === "bigint" ? String(v) : v,
            ).includes(marker),
            String(name),
          );
        }
      }
      assert.equal(
        inspect
          .prepare(
            "SELECT count(*) n FROM message_index WHERE message_index MATCH ?",
          )
          .get(marker)?.n,
        0,
      );
      for (const name of readdirSync(dir))
        assert.ok(
          !readFileSync(join(dir, name)).includes(Buffer.from(marker)),
          name,
        );
    } finally {
      inspect.close();
    }
    const pin = s.messages[1];
    db.memory.pin(s.id, pin.id!);
    const item = db.memory.list(db.memory.scope(s.id))[0];
    db.privacy.remove(s.id, s.sequence, player, {
      kind: "memory",
      id: item.id,
    });
    s = db.session(s.id, s.sequence + 1);
    assert.ok(s.messages.some((m) => m.id === pin.id));
    db.privacy.remove(s.id, s.sequence, player, { kind: "character" });
    assert.throws(() => db.session(s.id, s.sequence));
    assert.ok(db.session(other.id, other.sequence));
    assert.ok(db.memory.exists(player));
    db.privacy.remove(other.id, other.sequence, player, { kind: "player" });
    assert.equal(db.memory.exists(player), false);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("旧 SQLite JSON 迁移只执行一次，保留事件、消息及其回合", () => {
  const dir = mkdtempSync(join(tmpdir(), "studio-legacy-")),
    file = join(dir, "db");
  try {
    const db = openStore(file),
      rev = cast(db);
    db.close();
    const raw = new DatabaseSync(file);
    const s = {
      id: "legacy",
      sequence: 2,
      revisionId: rev.id,
      pageId: "dm",
      flags: {},
      messages: [
        { role: "assistant", content: "开场" },
        { role: "user", content: "问题" },
        { role: "assistant", content: "答复" },
      ],
      turns: [],
    };
    raw
      .prepare("INSERT INTO sessions VALUES(?,2,?)")
      .run(s.id, JSON.stringify(s));
    raw.close();
    for (let i = 0; i < 2; i++) {
      const reopened = openStore(file);
      try {
        assert.deepEqual(
          reopened.session(s.id, 2).messages.map((m) => m.content),
          s.messages.map((m) => m.content),
        );
      } finally {
        reopened.close();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("较长对话保留最近六条的节选、钉住消息和真实预算数字", async () => {
  const db = openStore(":memory:");
  try {
    const rev = cast(db),
      s = db.start(rev.id),
      text = "不可丢失的便签";
    for (let i = 0; i < 10; i++)
      s.messages.push({
        role: i % 2 ? "assistant" : "user",
        content: "长句" + i + "。".repeat(2000),
      });
    const c = buildContext(rev.work, s, "再说一遍", {
      budget: 1800,
      memories: [
        {
          id: "pin",
          title: "钉住",
          kind: "钉住",
          method: "指定",
          rank: 1,
          text,
        },
      ],
    });
    assert.equal(c.messages.length, 8);
    assert.ok(c.messages[0].content.includes(text));
    assert.equal(c.messages.at(-1)?.content, "再说一遍");
    assert.ok(c.messages.reduce((n, m) => n + m.content.length, 0) <= 1800);
  } finally {
    db.close();
  }
});
test("修改私密规则保留角色范围，明确公开后另一角色才能命中", () => {
  const db = openStore(":memory:");
  try {
    const base = cast(db),
      entry = {
        id: "secret",
        title: "车票",
        condition: { keywords: ["灰信封"] },
        text: "欠款收据",
      };
    const a = db.edit(base.id, {
      summary: "私密条目",
      operations: [{ op: "putLore", entry: { ...entry, visibleTo: ["lead"] } }],
    });
    const b = db.edit(a.id, {
      summary: "改文案",
      operations: [{ op: "putLore", entry: { ...entry, text: "票根" } }],
    });
    assert.equal(db.roleWork(b.id, "zhou").lore.length, 0);
    const c = db.edit(b.id, {
      summary: "公开",
      operations: [{ op: "putLore", entry: { ...entry, visibleTo: null } }],
    });
    assert.equal(db.roleWork(c.id, "zhou").lore.length, 1);
  } finally {
    db.close();
  }
});
test("删除期间返回的模型、摘要和提取结果无法恢复已清理正文", async () => {
  const db = openStore(":memory:");
  try {
    const rev = cast(db),
      player = db.memory.newPlayer();
    let s = db.start(rev.id, "lead", player);
    for (let i = 0; i < 12; i++)
      s = await converse(
        db,
        rev.work,
        s,
        i ? "寻常问候" : "迟到的旧秘密",
        fake,
      );
    let release!: () => void;
    const barrier = new Promise<void>((r) => (release = r));
    let entered = 0;
    let started!: () => void;
    const allStarted = new Promise<void>((r) => (started = r));
    async function wait() {
      if (++entered === 3) started();
      await barrier;
    }
    const replyCountBefore = s.messages.length;
    const reply = converse(db, rev.work, s, "再讲一次", async () => {
      await wait();
      return fake();
    });
    const roll = db.history.maintain(s.id, async () => {
      await wait();
      return { model: "fixture", content: "迟到的旧秘密" };
    });
    const extract = db.memory.extract(s.id, async () => {
      await wait();
      return {
        model: "fixture",
        content: JSON.stringify([
          {
            op: "add",
            kind: "偏好",
            text: "迟到的旧秘密",
            sources: [s.messages[1].id],
          },
        ]),
      };
    });
    await allStarted;
    const removed = db.privacy.remove(s.id, s.sequence, player, {
      kind: "turn",
      message: s.messages[1].id!,
    });
    assert.equal(removed.checkpointBusy, false);
    release();
    await Promise.all([assert.rejects(reply), roll, extract]);
    assert.equal(s.messages.length, replyCountBefore);
    assert.equal(db.history.summary(s.id), "");
    assert.equal(db.memory.list(db.memory.scope(s.id)).length, 0);
    assert.equal(
      JSON.stringify(db.session(s.id, s.sequence + 1)).includes("迟到的旧秘密"),
      false,
    );
  } finally {
    db.close();
  }
});

test("主动回忆合并长期记忆；空标签不误命中且短词不跨标题正文边界", async () => {
  const db = openStore(":memory:");
  try {
    const rev = cast(db),
      player = db.memory.newPlayer();
    const withSource = db.saveSource(
      rev.id,
      undefined,
      "边界测试",
      "# 夜海\n苔藓长在石阶边。",
    );
    const sourceId = withSource.work.sources[0].id;
    assert.deepEqual(
      db.knowledge.search(withSource.work, "lead", "海苔").hits,
      [],
    );
    await db.knowledge.enrich(withSource.work, sourceId, async () => ({
      model: "fixture",
      content: JSON.stringify([{ tags: [""], people: [] }]),
    }));
    assert.ok(db.knowledge.detail(withSource.work, sourceId).error);
    assert.deepEqual(
      db.knowledge.search(withSource.work, "lead", "毫不相干的词").hits,
      [],
    );
    let s = db.start(withSource.id, "lead", player);
    for (let i = 0; i < 11; i++)
      s = await converse(
        db,
        withSource.work,
        s,
        i === 0 ? "我最喜欢薄荷糖。" : "今天天气不错" + i,
        fake,
      );
    const sourceMsg = s.messages[1].id!;
    await db.memory.extract(s.id, async (messages) => ({
      model: "fixture",
      content: messages[1].content.includes("薄荷糖")
        ? JSON.stringify([
            {
              op: "add",
              kind: "偏好",
              text: "最喜欢薄荷糖",
              sources: [sourceMsg],
            },
          ])
        : "[]",
    }));
    let calls = 0;
    s = await converse(
      db,
      withSource.work,
      s,
      "柜子里那种清凉零食是什么？",
      async (messages) => {
        if (++calls === 1)
          return { model: "fixture", content: '{"recall":"薄荷糖"}' };
        assert.ok(messages[0].content.includes("最喜欢薄荷糖"));
        return { model: "fixture", content: "是你喜欢的薄荷糖。" };
      },
    );
    assert.equal(calls, 2);
    assert.ok(s.turns.at(-1)!.reply.includes("薄荷糖"));
  } finally {
    db.close();
  }
});

test("记忆提取连续格式失败后跳过坏批次，数字边界不误伤长编号，roleWork 默认回退首角色", async () => {
  const db = openStore(":memory:");
  try {
    const rev = cast(db),
      player = db.memory.newPlayer();
    let s = db.start(rev.id, "lead", player);
    for (let i = 0; i < 6; i++)
      s = await converse(
        db,
        rev.work,
        s,
        i === 4 ? "我的游戏编号是 13800138000999，约好周末见" : "普通闲聊" + i,
        fake,
      );
    await db.memory.extract(s.id, async () => ({
      model: "fixture",
      content: "not-json",
    }));
    await db.memory.extract(s.id, async (messages) => {
      if (messages[1].content.includes("普通闲聊0"))
        return { model: "fixture", content: "still-bad" };
      const batch = JSON.parse(messages[1].content).messages as {
        id: number;
        role: string;
        content: string;
      }[];
      const msg = batch.find(
        (m) => m.role === "user" && m.content.includes("13800138000999"),
      )!;
      return {
        model: "fixture",
        content: JSON.stringify([
          {
            op: "add",
            kind: "约定",
            text: "编号 13800138000999 周末见",
            sources: [msg.id],
          },
          {
            op: "add",
            kind: "约定",
            text: "手机号 13800138000",
            sources: [msg.id],
          },
        ]),
      };
    });
    const list = db.memory.list(db.memory.scope(s.id));
    assert.equal(list.length, 1);
    assert.ok(list[0].text.includes("13800138000999"));
    assert.equal(db.roleWork(rev.id).characters[0].id, "lead");
  } finally {
    db.close();
  }
});
