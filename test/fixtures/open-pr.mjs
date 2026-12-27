/**
 * What a stand-in gh answers for the PR of an invented job: open, at commit `cccc…`, into main; nothing for any other
 * call.
 * @param {string[]} args
 * @param {string} jobId
 */
export const openPr = (args, jobId) =>
  args[0] === 'pr' && args[1] === 'view'
    ? JSON.stringify({
        state: 'OPEN',
        isDraft: false,
        isCrossRepository: false,
        headRefOid: 'c'.repeat(40),
        headRefName: `coding/${jobId}`,
        baseRefName: 'main',
        headRepositoryOwner: { login: 'voidbrain' },
      })
    : '';
