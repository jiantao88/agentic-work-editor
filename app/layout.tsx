import type { ReactNode } from "react";
import "./style.css";
export const metadata = {
  title: "幕间 · 互动作品编辑器",
  description: "创作、编辑和试玩互动作品",
};
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
