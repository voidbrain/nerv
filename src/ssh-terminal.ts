/**
 * F-174-T25 (docs/decisions/coding-remote-hosts.md, section 3): the command line of a terminal over SSH to a saved host.
 * `ssh` alone authenticates and judges the host key: nothing here sets StrictHostKeyChecking, and the agent is not
 * forwarded. Plain TypeScript, no framework.
 */

/** `ssh -tt` to the saved host's `Host` name of `~/.ssh/config`; it never waits on a prompt NERV cannot show. */
export function sshCommand(alias: string): string[] {
  return [
    'ssh',
    '-tt',
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=10',
    '-o',
    'ServerAliveInterval=30',
    '-o',
    'ServerAliveCountMax=3',
    '-o',
    'ForwardAgent=no',
    alias,
  ];
}
