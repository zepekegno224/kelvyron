// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { useRuntime } from '../app/providers';
import { selectors, useResource } from '../hooks/useResource';
import { Card, Field, Mono } from '../components/shared/Card';
import { StatusBadge } from '../components/shared/StatusBadge';
import { UnavailableNotice } from '../components/shared/states';
import { PageIntro } from '../components/shared/PageHeader';
import { CONNECTION_LABEL, INTERACTION_MODEL } from '../utils/labels';
import { useState } from 'react';
import { notificationsSupported, notificationsWanted, setNotificationsWanted } from '../hooks/useDesktopNotifications';

/**
 * Desktop notifications: while the interface is open, a new approval or other work waiting for a
 * person shows a browser notification. Only the on/off preference is stored, in this browser.
 */
function NotificationsSetting() {
  const supported = notificationsSupported();
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(supported ? Notification.permission : 'unsupported');
  const [wanted, setWanted] = useState(notificationsWanted());
  const on = wanted && permission === 'granted';
  const turnOn = async () => {
    const p = permission === 'granted' ? 'granted' : await Notification.requestPermission();
    setPermission(p);
    if (p === 'granted') { setNotificationsWanted(true); setWanted(true); }
  };
  const turnOff = () => { setNotificationsWanted(false); setWanted(false); };
  return (
    <Card title="Notifications">
      <div data-testid="notifications-setting" data-state={permission === 'unsupported' ? 'unsupported' : on ? 'on' : permission === 'denied' ? 'denied' : 'off'} className="space-y-2 text-[13px]">
        <p className="text-muted">While this interface is open, a new approval or other work waiting for you (a failed task, a review, a paused run, a stalled execution) shows a desktop notification. Nothing is sent outside this computer.</p>
        {permission === 'unsupported' ? <p>This browser does not support desktop notifications.</p>
          : permission === 'denied' ? <p>Blocked for this site in the browser settings. Allow notifications there, then come back.</p>
          : on ? (
            <p className="flex flex-wrap items-center gap-3">
              <StatusBadge status="AVAILABLE" label="On" />
              <button type="button" onClick={turnOff} className="text-primary hover:underline">Turn off</button>
            </p>
          ) : (
            <p className="flex flex-wrap items-center gap-3">
              <StatusBadge status="SKIP" label="Off" />
              <button type="button" onClick={() => { void turnOn(); }} className="text-primary hover:underline">Turn on desktop notifications</button>
            </p>
          )}
        <p className="text-xs text-faint">The CLI shows the same list: <Mono>bootstrap attention</Mono>.</p>
      </div>
    </Card>
  );
}

const SECTIONS: [string, string | null][] = [
  ['General and runtime', 'bootstrap config set'],
  ['Projects and operating mode', 'bootstrap mode set'],
  ['Agents', 'bootstrap agent activate / deactivate'],
  ['Providers', 'bootstrap provider list / check'],
  ['Execution policies', 'bootstrap config set (trusted with bootstrap config trust)'],
  ['Security', 'bootstrap security relocate, bootstrap doctor'],
];

export function SettingsPage() {
  const { adapter, connection } = useRuntime();
  const status = useResource(selectors.status);
  const model = status.data?.interactionModel ?? null;
  return (
    <>
      <PageIntro>Settings are owned by the runtime. The runtime does not expose a settings API yet, so runtime settings are read only here and point to the CLI. The browser stores three things only: your theme preference, the time you last opened the Brief, and whether desktop notifications are on.</PageIntro>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Card title="Interface">
          <dl className="grid grid-cols-2 gap-3">
            <Field label="Data source"><StatusBadge status={adapter.mode === 'demo' ? 'SKIP' : 'AVAILABLE'} label={adapter.mode === 'demo' ? 'Demo data' : 'Runtime API'} tone={adapter.mode === 'demo' ? 'warning' : undefined} /></Field>
            <Field label="Live updates">{CONNECTION_LABEL[connection]}</Field>
            <Field label="Runtime version">{status.data?.version ?? 'unknown'}</Field>
          </dl>
          <div className="mt-3 border-t border-border pt-3" data-testid="interaction-model">
            <p className="text-xs font-medium text-faint">Interaction model</p>
            {model ? (
              <>
                <p className="mt-0.5 text-[13px] font-medium">{INTERACTION_MODEL[model].label} <span className="font-mono text-[11.5px] font-normal text-faint">{model}</span></p>
                <p className="mt-0.5 text-[13px] text-muted">{INTERACTION_MODEL[model].detail}</p>
              </>
            ) : <p className="mt-0.5 text-[13px] text-muted">Not reported by the runtime.</p>}
          </div>
          <p className="mt-3 text-xs text-faint">The data source is chosen when the interface is started (<Mono>npm run dev</Mono> or <Mono>npm run dev:demo</Mono>) and cannot be switched from the browser.</p>
        </Card>
        <NotificationsSetting />
        <Card title="Runtime settings">
          <ul className="space-y-2">
            {SECTIONS.map(([name, cli]) => (
              <li key={name}><UnavailableNotice title={name}>{cli ? <>Not editable from the web interface yet. CLI: <Mono>{cli}</Mono></> : 'Not implemented in the runtime yet.'}</UnavailableNotice></li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
