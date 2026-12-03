import { Agent, Cursor, emptyFs } from "@cursor/sdk";

export const cursorModel = () =>
  process.env.CURSOR_MODEL?.trim() || "grok-4.7";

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
  if (!(await cursorConfigured()))
    throw new Error(
      "Cursor SDK 待授权。请在 .env.local 设置 CURSOR_API_KEY，或完成 SDK 登录后重试。",
    );
  const model = cursorModel();
  const agent = await Agent.create({
    apiKey: process.env.CURSOR_API_KEY || undefined,
    model: { id: model },
    local: { fs: emptyFs(), settingSources: [] },
    tools: [],
  });
  // One fresh agent per turn: the revision-bound session supplies all story history.
  const prompt =
    "按下列对话消息的顺序和角色，完成最后一条用户请求。直接返回要求的正文。\n" +
    JSON.stringify(messages);
  try {
    const run = await agent.send(prompt);
    const timeout = setTimeout(() => {
      void run.cancel().catch(() => {});
    }, 120000);
    try {
      const result = await run.wait();
      if (result.status !== "finished" || !result.result?.trim()) {
        const reason = result.error?.message ?? result.status;
        if (/api key|unauthenticated/i.test(reason))
          throw new Error("Cursor SDK 鉴权失败，请检查 CURSOR_API_KEY。");
        throw new Error("Cursor SDK 未完成请求：" + reason);
      }
      return {
        content: result.result,
        model: result.model?.id || model,
        sdkPrompt: prompt,
      };
    } finally {
      clearTimeout(timeout);
    }
  } finally {
    agent.close();
  }
}
