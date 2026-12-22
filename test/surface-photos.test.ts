import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withLoadablePhotos } from '../web/src/surface-photos.ts';

// B-468: an <img> cannot send the bearer token, so the page fetches each recipe-card photo with it and shows a blob.
const card = (photos: unknown[]) => ({
  version: 1,
  component: 'nerv-recipe-card',
  props: { title: 'Oat cake', body: '200 g oats', photos },
});

test('B-468: recipe-card photo addresses become loaded blob addresses, the rest of the card is kept', async () => {
  const asked: string[] = [];
  const out = (await withLoadablePhotos(
    card([{ url: '/api/photos/a1', caption: 'Plated', stepIndex: null }]),
    async (url) => {
      asked.push(url);
      return 'blob:local/1';
    },
  )) as ReturnType<typeof card>;
  assert.deepEqual(asked, ['/api/photos/a1']);
  assert.deepEqual(out.props.photos, [{ url: 'blob:local/1', caption: 'Plated', stepIndex: null }]);
  assert.equal(out.props.title, 'Oat cake');
});

test('B-468: a photo that fails to load keeps its address; other surfaces pass through unchanged', async () => {
  const failing = card([{ url: '/api/photos/b2' }]);
  const out = (await withLoadablePhotos(failing, async () => {
    throw new Error('refused');
  })) as ReturnType<typeof card>;
  assert.deepEqual(out.props.photos, [{ url: '/api/photos/b2' }]);
  const list = { version: 1, component: 'nerv-checklist-card', props: { items: [] } };
  assert.equal(await withLoadablePhotos(list, async () => 'blob:x'), list);
  assert.equal(await withLoadablePhotos(null, async () => 'blob:x'), null);
});
