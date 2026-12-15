// @ts-check
// F-138-T02: a stand-in brain that reports its cloud key refused, then accepted, then refused (and one bad message).
const send = process.send?.bind(process);
if (!send) throw new Error('auth-brain runs as a forked child');
send({ nerv: 'auth', credential: 'cloud', ok: false });
send({ nerv: 'auth', credential: 'telegram', ok: false });
send({ nerv: 'auth', credential: 'cloud', ok: false });
send({ nerv: 'auth', credential: 'cloud', ok: true });
send({ nerv: 'auth', credential: 'cloud', ok: false }, undefined, {}, () => process.disconnect?.());
