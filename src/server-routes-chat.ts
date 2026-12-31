import { parseLaneNext } from './lane-next.ts';
import { validPage } from './comms-view.ts';
import { agentConversation, maySign, signedText } from './agent-name.ts';
import { ownerNames } from './chat-as.ts';
import { QueueCancelledError, QueueFullError, validChatConversation } from './request-queue.ts';
import { ActionStillRunning, RpcFault } from './rpc.ts';
import { confirmPushToTalkDraft, preparePushToTalkDraft, prepareSpokenReply, type VoiceLanguage } from './voice.ts';
import { MODEL_TIMEOUT_MS } from './model.ts';
import { MAX_STEPS } from './misato.ts';
import type { RouteContext } from './server-route-context.ts';
import { pageLanguage } from './server-routes-status.ts';
import type { ChatPictures } from './chat-pictures.ts';
import { MAX_PICTURE_BYTES, PICTURE_ID } from './picture-limits.ts';
import { pictureWords } from './picture-words.ts';
import type { StoreApi } from './runtime-api.ts';

const isPictureId = new RegExp(PICTURE_ID);

/** One area's routes, in the order server.ts tried them: true when this module answered. */
export async function handleChatRoutes(c: RouteContext): Promise<boolean> {
  const { store, options, req, res, url, path, reply, body } = c;
  if (req.method === 'GET' && path === '/api/chat') {
    // F-250-T01: admin only, as the POST: what Misato still sees of a chat's own conversation.
    const conversation = url.searchParams.get('conversation');
    if ([...url.searchParams.keys()].length !== 1 || !validChatConversation(conversation))
      throw new Error('Conversation is required: a short lowercase name or dashboard:<id>.');
    reply(200, { exchanges: (await store.chatHistory?.(conversation)) ?? [] });
  } else if (req.method === 'GET' && path === '/api/chat/history') {
    // F-250-T03: admin only, as the chat: what was said in every conversation, a page before the cursor `before`.
    const conversation = url.searchParams.get('conversation');
    const before = url.searchParams.get('before');
    if (
      [...url.searchParams.keys()].length !== (before === null ? 1 : 2) ||
      !validChatConversation(conversation) ||
      (before !== null && !/^[1-9]\d{0,14}$/.test(before))
    )
      throw new Error('Conversation is required, and before is a cursor of an earlier page.');
    const page = await store.chatOlder?.(conversation, before === null ? undefined : Number(before));
    reply(200, page ?? { events: [], next: null });
  } else if (req.method === 'POST' && path === '/api/chat') {
    // Admin only: a request to Misato, who plans and proposes actions through the gate.
    if (!store.chat) {
      reply(503, { error: 'Agent loop unavailable.' });
      return true;
    }
    const b = await body(req, 20000);
    if (
      Object.keys(b).some((k) => !['message', 'conversation', 'requestId', 'about', 'picture', 'as'].includes(k)) ||
      typeof b.message !== 'string' ||
      (!b.message.trim() && b.picture === undefined) ||
      (b.picture !== undefined && (typeof b.picture !== 'string' || !isPictureId.test(b.picture))) ||
      b.message.length > 4000 ||
      (b.about !== undefined && !validPage(b.about)) ||
      (b.conversation !== undefined && !validChatConversation(b.conversation)) ||
      (b.requestId !== undefined && (typeof b.requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(b.requestId)))
    )
      throw new Error(
        'Message is required: up to 4000 characters; conversation is a short lowercase name or dashboard:<id>; about is one line, up to 300 characters.',
      );
    // F-256-T87: an agent signs its message: it goes in a conversation of its own, never in one of the owner's.
    let [message, conversation] = [b.message.trim(), b.conversation as string | undefined];
    if (b.as !== undefined) {
      const { as } = b;
      if (typeof as !== 'string' || !maySign(as, ownerNames()) || conversation !== undefined || b.picture !== undefined)
        throw new Error(
          "as names the agent that writes, never the owner or one of NERV's own; with it, no conversation and no picture.",
        );
      [message, conversation] = [signedText(as, message), agentConversation(as)];
      if (message.length > 4000) throw new Error('Message is too long: up to 4000 characters with its signature.');
    }
    // Each step may wait for Misato and Casper.
    const budget = MODEL_TIMEOUT_MS * MAX_STEPS * 2 + 5000;
    req.setTimeout(budget);
    res.once('finish', () => req.socket.setTimeout(15000));
    const ac = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) ac.abort();
    };
    res.once('close', onClose);
    try {
      reply(
        200,
        await store.chat(message, conversation, {
          ...(typeof b.requestId === 'string' ? { requestId: b.requestId } : {}),
          ...(typeof b.about === 'string' ? { about: b.about } : {}),
          ...(typeof b.picture === 'string' ? { picture: b.picture } : {}),
          signal: ac.signal,
        }),
      );
    } catch (e) {
      if (e instanceof QueueFullError) reply(429, { error: e.message });
      else if (e instanceof QueueCancelledError) {
        if (!res.writableEnded) reply(499, { error: e.message });
      } else throw e;
    } finally {
      res.off('close', onClose);
    }
  } else if (req.method === 'POST' && path === '/api/chat/pictures') {
    // F-142-T03, admin only: a picture comes in first and gets an ID, which the message then names.
    const pictures = (store as StoreApi & { pictures?: ChatPictures }).pictures;
    if (!pictures) {
      reply(503, { error: 'Agent loop unavailable.' });
      return true;
    }
    const b = await body(req, Math.ceil((MAX_PICTURE_BYTES * 4) / 3) + 16_384);
    if (Object.keys(b).join() !== 'dataBase64' || typeof b.dataBase64 !== 'string')
      throw new Error('Expected dataBase64, one picture.');
    const kept = pictures.keep(Buffer.from(b.dataBase64, 'base64'));
    if ('id' in kept) reply(201, kept);
    else {
      const language = (await pageLanguage(store, options.language)) === 'it' ? 'it' : 'en';
      reply(400, { error: pictureWords(language)[kept.refused] });
    }
  } else if (req.method === 'POST' && path === '/api/voice/draft') {
    const b = await body(req, 20000);
    if (
      Object.keys(b).some((k) => !['transcript', 'language', 'conversation'].includes(k)) ||
      typeof b.transcript !== 'string' ||
      (b.language !== undefined && b.language !== 'it' && b.language !== 'en') ||
      (b.conversation !== undefined && !validChatConversation(b.conversation))
    ) {
      throw new Error('transcript is required; language must be it or en.');
    }
    reply(200, {
      draft: preparePushToTalkDraft(
        b.transcript,
        b.language as VoiceLanguage | undefined,
        store.handsFree?.(b.transcript.trim(), b.conversation as string | undefined) === true,
      ),
    });
  } else if (req.method === 'POST' && path === '/api/voice/confirm') {
    const b = await body(req, 20000);
    if (
      Object.keys(b).some((k) => !['transcript', 'confirmed', 'language', 'conversation', 'requestId'].includes(k)) ||
      typeof b.transcript !== 'string' ||
      typeof b.confirmed !== 'boolean' ||
      (b.language !== undefined && b.language !== 'it' && b.language !== 'en') ||
      (b.conversation !== undefined && !validChatConversation(b.conversation)) ||
      (b.requestId !== undefined && (typeof b.requestId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(b.requestId)))
    ) {
      throw new Error('transcript and confirmed boolean are required.');
    }
    const check = confirmPushToTalkDraft(
      b.transcript,
      b.confirmed,
      b.language as VoiceLanguage | undefined,
      // Asked again here: the page's word is never enough to skip the yes (B-605).
      store.handsFree?.(b.transcript.trim(), b.conversation as string | undefined) === true,
    );
    if (check.refused) {
      reply(403, { error: check.reason, refused: true, draft: check.draft });
      return true;
    }
    if (!check.accepted) {
      reply(400, { error: check.reason, accepted: false, draft: check.draft });
      return true;
    }
    if (!store.chat) {
      reply(200, { accepted: true, queued: false, draft: check.draft });
      return true;
    }
    const result = await store.chat(check.draft.transcript, b.conversation as string | undefined, {
      ...(typeof b.requestId === 'string' ? { requestId: b.requestId } : {}),
    });
    reply(200, { accepted: true, queued: true, draft: check.draft, result });
  } else if (req.method === 'POST' && path === '/api/voice/speak') {
    const b = await body(req, 20000);
    if (
      Object.keys(b).some((k) => !['text', 'language'].includes(k)) ||
      typeof b.text !== 'string' ||
      (b.language !== undefined && b.language !== 'it' && b.language !== 'en')
    ) {
      throw new Error('text is required; language must be it or en.');
    }
    reply(200, {
      speech: prepareSpokenReply(b.text, b.language as VoiceLanguage | undefined),
    });
  } else if (req.method === 'POST' && path === '/api/lanes') {
    // F-223-T05: proposes a lane and its one approval card; it never approves (only the owner's tap does).
    if (!store.proposeLane) {
      reply(503, { error: 'Lanes unavailable.' });
      return true;
    }
    const b = await body(req);
    if (
      Object.keys(b).some((k) => !['refs', 'next', 'runner', 'model', 'capUsd', 'jobs', 'until'].includes(k)) ||
      (b.runner !== undefined && typeof b.runner !== 'string') ||
      (b.next === undefined ? !Array.isArray(b.refs) : b.refs !== undefined) ||
      (Array.isArray(b.refs) && b.refs.some((r) => typeof r !== 'string')) ||
      typeof b.model !== 'string' ||
      (b.capUsd !== undefined && typeof b.capUsd !== 'number') ||
      (b.jobs !== undefined && typeof b.jobs !== 'number') ||
      (b.until !== undefined && typeof b.until !== 'string')
    )
      throw new Error(
        'A lane needs refs (repo:STEP-ID strings) or next (count, category and optionally repo), never both, model, capUsd (or jobs for an opencode lane) and optionally until.',
      );
    req.setTimeout(MODEL_TIMEOUT_MS + 5000);
    reply(
      200,
      await store.proposeLane({
        ...(b.next !== undefined ? { next: parseLaneNext(b.next) } : { refs: b.refs as string[] }),
        ...(b.runner !== undefined ? { runner: b.runner as string } : {}),
        model: b.model,
        ...(b.capUsd !== undefined ? { capUsd: b.capUsd as number } : {}),
        ...(b.jobs !== undefined ? { jobs: b.jobs as number } : {}),
        ...(b.until !== undefined ? { until: b.until as string } : {}),
      }),
    );
  } else if (req.method === 'POST' && path === '/api/actions') {
    // Admin only: one owner action through the per-action gate (F-017). Grant IDs never appear in the reply.
    if (!store.act) {
      reply(503, { error: 'Action gate unavailable.' });
      return true;
    }
    const b = await body(req, 40000);
    if (
      Object.keys(b).some((k) => !['request', 'tool', 'args', 'stage'].includes(k)) ||
      typeof b.request !== 'string' ||
      !b.request.trim() ||
      typeof b.tool !== 'string' ||
      !b.args ||
      typeof b.args !== 'object' ||
      Array.isArray(b.args) ||
      (b.stage !== undefined && !['prototype', 'test', 'production'].includes(b.stage as string))
    )
      throw new Error('Action needs request, tool and args (an object); stage is prototype, test or production.');
    req.setTimeout(MODEL_TIMEOUT_MS + 5000);
    res.once('finish', () => req.socket.setTimeout(15000));
    try {
      reply(
        200,
        await store.act({
          request: b.request,
          tool: b.tool,
          args: b.args as Record<string, unknown>,
          ...(b.stage !== undefined ? { stage: b.stage as 'production' } : {}),
        }),
      );
    } catch (e) {
      if (e instanceof RpcFault && e.code === -32602)
        throw new Error('Invalid action: request up to 4000 characters, tool up to 100, at most 50 arguments.');
      // B-424: still deciding or running; the caller follows the sortie's events for the outcome.
      if (e instanceof ActionStillRunning) {
        reply(202, { outcome: 'running', sortieId: e.sortieId });
        return true;
      }
      throw e;
    }
  } else {
    return false;
  }
  return true;
}
