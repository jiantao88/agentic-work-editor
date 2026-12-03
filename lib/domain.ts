import { z } from "zod";

z.config(z.locales.zhCN());

const id = z
  .string()
  .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)
  .refine(
    (name) => !(name in Object.prototype) && name !== "prototype",
    "保留标识符",
  );
const label = z.string().trim().min(1).max(200);
const body = z.string().trim().min(1).max(4000);
const element = z.discriminatedUnion("kind", [
  z.object({ id, kind: z.literal("button"), label, actionId: id }),
  z.object({
    id,
    kind: z.literal("hotspot"),
    label,
    actionId: id,
    region: z.enum(["table", "sofa"]),
  }),
]);
const page = z.object({
  id,
  title: label,
  layout: z.enum(["chat", "lounge"]),
  elements: z.array(element),
});
const effect = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("navigate"), pageId: id }),
  z.object({ kind: z.literal("setFlag"), key: id, value: z.boolean() }),
  z.object({ kind: z.literal("event"), text: body }),
]);
const action = z.object({ id, label, effects: z.array(effect).min(1) });
const entry = z.object({
  id,
  title: label,
  text: body,
  condition: z.object({ contains: label, flag: id.optional() }),
});
const character = z.object({ name: label, persona: body });
const workSchema = z.object({
  title: label,
  character,
  opening: body,
  startPageId: id,
  pages: z.array(page).min(1),
  actions: z.array(action),
  lore: z.array(entry),
});
export const operation = z.discriminatedUnion("op", [
  z.object({ op: z.literal("putPage"), page }),
  z.object({ op: z.literal("putElement"), pageId: id, element }),
  z.object({ op: z.literal("putAction"), action }),
  z.object({ op: z.literal("putLore"), entry }),
  z.object({ op: z.literal("putCharacter"), character, opening: body }),
]);
export const patchSchema = z.object({
  summary: label,
  operations: z.array(operation).min(1).max(30),
});
export type Work = z.infer<typeof workSchema>;
export type Element = z.infer<typeof element>;
export type Operation = z.infer<typeof operation>;
export type Patch = z.infer<typeof patchSchema>;
export type Revision = {
  id: string;
  workId: string;
  number: number;
  label: string;
  work: Work;
};
export type Message = { role: "user" | "assistant" | "event"; content: string };
export type Context = ReturnType<typeof buildContext>;
export type Session = {
  id: string;
  revisionId: string;
  pageId: string;
  flags: Record<string, boolean>;
  messages: Message[];
  turns: {
    input: string;
    model: string;
    sdkPrompt?: string;
    context: Context;
    reply: string;
  }[];
  sequence: number;
};

function unique(list: { id: string }[]) {
  if (new Set(list.map((item) => item.id)).size !== list.length)
    throw new Error("标识符重复");
}
export function validate(value: unknown): Work {
  const work = workSchema.parse(value);
  for (const list of [work.pages, work.actions, work.lore]) unique(list);
  if (!work.pages.some((p) => p.id === work.startPageId && p.layout === "chat"))
    throw new Error("开场必须指向私信页");
  for (const p of work.pages) {
    unique(p.elements);
    for (const e of p.elements) {
      if (!work.actions.some((a) => a.id === e.actionId))
        throw new Error("找不到动作 " + e.actionId);
      if (e.kind === "hotspot" && p.layout !== "lounge")
        throw new Error("热区需要场景布局");
    }
    const regions = p.elements.flatMap((e) =>
      e.kind === "hotspot" ? [e.region] : [],
    );
    if (new Set(regions).size !== regions.length)
      throw new Error("同一场景区域只能绑定一个热区");
  }
  for (const a of work.actions)
    for (const fx of a.effects) {
      if (fx.kind === "navigate" && !work.pages.some((p) => p.id === fx.pageId))
        throw new Error("找不到页面 " + fx.pageId);
    }
  const flags = new Set(
    work.actions.flatMap((a) =>
      a.effects.flatMap((fx) => (fx.kind === "setFlag" ? [fx.key] : [])),
    ),
  );
  for (const rule of work.lore) {
    if (rule.condition.flag && !flags.has(rule.condition.flag))
      throw new Error("世界书引用了未定义的状态 " + rule.condition.flag);
  }
  return work;
}
function put<T extends { id: string }>(items: T[], item: T) {
  const index = items.findIndex((previous) => previous.id === item.id);
  if (index < 0) items.push(item);
  else items[index] = item;
}
export function applyPatch(source: Work, proposal: Patch) {
  const next = structuredClone(source);
  for (const edit of patchSchema.parse(proposal).operations) {
    switch (edit.op) {
      case "putPage":
        put(next.pages, edit.page);
        break;
      case "putAction":
        put(next.actions, edit.action);
        break;
      case "putLore":
        put(next.lore, edit.entry);
        break;
      case "putCharacter":
        next.character = edit.character;
        next.opening = edit.opening;
        break;
      case "putElement": {
        const target = next.pages.find((p) => p.id === edit.pageId);
        if (!target) throw new Error("找不到页面 " + edit.pageId);
        put(target.elements, edit.element);
      }
    }
  }
  return validate(next);
}
export function applyElement(
  work: Work,
  current: Session,
  elementId: string,
): Session {
  const p = work.pages.find((p) => p.id === current.pageId);
  const item = p?.elements.find((e) => e.id === elementId);
  const a = work.actions.find((a) => a.id === item?.actionId);
  if (!a) throw new Error("当前页面没有此操作");
  const next = structuredClone(current);
  for (const fx of a.effects) {
    if (fx.kind === "navigate") next.pageId = fx.pageId;
    if (fx.kind === "setFlag") next.flags[fx.key] = fx.value;
    if (fx.kind === "event")
      next.messages.push({ role: "event", content: fx.text });
  }
  return next;
}
export function buildContext(work: Work, session: Session, input: string) {
  const matches = work.lore.map((entry) => {
    const keyword = input.includes(entry.condition.contains);
    const state =
      !entry.condition.flag || session.flags[entry.condition.flag] === true;
    return {
      id: entry.id,
      title: entry.title,
      hit: keyword && state,
      keyword,
      state,
    };
  });
  const lore = work.lore.filter((_, i) => matches[i].hit).map((e) => e.text);
  const messages = [
    {
      role: "system",
      content: [
        work.character.persona,
        "用角色的口吻以简短中文私信回复。",
        "当前状态 " + JSON.stringify(session.flags),
        ...lore,
      ].join("\n"),
    },
    ...session.messages.map((m) =>
      m.role === "event"
        ? { role: "system", content: "场景事件：" + m.content }
        : m,
    ),
    { role: "user", content: input },
  ];
  return { matches, messages, flags: { ...session.flags } };
}
