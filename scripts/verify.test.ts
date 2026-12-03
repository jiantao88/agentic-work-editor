import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyElement, buildContext, type Patch } from "../lib/domain";
import { Conflict, openStore } from "../lib/store";
import { examples } from "../lib/example";
import { generate } from "../lib/model";
import { Agent } from "@cursor/sdk";
import { cursorComplete } from "../lib/cursor";

test("同一会话从私信到客厅，再带着事件与状态回到原私信", () => {
  const db = openStore(":memory:");
  try {
    const versions = db.list().filter((v) => v.label.startsWith("示例 · "));
    assert.equal(versions.length, 4);
    for (const version of versions.filter((v) => v.number >= 2)) {
      const { work } = db.revision(version.id);
      const s = db.start(version.id);
      const action = (id: string) => {
        const n = db.persist(applyElement(work, s, id));
        Object.assign(s, n);
      };
      assert.throws(() => action("serve"));
      action("door");
      action("serve");
      action("back");
      assert.equal(s.pageId, "dm");
      assert.equal(s.flags.snackPlaced, true);
      assert.equal(s.messages.length, 2);
      assert.equal(s.messages[0].content, work.opening);
      assert.equal(s.messages[1].role, "event");
      assert.deepEqual(db.start(version.id).flags, {});
      assert.equal(work.pages[1].elements[0].actionId, "place_snack");
      assert.equal(
        work.pages[1].elements[0].kind,
        version.number === 2 ? "button" : "hotspot",
      );
      if (version.number === 4) {
        const hit = buildContext(work, s, "夜宵好吃吗？");
        const miss = buildContext(work, s, "直播顺利吗？");
        assert.equal(hit.matches[0].hit, true);
        assert.equal(miss.matches[0].hit, false);
        assert.ok(
          hit.messages.some((m) => m.content.includes(work.lore[0].text)),
        );
        assert.ok(
          !miss.messages.some((m) => m.content.includes(work.lore[0].text)),
        );
        assert.equal(
          buildContext(work, db.start(version.id), "夜宵").matches[0].hit,
          false,
        );
      }
    }
  } finally {
    db.close();
  }
});
test("非法引用与过期提案不会创建版本，拒绝后不能应用", () => {
  const db = openStore(":memory:");
  try {
    const v1 = db.create("验证作品");
    const invalid: Patch = {
      summary: "非法引用",
      operations: [
        {
          op: "putElement",
          pageId: "dm",
          element: {
            kind: "button",
            id: "bad",
            label: "错误",
            actionId: "absent",
          },
        },
      ],
    };
    assert.throws(() => db.proposal(v1.id, invalid), /找不到动作/);
    const a = db.proposal(v1.id, examples[0]);
    const b = db.proposal(v1.id, examples[0]);
    const v2 = db.decide(a.id, true)!;
    assert.throws(() => db.decide(b.id, true), Conflict);
    assert.equal(db.revision(v1.id).work.pages.length, 1);
    const rejected = db.proposal(v2.id, examples[1]);
    db.decide(rejected.id, false);
    assert.throws(() => db.decide(rejected.id, true), Conflict);
    const retry = db.proposal(v2.id, examples[1]);
    assert.equal(db.decide(retry.id, true)?.number, 3);
    assert.equal(db.list().filter((v) => v.workId === v1.workId).length, 3);
  } finally {
    db.close();
  }
});
test("SQLite 重开仍保留作品与会话，拒绝并发覆盖", () => {
  const dir = mkdtempSync(join(tmpdir(), "studio-"));
  const path = join(dir, "test.sqlite");
  try {
    const first = openStore(path);
    const r = first.create("持久化");
    const s = first.start(r.id);
    first.close();
    const second = openStore(path);
    try {
      assert.equal(second.revision(r.id).work.title, "持久化");
      assert.deepEqual(second.session(s.id, 0), s);
      second.persist(s);
      assert.throws(() => second.persist(s), Conflict);
    } finally {
      second.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("编辑助手将选中对象和操作格式发给模型，仅接受格式正确的提案", async (t) => {
  const db = openStore(":memory:");
  const provider = process.env.LLM_PROVIDER;
  process.env.LLM_PROVIDER = "openai-compatible";
  const url = process.env.LLM_BASE_URL;
  const model = process.env.LLM_MODEL;
  process.env.LLM_BASE_URL = "http://model.invalid/v1";
  process.env.LLM_MODEL = "contract-test";
  try {
    t.mock.method(
      globalThis,
      "fetch",
      async (endpoint: string, options: RequestInit) => {
        assert.equal(endpoint, "http://model.invalid/v1/chat/completions");
        const request = JSON.parse(String(options.body));
        assert.match(request.messages[0].content, /putElement/);
        assert.equal(
          JSON.parse(request.messages[1].content).selection,
          "page:dm",
        );
        return Response.json({
          choices: [{ message: { content: JSON.stringify(examples[0]) } }],
        });
      },
    );
    const r = db.create("契约验证");
    const patch = await generate(r.work, "page:dm", "新增客厅");
    assert.equal(db.proposal(r.id, patch).result.pages.length, 2);
  } finally {
    if (provider === undefined) delete process.env.LLM_PROVIDER;
    else process.env.LLM_PROVIDER = provider;
    if (url === undefined) delete process.env.LLM_BASE_URL;
    else process.env.LLM_BASE_URL = url;
    if (model === undefined) delete process.env.LLM_MODEL;
    else process.env.LLM_MODEL = model;
    db.close();
  }
});

test("Cursor SDK 接收当轮完整上下文，返回实际模型名并关闭本轮 Agent", async (t) => {
  const originalKey = process.env.CURSOR_API_KEY;
  process.env.CURSOR_API_KEY = "unit-test-only";
  const messages = [
    { role: "system", content: "你是林晚。" },
    { role: "user", content: "刚下播吗？" },
  ];
  let transmitted = "";
  let closed = 0;
  let rejectRun = false;
  try {
    t.mock.method(Agent, "create", async (options: { tools: unknown[] }) => {
      assert.deepEqual(options.tools, []);
      return {
        send: async (prompt: string) => {
          transmitted = prompt;
          return {
            wait: async () =>
              rejectRun
                ? {
                    status: "error",
                    error: { message: "Invalid User API Key" },
                  }
                : {
                    status: "finished",
                    result: "对呀，刚关麦。",
                    model: { id: "resolved-model" },
                  },
          };
        },
        close: () => {
          closed++;
        },
      };
    });
    const result = await cursorComplete(messages);
    assert.equal(result.sdkPrompt, transmitted);
    assert.ok(transmitted.includes(JSON.stringify(messages)));
    assert.equal(result.model, "resolved-model");
    assert.equal(result.content, "对呀，刚关麦。");
    rejectRun = true;
    await assert.rejects(cursorComplete(messages), /鉴权失败/);
    assert.equal(closed, 2);
  } finally {
    if (originalKey === undefined) delete process.env.CURSOR_API_KEY;
    else process.env.CURSOR_API_KEY = originalKey;
  }
});

test("空库默认打开实录最终版，旧版可试玩且可以从最终版继续编辑", () => {
  const db = openStore(":memory:");
  try {
    const versions = db.list();
    const final = db.revision(versions[0].id);
    assert.equal(final.work.title, "我的合租室友是主播 · 下播之后");
    const recorded = versions.filter((v) => v.workId === final.workId);
    assert.deepEqual(
      recorded.map((v) => v.number),
      [5, 4, 3, 2, 1],
    );
    for (const version of recorded) {
      const work = db.revision(version.id).work;
      let s = db.start(version.id);
      if (version.number === 1) {
        assert.equal(work.pages.length, 1);
        continue;
      }
      const entry = work.pages[0].elements[0];
      s = applyElement(work, s, entry.id);
      const room = work.pages.find((page) => page.id === s.pageId)!;
      const trigger = room.elements.find(
        (element) => element.actionId === "placeSnack",
      )!;
      assert.equal(trigger.kind, version.number === 2 ? "button" : "hotspot");
      s = applyElement(work, s, trigger.id);
      s = applyElement(
        work,
        s,
        room.elements.find((e) => e.actionId === "backDm")!.id,
      );
      assert.equal(s.pageId, work.startPageId);
      assert.equal(s.flags.snackPlaced, true);
      assert.equal(
        buildContext(work, s, "夜宵").matches.some((m) => m.hit),
        version.number === 5,
      );
      assert.equal(
        buildContext(work, s, "今天直播顺利吗").matches.some((m) => m.hit),
        false,
      );
    }
    const entry = { ...final.work.lore[0], title: "编辑验证" };
    const next = db.edit(final.id, {
      summary: "修改条目",
      operations: [{ op: "putLore", entry }],
    });
    assert.equal(next.number, 6);
    assert.equal(next.work.lore[0].title, entry.title);
    assert.equal(db.revision(final.id).work.lore[0].title, "下播后的口味");
    const recast = db.edit(next.id, {
      summary: "修改角色与开场",
      operations: [
        {
          op: "putCharacter",
          character: { ...final.work.character, name: "林小晚" },
          opening: "还没睡？",
        },
      ],
    });
    assert.equal(recast.work.character.name, "林小晚");
    assert.equal(db.start(recast.id).messages[0].content, "还没睡？");
    assert.equal(db.start(final.id).messages[0].content, final.work.opening);
  } finally {
    db.close();
  }
});
