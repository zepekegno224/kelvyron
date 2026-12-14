// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import type { ReactNode } from 'react';

export function PageIntro({ children, actions }: { children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <p className="max-w-[72ch] text-[13px] leading-relaxed text-muted">{children}</p>
      {actions}
    </div>
  );
}
