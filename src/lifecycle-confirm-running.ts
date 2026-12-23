import type { ServiceHost, ServiceReceipt } from './node-lifecycle-execution.ts';

export async function confirmRunningUpdate(_host: ServiceHost, _fence: number): Promise<ServiceReceipt> {
  throw Error('Not built yet.');
}
