import {
  asksForWebImages,
  findItem,
  itemLookupReply,
  readHoboPlaces,
  readItemRequest,
  webImagesReply,
  type ItemMatch,
  type WebImageSearch,
} from './item-find.ts';
import type { ProcessClient } from './process-client.ts';
import type { ChatReply } from './runtime-api.ts';

/** F-143-T03, F-143-T05: what chat needs to find an item and to search the web for its images. */
export interface ItemChatHost {
  readonly nervous: ProcessClient;
  readonly home?: string;
  toolsProcess?(): ProcessClient;
}

const REMEMBERED_MS = 30 * 60_000;
const MAX_CONVERSATIONS = 50;

/**
 * "la ricetta del ragù non ha foto", "recupera il posto Rocca Calascio" find the item with no model; "trovane
 * qualcuna" / "find some" then searches Openverse for it. Nothing is saved or downloaded here.
 */
export class ItemChat {
  private readonly host: ItemChatHost;
  /** The item each conversation found last, for "trovane qualcuna". */
  private readonly found = new Map<string, { name: string; it: boolean; until: number }>();

  constructor(host: ItemChatHost) {
    this.host = host;
  }

  /** The answer to an item request, or undefined when the message is not one. */
  async answer(message: string, conversation: string): Promise<ChatReply | undefined> {
    const said = (reply: string, surface?: unknown): ChatReply => ({
      command: true,
      sortieId: '',
      reply,
      ...(surface ? { surface } : {}),
      steps: [],
      waiting: [],
    });
    const item = readItemRequest(message);
    if (!item) {
      const found = asksForWebImages(message) ? this.found.get(conversation) : undefined;
      if (!found || found.until <= Date.now()) return undefined;
      const web = await this.search(found.name, found.it);
      return said(web.reply, web.surface);
    }
    const lookup = await findItem(item, {
      recipes: async (query) => (await this.host.nervous.call('documents.matches', { query })) as ItemMatch[],
      places: (query) => {
        const toolsProcess = this.host.toolsProcess?.bind(this.host);
        if (!toolsProcess) throw new Error('The tools process is not running.');
        return readHoboPlaces({ home: this.host.home, toolsProcess }, query);
      },
    });
    const reply = itemLookupReply(item, lookup);
    if (lookup.state !== 'found') return said(reply);
    this.found.delete(conversation);
    this.found.set(conversation, { name: lookup.item.name, it: item.it, until: Date.now() + REMEMBERED_MS });
    if (this.found.size > MAX_CONVERSATIONS) this.found.delete(this.found.keys().next().value!);
    // "…non ha foto, trovane qualcuna": the lookup and the web search in one message.
    if (!asksForWebImages(message)) return said(reply);
    const web = await this.search(lookup.item.name, item.it);
    return said(`${reply}\n${web.reply}`, web.surface);
  }

  /**
   * The Openverse search for an item's name. The owner's words carry only the item's name and a count: a candidate's
   * title, creator, attribution and URLs are outside data (sortie-taint rule) and travel only in the reply's
   * `surface`, for the image-choice surface; no model reads them in this path.
   */
  private async search(name: string, it: boolean): Promise<{ reply: string; surface?: unknown }> {
    const result = (await this.host.nervous
      .call('openverse.search', { query: name.slice(0, 200) })
      .catch((e: unknown) => ({
        error: e instanceof Error ? e.message.slice(0, 300) : 'no answer',
      }))) as WebImageSearch;
    const reply = webImagesReply({ it }, name, result);
    return 'candidates' in result && result.candidates.length
      ? { reply, surface: { kind: 'image-candidates', item: name, candidates: result.candidates } }
      : { reply };
  }
}
