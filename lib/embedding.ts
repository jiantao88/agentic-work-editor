import { z } from "zod";
export const embedModel = () =>
  process.env.EMBED_BASE_URL && process.env.EMBED_MODEL
    ? process.env.EMBED_BASE_URL.replace(/\/+$/, "") +
      "#" +
      process.env.EMBED_MODEL
    : "";
export async function embed(
  texts: string[],
  timeout = 15000,
): Promise<Float32Array[]> {
  if (!embedModel()) return [];
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (process.env.EMBED_API_KEY)
    headers.Authorization = "Bearer " + process.env.EMBED_API_KEY;
  const res = await fetch(
    process.env.EMBED_BASE_URL!.replace(/\/+$/, "") + "/embeddings",
    {
      method: "POST",
      headers,
      body: JSON.stringify({ model: process.env.EMBED_MODEL, input: texts }),
      signal: AbortSignal.timeout(timeout),
    },
  );
  if (!res.ok) throw new Error("向量服务 HTTP " + res.status);
  const { data } = z
    .object({
      data: z.array(
        z.object({
          index: z.number().int(),
          embedding: z.array(z.number()).min(1),
        }),
      ),
    })
    .parse(await res.json());
  data.sort((a, b) => a.index - b.index);
  if (
    data.length !== texts.length ||
    data.some(
      (d, i) =>
        d.index !== i || d.embedding.length !== data[0].embedding.length,
    )
  )
    throw new Error("向量服务返回的数据不完整");
  return data.map(({ embedding }) => Float32Array.from(embedding));
}
export function cosine(a: Float32Array, bytes: Uint8Array) {
  if (bytes.byteLength !== a.length * 4) return 0;
  const b = new Float32Array(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  );
  let dot = 0,
    left = 0,
    right = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    left += a[i] * a[i];
    right += b[i] * b[i];
  }
  return dot / (Math.sqrt(left * right) || 1);
}
export async function queryVector(query: string) {
  const start = performance.now();
  const vector = (await embed([query], 800).catch(() => []))[0];
  return { vector, ms: Math.round(performance.now() - start) };
}
