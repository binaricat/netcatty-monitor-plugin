import React from 'react';
import { definePlugin } from '@netcatty/plugin-sdk';
import { bindEnvironment, registerHostReactView } from '@netcatty/plugin-sdk/semantic-gpui';
import { MONITOR_WORKBENCH_VIEW_ID } from './services/hostBridge';
import { MonitorWorkbench } from './ui/MonitorWorkbench';

export default definePlugin({
  activate(context) {
    bindEnvironment(context.views, context.environment, context.clipboard);
    context.subscriptions.add(
      registerHostReactView(
        context.views,
        MONITOR_WORKBENCH_VIEW_ID,
        () => <MonitorWorkbench context={context} />,
      ),
    );
    context.subscriptions.add({
      dispose() {
        if (typeof context.views.setBadge === 'function') {
          void context.views.setBadge(MONITOR_WORKBENCH_VIEW_ID, null).catch(() => {});
        }
      },
    });
  },
});
