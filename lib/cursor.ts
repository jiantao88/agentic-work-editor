import { Agent, Cursor, emptyFs } from "@cursor/sdk";

function cursorSelection() {
  const id = process.env.CURSOR_MODEL?.trim() || "grok-4.7";
  const raw = process.env.CURSOR_MODEL_PARAMS?.trim();
  if (!raw) return { id };
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length) return { id };
  const params = parts.map((part) => {
    const eq = part.indexOf("=");
    const paramId = (eq < 0 ? part : part.slice(0, eq)).trim();
    const value = eq < 0 ? "" : part.slice(eq + 1).trim();
    if (!paramId || !value)
      throw new Error(
        "CURSOR_MODEL_PARAMS 格式应为 id=value，多项用逗号分隔。",
      );
    return { id: paramId, value };
  });
  return { id, params };
}

function formatModel(
  id: string,
  params?: { id: string; value: string }[],
) {
  const notes: string[] = [];
  for (const param of params ?? []) {
    if (param.id === "context" || param.id === "reasoning_effort")
      notes.push(param.value);
    else if (param.id === "fast")
      notes.push(param.value === "true" ? "fast" : "fast=" + param.value);
    else notes.push(param.id + "=" + param.value);
  }
  return notes.length ? id + " · " + notes.join(" · ") : id;
}

export const cursorModel = () => {
  const selection = cursorSelection();
  return formatModel(selection.id, selection.params);
};

export async function cursorConfigured() {
  if (
    process.env.CURSOR_API_KEY ||
    process.env.CURSOR_API_KEY_FILE ||
    process.env.CURSOR_SERVICE_ACCOUNT_KEY
  )
    return true;
  return (await Cursor.auth.status()).status === "logged-in";
}

export async function cursorComplete(
  messages: { role: string; content: string }[],
) {
  const start = performance.now();
  if (!(await cursorConfigured()))
    throw new Error(
      "Cursor SDK 待授权。请在 .env.local 设置 CURSOR_API_KEY，或完成 SDK 登录后重试。",
    );
  const selection = cursorSelection();
  const agent = await Agent.create({
    apiKey: process.env.CURSOR_API_KEY || undefined,
    model: selection,
    local: { fs: emptyFs(), settingSources: [] },
    tools: [],
  });
  const bootMs = Math.round(performance.now() - start);
  // One fresh agent per turn: the revision-bound session supplies all story history.
  const prompt =
    "按下列对话消息的顺序和角色，完成最后一条用户请求。直接返回要求的正文。\n" +
    JSON.stringify(messages);
  try {
    const waitStart = performance.now();
    const run = await agent.send(prompt);
    const timeout = setTimeout(() => {
      void run.cancel().catch(() => {});
    }, 120000);
    try {
      const result = await run.wait();
      const waitMs = Math.round(performance.now() - waitStart);
      if (result.status !== "finished" || !result.result?.trim()) {
        const reason = result.error?.message ?? result.status;
        if (/api key|unauthenticated/i.test(reason))
          throw new Error("Cursor SDK 鉴权失败，请检查 CURSOR_API_KEY。");
        throw new Error("Cursor SDK 未完成请求：" + reason);
      }
      const echoed = result.model?.params;
      return {
        content: result.result,
        model: formatModel(
          result.model?.id || selection.id,
          echoed && echoed.length > 0 ? echoed : selection.params,
        ),
        sdkPrompt: prompt,
        timings: { SDK启动: bootMs, 模型生成: waitMs },
      };
    } finally {
      clearTimeout(timeout);
    }
  } finally {
    agent.close();
  }
}
