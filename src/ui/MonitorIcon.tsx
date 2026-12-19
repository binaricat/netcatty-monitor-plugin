import * as M from '@netcatty/plugin-sdk/semantic';
import React from 'react';

export type MonitorIconName = 'hosts' | 'online' | 'warnings' | 'critical' | 'cpu' | 'memory';

export function MonitorIcon({ name }: { name: MonitorIconName }) {
  return (
    <M.Image src={`asset:assets/ui/${name}.svg`} alt="" width={15} height={15} />
  );
}
