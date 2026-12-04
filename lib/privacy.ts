import type { DatabaseSync } from "node:sqlite";
import type { Session } from "./domain";
import type { memoryStore } from "./memory";

type Target =
  | { kind: "turn"; message: number }
  | { kind: "memory"; id: string }
  | { kind: "character" | "player" };
export function privacyStore(
  db: DatabaseSync,
  memory: ReturnType<typeof memoryStore>,
  transaction: <T>(fn: () => T) => T,
) {
  db.exec(
    "PRAGMA secure_delete=ON; INSERT INTO message_index(message_index,rank) VALUES('secure-delete',1)",
  );
  function redact(
    session: string,
    affected: string[],
    removedIds: Set<string>,
    summaryInvalid: boolean,
  ) {
    for (const row of db
      .prepare("SELECT id,record FROM diagnostics WHERE session=?")
      .all(session)) {
      const turn: Session["turns"][number] = JSON.parse(String(row.record));
      if (turn.redacted) continue;
      const evidence = [
        ...(turn.context.ledger?.included ?? []),
        ...(turn.context.ledger?.dropped ?? []),
        ...(turn.recall?.hits ?? []),
      ];
      if (
        !evidence.some(
          (e) => removedIds.has(e.id) || (summaryInvalid && e.id === "summary"),
        ) &&
        !affected.some(
          (t) =>
            t && JSON.stringify(turn).includes(JSON.stringify(t).slice(1, -1)),
        )
      )
        continue;
      db.prepare("UPDATE diagnostics SET record=? WHERE id=?").run(
        JSON.stringify({
          redacted: true,
          model: turn.model,
          input: "已因用户删除而清除",
          reply: "",
          context: {
            messages: [],
            flags: {},
            matches: [],
            omitted: 0,
            ledger: {
              budget: turn.context.ledger?.budget ?? 0,
              usage: turn.context.ledger?.usage ?? {},
              excluded: 0,
              timings: {},
              included: [],
              dropped: [],
            },
          },
        }),
        row.id,
      );
    }
  }
  function remove(
    session: string,
    sequence: number,
    player: string,
    target: Target,
  ) {
    transaction(() => {
      const s = memory.scope(session, player);
      if (
        !db
          .prepare("SELECT 1 FROM sessions WHERE id=? AND sequence=?")
          .get(session, sequence)
      )
        throw new Error("会话已更新，请重试");
      const owners = db
        .prepare(
          "SELECT * FROM owners WHERE player=?" +
            (target.kind === "player" ? "" : " AND work=? AND role=?"),
        )
        .all(player, ...(target.kind === "player" ? [] : [s.work, s.role]));
      if (target.kind === "character" || target.kind === "player") {
        for (const o of owners) {
          db.prepare(
            "DELETE FROM message_index WHERE rowid IN (SELECT id FROM messages WHERE session=?)",
          ).run(o.session);
          for (const table of [
            "messages",
            "diagnostics",
            "summaries",
            "maintenance",
            "owners",
          ])
            db.prepare("DELETE FROM " + table + " WHERE session=?").run(
              o.session,
            );
          db.prepare("DELETE FROM sessions WHERE id=?").run(o.session);
        }
        for (const table of ["memories", "memory_versions"])
          db.prepare(
            "DELETE FROM " +
              table +
              " WHERE player=?" +
              (target.kind === "player" ? "" : " AND work=? AND role=?"),
          ).run(player, ...(target.kind === "player" ? [] : [s.work, s.role]));
        if (target.kind === "player")
          db.prepare("DELETE FROM players WHERE id=?").run(player);
        return;
      }
      const affected: string[] = [],
        removedIds = new Set<string>();
      if (target.kind === "memory") {
        const item = memory.list(s).find((m) => m.id === target.id);
        if (!item) throw new Error("记忆不存在");
        affected.push(item.text);
        removedIds.add(item.id);
        db.prepare("DELETE FROM memories WHERE id=?").run(item.id);
      } else if (target.kind === "turn") {
        const rows = db
          .prepare(
            "SELECT * FROM messages WHERE session=? AND id>=? ORDER BY id LIMIT 2",
          )
          .all(session, target.message);
        if (
          rows.length !== 2 ||
          rows[0].id !== target.message ||
          rows[0].role !== "user" ||
          rows[1].role !== "assistant"
        )
          throw new Error("找不到完整回合");
        const ids = rows.map((r) => Number(r.id));
        for (const row of rows) {
          affected.push(String(row.content));
          removedIds.add("message-" + row.id);
          db.prepare("DELETE FROM message_index WHERE rowid=?").run(row.id);
          db.prepare("DELETE FROM messages WHERE id=?").run(row.id);
        }
        db.prepare(
          "DELETE FROM diagnostics WHERE session=? AND lastMessage=?",
        ).run(session, ids[1]);
        for (const item of memory
          .list(s)
          .filter((m) => m.sources.some((id) => ids.includes(id)))) {
          const keep = item.sources.filter((id) => !ids.includes(id));
          if (keep.length)
            db.prepare("UPDATE memories SET sources=? WHERE id=?").run(
              JSON.stringify(keep),
              item.id,
            );
          else {
            affected.push(item.text);
            removedIds.add(item.id);
            db.prepare("DELETE FROM memories WHERE id=?").run(item.id);
          }
        }
        db.prepare(
          "DELETE FROM summaries WHERE session=? AND throughId>=?",
        ).run(session, ids[0]);
      }
      memory.touch(s);
      for (const o of owners.filter((o) => o.lane === s.lane)) {
        redact(
          String(o.session),
          affected,
          removedIds,
          target.kind === "turn" && o.session === session,
        );
        db.prepare("UPDATE maintenance SET epoch=epoch+1 WHERE session=?").run(
          o.session,
        );
      }
      // Invalidate in-flight appends. The sequence inside the legacy JSON is read by session().
      db.prepare(
        "UPDATE sessions SET content=json_set(content,'$.sequence',sequence+1),sequence=sequence+1 WHERE id=?",
      ).run(session);
    });
    const checkpoint = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    if (checkpoint?.busy)
      throw new Error(
        "记录已删除；数据库正被其他进程读取，日志清理需等待其释放",
      );
  }
  return { remove };
}
