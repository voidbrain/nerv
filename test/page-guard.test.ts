// B-647-T06: the last look at a page before it goes out, which reads the text itself and trusts no parser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleaned, onlyTags } from '../src/page-clean.ts';

test('the last look at a page trusts no reading of it: each mark of a tag begins one that was let out', () => {
  const tags = ['p', 'p class id', '/p', 'br', '/p'];
  assert.equal(onlyTags('<p>a<p class="b" id="">c &lt;</p><br></p>', tags), true);
  for (const page of [
    '<p>a<p class="b" id="">c <</p><br></p>',
    '<p>a<p class="b" id="">c</p><br></p><link>',
    '<p>a<p class="b" id="">c</p><br>',
    '<p>a<p class="<link>" id="">c</p><br></p>',
    '<p>a<p id="" class="b">c</p><br></p>',
    '<p>a<p class="b" id="" x="">c</p><br></p>',
    '<p>a<!--b--><p class="b" id="">c</p><br></p>',
    "<p>a<p class='b' id=''>c</p><br></p>",
    '<P>a<p class="b" id="">c</p><br></p>',
  ])
    assert.equal(onlyTags(page, tags), false, page);
  // A name with such a mark in it: the page cannot go out as one.
  assert.equal(cleaned('<x<link>a'), undefined);
  assert.equal(cleaned('<!doctype a<link>a'), '<!DOCTYPE html><html><head></head><body>a</body></html>');
  assert.match(cleaned('<p a<b="1" c="2">a') ?? '', /<p c="2">a/);
});
