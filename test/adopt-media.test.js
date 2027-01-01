/*
 * Copyright 2027 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */
import assert from 'node:assert';
import * as Y from 'yjs';
import { aem2doc, doc2aem } from '@adobe/da-parser';
import {
  adoptStoredMedia, buildStoredMediaMap, collectImageSrcsFromDoc,
  MEDIA_ADOPT_ORIGIN, parseImageSrcs, restoreImageAssetSrcs, serializeImageAssetSrcs,
} from '../src/adopt-media.js';

const externalSrc = (name) => `https://images.example.com/${name}.png`;
const page = (images) => `<main><div><p>${images}</p></div></main>`;

describe('Stored media adoption', () => {
  it('collects image sources from the live Y.Doc', () => {
    const ydoc = new Y.Doc();
    aem2doc(page(
      '<img src="https://images.example.com/live.png" data-asset-src="asset-live">'
      + '<img src="./media_existing.webp">',
    ), ydoc);

    assert.deepEqual(collectImageSrcsFromDoc(ydoc), [
      { assetSrc: 'asset-live', src: 'https://images.example.com/live.png' },
      { assetSrc: undefined, src: './media_existing.webp' },
    ]);
    ydoc.destroy();
  });

  it('pairs images by dataAssetSrc and preserves per-source order', () => {
    const postedHtml = page(
      `<img src="${externalSrc('first')}" data-asset-src="asset-a">`
      + `<img src="${externalSrc('second')}" data-asset-src="asset-a">`,
    );
    const posted = parseImageSrcs(postedHtml);
    const stored = parseImageSrcs(page(
      '<img src="./media_first.webp" data-asset-src="asset-a">'
      + '<img src="./media_second.webp" data-asset-src="asset-a">',
    ));
    const mediaMap = buildStoredMediaMap(posted, stored);
    const ydoc = new Y.Doc();
    aem2doc(postedHtml, ydoc);
    restoreImageAssetSrcs(ydoc, postedHtml);
    let updateOrigin;
    ydoc.on('update', (_update, origin) => {
      updateOrigin = origin;
    });

    assert.equal(adoptStoredMedia(ydoc, mediaMap), 2);
    assert.equal(updateOrigin, MEDIA_ADOPT_ORIGIN);
    assert(doc2aem(ydoc).includes('src="./media_first.webp"'));
    assert(doc2aem(ydoc).includes('src="./media_second.webp"'));
    ydoc.destroy();
  });

  it('decodes HTML entities in data-asset-src without double-encoding on adoption', () => {
    const src = externalSrc('entity');
    const assetSrc = 'asset&report';
    const postedHtml = page(`<img src="${src}" data-asset-src="asset&amp;report">`);
    const storedHtml = page('<img src="./media_entity.webp" data-asset-src="asset&amp;report">');
    const posted = parseImageSrcs(postedHtml);
    const stored = parseImageSrcs(storedHtml);

    assert.equal(posted[0].assetSrc, assetSrc);
    assert.equal(stored[0].assetSrc, assetSrc);
    const mediaMap = buildStoredMediaMap(posted, stored);
    const ydoc = new Y.Doc();
    aem2doc(postedHtml, ydoc);
    restoreImageAssetSrcs(ydoc, postedHtml);

    assert.equal(adoptStoredMedia(ydoc, mediaMap), 1);
    const output = doc2aem(ydoc);
    assert(output.includes('src="./media_entity.webp"'));
    const serialized = serializeImageAssetSrcs(postedHtml, ydoc);
    assert(serialized.includes('data-asset-src="asset&amp;report"'));
    assert(!serialized.includes('asset&amp;amp;report'));
    ydoc.destroy();
  });

  it('does not let an image-as-link shift positional data-asset-src pairing', () => {
    const src = externalSrc('normal');
    const html = page(
      '<a href="https://example.com/" data-edit-as="image" data-asset-src="anchor-id">'
      + 'Linked image</a>'
      + `<img src="${src}" data-asset-src="img-id">`,
    );
    const posted = parseImageSrcs(html);
    assert.equal(posted.length, 1);
    assert.equal(posted[0].assetSrc, 'img-id');

    const stored = parseImageSrcs(page(
      '<a href="https://example.com/" data-edit-as="image">Linked image</a>'
      + '<img src="./media_normal.webp" data-asset-src="img-id">',
    ));
    assert.equal(stored.length, 1);
    assert.equal(stored[0].assetSrc, 'img-id');

    const mediaMap = buildStoredMediaMap(posted, stored);
    const ydoc = new Y.Doc();
    aem2doc(html, ydoc);
    restoreImageAssetSrcs(ydoc, html);
    assert.equal(adoptStoredMedia(ydoc, mediaMap), 1);
    const output = serializeImageAssetSrcs(doc2aem(ydoc), ydoc);
    assert(output.includes('href="https://example.com/"'));
    assert(output.includes('src="./media_normal.webp"'));
    assert(output.includes('data-asset-src="img-id"'));
    ydoc.destroy();
  });

  it('skips img data-edit-as=image symmetrically before a normal img', () => {
    const src = externalSrc('normal');
    const html = page(
      '<img src="https://images.example.com/edit-as.webp" data-edit-as="image" '
      + 'data-asset-src="wrong-id">'
      + `<img src="${src}" data-asset-src="right-id">`,
    );
    const posted = parseImageSrcs(html);
    assert.equal(posted.length, 1);
    assert.equal(posted[0].src, src);
    assert.equal(posted[0].assetSrc, 'right-id');

    const storedHtml = page(
      '<img src="./media_edit_as.webp" data-edit-as="image">'
      + '<img src="./media_normal.webp" data-asset-src="right-id">',
    );
    const stored = parseImageSrcs(storedHtml);
    assert.equal(stored.length, 1);
    assert.equal(stored[0].src, './media_normal.webp');
    assert.equal(stored[0].assetSrc, 'right-id');

    const mediaMap = buildStoredMediaMap(posted, stored);
    const ydoc = new Y.Doc();
    aem2doc(html, ydoc);
    restoreImageAssetSrcs(ydoc, html);
    assert.equal(adoptStoredMedia(ydoc, mediaMap), 1);
    const output = serializeImageAssetSrcs(doc2aem(ydoc), ydoc);
    assert(output.includes('data-edit-as="image"'));
    assert(output.includes('src="./media_normal.webp"'));
    assert(output.includes('data-asset-src="right-id"'));
    assert(!/<img\b[^>]*data-asset-src="wrong-id"/i.test(output));
    ydoc.destroy();
  });

  it('uses an unambiguous index pairing for unsigned generic HTTPS URLs', () => {
    const src = externalSrc('unsigned');
    const posted = parseImageSrcs(page(`<img src="${src}">`));
    const stored = parseImageSrcs(page('<img src="./media_unsigned.webp">'));
    const mediaMap = buildStoredMediaMap(posted, stored);
    assert.equal(mediaMap.bySrc.get(src), './media_unsigned.webp');

    const ydoc = new Y.Doc();
    aem2doc(page(`<img src="${src}">`), ydoc);
    assert.equal(adoptStoredMedia(ydoc, mediaMap), 1);
    assert(doc2aem(ydoc).includes('src="./media_unsigned.webp"'));
    ydoc.destroy();
  });

  it('guards duplicate asset-src sources against conflicting stored targets', () => {
    const src = externalSrc('duplicate');
    const posted = [
      { assetSrc: 'asset-a', src },
      { assetSrc: 'asset-a', src },
    ];

    const conflicting = buildStoredMediaMap(posted, [
      { assetSrc: 'asset-a', src: './media_one.webp' },
      { assetSrc: 'asset-a', src: './media_two.webp' },
    ]);
    assert.equal(conflicting.byAssetSrc.has('asset-a'), false);

    const identical = buildStoredMediaMap(posted, [
      { assetSrc: 'asset-a', src: './media_same.webp' },
      { assetSrc: 'asset-a', src: './media_same.webp' },
    ]);
    assert.equal(
      identical.byAssetSrc.get('asset-a')?.get(src),
      './media_same.webp',
    );

    const ydoc = new Y.Doc();
    aem2doc(page(`<img src="${src}" data-asset-src="asset-a">`), ydoc);
    restoreImageAssetSrcs(ydoc, page(`<img src="${src}" data-asset-src="asset-a">`));
    assert.equal(adoptStoredMedia(ydoc, conflicting), 0);
    assert(doc2aem(ydoc).includes(`src="${src}"`));
    ydoc.destroy();

    const identicalYdoc = new Y.Doc();
    aem2doc(page(`<img src="${src}" data-asset-src="asset-a">`), identicalYdoc);
    restoreImageAssetSrcs(
      identicalYdoc,
      page(`<img src="${src}" data-asset-src="asset-a">`),
    );
    assert.equal(adoptStoredMedia(identicalYdoc, identical), 1);
    assert(doc2aem(identicalYdoc).includes('src="./media_same.webp"'));
    identicalYdoc.destroy();
  });

  it('never adopts about:error or ambiguous external sources', () => {
    const ydoc = new Y.Doc();
    aem2doc(page('<img src="about:error" data-asset-src="asset-a">'), ydoc);
    restoreImageAssetSrcs(ydoc, page('<img src="about:error" data-asset-src="asset-a">'));
    assert.equal(adoptStoredMedia(ydoc, {
      byAssetSrc: new Map([['asset-a', new Map([['about:error', './media_bad.webp']])]]),
      bySrc: new Map(),
    }), 0);
    assert(doc2aem(ydoc).includes('src="about:error"'));

    const duplicate = externalSrc('duplicate');
    const ambiguous = buildStoredMediaMap(
      [{ assetSrc: undefined, src: duplicate }, { assetSrc: undefined, src: duplicate }],
      [
        { assetSrc: undefined, src: './media_one.webp' },
        { assetSrc: undefined, src: './media_two.webp' },
      ],
    );
    assert.equal(ambiguous.bySrc.has(duplicate), false);
    ydoc.destroy();
  });

  it('skips self-closing data-edit-as="image" img tags symmetrically', () => {
    const html = page('<img src="./media_link.webp" data-asset-src="urn:edit-as" data-edit-as="image"/><img src="./media_real.webp" data-asset-src="urn:real">');
    const ydoc = new Y.Doc();
    aem2doc(html, ydoc);
    restoreImageAssetSrcs(ydoc, html);
    const out = serializeImageAssetSrcs(doc2aem(ydoc), ydoc);
    assert(out.includes('src="./media_real.webp"'));
    assert(out.includes('data-asset-src="urn:real"'));
    assert(!/<img\b[^>]*data-asset-src="urn:edit-as"/i.test(out));
    ydoc.destroy();
  });

  it('matches by src instead of index when live Yjs has pending inserted images', () => {
    const backendHtml = page('<img src="./media_existing.webp" data-asset-src="urn:existing">');
    const ydoc = new Y.Doc();
    aem2doc(
      page('<img src="./media_new_pending.webp"><img src="./media_existing.webp">'),
      ydoc,
    );
    assert.equal(restoreImageAssetSrcs(ydoc, backendHtml), 1);
    const out = serializeImageAssetSrcs(doc2aem(ydoc), ydoc);
    assert(!out.includes('src="./media_new_pending.webp" data-asset-src'));
    assert(out.includes('src="./media_existing.webp"'));
    assert(out.includes('data-asset-src="urn:existing"'));
    ydoc.destroy();
  });
});
