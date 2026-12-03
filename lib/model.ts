import { z } from "zod";
import { patchSchema, type Work } from "./domain";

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
    return {
      configured,
      provider: configured ? "Cursor · " + cursorModel() : "Cursor · 待授权",
    };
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
): Promise<{ model: string; content: string; sdkPrompt?: string }> {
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
export async function generate(
  work: Work,
  selection: string,
  instruction: string,
) {
  const { content } = await complete([
    {
      role: "system",
      content: [
        "你是互动作品编辑。根据作品、当前选中对象及指令，输出一个符合 schema 的 JSON 对象。",
        "保留无关数据。局部调整用 putElement 并复用原元素和动作 ID；putPage 会替换整个页面。新增场景需要往返入口。角色设定或开场白用 putCharacter。",
        "lounge 是带茶几(table)和沙发(sofa)的场景。中文文案。条件 flag 要引用动作设置的状态。",
        JSON.stringify(z.toJSONSchema(patchSchema)),
      ].join("\n"),
    },
    { role: "user", content: JSON.stringify({ work, selection, instruction }) },
  ]);
  const json = content
    .trim()
    .replace(/^\x60\x60\x60(?:json)?\s*/i, "")
    .replace(/\s*\x60\x60\x60$/, "");
  try {
    return patchSchema.parse(JSON.parse(json));
  } catch {
    throw new Error("模型返回的修改不符合提案格式，请调整指令后重试。");
  }
}
