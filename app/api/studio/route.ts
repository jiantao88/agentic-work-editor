import { z } from "zod";
import { applyElement, buildContext, patchSchema } from "../../../lib/domain";
import { modelStatus, complete, generate } from "../../../lib/model";
import { store, Conflict } from "../../../lib/store";

export const runtime = "nodejs";
const id = z.string().uuid();
const input = z.string().trim().min(1).max(4000);
const sessionArgs = { id, sequence: z.number().int().nonnegative() };
const command = z.discriminatedUnion("type", [
  z.object({ type: z.literal("create"), title: input.max(200) }),
  z.object({ type: z.literal("open"), id }),
  z.object({ type: z.literal("edit"), id, patch: patchSchema }),
  z.object({
    type: z.literal("propose"),
    id,
    selection: z.string(),
    instruction: input,
  }),
  z.object({ type: z.literal("decide"), id, accept: z.boolean() }),
  z.object({ type: z.literal("start"), id }),
  z.object({
    type: z.literal("action"),
    ...sessionArgs,
    elementId: z.string(),
  }),
  z.object({ type: z.literal("chat"), ...sessionArgs, input }),
]);
export async function GET() {
  return Response.json({ revisions: store().list(), ...(await modelStatus()) });
}
async function execute(cmd: z.infer<typeof command>) {
  const db = store();
  switch (cmd.type) {
    case "create":
      return db.create(cmd.title);
    case "open":
      return db.revision(cmd.id);
    case "edit":
      return db.edit(cmd.id, cmd.patch);
    case "start":
      return db.start(cmd.id);
    case "decide":
      return db.decide(cmd.id, cmd.accept);
    case "propose":
      return db.proposal(
        cmd.id,
        await generate(
          db.revision(cmd.id).work,
          cmd.selection,
          cmd.instruction,
        ),
      );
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
