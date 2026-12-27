import assert from 'node:assert/strict';
import test from 'node:test';
import { foldersInOrder, placeOfWindow, projectOf, startPlace, used } from '../src/folder-order.ts';
import type { SavedWindow } from '../src/terminal-view.ts';

const at = { x: 0, y: 0, width: 1, height: 1 };
const win = (w: Partial<SavedWindow>): SavedWindow => ({ id: 'w', folder: 'home', ...at, ...w });

test('the place a window works in; none for another computer, an install or a window that has not picked one', () => {
  const place = (w: Partial<SavedWindow>) => placeOfWindow(win(w));
  assert.deepEqual(place({ folder: 'relay/fix' }), { place: 'project:relay/fix', path: '' });
  assert.deepEqual(place({ folder: 'relay/fix', within: 'src/a' }), { place: 'project:relay/fix', path: 'src/a' });
  assert.deepEqual(place({}), { place: 'home', path: '' });
  assert.deepEqual(place({ within: 'Desktop/x' }), { place: 'desktop', path: 'x' });
  assert.equal(place({ folder: 'home', host: 'studio' }), null);
  assert.equal(place({ folder: 'install/.nerv-app' }), null);
  assert.deepEqual(place({ show: 'git', folder: 'relay' }), { place: 'project:relay', path: '' });
  assert.equal(place({ show: 'git', folder: 'git' }), null);
  assert.deepEqual(place({ show: 'files', folder: 'documents', path: 'a' }), { place: 'documents', path: 'a' });
  assert.equal(place({ show: 'files', folder: 'files' }), null);
  assert.equal(place({ show: 'files', folder: 'ssh:studio', path: 'src' }), null);
  assert.equal(place({ show: 'file', folder: 'ssh:studio', path: 'src/a.ts' }), null);
  assert.deepEqual(place({ show: 'file', folder: 'project:relay', path: 'src/a.ts' }), {
    place: 'project:relay',
    path: 'src',
  });
  assert.deepEqual(place({ show: 'database', folder: 'project:relay/fix', path: 'a.db' }), {
    place: 'project:relay/fix',
    path: '',
  });
  assert.equal(place({ show: 'database', folder: 'database' }), null);
  assert.equal(place({ show: 'database', folder: 'nerv', path: 'nerv.sqlite' }), null);
  assert.equal(projectOf('project:relay/fix'), 'relay/fix');
  assert.equal(projectOf('documents'), '');
});

test('a new window starts where the owner was last, else in the last folder used that it can show', () => {
  const there = (id: string) => id !== 'relay/gone';
  const fix = { place: 'project:relay/fix', path: 'src' };
  const home = { place: 'home', path: '' };
  const recent = ['project:relay/gone', 'documents', 'project:relay/lane'];
  assert.deepEqual(startPlace(fix, recent, there), fix);
  assert.deepEqual(startPlace(home, recent, there), home);
  assert.deepEqual(startPlace(home, recent, there, true), { place: 'project:relay/lane', path: '' }, 'projects only');
  assert.deepEqual(startPlace(null, recent, there), { place: 'documents', path: '' });
  // A window that starts by itself asks nothing of another computer.
  assert.deepEqual(startPlace(null, ['ssh:studio', ...recent], there), { place: 'documents', path: '' });
  assert.deepEqual(startPlace({ place: 'project:relay/gone', path: '' }, [], there), null);
  assert.equal(startPlace(null, [], there), null);
});

test('the last folders used: the newest first, each once, ten at most', () => {
  assert.deepEqual(used(['a', 'b'], 'b'), ['b', 'a']);
  assert.equal(used(['a', 'b'], 'a').length, 2);
  const many = Array.from({ length: 10 }, (_, i) => `f${i}`);
  assert.deepEqual(used(many, 'new'), ['new', ...many.slice(0, 9)]);
});

test('the folders in use come first, the finished ones last, and each once', () => {
  const folders = ['home', 'relay/a', 'relay/b', 'relay/c', 'relay/d', 'relay/e', 'relay/f', 'relay'].map((id) => ({
    id,
  }));
  const use = {
    open: ['relay/e', 'relay/c', 'relay/e'],
    working: ['relay/d', 'relay/c'],
    recent: ['relay/b', 'relay/e'],
    done: ['relay/a', 'relay/b', 'relay/c'],
  };
  const order = (own?: string) => foldersInOrder(folders, use, own).map(({ folder, group }) => `${group} ${folder.id}`);
  assert.deepEqual(order(), [
    'open relay/e',
    'open relay/c',
    'working relay/d',
    'recent relay/b',
    'rest home',
    'rest relay/f',
    'rest relay',
    'done relay/a',
  ]);
  // The window's own folder is not one that another window has open, unless another has it too.
  assert.equal(order('relay/c')[1], 'working relay/d');
  assert.equal(order('relay/c')[2], 'working relay/c');
  assert.deepEqual(order('relay/e').slice(0, 2), ['open relay/c', 'open relay/e']);
  // A list that names its places otherwise.
  const places = [{ id: 'nerv' }, { id: 'project:relay/a' }, { id: 'project:relay/d' }];
  assert.deepEqual(
    foldersInOrder(places, use).map((x) => x.folder.id),
    ['project:relay/d', 'nerv', 'project:relay/a'],
  );
});
