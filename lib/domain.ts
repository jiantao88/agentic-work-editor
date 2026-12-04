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
    region: id,
  }),
]);
const region = z.object({
  id,
  label,
  x: z.number().min(0).max(100),
  y: z.number().min(0).max(100),
});
const page = z.object({
  id,
  title: label,
  characterId: id.optional(),
  layout: z.enum(["chat", "scene"]),
  backdrop: z
    .string()
    .regex(/^\/art\/[a-z0-9-]+\.(webp|png|jpe?g)$/)
    .optional(),
  regions: z.array(region).max(12).optional(),
  elements: z.array(element),
});
const effect = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("navigate"), pageId: id }),
  z.object({ kind: z.literal("setFlag"), key: id, value: z.boolean() }),
  z.object({ kind: z.literal("event"), text: body }),
]);
const action = z.object({ id, label, effects: z.array(effect).min(1) });
export const visibility = z.array(id).min(1).optional(); // absent means shared
const entry = z.object({
  id,
  title: label,
  text: body,
  visibleTo: visibility,
  condition: z.object({
    keywords: z.array(label).min(1).max(12),
    depth: z.number().int().min(1).max(10).optional(),
    flag: id.optional(),
  }),
});
const character = z.object({ name: label, persona: body });
const workSchema = z.object({
  title: label,
  character,
  characters: z.array(character.extend({ id, opening: body })).min(1),
  opening: body,
  startPageId: id,
  pages: z.array(page).min(1),
  actions: z.array(action),
  lore: z.array(entry),
  sources: z.array(
    z.object({
      id,
      title: label,
      hash: z.string().regex(/^[a-f0-9]{64}$/),
      visibleTo: visibility,
    }),
  ),
});
export const operation = z.discriminatedUnion("op", [
  z.object({ op: z.literal("putPage"), page }),
  z.object({ op: z.literal("putElement"), pageId: id, element }),
  z.object({ op: z.literal("putAction"), action }),
  z.object({
    op: z.literal("putLore"),
    entry: entry.extend({ visibleTo: visibility.nullable() }),
  }),
  z.object({
    op: z.literal("putCharacter"),
    characterId: id.optional(),
    character,
    opening: body,
  }),
]);
export const patchSchema = z.object({
  summary: label,
  operations: z.array(operation).min(1).max(30),
});
export type Work = z.infer<typeof workSchema>;
export type Page = z.infer<typeof page>;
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
export type Message = {
  id?: number;
  role: "user" | "assistant" | "event";
  content: string;
};
export type Context = ReturnType<typeof buildContext>;
export type Session = {
  id: string;
  characterId?: string;
  revisionId: string;
  pageId: string;
  flags: Record<string, boolean>;
  messages: Message[];
  turns: {
    input: string;
    model: string;
    redacted?: boolean;
    recall?: {
      query: string;
      hits: Evidence[];
      firstPrompt: string;
      firstModel: string;
    };
    sdkPrompt?: string;
    context: Context;
    reply: string;
  }[];
  sequence: number;
};

export const HISTORY_LIMIT = 20;

type Loose = any;
const legacyRegions = [
  { id: "table", label: "茶几", x: 52, y: 74 },
  { id: "sofa", label: "沙发", x: 40, y: 52 },
];
function upgradePage(raw: Loose) {
  if (raw?.layout !== "lounge") return raw;
  return {
    ...raw,
    layout: "scene",
    backdrop: raw.backdrop ?? "/art/night-lounge.webp",
    regions: raw.regions ?? legacyRegions,
  };
}
function upgradeEntry(raw: Loose) {
  const condition = raw?.condition;
  if (typeof condition?.contains !== "string" || condition.keywords) return raw;
  const { contains, ...rest } = condition;
  return { ...raw, condition: { ...rest, keywords: [contains] } };
}
export function upgradeWork<T>(raw: T): T {
  const work = raw as Loose;
  if (!work || typeof work !== "object") return raw;
  return {
    ...work,
    sources: work.sources ?? [],
    characters: work.characters ?? [
      { id: "lead", ...work.character, opening: work.opening },
    ],
    pages: Array.isArray(work.pages)
      ? work.pages.map((p: Loose) =>
          p?.layout === "chat"
            ? {
                ...p,
                characterId:
                  p.characterId ?? work.characters?.[0]?.id ?? "lead",
              }
            : upgradePage(p),
        )
      : work.pages,
    lore: Array.isArray(work.lore) ? work.lore.map(upgradeEntry) : work.lore,
  } as T;
}
export function upgradePatch<T>(raw: T): T {
  const patch = raw as Loose;
  if (!Array.isArray(patch?.operations)) return raw;
  return {
    ...patch,
    operations: patch.operations.map((op: Loose) =>
      op?.op === "putPage"
        ? { ...op, page: upgradePage(op.page) }
        : op?.op === "putLore"
          ? { ...op, entry: upgradeEntry(op.entry) }
          : op,
    ),
  } as T;
}

