import { useState } from "react";
import type { Work } from "../lib/domain";

export default function RoleVisibility({
  roles,
  selected,
  change,
}: {
  roles: Work["characters"];
  selected?: string[];
  change: (ids?: string[]) => void;
}) {
  const [limited, setLimited] = useState(!!selected);
  return (
    <div className="role-visibility">
      <label>
        哪些角色知道
        <select
          value={limited ? "some" : "all"}
          onChange={(e) => {
            const some = e.target.value === "some";
            setLimited(some);
            change(some ? [roles[0].id] : undefined);
          }}
        >
          <option value="all">全员可见</option>
          <option value="some">仅指定角色</option>
        </select>
      </label>
      {limited &&
        roles.map((c) => (
          <label key={c.id}>
            <input
              type="checkbox"
              checked={selected?.includes(c.id) ?? false}
              disabled={selected?.length === 1 && selected[0] === c.id}
              onChange={(e) =>
                change(
                  e.target.checked
                    ? [...(selected ?? []), c.id]
                    : selected?.filter((id) => id !== c.id),
                )
              }
            />
            {c.name}
          </label>
        ))}
    </div>
  );
}
