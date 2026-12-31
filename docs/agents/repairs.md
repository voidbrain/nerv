# A repair closes the door

Read before you open a PR that repairs something, or close the record of a trouble.

For every trouble (a bug record, a repair in passing, a finding of a role, a queue that stood, a word of the owner): see it, find the cause, repair it, look for it elsewhere, then keep it away for good. The failing test still comes first. The PR answers eight short lines (`tools/repair-lines.mjs` names each that is missing, empty or short of what it asks):

- **Trouble**: what went wrong.
- **Who handles it**: a role, never a person, and who takes over when it does not move in its time.
- **Cause**: as measured, not guessed; or "not known" with who looks further.
- **Repair**: what was changed.
- **If it fails**: how it is undone or stopped, after how many tries, and who is told.
- **Proof**: how, by whom and by when. The record closes with what was seen, where and when, on the thing itself; green CI proves only the checks it ran. A repair without a record puts the proof as a note on the record the PR names.
- **Looked for elsewhere**: the search, the places and the number found.
- **Kept away by**: the first that can: a check, a script or skill, a role, a rule or procedure with who judges; or "nothing", with why no machine can and who judges. It names one that exists.

In a public repository give the number of projects searched, never the names of private ones.
