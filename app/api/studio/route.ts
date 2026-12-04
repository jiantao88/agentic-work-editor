import { readdirSync } from "node:fs";
import { join } from "node:path";
import { cookies } from "next/headers";
import { after } from "next/server";
import { z } from "zod";
import { converse, isRecalling } from "../../../lib/conversation";
import { applyElement, patchSchema } from "../../../lib/domain";
import {
  modelStatus,
  complete,
  generate,
  GenerationError,
} from "../../../lib/model";
import { store, Conflict } from "../../../lib/store";

export const runtime = "nodejs";
const id = z.string().uuid();
const input = z.string().trim().min(1).max(4000);
const sessionArgs = { id, sequence: z.number().int().nonnegative() };
const command = z.discriminatedUnion("type", [
  z.object({ type: z.literal("retrySource"), id, sourceId: z.string() }),
  z.object({ type: z.literal("source"), id, sourceId: z.string() }),
  z.object({
    type: z.literal("saveSource"),
    id,
    sourceId: z.string().optional(),
    title: input.max(200),
    text: z.string().min(1).max(200000),
    visibleTo: z.array(z.string()).min(1).optional(),
  }),
  z.object({ type: z.literal("create"), title: input.max(200) }),
  z.object({ type: z.literal("open"), id }),
  z.object({ type: z.literal("edit"), id, patch: patchSchema }),
  z.object({
    type: z.literal("propose"),
    id,
    selection: z.string(),
    instruction: input,
  }),
  z.object({ type: z.literal("retry"), id }),
  z.object({ type: z.literal("proposals"), workId: id }),
  z.object({ type: z.literal("decide"), id, accept: z.boolean() }),
  z.object({
    type: z.literal("start"),
    id,
    characterId: z.string().optional(),
    fresh: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("action"),
    ...sessionArgs,
    elementId: z.string(),
  }),
  z.object({
    type: z.literal("forget"),
    ...sessionArgs,
    fresh: z.boolean().optional(),
    target: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("turn"), message: z.number().int() }),
      z.object({ kind: z.literal("memory"), id }),
      z.object({ kind: z.literal("character") }),
      z.object({ kind: z.literal("player") }),
    ]),
  }),
  z.object({ type: z.literal("memories"), ...sessionArgs }),
  z.object({
    type: z.literal("pin"),
    ...sessionArgs,
    message: z.number().int(),
  }),
  z.object({
    type: z.literal("editMemory"),
    ...sessionArgs,
    memoryId: id,
    text: input,
    enabled: z.boolean(),
  }),
  z.object({ type: z.literal("playStatus"), ...sessionArgs }),
  z.object({ type: z.literal("chat"), ...sessionArgs, input }),
]);
function backdrops() {
  return readdirSync(join(process.cwd(), "public", "art"))
    .filter((name) => /^[a-z0-9-]+\.(webp|png|jpe?g)$/.test(name))
    .map((name) => "/art/" + name);
}
async function player() {
  const jar = await cookies(),
    value = jar.get("studio_player")?.value,
    db = store();
  if (value && db.memory.exists(value)) return value;
  const id = db.memory.newPlayer();
  jar.set("studio_player", id, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 31536000,
  });
  return id;
}
export async function GET() {
  try {
    await player();
    return Response.json({
      revisions: store().list(),
      backdrops: backdrops(),
      ...(await modelStatus()),
    });
  } catch (e) {
    return Response.json({ error: describe(e) }, { status: 500 });
  }
}
function propose(base: string, selection: string, instruction: string) {
  const db = store();
  const proposalId = db.startProposal(base, instruction, selection);
  after(async () => {
    try {
      const { patch, attempts } = await generate(
        db.revision(base).work,
        selection,
        instruction,
        backdrops(),
      );
      db.finishProposal(proposalId, patch, attempts);
    } catch (e) {
      db.failProposal(
        proposalId,
        e instanceof Error ? e.message : "生成失败",
        e instanceof GenerationError ? e.attempts : [],
      );
    }
  });
  return db.getProposal(proposalId);
}
async function execute(cmd: z.infer<typeof command>) {
  const db = store();
  if ("sequence" in cmd)
    db.authorizeSession(cmd.id, cmd.sequence, await player());
  switch (cmd.type) {
    case "forget": {
      const current = db.session(cmd.id, cmd.sequence),
        id = await player();
      const { checkpointBusy } = db.privacy.remove(
        cmd.id,
        cmd.sequence,
        id,
        cmd.target,
      );
      const warning = checkpointBusy
        ? "记录已删除；数据库正被其他进程读取，日志清理需等待其释放"
        : undefined;
      if (cmd.target.kind === "player" || cmd.target.kind === "character") {
        const next = db.start(
          current.revisionId,
          current.characterId,
          await player(),
          cmd.fresh,
        );
        return warning ? { ...next, warning } : next;
      }
      if (cmd.target.kind === "turn") after(() => db.history.maintain(cmd.id));
      const next = db.session(cmd.id, cmd.sequence + 1);
      return warning ? { ...next, warning } : next;
    }
    case "memories":
    case "pin":
    case "editMemory": {
      if (cmd.type === "pin") db.memory.pin(cmd.id, cmd.message);
      if (cmd.type === "editMemory")
        db.memory.edit(cmd.id, cmd.memoryId, cmd.text, cmd.enabled);
      return db.memory.display(cmd.id);
    }
    case "source":
      return db.knowledge.detail(db.revision(cmd.id).work, cmd.sourceId);
    case "retrySource": {
      const work = db.revision(cmd.id).work;
      after(() => db.knowledge.enrich(work, cmd.sourceId));
      return { ok: true };
    }
    case "saveSource": {
      const rev = db.saveSource(
        cmd.id,
        cmd.sourceId,
        cmd.title,
        cmd.text,
        cmd.visibleTo,
      );
      const id = cmd.sourceId ?? rev.work.sources.at(-1)!.id;
      after(() => db.knowledge.enrich(rev.work, id));
      return rev;
    }
    case "create":
      return db.create(cmd.title);
    case "open":
      return db.revision(cmd.id);
    case "edit":
      return db.edit(cmd.id, cmd.patch);
    case "start":
      return db.start(cmd.id, cmd.characterId, await player(), cmd.fresh);
    case "decide":
      return db.decide(cmd.id, cmd.accept);
    case "proposals":
      return db.proposals(cmd.workId);
    case "propose":
      return propose(cmd.id, cmd.selection, cmd.instruction);
    case "retry": {
      const old = db.getProposal(cmd.id);
      if (old.status === "generating" || old.status === "accepted")
        throw new Conflict("这条修改不能重新生成");
      db.supersede(old.id);
      return propose(db.latest(old.workId).id, old.selection, old.instruction);
    }
    case "playStatus":
      return { recalling: isRecalling(cmd.id) };
    case "action":
    case "chat": {
      const session = db.session(cmd.id, cmd.sequence);
      const work = db.roleWork(session.revisionId, session.characterId);
      if (cmd.type === "action")
        return db.persist(applyElement(work, session, cmd.elementId));
      if (
        !work.pages.some((p) => p.id === session.pageId && p.layout === "chat")
      )
        throw new Error("请回到私信再发送消息");
      const next = await converse(db, work, session, cmd.input);
      after(async () => {
        await Promise.allSettled([
          db.history.maintain(next.id),
          db.memory.extract(next.id),
        ]);
      });
      return next;
    }
  }
}
function describe(e: unknown) {
  if (e instanceof z.ZodError) {
    const issue = e.issues[0];
    const path = issue?.path.join(".");
    return (
      "内容不符合格式" +
      (path ? "（" + path + "）" : "") +
      "：" +
      issue?.message
    );
  }
  return e instanceof Error ? e.message : "操作失败";
}
export async function POST(request: Request) {
  try {
    const origin = request.headers.get("origin");
    if (origin && new URL(origin).host !== request.headers.get("host"))
      return Response.json({ error: "请求来源不匹配" }, { status: 403 });
    const result = await execute(command.parse(await request.json()));
    return Response.json(result);
  } catch (e) {
    return Response.json(
      { error: describe(e) },
      { status: e instanceof Conflict ? 409 : 400 },
    );
  }
}
