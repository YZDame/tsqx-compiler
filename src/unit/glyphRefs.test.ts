import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { parseCairoGlyphSvg } from '../texGlyphCache';

test('TeX glyph links resolve after namespacing in interactive SVG', () => {
  const parsed = parseCairoGlyphSvg('<svg><defs><path id="a"/></defs><use xlink:href="#a"/><use href="#a"/></svg>', 'A');
  assert.ok(parsed);
  const id = parsed.defs.match(/id="([^"]+)"/)?.[1];
  assert.ok(id && id !== 'a');
  assert.equal(parsed.body, `<use xlink:href="#${id}"/><use href="#${id}"/>`);
});
