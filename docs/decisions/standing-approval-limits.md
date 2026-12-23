# Default limits and opencode-local under a standing queue approval (B-447-T04)

Status: **decided** 2026-12-18, owner in chat "1 B 2 B": a default 12-hour end time (B-447-T05); opencode-local refused under a standing approval (B-447-T06). Source: the post-merge security review of #1888 (F-185-T34), recorded as B-447.

> 2026-12-23: the owner replaced answer 1 (the 12-hour end): a queue the owner has set works with no card and no default end
> ([queue setting](queue-setting-approval.md), F-268; not built yet). Answer 2 (opencode-local asks) stays.

## Problem

A standing queue approval starts batches with no card and lets each job push and open its PR with no card. Today steps and end time are optional, so the default card has no limit and lasts until Pause or Stop. opencode-local jobs run unsandboxed (`src/coding-agents.ts:93`) while the grant lives in SQLite.

## 1. Default limit

| Option | Reading |
|---|---|
| A. None (today) | Lasts until Pause or Stop |
| B. A default end time (for example 12 hours) | The card says when it ends; the owner can raise it |
| C. A default step limit (for example 10) | Ends after that many steps; queue health names the limit (B-441-T07) |
| D. Both | The first limit reached ends it |

## 2. opencode-local under a standing approval

| Option | Reading |
|---|---|
| A. Allowed (today) | Unsandboxed jobs run with no card |
| B. Refused | A job on opencode-local asks with its own card |

## How to answer

Reply in chat with one letter for each question, for example "1 D, 2 B". The answer becomes steps of B-447.
