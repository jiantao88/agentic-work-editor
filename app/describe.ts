import type { Element, Operation, Work } from "../lib/domain";

type Effect = Work["actions"][number]["effects"][number];
type Condition = Work["lore"][number]["condition"];

const regions = { table: "茶几", sofa: "沙发" } as const;

export const pageKind = (layout: string) =>
  layout === "chat" ? "私信" : "场景";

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

export function elementText(e: Element) {
  return e.kind === "hotspot"
    ? regions[e.region] + "上的「" + e.label + "」"
    : "「" + e.label + "」按钮";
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
    "玩家这句话提到「" +
    condition.contains +
    "」" +
    (condition.flag ? "，并且已经「" + (flag ?? condition.flag) + "」" : "") +
    "时生效"
  );
}

export function missReason(
  work: Work,
  condition: Condition,
  match: { keyword: boolean; state: boolean },
) {
  if (!match.keyword) return "这句话没提到「" + condition.contains + "」";
  const flag = condition.flag && flagAction(work, condition.flag);
  return "还没有「" + (flag ?? condition.flag) + "」";
}

function elementChange(after: Work, prev: Element | undefined, next: Element) {
  if (!prev)
    return "加入" + elementText(next) + "：" + actionText(after, next.actionId);
  const parts: string[] = [];
  if (elementText(prev) !== elementText(next))
    parts.push(elementText(prev) + "改为" + elementText(next));
  if (prev.actionId !== next.actionId)
    parts.push("点击后改为：" + actionText(after, next.actionId));
  else if (parts.length) parts.push("点击效果不变");
  return parts.join("，") || elementText(next) + "没有变化";
}

export function describeOperation(base: Work, after: Work, op: Operation) {
  switch (op.op) {
    case "putPage": {
      const before = base.pages.find((p) => p.id === op.page.id);
      const details: string[] = [];
      if (before && before.title !== op.page.title)
        details.push("名称改为「" + op.page.title + "」");
      for (const e of op.page.elements) {
        const prev = before?.elements.find((x) => x.id === e.id);
        if (!prev || JSON.stringify(prev) !== JSON.stringify(e))
          details.push(elementChange(after, prev, e));
      }
      for (const prev of before?.elements ?? [])
        if (!op.page.elements.some((e) => e.id === prev.id))
          details.push("移除" + elementText(prev));
      return {
        title: before
          ? "修改" + pageKind(before.layout) + "「" + before.title + "」"
          : "新增" + pageKind(op.page.layout) + "「" + op.page.title + "」",
        details: details.length ? details : ["内容没有变化"],
      };
    }
    case "putElement": {
      const page = after.pages.find((p) => p.id === op.pageId);
      const prev = base.pages
        .find((p) => p.id === op.pageId)
        ?.elements.find((e) => e.id === op.element.id);
      return {
        title: "调整「" + (page?.title ?? op.pageId) + "」",
        details: [elementChange(after, prev, op.element)],
      };
    }
    case "putAction": {
      const before = base.actions.find((a) => a.id === op.action.id);
      return {
        title:
          (before ? "修改动作「" : "新增动作「") + op.action.label + "」",
        details: ["效果：" + actionText(after, op.action.id)],
      };
    }
    case "putLore": {
      const before = base.lore.find((l) => l.id === op.entry.id);
      return {
        title:
          (before ? "修改世界书「" : "新增世界书「") + op.entry.title + "」",
        details: [conditionText(after, op.entry.condition), op.entry.text],
      };
    }
    case "putCharacter": {
      const details: string[] = [];
      if (op.character.name !== base.character.name)
        details.push("角色名改为「" + op.character.name + "」");
      if (op.character.persona !== base.character.persona)
        details.push("人设：" + op.character.persona);
      if (op.opening !== base.opening) details.push("开场白：" + op.opening);
      return {
        title: "修改角色与开场",
        details: details.length ? details : ["内容没有变化"],
      };
    }
  }
}
