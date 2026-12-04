import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyElement,
  applyPatch,
  buildContext,
  HISTORY_LIMIT,
  outsideSelection,
  upgradePatch,
  upgradeWork,
  validate,
  type Patch,
} from "../lib/domain";
import { Conflict, openStore } from "../lib/store";
import { examples } from "../lib/example";
import { generate, GenerationError, modelStatus } from "../lib/model";
import { placeSpot } from "../app/scene";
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
    const { patch, attempts } = await generate(r.work, "page:dm", "新增客厅");
    assert.equal(attempts.length, 1);
    assert.equal(db.proposal(r.id, patch).result?.pages.length, 2);
  } finally {
    restore();
    db.close();
  }
  function restore() {
    if (provider === undefined) delete process.env.LLM_PROVIDER;
    else process.env.LLM_PROVIDER = provider;
    if (url === undefined) delete process.env.LLM_BASE_URL;
    else process.env.LLM_BASE_URL = url;
    if (model === undefined) delete process.env.LLM_MODEL;
    else process.env.LLM_MODEL = model;
  }
});

function fakeModel(t: { mock: { method: Function } }, replies: string[]) {
  const saved = ["LLM_PROVIDER", "LLM_BASE_URL", "LLM_MODEL"].map(
    (k) => [k, process.env[k]] as const,
  );
  process.env.LLM_PROVIDER = "openai-compatible";
  process.env.LLM_BASE_URL = "http://model.invalid/v1";
  process.env.LLM_MODEL = "contract-test";
  const requests: { role: string; content: string }[][] = [];
  t.mock.method(globalThis, "fetch", async (_: string, options: RequestInit) => {
    requests.push(JSON.parse(String(options.body)).messages);
    return Response.json({
      choices: [{ message: { content: replies[requests.length - 1] } }],
    });
  });
  return {
    requests,
    restore() {
      for (const [k, v] of saved)
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    },
  };
}

test("编辑助手把校验错误回传给模型自动重写，三次都不合格才报错", async (t) => {
  const db = openStore(":memory:");
  const broken = structuredClone(examples[0]);
  const page = broken.operations[0];
  if (page.op === "putPage") page.page.backdrop = undefined;
  const model = fakeModel(t, [
    "我来帮你加客厅：",
    JSON.stringify(broken),
    JSON.stringify(examples[0]),
  ]);
  try {
    const r = db.create("自我修正");
    const { patch, attempts } = await generate(r.work, "page:dm", "新增客厅");
    assert.equal(patch.summary, examples[0].summary);
    assert.deepEqual(
      attempts.map((a) => !!a.error),
      [true, true, false],
    );
    assert.match(attempts[0].error!, /JSON/);
    assert.match(attempts[1].error!, /缺少背景图/);
    const retry = model.requests[2];
    assert.equal(retry.at(-2)?.role, "assistant");
    assert.match(retry.at(-1)!.content, /缺少背景图/);

    model.requests.length = 0;
    t.mock.restoreAll();
    fakeModel(t, ["不行", "还是不行", "{}"]);
    await assert.rejects(generate(r.work, "page:dm", "新增客厅"), (e) => {
      assert.ok(e instanceof GenerationError);
      assert.equal(e.attempts.length, 3);
      return true;
    });
  } finally {
    model.restore();
    db.close();
  }
});

