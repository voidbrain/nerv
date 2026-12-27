/** F-174-T13: what the base tells the Coding page about folders and files (src/files.ts). */
export interface FilePlace {
  id: string;
  label: string;
  /** Repositories and worktrees stand together under one heading. */
  group?: 'projects';
  /** F-174-T15: a primary checkout or an install folder: shown, never edited. */
  readOnly?: true;
  /** F-174-T15: a coding job's worktree, which the job may be changing: editing it warns first. */
  job?: true;
}
export interface FileListing {
  entries: { name: string; kind: 'file' | 'folder' }[];
  /** There are more than are listed. */
  more: boolean;
}
export type FileRead = { name: string } & (
  { text: string; hidden: boolean } | { missing: 'binary' | 'large'; size?: number }
);
