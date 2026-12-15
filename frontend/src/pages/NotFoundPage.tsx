// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { Link } from 'react-router-dom';
import { Card } from '../components/shared/Card';
import { EmptyState } from '../components/shared/states';
import { tr } from '../i18n';

export function NotFoundPage() {
  return <Card><EmptyState title={tr('Page not found')}>{tr('This address does not exist.')} <Link to="/" className="text-primary hover:underline">{tr('Go to the brief')}</Link>.</EmptyState></Card>;
}
