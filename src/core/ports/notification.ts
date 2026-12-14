import type { PortResult } from './result';
import type { Tx } from './tx';

export type NotificationCondition =
  | 'stock_low'
  | 'task_due'
  | 'backup_failed'
  | 'handoff'
  | 'post_due'
  | 'post_failed'
  | 'integration_degraded'
  | 'master_data_changed';

export interface NotificationPort {
  /** Owner alerts only. There is no in-app inbox. */
  alert(
    input: {
      condition: NotificationCondition;
      conditionKey: string;
      title: string;
      body: string;
    },
    tx: Tx,
  ): PortResult<{ sent: boolean }>;
}
