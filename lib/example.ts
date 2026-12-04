import { validate, type Work, type Patch } from "./domain";

export function initial(title: string): Work {
  return validate({
    title,
    character: {
      name: "林晚",
      persona:
        "你是合租室友林晚，做深夜电台直播。刚下播，说话轻松、熟悉，偶尔有点困。",
    },
    opening: "刚下播。客厅那盏小灯还亮着，你也没睡吗？",
    startPageId: "dm",
    pages: [{ id: "dm", title: "室友私信", layout: "chat", elements: [] }],
    actions: [],
    lore: [],
  });
}
export const examples: Patch[] = [
  {
    summary: "加入客厅",
    operations: [
      {
        op: "putPage",
        page: {
          id: "living",
          title: "深夜客厅",
          layout: "scene",
          backdrop: "/art/night-lounge.webp",
          regions: [
            { id: "table", label: "茶几", x: 52, y: 74 },
            { id: "sofa", label: "沙发", x: 40, y: 52 },
          ],
          elements: [
            {
              id: "serve",
              kind: "button",
              label: "放下夜宵",
              actionId: "place_snack",
            },
            {
              id: "back",
              kind: "button",
              label: "回到私信",
              actionId: "return_dm",
            },
          ],
        },
      },
      {
        op: "putAction",
        action: {
          id: "enter_living",
          label: "去客厅",
          effects: [{ kind: "navigate", pageId: "living" }],
        },
      },
      {
        op: "putAction",
        action: {
          id: "return_dm",
          label: "回私信",
          effects: [{ kind: "navigate", pageId: "dm" }],
        },
      },
      {
        op: "putAction",
        action: {
          id: "place_snack",
          label: "放下夜宵",
          effects: [
            { kind: "setFlag", key: "snackPlaced", value: true },
            { kind: "event", text: "你把夜宵放在了茶几上。" },
          ],
        },
      },
      {
        op: "putElement",
        pageId: "dm",
        element: {
          id: "door",
          kind: "button",
          label: "去客厅",
          actionId: "enter_living",
        },
      },
    ],
  },
  {
    summary: "茶几热区",
    operations: [
      {
        op: "putElement",
        pageId: "living",
        element: {
          id: "serve",
          kind: "hotspot",
          region: "table",
          label: "放下夜宵",
          actionId: "place_snack",
        },
      },
    ],
  },
  {
    summary: "夜宵世界书",
    operations: [
      {
        op: "putLore",
        entry: {
          id: "late_meal",
          title: "下播后的口味",
          text: "你下播后只吃咸口，最爱海苔饭团。",
          condition: { flag: "snackPlaced", keywords: ["夜宵"] },
        },
      },
    ],
  },
];