test("修改建议存在库里：重开后还在，中断的生成标记失败，重新生成会替代旧的", () => {
  const dir = mkdtempSync(join(tmpdir(), "studio-"));
  const path = join(dir, "test.sqlite");
  try {
    const first = openStore(path);
    const r = first.create("任务状态");
    const ready = first.startProposal(r.id, "加客厅", "page:dm");
    first.finishProposal(ready, examples[0], [
      { model: "m", output: "x", error: "不是合法的 JSON" },
      { model: "m", output: JSON.stringify(examples[0]) },
    ]);
    const interrupted = first.startProposal(r.id, "加阳台", "page:dm");
    first.close();

    const second = openStore(path);
    try {
      const list = second.proposals(r.workId);
      assert.deepEqual(
        list.map((p) => [p.instruction, p.status]),
        [
          ["加客厅", "pending"],
          ["加阳台", "failed"],
        ],
      );
      assert.equal(list[0].attempts.length, 2);
      assert.equal(list[0].result?.pages.length, 2);
      assert.match(list[1].error!, /服务重启/);
      second.supersede(interrupted);
      assert.equal(second.getProposal(interrupted).status, "superseded");
      const v2 = second.decide(ready, true)!;
      assert.equal(second.getProposal(ready).status, "accepted");
      assert.equal(second.getProposal(ready).appliedNumber, v2.number);
      assert.throws(() => second.decide(ready, false), Conflict);
    } finally {
      second.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("修改超出选中对象时列出被波及的已有对象", () => {
  const db = openStore(":memory:");
  try {
    const v1 = db.create("范围");
    const v2 = db.decide(db.proposal(v1.id, examples[0]).id, true)!;
    const work = v2.work;
    assert.deepEqual(outsideSelection(work, "page:living", examples[1]), []);
    assert.deepEqual(outsideSelection(work, "page:dm", examples[1]), [
      "页面「深夜客厅」",
    ]);
    const recast: Patch = {
      summary: "改名",
      operations: [
        { op: "putCharacter", character: work.character, opening: "嗨" },
      ],
    };
    assert.deepEqual(outsideSelection(work, "page:dm", recast), ["角色与开场"]);
    assert.deepEqual(outsideSelection(work, "character", recast), []);
    assert.deepEqual(
      db.proposal(v2.id, recast, "page:dm").outside,
      ["角色与开场"],
    );
  } finally {
    db.close();
  }
});

test("世界书支持多个关键词和回看最近几句，对话记录只带最近 20 条", () => {
  const db = openStore(":memory:");
  try {
    const versions = db.list().filter((v) => v.label.startsWith("示例 · "));
    const { work } = db.revision(versions[0].id);
    work.lore[0].condition = {
      keywords: ["夜宵", "饭团"],
      depth: 3,
      flag: "snackPlaced",
    };
    let s = db.start(versions[0].id);
    for (const id of ["door", "serve", "back"]) s = applyElement(work, s, id);
    assert.equal(buildContext(work, s, "饭团还热吗").matches[0].keyword, "饭团");
    s.messages.push(
      { role: "user", content: "夜宵放好了" },
      { role: "assistant", content: "嗯" },
      { role: "user", content: "今天几点睡" },
      { role: "assistant", content: "一会儿" },
    );
    const recent = buildContext(work, s, "晚安");
    assert.equal(recent.matches[0].hit, true);
    assert.equal(recent.matches[0].keyword, "夜宵");
    s.messages.push({ role: "user", content: "明天见" });
    assert.equal(buildContext(work, s, "晚安").matches[0].hit, false);

    for (let i = 0; i < 30; i++)
      s.messages.push({ role: i % 2 ? "assistant" : "user", content: "第" + i + "句" });
    const long = buildContext(work, s, "还在吗");
    assert.equal(long.messages.length, 1 + HISTORY_LIMIT + 1);
    assert.equal(long.omitted, s.messages.length - HISTORY_LIMIT);
    assert.equal(long.messages.at(-2)?.content, "第29句");
  } finally {
    db.close();
  }
});

test("场景事件以玩家视角写进上下文，不会被当成角色自己做的事", () => {
  const db = openStore(":memory:");
  try {
    const versions = db.list().filter((v) => v.label.startsWith("示例 · "));
    const { work } = db.revision(versions[0].id);
    let s = db.start(versions[0].id);
    for (const id of ["door", "serve", "back"]) s = applyElement(work, s, id);
    const { messages } = buildContext(work, s, "看到了吗");
    assert.match(messages[0].content, /场景事件.*是玩家.*不是林晚/);
    const event = messages.find((m) => m.content.includes("你把夜宵放在了茶几上"))!;
    assert.equal(event.role, "system");
    assert.match(event.content, /^场景事件：玩家（不是林晚）/);
  } finally {
    db.close();
  }
});

test("新增场景只需要数据和一张图：阳台场景不改代码即可试玩", () => {
  const db = openStore(":memory:");
  try {
    const versions = db.list().filter((v) => v.label.startsWith("示例 · "));
    const balcony: Patch = {
      summary: "加入阳台",
      operations: [
        {
          op: "putPage",
          page: {
            id: "balcony",
            title: "阳台",
            layout: "scene",
            backdrop: "/art/balcony.webp",
            regions: [{ id: "railing", label: "栏杆", x: 30, y: 60 }],
            elements: [
              { id: "lean", kind: "hotspot", region: "railing", label: "靠着栏杆", actionId: "lean" },
              { id: "in", kind: "button", label: "回到私信", actionId: "return_dm" },
            ],
          },
        },
        {
          op: "putAction",
          action: {
            id: "to_balcony",
            label: "去阳台",
            effects: [{ kind: "navigate", pageId: "balcony" }],
          },
        },
        {
          op: "putAction",
          action: {
            id: "lean",
            label: "靠着栏杆",
            effects: [{ kind: "event", text: "你在阳台吹了会儿风。" }],
          },
        },
        {
          op: "putElement",
          pageId: "dm",
          element: { id: "to_balcony", kind: "button", label: "去阳台", actionId: "to_balcony" },
        },
      ],
    };
    const next = db.decide(db.proposal(versions[0].id, balcony).id, true)!;
    let s = db.start(next.id);
    for (const id of ["to_balcony", "lean", "in"]) s = applyElement(next.work, s, id);
    assert.equal(s.pageId, "dm");
    assert.equal(s.messages.at(-1)?.content, "你在阳台吹了会儿风。");

    const missing = structuredClone(balcony);
    const page = missing.operations[0];
    if (page.op === "putPage") page.page.elements[0] = { ...page.page.elements[0], region: "sofa" } as never;
    assert.throws(() => db.proposal(next.id, missing), /没有区域 sofa/);
  } finally {
    db.close();
  }
});

test("热区坐标按背景图的铺满裁切换算，裁出画面的收到边缘", () => {
  const image = { width: 1280, height: 960 };
  const same = placeSpot({ x: 52, y: 74 }, { width: 640, height: 480 }, image);
  assert.deepEqual(
    [same.left, same.top, same.clipped],
    [0.52 * 640, 0.74 * 480, false],
  );
  const phone = { width: 390, height: 700 };
  const scale = 700 / 960;
  const center = placeSpot({ x: 50, y: 50 }, phone, image);
  assert.ok(Math.abs(center.left - 195) < 1e-9);
  const table = placeSpot({ x: 52, y: 74 }, phone, image);
  assert.ok(
    Math.abs(table.left - ((390 - 1280 * scale) / 2 + 0.52 * 1280 * scale)) < 1e-9,
  );
  assert.equal(table.clipped, false);
  const chair = placeSpot({ x: 82, y: 66 }, phone, image);
  assert.deepEqual([chair.left, chair.clipped, chair.end], [390 - 14, true, true]);
});

test("旧格式的作品和提案（lounge 布局、单个关键词）读出时自动升级", () => {
  const legacy = upgradeWork({
    ...examples[0],
    title: "旧作品",
    character: { name: "林晚", persona: "室友" },
    opening: "嗨",
    startPageId: "dm",
    pages: [
      { id: "dm", title: "私信", layout: "chat", elements: [] },
      {
        id: "room",
        title: "客厅",
        layout: "lounge",
        elements: [{ id: "s", kind: "hotspot", region: "table", label: "放", actionId: "a" }],
      },
    ],
    actions: [{ id: "a", label: "放", effects: [{ kind: "setFlag", key: "k", value: true }] }],
    lore: [{ id: "l", title: "口味", text: "咸口", condition: { contains: "夜宵", flag: "k" } }],
  });
  const work = validate(legacy);
  assert.equal(work.pages[1].layout, "scene");
  assert.equal(work.pages[1].backdrop, "/art/night-lounge.webp");
  assert.deepEqual(work.lore[0].condition.keywords, ["夜宵"]);
  const patch = upgradePatch({
    summary: "旧提案",
    operations: [
      { op: "putLore", entry: { id: "l", title: "口味", text: "甜口", condition: { contains: "饭团" } } },
    ],
  }) as unknown as Patch;
  assert.deepEqual(applyPatch(work, patch).lore[0].condition.keywords, ["饭团"]);
});

test("Cursor SDK 接收当轮完整上下文，返回实际模型名并关闭本轮 Agent", async (t) => {
  const originalKey = process.env.CURSOR_API_KEY;
  const originalModel = process.env.CURSOR_MODEL;
  const originalParams = process.env.CURSOR_MODEL_PARAMS;
  process.env.CURSOR_API_KEY = "unit-test-only";
  delete process.env.CURSOR_MODEL;
  delete process.env.CURSOR_MODEL_PARAMS;
  const messages = [
    { role: "system", content: "你是林晚。" },
    { role: "user", content: "刚下播吗？" },
  ];
  let transmitted = "";
  let closed = 0;
  let rejectRun = false;
  try {
    t.mock.method(
      Agent,
      "create",
      async (options: { tools: unknown[]; model: unknown }) => {
        assert.deepEqual(options.tools, []);
        assert.deepEqual(options.model, { id: "grok-4.7" });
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
      },
    );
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
    if (originalModel === undefined) delete process.env.CURSOR_MODEL;
    else process.env.CURSOR_MODEL = originalModel;
    if (originalParams === undefined) delete process.env.CURSOR_MODEL_PARAMS;
    else process.env.CURSOR_MODEL_PARAMS = originalParams;
  }
});

test("Grok High Fast 以参数传给 Cursor SDK，界面显示档位", async (t) => {
  const originalKey = process.env.CURSOR_API_KEY;
  const originalModel = process.env.CURSOR_MODEL;
  const originalParams = process.env.CURSOR_MODEL_PARAMS;
  process.env.CURSOR_API_KEY = "unit-test-only";
  process.env.CURSOR_MODEL = "grok-4.7";
  process.env.CURSOR_MODEL_PARAMS =
    "context=256k, reasoning_effort=high, fast=true";
  try {
    t.mock.method(Agent, "create", async (options: { model: unknown }) => {
      assert.deepEqual(options.model, {
        id: "grok-4.7",
        params: [
          { id: "context", value: "256k" },
          { id: "reasoning_effort", value: "high" },
          { id: "fast", value: "true" },
        ],
      });
      return {
        send: async () => ({
          wait: async () => ({
            status: "finished",
            result: "好。",
            model: { id: "grok-4.7" },
          }),
        }),
        close() {},
      };
    });
    const result = await cursorComplete([{ role: "user", content: "在吗" }]);
    assert.equal(result.model, "grok-4.7 · 256k · high · fast");
    process.env.CURSOR_MODEL_PARAMS =
      "context=256k, reasoning_effort=high, fast=true,";
    const trailing = await cursorComplete([{ role: "user", content: "在吗" }]);
    assert.equal(trailing.model, "grok-4.7 · 256k · high · fast");
    process.env.CURSOR_MODEL_PARAMS = "fast";
    const status = await modelStatus();
    assert.equal(status.configured, false);
    assert.match(status.provider, /参数配置有误/);
    await assert.rejects(
      cursorComplete([{ role: "user", content: "在吗" }]),
      /CURSOR_MODEL_PARAMS/,
    );
  } finally {
    if (originalKey === undefined) delete process.env.CURSOR_API_KEY;
    else process.env.CURSOR_API_KEY = originalKey;
    if (originalModel === undefined) delete process.env.CURSOR_MODEL;
    else process.env.CURSOR_MODEL = originalModel;
    if (originalParams === undefined) delete process.env.CURSOR_MODEL_PARAMS;
    else process.env.CURSOR_MODEL_PARAMS = originalParams;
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
    assert.deepEqual(
      outsideSelection(final.work, "new-role", {
        summary: "新增角色",
        operations: [
          {
            op: "putCharacter",
            characterId: "role_new",
            character: { name: "阿青", persona: "隔壁邻居。" },
            opening: "晚上好。",
          },
        ],
      }),
      [],
    );
    assert.throws(
      () =>
        validate({
          ...final.work,
          sources: [
            { id: "dup", title: "甲", hash: "a".repeat(64) },
            { id: "dup", title: "乙", hash: "b".repeat(64) },
          ],
        }),
      /资料标识符重复/,
    );
  } finally {
    db.close();
  }
});
