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
import { Link } from 'react-router-dom';
import { ProjectSettingsEditor } from '../components/settings/ProjectSettingsEditor';
import { notificationsSupported, notificationsWanted, setNotificationsWanted } from '../hooks/useDesktopNotifications';
import { N_, tr } from '../i18n';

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
    <Card title={tr('Notifications')}>
      <div data-testid="notifications-setting" data-state={permission === 'unsupported' ? 'unsupported' : on ? 'on' : permission === 'denied' ? 'denied' : 'off'} className="space-y-2 text-[13px]">
        <p className="text-muted">{tr('While this interface is open, a new approval or other work waiting for you (a failed task, a review, a paused run, a stalled execution) shows a desktop notification. Nothing is sent outside this computer.')}</p>
        {permission === 'unsupported' ? <p>{tr('This browser does not support desktop notifications.')}</p>
          : permission === 'denied' ? <p>{tr('Blocked for this site in the browser settings. Allow notifications there, then come back.')}</p>
          : on ? (
            <p className="flex flex-wrap items-center gap-3">
              <StatusBadge status="AVAILABLE" label={tr('On')} />
              <button type="button" onClick={turnOff} className="text-primary hover:underline">{tr('Turn off')}</button>
            </p>
          ) : (
            <p className="flex flex-wrap items-center gap-3">
              <StatusBadge status="SKIP" label={tr('Off')} />
              <button type="button" onClick={() => { void turnOn(); }} className="text-primary hover:underline">{tr('Turn on desktop notifications')}</button>
            </p>
          )}
        <p className="text-xs text-faint">{tr('The CLI shows the same list:')} <Mono>kelvyron attention</Mono>.</p>
      </div>
    </Card>
  );
}

/** Settings changed in a terminal only: they lower or define protections, or run commands. */
const TERMINAL_ONLY: [string, string][] = [
  [N_('Execution policies'), 'kelvyron config set (trusted with kelvyron config trust)'],
  [N_('Security'), 'kelvyron security relocate, kelvyron doctor'],
  [N_('Interaction model'), 'kelvyron config set interaction'],
];

export function SettingsPage() {
  const { adapter, connection } = useRuntime();
  const status = useResource(selectors.status);
  const model = status.data?.interactionModel ?? null;
  return (
    <>
      <PageIntro>{tr('Settings are owned by the runtime. The project settings and agents below are changed here with your passkey; provider keys and settings on the Providers page. The browser stores three things only: your theme preference, the time you last opened the Brief, and whether desktop notifications are on.')}</PageIntro>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Card title={tr('Interface')}>
          <dl className="grid grid-cols-2 gap-3">
            <Field label={tr('Data source')}><StatusBadge status={adapter.mode === 'demo' ? 'SKIP' : 'AVAILABLE'} label={adapter.mode === 'demo' ? tr('Demo data') : tr('Runtime API')} tone={adapter.mode === 'demo' ? 'warning' : undefined} /></Field>
            <Field label={tr('Live updates')}>{tr(CONNECTION_LABEL[connection])}</Field>
            <Field label={tr('Runtime version')}>{status.data?.version ?? tr('unknown')}</Field>
          </dl>
          <div className="mt-3 border-t border-border pt-3" data-testid="interaction-model">
            <p className="text-xs font-medium text-faint">{tr('Interaction model')}</p>
            {model ? (
              <>
                <p className="mt-0.5 text-[13px] font-medium">{tr(INTERACTION_MODEL[model].label)} <span className="font-mono text-[11.5px] font-normal text-faint">{model}</span></p>
                <p className="mt-0.5 text-[13px] text-muted">{tr(INTERACTION_MODEL[model].detail)}</p>
              </>
            ) : <p className="mt-0.5 text-[13px] text-muted">{tr('Not reported by the runtime.')}</p>}
          </div>
          <p className="mt-3 text-xs text-faint">{tr('The data source is chosen when the interface is started')} (<Mono>npm run dev</Mono> {tr('or')} <Mono>npm run dev:demo</Mono>) {tr('and cannot be switched from the browser.')}</p>
        </Card>
        <NotificationsSetting />
        <div className="xl:col-span-2"><ProjectSettingsEditor /></div>
        <Card title={tr('Changed elsewhere')}>
          <ul className="space-y-2">
            <li><UnavailableNotice title={tr('Providers')}>{tr('Keys, provider order, models and budgets:')} <Link to="/providers" className="text-primary hover:underline">{tr('Providers page')}</Link></UnavailableNotice></li>
            {TERMINAL_ONLY.map(([name, cli]) => (
              <li key={name}><UnavailableNotice title={tr(name)}>{tr('In a terminal only, by design:')} <Mono>{cli}</Mono></UnavailableNotice></li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