function unique(list: { id: string }[], what: string) {
  const seen = new Set<string>();
  for (const item of list) {
    if (seen.has(item.id)) throw new Error(what + "标识符重复：" + item.id);
    seen.add(item.id);
  }
}
export function validate(value: unknown): Work {
  const work = workSchema.parse(upgradeWork(value));
  unique(work.characters, "角色");
  const lead = work.characters[0];
  work.character = { name: lead.name, persona: lead.persona };
  work.opening = lead.opening;
  for (const roleId of [
    ...work.pages.flatMap((p) => p.characterId ?? []),
    ...[...work.lore, ...work.sources].flatMap((l) => l.visibleTo ?? []),
  ]) {
    if (!work.characters.some((c) => c.id === roleId))
      throw new Error("找不到角色 " + roleId);
  }
  unique(work.pages, "页面");
  unique(work.actions, "动作");
  unique(work.lore, "世界书");
  unique(work.sources, "资料");
  if (!work.pages.some((p) => p.id === work.startPageId && p.layout === "chat"))
    throw new Error("开场必须指向私信页");
  for (const p of work.pages) {
    unique(p.elements, "元素");
    const regions = p.regions ?? [];
    unique(regions, "区域");
    if (p.layout === "scene" && !p.backdrop)
      throw new Error("场景「" + p.title + "」缺少背景图");
    for (const e of p.elements) {
      if (!work.actions.some((a) => a.id === e.actionId))
        throw new Error("找不到动作 " + e.actionId);
      if (e.kind !== "hotspot") continue;
      if (p.layout !== "scene") throw new Error("热区需要场景布局");
      if (!regions.some((r) => r.id === e.region))
        throw new Error("场景「" + p.title + "」没有区域 " + e.region);
    }
    const used = p.elements.flatMap((e) =>
      e.kind === "hotspot" ? [e.region] : [],
    );
    if (new Set(used).size !== used.length)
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
  for (const edit of patchSchema.parse(upgradePatch(proposal)).operations) {
    switch (edit.op) {
      case "putPage":
        put(next.pages, {
          ...edit.page,
          characterId:
            edit.page.characterId ??
            (edit.page.layout === "chat"
              ? next.pages.find((p) => p.id === edit.page.id)?.characterId
              : undefined),
        });
        break;
      case "putAction":
        put(next.actions, edit.action);
        break;
      case "putLore":
        put(next.lore, {
          ...edit.entry,
          visibleTo:
            edit.entry.visibleTo === undefined
              ? next.lore.find((l) => l.id === edit.entry.id)?.visibleTo
              : (edit.entry.visibleTo ?? undefined),
        });
        break;
      case "putCharacter":
        const roleId = edit.characterId ?? next.characters[0].id;
        if (!next.characters.some((c) => c.id === roleId)) {
          next.pages.push({
            id: "dm_" + roleId,
            title: edit.character.name + "的私信",
            characterId: roleId,
            layout: "chat",
            elements: [],
          });
        }
        put(next.characters, {
          id: roleId,
          ...edit.character,
          opening: edit.opening,
        });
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

export function outsideSelection(work: Work, selection: string, patch: Patch) {
  const selectedPage = work.pages.find((p) => selection === "page:" + p.id);
  const outside = new Set<string>();
  for (const op of patch.operations) {
    switch (op.op) {
      case "putPage":
      case "putElement": {
        const target = work.pages.find(
          (p) => p.id === (op.op === "putPage" ? op.page.id : op.pageId),
        );
        if (target && target !== selectedPage)
          outside.add("页面「" + target.title + "」");
        break;
      }
      case "putAction": {
        const target = work.actions.find((a) => a.id === op.action.id);
        const owned = selectedPage?.elements.some(
          (e) => e.actionId === op.action.id,
        );
        if (target && !owned) outside.add("动作「" + target.label + "」");
        break;
      }
      case "putLore": {
        const target = work.lore.find((l) => l.id === op.entry.id);
        if (target && selection !== "lore:" + target.id)
          outside.add("世界书「" + target.title + "」");
        break;
      }
      case "putCharacter": {
        const isNew =
          !!op.characterId &&
          !work.characters.some((c) => c.id === op.characterId);
        if (isNew && selection === "new-role") break;
        if (
          selection !==
          (op.characterId && op.characterId !== work.characters[0].id
            ? "role:" + op.characterId
            : "character")
        )
          outside.add("角色与开场");
      }
    }
  }
  return [...outside];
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
    if (fx.kind === "navigate") {
      const dest = work.pages.find((p) => p.id === fx.pageId);
      if (
        dest?.characterId &&
        dest.characterId !== (current.characterId ?? work.characters[0].id)
      )
        throw new Error("请从试玩区切换对话角色");
      next.pageId = fx.pageId;
    }
    if (fx.kind === "setFlag") next.flags[fx.key] = fx.value;
    if (fx.kind === "event")
      next.messages.push({ role: "event", content: fx.text });
  }
  return next;
}

export type Evidence = {
  id: string;
  text: string;
  title: string;
  kind: string;
  method: string;
  rank: number;
};
export type ContextExtras = {
  hits?: Evidence[];
  summary?: string;
  memories?: Evidence[];
  excluded?: number;
  budget?: number;
  instruction?: string;
  timings?: Record<string, number>;
};
export function buildContext(
  work: Work,
  session: Session,
  input: string,
  extras: ContextExtras = {},
) {
  const said = [
    ...session.messages.filter((m) => m.role === "user").map((m) => m.content),
    input,
  ];
  const role =
    work.characters.find((c) => c.id === session.characterId) ??
    work.characters[0];
  const visibleLore = work.lore.filter(
    (l) => !l.visibleTo || l.visibleTo.includes(role.id),
  );
  const matches = visibleLore.map((entry) => {
    const depth = entry.condition.depth ?? 1;
    const scanned = said.slice(-depth);
    const keyword =
      entry.condition.keywords.find((k) =>
        scanned.some((t) => t.includes(k)),
      ) ?? null;
    const state =
      !entry.condition.flag || session.flags[entry.condition.flag] === true;
    return {
      id: entry.id,
      title: entry.title,
      hit: keyword !== null && state,
      keyword,
      depth,
      state,
    };
  });
  const budget = extras.budget ?? 12000;
  const name = role.name;
  const system = [
    role.persona,
    "用角色的口吻以简短中文私信回复。",
    "对话里的“场景事件”是玩家在场景里做的动作，不是" + name + "做的。",
    "当前状态 " + JSON.stringify(session.flags),
    extras.instruction,
  ]
    .filter(Boolean)
    .join("\n");
  const usage: Record<string, number> = {
    必保: system.length + input.length,
    规则: 0,
    最近对话: 0,
    摘要: 0,
    记忆: 0,
    旧对话: 0,
    资料: 0,
  };
  let remaining = budget - usage["必保"];
  if (remaining < 0)
    throw new Error("本轮输入与角色设定超过上下文预算，请缩短输入");
  const included: Evidence[] = [],
    dropped: Evidence[] = [];
  const parts = [system];
  function add(item: Evidence, section: string, cap: number) {
    const text = "\n" + item.text;
    if (text.length > remaining || usage[section] + text.length > cap) {
      dropped.push(item);
      return false;
    }
    remaining -= text.length;
    usage[section] += text.length;
    parts.push(text);
    included.push(item);
    return true;
  }
  visibleLore.forEach((r, i) => {
    if (matches[i].hit)
      matches[i].hit = add(
        {
          id: r.id,
          title: r.title,
          text: r.text,
          kind: "规则",
          method: "条件",
          rank: i + 1,
        },
        "规则",
        1500,
      );
  });
  const pins = (extras.memories ?? []).filter((m) => m.kind === "钉住");
  for (const m of pins)
    if (!add(m, "记忆", 1000))
      throw new Error("本轮无法容纳钉住的消息，请缩短输入或取消部分钉住");
  const recent: { role: string; content: string }[] = [];
  function takeRecent(m: Message, limit?: number) {
    const msg =
      m.role === "event"
        ? {
            role: "system",
            content:
              "场景事件：玩家（不是" +
              name +
              "）刚刚做了一件事。界面上给玩家看的原文是：“" +
              m.content +
              "”",
          }
        : { role: m.role, content: m.content };
    if (limit !== undefined && msg.content.length > limit) {
      if (limit < 2) throw new Error("本轮无法容纳最近对话，请缩短输入");
      msg.content = msg.content.slice(0, limit - 1) + "…";
    }
    if (msg.content.length > remaining) return false;
    recent.unshift(msg);
    remaining -= msg.content.length;
    usage["最近对话"] += msg.content.length;
    return true;
  }
  const history = session.messages.slice(-HISTORY_LIMIT).reverse();
  let count = 0;
  const guaranteed = Math.min(6, history.length);
  while (count < guaranteed) {
    takeRecent(history[count], Math.floor(remaining / (guaranteed - count)));
    count++;
  }
  if (extras.summary)
    add(
      {
        id: "summary",
        title: "剧情进展",
        text: "早前剧情：" + extras.summary.slice(0, 790),
        kind: "摘要",
        method: "滚动摘要",
        rank: 1,
      },
      "摘要",
      800,
    );
  while (count < history.length && takeRecent(history[count])) count++;
  for (const m of extras.memories ?? [])
    if (m.kind !== "钉住") add(m, "记忆", 1000);
  let retrieved = 0;
  for (const h of extras.hits ?? []) {
    const item = { ...h, text: "[" + h.kind + " · " + h.title + "] " + h.text };
    if (
      h.kind === "旧对话" &&
      history.slice(0, count).some((m) => h.id === "message-" + m.id)
    )
      continue;
    if (add(item, h.kind, usage[h.kind] + 3000 - retrieved))
      retrieved += item.text.length + 1;
  }
  return {
    matches,
    messages: [
      { role: "system", content: parts.join("") },
      ...recent,
      { role: "user", content: input },
    ],
    flags: { ...session.flags },
    omitted: session.messages.length - count,
    ledger: {
      budget,
      usage,
      included,
      dropped,
      excluded: extras.excluded ?? 0,
      timings: extras.timings ?? {},
    },
  };
}
