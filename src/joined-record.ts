/** F-174-T18, F-174-T15: what a device does in one place of the Coding page joins one sortie, while NERV runs. */
interface Use {
  sortieId?: string;
  label: string;
  device: string;
}
export interface Recorder<U extends Use> {
  /** Writes one use into the ledger and answers its sortie. */
  record: (use: U) => Promise<string>;
}
/** The sortie of each device and place since NERV started: a use joins the one before it. */
const sorties = new WeakMap<object, Map<string, string>>();

export async function recorded<U extends Use>(to: Recorder<U>, use: U): Promise<void> {
  const known = sorties.get(to) ?? new Map<string, string>();
  sorties.set(to, known);
  const key = JSON.stringify([use.device, use.label]);
  const sortieId = known.get(key);
  known.set(key, await to.record({ ...use, ...(sortieId && { sortieId }) }));
}
