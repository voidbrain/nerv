/** GET /api/eva/instances, as src/eva-pool.ts answers it. Plain, so the page reads it without the pool's code. */
export type EvaInstanceState = 'running' | 'waiting' | 'uncertain';

export interface EvaInstanceInfo {
  readonly jobId: string;
  readonly evaClass: 'eva-00' | 'eva-01' | 'eva-02' | 'eva-03';
  readonly pilot: string | null;
  readonly state: EvaInstanceState;
  readonly sortieId?: string | null;
  readonly started?: string;
}

export interface EvaMachineInstances {
  readonly machineId: string;
  readonly machineName: string;
  readonly self: boolean;
  readonly online: boolean;
  readonly reported: boolean;
  readonly limits?: { readonly instances: number; readonly memoryMb?: number; readonly modelSlots?: number };
  readonly instances: readonly EvaInstanceInfo[];
}

export interface EvaInstancesSnapshot {
  readonly machines: readonly EvaMachineInstances[];
}
