// F-138-T02: a stand-in brain that reports its cloud key refused, then accepted, then refused (and one bad message).
process.send({ nerv: 'auth', credential: 'cloud', ok: false });
process.send({ nerv: 'auth', credential: 'telegram', ok: false });
process.send({ nerv: 'auth', credential: 'cloud', ok: false });
process.send({ nerv: 'auth', credential: 'cloud', ok: true });
process.send({ nerv: 'auth', credential: 'cloud', ok: false }, () => process.disconnect());
