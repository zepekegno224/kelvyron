// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup, configure } from '@testing-library/react';
// Cycle 2.14 (audit A413-07): findBy* and waitFor wait up to 1 s by default, which a loaded machine
// can exceed while a page renders. They still fail when the element never appears.
configure({ asyncUtilTimeout: 5_000 });
afterEach(() => cleanup());
