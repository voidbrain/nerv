# B-493-T02: install Apple's container CLI

**Superseded 2026-12-21, do not run.** The owner chose the "agy block-list route" in chat: agy jobs stay on the host under agy's sandbox with deny rules (B-493-T06), and B-493-T02 closed as superseded. Kept as history.

Owner steps for [B-493](https://github.com/voidbrain/nerv/blob/main/docs/work/records/B-493.md) (step B-493-T02). Your choice of 2026-12-20: agy jobs run in a Linux container, Apple's `container` preferred, Docker Desktop the fallback. This Mac qualifies (Apple silicon, macOS 27.2.1). Run on the owner's Mac (NERV-01).

## 1. Install the package

Download the latest signed `container-…-installer-signed.pkg` from https://github.com/apple/container/releases and open it; the installer asks for your admin password.

Expected: the installer ends with "The installation was successful."

## 2. Start its service

```bash
container system start
```

Expected: it finishes without an error. If it offers to install a default kernel, answer `y`.

## 3. Check it answers

```bash
container --version
```

Expected: one line with a version number.

Reply "ok", or paste what step 2 or 3 printed. If you would rather keep Docker Desktop only, reply "docker" instead; the agent closes this step with that answer.
