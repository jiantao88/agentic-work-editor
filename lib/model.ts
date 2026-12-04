import { z } from "zod";
import { applyPatch, patchSchema, type Work } from "./domain";

function providerName() {
  return (
    process.env.LLM_PROVIDER ||
    (process.env.LLM_BASE_URL && process.env.LLM_MODEL
      ? "openai-compatible"
      : "cursor")
  );
}
export async function modelStatus() {
  if (providerName() === "cursor") {
    const { cursorConfigured, cursorModel } = await import("./cursor");
    const configured = await cursorConfigured();
    if (!configured) return { configured: false, provider: "Cursor · 待授权" };
    try {
      return {
        configured: true,
        provider: "Cursor · " + cursorModel(),
      };
    } catch {
      return {
        configured: false,
        provider: "Cursor · 参数配置有误",
      };
    }
  }
  const configured =
    providerName() === "openai-compatible" &&
    Boolean(process.env.LLM_MODEL && process.env.LLM_BASE_URL);
  return {
    configured,
    provider: configured ? process.env.LLM_MODEL! : "模型待配置",
  };
}
export async function complete(
  messages: { role: string; content: string }[],
): Promise<{
  model: string;
  content: string;
  sdkPrompt?: string;
  timings?: Record<string, number>;
}> {
  if (providerName() === "cursor") {
    const { cursorComplete } = await import("./cursor");
    return cursorComplete(messages);
  }
  if (!(await modelStatus()).configured)
    throw new Error("请检查 LLM_PROVIDER、LLM_BASE_URL 和 LLM_MODEL。");
  const model = process.env.LLM_MODEL!;
  const url =
    process.env.LLM_BASE_URL!.replace(/\/+$/, "") + "/chat/completions";
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (process.env.LLM_API_KEY)
    headers.Authorization = "Bearer " + process.env.LLM_API_KEY;
  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ model, messages }),
    signal: AbortSignal.timeout(90000),
    cache: "no-store",
  });
  if (!response.ok)
    throw new Error(
      "模型服务返回 HTTP " + response.status + "，请检查模型配置后重试。",
    );
  const data = await response.json();
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim())
    throw new Error("模型没有返回文本，请重试");
  return {
    model: typeof data.model === "string" ? data.model : model,
    content,
  };
}
export const MAX_ATTEMPTS = 3;
export type Attempt = { model: string; output: string; error?: string };
export class GenerationError extends Error {
  constructor(
    message: string,
    readonly attempts: Attempt[],
  ) {
    super(message);
  }
}

function problem(e: unknown) {
  if (e instanceof SyntaxError) return "不是合法的 JSON";
  if (e instanceof z.ZodError)
    return e.issues
      .slice(0, 3)
      .map((issue) => (issue.path.join(".") || "根对象") + "：" + issue.message)
      .join("；");
  return e instanceof Error ? e.message : String(e);
}

export async function generate(
  work: Work,
  selection: string,
  instruction: string,
  backdrops: string[] = [],
) {
  const messages = [
    {
      role: "system",
      content: [
        "你是互动作品编辑。根据作品、当前选中对象及指令，输出一个符合 schema 的 JSON 对象。",
        "保留无关数据，只改指令涉及的对象。局部调整用 putElement 并复用原元素和动作 ID；putPage 会替换整个页面。新增场景需要往返入口。角色设定或开场白用 putCharacter，并填写所选角色的 characterId；当 selection 为 new-role 时，用新的 characterId 新增角色。修改已有条目时保留 visibleTo；没有指定时维持已有的角色权限。",
        "页面 layout 为 chat（私信）或 scene（场景）。scene 必须有 backdrop（只能从 backdrops 里选）和 regions（可点区域，x、y 是在图片上的百分比位置）；hotspot 的 region 引用本页 regions 的 id。",
        "世界书 condition.keywords 中任一词出现在玩家最近 depth 句话里即触发（默认 1，即只看本轮）；flag 要引用动作设置的状态。中文文案。",
        JSON.stringify(z.toJSONSchema(patchSchema)),
      ].join("\n"),
    },
    {
      role: "user",
      content: JSON.stringify({ work, selection, instruction, backdrops }),
    },
  ];
  const attempts: Attempt[] = [];
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    const reply = await complete(messages);
    try {
      const json = reply.content
        .trim()
        .replace(/^\x60\x60\x60(?:json)?\s*/i, "")
        .replace(/\s*\x60\x60\x60$/, "");
      const patch = patchSchema.parse(JSON.parse(json));
      applyPatch(work, patch);
      attempts.push({ model: reply.model, output: reply.content });
      return { patch, attempts };
    } catch (e) {
      const error = problem(e);
      attempts.push({ model: reply.model, output: reply.content, error });
      messages.push(
        { role: "assistant", content: reply.content },
        {
          role: "user",
          content:
            "上面的输出不能用：" +
            error +
            "。请改正后重新输出完整的 JSON 对象，不要解释。",
        },
      );
    }
  }
  throw new GenerationError(
    "AI 连续 " +
      MAX_ATTEMPTS +
      " 次没给出可用的修改，最后一次的问题是：" +
      attempts.at(-1)!.error,
    attempts,
  );
}
