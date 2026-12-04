import type { Element, Operation, Page, Work } from "../lib/domain";

type Effect = Work["actions"][number]["effects"][number];
type Condition = Work["lore"][number]["condition"];

export const pageKind = (layout: string) =>
  layout === "chat" ? "私信" : "场景";

export function targetOf(work: Work, selection: string) {
  const page = work.pages.find((p) => selection === "page:" + p.id);
  const lore = work.lore.find((l) => selection === "lore:" + l.id);
  return (
    page?.title ??
    lore?.title ??
    work.sources.find((s) => selection === "source:" + s.id)?.title ??
    work.characters.find((c) => selection === "role:" + c.id)?.name ??
    "角色与开场"
  );
}

const keywordList = (condition: Condition) =>
  condition.keywords.map((k) => "「" + k + "」").join("或");

export const scopeText = (depth = 1) =>
  depth === 1 ? "这句话" : "最近 " + depth + " 句话";

export const loreHint = (condition: Condition) =>
  "提到" + keywordList(condition) + "时";

export function flagAction(work: Work, key: string) {
  return work.actions.find((a) =>
    a.effects.some((fx) => fx.kind === "setFlag" && fx.key === key && fx.value),
  )?.label;
}

export function flagOptions(work: Work) {
  const keys = new Set(
    work.actions.flatMap((a) =>
      a.effects.flatMap((fx) => (fx.kind === "setFlag" ? [fx.key] : [])),
    ),
  );
  return [...keys].map((key) => ({
    key,
    label: "已经「" + (flagAction(work, key) ?? key) + "」",
  }));
}

export function elementText(e: Element, page?: Page) {
  if (e.kind !== "hotspot") return "「" + e.label + "」按钮";
  const region = page?.regions?.find((r) => r.id === e.region);
  return (region?.label ?? e.region) + "上的「" + e.label + "」";
}

function effectText(work: Work, fx: Effect) {
  switch (fx.kind) {
    case "navigate":
      return (
        "前往「" +
        (work.pages.find((p) => p.id === fx.pageId)?.title ?? fx.pageId) +
        "」"
      );
    case "setFlag":
      return fx.value ? "记住玩家做过这件事" : "清除「" + fx.key + "」记录";
    case "event":
      return "私信里留下一句：" + fx.text;
  }
}

export function actionText(work: Work, actionId: string) {
  const action = work.actions.find((a) => a.id === actionId);
  if (!action) return "动作不存在";
  return action.effects.map((fx) => effectText(work, fx)).join("；");
}

export function conditionText(work: Work, condition: Condition) {
  const flag = condition.flag && flagAction(work, condition.flag);
  return (
    "玩家" +
    scopeText(condition.depth) +
    "里提到" +
    keywordList(condition) +
    (condition.flag ? "，并且已经「" + (flag ?? condition.flag) + "」" : "") +
    "时生效"
  );
}

export function missReason(
  work: Work,
  condition: Condition,
  match: { keyword: string | null; state: boolean },
) {
  if (match.keyword === null)
    return scopeText(condition.depth) + "里没提到" + keywordList(condition);
  const flag = condition.flag && flagAction(work, condition.flag);
  return "还没有「" + (flag ?? condition.flag) + "」";
}

function elementChange(
  after: Work,
  pageId: string,
  prev: Element | undefined,
  next: Element,
  before?: Page,
) {
  const page = after.pages.find((p) => p.id === pageId);
  const now = elementText(next, page);
  if (!prev) return "加入" + now + "：" + actionText(after, next.actionId);
  const was = elementText(prev, before ?? page);
  const parts: string[] = [];
  if (was !== now) parts.push(was + "改为" + now);
  if (prev.actionId !== next.actionId)
    parts.push("点击后改为：" + actionText(after, next.actionId));
  else if (parts.length) parts.push("点击效果不变");
  return parts.join("，") || now + "没有变化";
}

export function describeOperation(
  base: Work,
  result: Work | undefined,
  op: Operation,
) {
  const after = result ?? base;
  switch (op.op) {
    case "putPage": {
      const before = base.pages.find((p) => p.id === op.page.id);
      const details: string[] = [];
      if (before && before.title !== op.page.title)
        details.push("名称改为「" + op.page.title + "」");
      if (op.page.backdrop && op.page.backdrop !== before?.backdrop)
        details.push("背景图用 " + op.page.backdrop);
      const regions = op.page.regions ?? [];
      const added = regions.filter(
        (r) => !before?.regions?.some((x) => x.id === r.id),
      );
      if (added.length)
        details.push("可点区域：" + added.map((r) => r.label).join("、"));
      for (const e of op.page.elements) {
        const prev = before?.elements.find((x) => x.id === e.id);
        if (!prev || JSON.stringify(prev) !== JSON.stringify(e))
          details.push(elementChange(after, op.page.id, prev, e, before));
      }
      for (const prev of before?.elements ?? [])
        if (!op.page.elements.some((e) => e.id === prev.id))
          details.push("移除" + elementText(prev, before));
      return {
        title: before
          ? "修改" + pageKind(before.layout) + "「" + before.title + "」"
          : "新增" + pageKind(op.page.layout) + "「" + op.page.title + "」",
        details: details.length ? details : ["内容没有变化"],
      };
    }
    case "putElement": {
      const page = after.pages.find((p) => p.id === op.pageId);
      const before = base.pages.find((p) => p.id === op.pageId);
      const prev = before?.elements.find((e) => e.id === op.element.id);
      return {
        title: "调整「" + (page?.title ?? op.pageId) + "」",
        details: [elementChange(after, op.pageId, prev, op.element, before)],
      };
    }
    case "putAction": {
      const before = base.actions.find((a) => a.id === op.action.id);
      return {
        title: (before ? "修改动作「" : "新增动作「") + op.action.label + "」",
        details: ["效果：" + actionText(after, op.action.id)],
      };
    }
    case "putLore": {
      const before = base.lore.find((l) => l.id === op.entry.id);
      return {
        title:
          (before ? "修改世界书「" : "新增世界书「") + op.entry.title + "」",
        details: [
          conditionText(after, op.entry.condition),
          op.entry.text,
          "可见角色：" +
            (after.lore
              .find((l) => l.id === op.entry.id)
              ?.visibleTo?.map(
                (id) => after.characters.find((c) => c.id === id)?.name ?? id,
              )
              .join("、") ?? "全员"),
        ],
      };
    }
    case "putCharacter": {
      const role = base.characters.find(
        (c) => c.id === (op.characterId ?? base.characters[0].id),
      );
      if (!role)
        return {
          title: "新增角色「" + op.character.name + "」",
          details: [op.character.persona, op.opening],
        };
      const details: string[] = [];
      if (op.character.name !== role.name)
        details.push("角色名改为「" + op.character.name + "」");
      if (op.character.persona !== role.persona)
        details.push("人设：" + op.character.persona);
      if (op.opening !== role.opening) details.push("开场白：" + op.opening);
      return {
        title: "修改角色与开场",
        details: details.length ? details : ["内容没有变化"],
      };
    }
  }
}
