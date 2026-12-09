import type { PortResult } from './result';
import type { Tx } from './tx';

export interface ScheduledJob {
  jobId: string;
  moduleId: string;
  kind: string;
  runAt: string;
  payload: Record<string, unknown>;
}

export interface SchedulerPort {
  register(
    input: {
      moduleId: string;
      kind: string;
      runAt: string;
      payload: Record<string, unknown>;
      idempotencyKey?: string;
    },
    tx: Tx,
  ): Promise<PortResult<{ jobId: string }>>;
  cancel(jobId: string, tx: Tx): Promise<PortResult<void>>;
  list(moduleId: string): Promise<PortResult<ScheduledJob[]>>;
}
