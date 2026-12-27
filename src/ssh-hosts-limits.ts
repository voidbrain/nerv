/** F-174-T24: what the page and the service share about the saved SSH hosts; the page cannot load src/ssh-hosts.ts. */
export interface SshHost {
  /** The `Host` name in the owner's `~/.ssh/config`. */
  alias: string;
  label: string;
}

export const SSH_HOSTS_MAX = 8;
export const SSH_LABEL_MAX = 40;
