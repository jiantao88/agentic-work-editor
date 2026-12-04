import { readdirSync } from "node:fs";
import { join } from "node:path";
import { after } from "next/server";
import { z } from "zod";
import { applyElement, buildContext, patchSchema } from "../../../lib/domain";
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
  z.object({type:z.literal("retrySource"), id, sourceId:z.string()}),
  z.object({type:z.literal("source"), id, sourceId:z.string()}),
  z.object({type:z.literal("saveSource"), id, sourceId:z.string().optional(), title:input.max(200), text:z.string().min(1).max(200000), visibleTo:z.array(z.string()).min(1).optional()}),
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
  z.object({ type: z.literal("start"), id, characterId: z.string().optional() }),
  z.object({
    type: z.literal("action"),
    ...sessionArgs,
    elementId: z.string(),
  }),
  z.object({ type: z.literal("chat"), ...sessionArgs, input }),
]);
function backdrops() {
  return readdirSync(join(process.cwd(), "public", "art"))
    .filter((name) => /^[a-z0-9-]+\.(webp|png|jpe?g)$/.test(name))
    .map((name) => "/art/" + name);
}
export async function GET() {
  return Response.json({
    revisions: store().list(),
    backdrops: backdrops(),
    ...(await modelStatus()),
  });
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
  switch (cmd.type) {
    case "source": return db.knowledge.detail(db.revision(cmd.id).work,cmd.sourceId);
    case "retrySource": {
      const work=db.revision(cmd.id).work;
      after(()=>db.knowledge.enrich(work,cmd.sourceId)); return {ok:true};
    }
    case "saveSource": {
      const rev=db.saveSource(cmd.id,cmd.sourceId,cmd.title,cmd.text,cmd.visibleTo);
      const id=cmd.sourceId ?? rev.work.sources.at(-1)!.id;
      after(()=>db.knowledge.enrich(rev.work,id)); return rev;
    }
    case "create":
      return db.create(cmd.title);
    case "open":
      return db.revision(cmd.id);
    case "edit":
      return db.edit(cmd.id, cmd.patch);
    case "start":
      return db.start(cmd.id, cmd.characterId);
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
    case "action":
    case "chat": {
      const session = db.session(cmd.id, cmd.sequence);
      const { work } = db.revision(session.revisionId);
      if (cmd.type === "action")
        return db.persist(applyElement(work, session, cmd.elementId));
      if (
        !work.pages.some((p) => p.id === session.pageId && p.layout === "chat")
      )
        throw new Error("请回到私信再发送消息");
      const context = buildContext(work, session, cmd.input);
      const reply = await complete(context.messages);
      session.messages.push(
        { role: "user", content: cmd.input },
        { role: "assistant", content: reply.content },
      );
      session.turns.push({
        input: cmd.input,
        model: reply.model,
        sdkPrompt: reply.sdkPrompt,
        context,
        reply: reply.content,
      });
      return db.persist(session);
    }
  }
}
function describe(e: unknown) {
  if (e instanceof z.ZodError) {
    const issue = e.issues[0];
    const path = issue?.path.join(".");
    return "内容不符合格式" + (path ? "（" + path + "）" : "") + "：" + issue?.message;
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
