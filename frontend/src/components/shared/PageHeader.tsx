import type { ReactNode } from 'react';

export function PageIntro({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <p className="max-w-[72ch] text-[13px] leading-relaxed text-muted">{children}</p>
      {actions}
    </div>
  );
}
