// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';

/** Selected record id kept in the URL (?id=), so details are linkable and survive reloads. */
export function useSelection(param = 'id'): [string | null, (id: string | null) => void] {
  const [params, setParams] = useSearchParams();
  const selected = params.get(param);
  const select = useCallback((id: string | null) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (id) next.set(param, id); else next.delete(param);
      return next;
    });
  }, [param, setParams]);
  return [selected, select];
}
