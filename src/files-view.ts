/** F-174-T13: what the base tells the Coding page about folders and files (src/files.ts). */
export interface FilePlace {
  id: string;
  label: string;
  /** Repositories and worktrees stand together under one heading. */
  group?: 'projects';
}
export interface FileListing {
  entries: { name: string; kind: 'file' | 'folder' }[];
  /** There are more than are listed. */
  more: boolean;
}
export type FileRead = { name: string } & (
  { text: string; hidden: boolean } | { missing: 'binary' | 'large' | 'database'; size?: number }
);
