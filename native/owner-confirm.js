// F-174-T73: asks the person at this Mac to confirm with Touch ID, an Apple Watch or the Mac's password, in the dialog
// of macOS itself (LocalAuthentication). NERV never sees what is typed there.
// Run: osascript -l JavaScript owner-confirm.js confirm, with {"reason":"..."} on its standard input
// Output: {"ok":true} only for a yes; else {"ok":false,"why":"away" or the error number of LocalAuthentication}.
// `silent` shows no dialog: macOS then says no by itself (for the test).
ObjC.import('CoreGraphics');
ObjC.import('Foundation');
ObjC.import('LocalAuthentication');

const DEVICE_OWNER = 2; // LAPolicyDeviceOwnerAuthentication

/** Whether this user's session is on the screen and not locked. */
function atTheMac() {
  const session = $.CGSessionCopyCurrentDictionary();
  const now = session ? ObjC.deepUnwrap(ObjC.castRefToObject(session)) : undefined;
  return !!now && !!now.kCGSSessionOnConsoleKey && !now.CGSSessionScreenIsLocked;
}

function confirm({ reason, silent }) {
  if (!atTheMac()) return { ok: false, why: 'away' };
  const context = $.LAContext.alloc.init;
  context.interactionNotAllowed = !!silent;
  let answer;
  context.evaluatePolicyLocalizedReasonReply(DEVICE_OWNER, reason, (yes, error) => {
    answer = yes === true || yes === 1 ? { ok: true } : { ok: false, why: String(error.code) };
  });
  while (!answer) $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.1));
  return answer.ok && !atTheMac() ? { ok: false, why: 'away' } : answer;
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- osascript calls it
function run([command]) {
  if (command !== 'confirm') throw new Error('Unknown command.');
  const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const text = $.NSString.alloc.initWithDataEncoding(input, $.NSUTF8StringEncoding).js;
  return JSON.stringify(confirm(JSON.parse(text)));
}
