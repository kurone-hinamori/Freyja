import type { ReactNode } from "react";
import { LICENSE_CHECKED, type Usage, type UsageGrant } from "../lib/licenses";

const USAGES: { id: Usage; label: string; icon: ReactNode }[] = [
  {
    id: "kindle",
    label: "Kindle の出版に使える",
    icon: <path d="M12 6.5C10 5 7 4.5 3.5 4.5v13.5c3.5 0 6.5.5 8.5 2 2-1.5 5-2 8.5-2V4.5C17 4.5 14 5 12 6.5zM12 6.5V20" />,
  },
  {
    id: "pixiv",
    label: "Pixiv の投稿に使える",
    icon: (
      <>
        <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
        <circle cx="8.5" cy="9.5" r="1.5" />
        <path d="M4 17l5-4.5 3.5 3 3.5-4 4.5 4.5" />
      </>
    ),
  },
];

const Icon = (props: { children: ReactNode }) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {props.children}
  </svg>
);

/** 画像の使い道のアイコン。使えると確かめたものだけを出す(ないものは、列がそろうよう場所だけ空ける) */
export function LicenseIcons(props: { grant: UsageGrant | null }) {
  return (
    <span className="licenses">
      {USAGES.map((u) => {
        const ok = props.grant?.usages.includes(u.id);
        const title = `${u.label}(${LICENSE_CHECKED} に確認)\n${props.grant?.why}`;
        return (
          <span key={u.id} className="license" {...(ok ? { title, role: "img", "aria-label": u.label } : {})}>
            {ok && <Icon>{u.icon}</Icon>}
          </span>
        );
      })}
    </span>
  );
}

/** アイコンの意味 */
export function LicenseLegend() {
  return (
    <p className="muted small-text license-legend">
      {USAGES.map((u) => (
        <span key={u.id}>
          <Icon>{u.icon}</Icon>
          {u.label}
        </span>
      ))}
      <span>配布元のライセンスで確かめたものだけに付けています。アイコンがないものは、不可か、はっきりしないものです。</span>
    </p>
  );
}
