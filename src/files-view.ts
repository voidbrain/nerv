/** F-174-T13: what the base tells the Coding page about folders and files (src/files.ts). */
export interface FilePlace {
  id: string;
  label: string;
  /** Repositories and worktrees stand together under one heading, and so do the saved SSH hosts (F-174-T26). */
  group?: 'projects' | 'hosts';
  /** F-174-T15: a primary checkout or an install folder: shown, never edited. */
  readOnly?: true;
  /** F-174-T15: a coding job's worktree, which the job may be changing: editing it warns first. */
  job?: true;
}
export interface FileListing {
  /** On another computer also a file's size, the day of the last change (2026-12-27), and links, which do not open. */
  entries: { name: string; kind: 'file' | 'folder' | 'link'; size?: number; day?: string }[];
  /** There are more than are listed. */
  more: boolean;
  /** The folder's whole path on another computer. */
  at?: string;
}
export type FileRead = { name: string } & (
  { text: string; hidden: boolean } | { missing: 'binary' | 'large'; size?: number }
);
