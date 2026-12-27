/**
 * What a stand-in gh answers for the PR of an invented job: open, at `head`, into main; nothing for any other call.
 */
export const openPr = (args: string[], jobId: string, head = 'c'.repeat(40)) =>
  args[0] === 'pr' && args[1] === 'view'
    ? JSON.stringify({
        state: 'OPEN',
        isDraft: false,
        isCrossRepository: false,
        headRefOid: head,
        headRefName: `coding/${jobId}`,
        baseRefName: 'main',
        headRepositoryOwner: { login: 'voidbrain' },
      })
    : '';
