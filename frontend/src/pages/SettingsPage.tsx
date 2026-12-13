import { useRuntime } from '../app/providers';
import { selectors, useResource } from '../hooks/useResource';
import { Card, Field, Mono } from '../components/shared/Card';
import { StatusBadge } from '../components/shared/StatusBadge';
import { UnavailableNotice } from '../components/shared/states';
import { PageIntro } from '../components/shared/PageHeader';

const SECTIONS: [string, string][] = [
  ['General and runtime', 'bootstrap config set'],
  ['Projects and operating mode', 'bootstrap mode set'],
  ['Agents', 'bootstrap agent activate / deactivate'],
  ['Providers', 'bootstrap provider list / check'],
  ['Execution policies', 'bootstrap config set (trusted with bootstrap config trust)'],
  ['Security', 'bootstrap security relocate, bootstrap doctor'],
  ['Notifications', 'not implemented in the runtime'],
];

export function SettingsPage() {
  const { adapter, connection } = useRuntime();
  const status = useResource(selectors.status);
  return (
    <>
      <PageIntro>Settings are owned by the runtime. The runtime does not expose a settings API yet, so this page is read only and points to the CLI. Only your theme preference and the time you last opened the Brief are stored in the browser.</PageIntro>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Card title="Interface">
          <dl className="grid grid-cols-2 gap-3">
            <Field label="Data source"><StatusBadge status={adapter.mode === 'demo' ? 'SKIP' : 'AVAILABLE'} label={adapter.mode === 'demo' ? 'Demo data' : 'Runtime API'} tone={adapter.mode === 'demo' ? 'warning' : undefined} /></Field>
            <Field label="Live updates">{connection}</Field>
            <Field label="Runtime version">{status.data?.version ?? 'unknown'}</Field>
            <Field label="Interaction model">{status.data?.interactionModel ?? 'unknown'}</Field>
          </dl>
          <p className="mt-3 text-xs text-faint">The data source is chosen when the interface is started (<Mono>npm run dev</Mono> or <Mono>npm run dev:demo</Mono>) and cannot be switched from the browser.</p>
        </Card>
        <Card title="Runtime settings">
          <ul className="space-y-2">
            {SECTIONS.map(([name, cli]) => (
              <li key={name}><UnavailableNotice title={name}>Not editable from the web interface yet. CLI: <Mono>{cli}</Mono></UnavailableNotice></li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
