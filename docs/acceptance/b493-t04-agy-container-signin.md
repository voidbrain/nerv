# B-493-T04: sign agy in once inside the container

**Superseded 2026-12-21, do not run.** The owner chose the "agy block-list route" in chat: agy jobs stay on the host under agy's sandbox with deny rules (B-493-T06), and B-493-T04 closed as superseded. Kept as history.

Owner steps for [B-493](https://github.com/voidbrain/nerv/blob/main/docs/work/records/B-493.md) (step B-493-T04). Run them in a Terminal on the owner's Mac (NERV-01) after B-493-T02 (Apple's `container` installed) and B-493-T03 (image `nerv-agy` built) are done. B-493-T03 keeps the names below in step with the image; with Docker Desktop as the fallback runtime, write `docker` where the commands say `container`.

## 1. The image and the sign-in volume exist

```bash
container image list | grep nerv-agy
container volume create nerv-agy-auth
```

Expected: a line naming `nerv-agy`; the volume command prints `nerv-agy-auth` (or says it already exists).

## 2. Sign in with the paste-code flow

```bash
container run --rm -it -v nerv-agy-auth:/agy-state nerv-agy agy login --no-browser
```

Expected: agy prints a sign-in URL and waits for a code. Open the URL in the Mac's browser, sign in with the Google account you use for Antigravity, copy the code the page shows, paste it into the Terminal and press Enter. agy says you are signed in and the prompt returns.

## 3. The sign-in survives a fresh container

```bash
container run --rm -v nerv-agy-auth:/agy-state nerv-agy agy login --status; echo "exit $?"
```

Expected: `exit 0`. Any other number means the sign-in was not kept in the volume.

Reply "ok", or paste what step 2 or 3 printed (never the code itself); the agent records the result in B-493-T04.
