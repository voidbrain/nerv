/** A page session on a test server, as the owner's dashboard gets one: a code made with the admin token, exchanged once. */
export async function ownerSession(origin: string, token: string): Promise<string> {
  const post = async (path: string, body: object, bearer?: string) =>
    (await (
      await fetch(origin + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(bearer ? { authorization: 'Bearer ' + bearer } : {}) },
        body: JSON.stringify(body),
      })
    ).json()) as { code: string; token: string };
  const { code } = await post('/api/session/codes', {}, token);
  return (await post('/api/session/exchange', { code })).token;
}
