import { Cursor } from "@cursor/sdk";
import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";

async function login() {
  const { apiKey } = await Cursor.auth.login({
    apiKeyName: "幕间本地工作台",
    store: null,
    signal: AbortSignal.timeout(10 * 60 * 1000),
  });

  const path = ".env.local";
  let previous;
  try {
    previous = await readFile(path, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    previous = await readFile(".env.example", "utf8");
  }
  // Keep the existing model and other providers' configuration.
  const keyLine = /^CURSOR_API_KEY=.*$/m;
  const content = keyLine.test(previous)
    ? previous.replace(keyLine, () => "CURSOR_API_KEY=" + apiKey)
    : previous.trimEnd() + "\nCURSOR_API_KEY=" + apiKey + "\n";
  const temporary = path + "." + randomUUID();
  try {
    await writeFile(temporary, content, { flag: "wx", mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
  console.log("已保存本项目的 Cursor SDK 凭据。重启工作台后生效。");
}

login().catch((error) => {
  console.error("Cursor SDK 登录未完成。", error.name);
  process.exitCode = 1;
});
