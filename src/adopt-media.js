/*
 * Copyright 2026 Adobe. All rights reserved.
 * This file is licensed to you under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License. You may obtain a copy
 * of the License at http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software distributed under
 * the License is distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR REPRESENTATIONS
 * OF ANY KIND, either express or implied. See the License for the specific language
 * governing permissions and limitations under the License.
 */
import * as Y from 'yjs';
import { aem2doc } from '@adobe/da-parser';
import { isDeliveryHost } from './site-config.js';

export const MEDIA_ADOPT_ORIGIN = Symbol('media-adopt');
const IMAGE_TAG = /<img\b[^>]*>/gi;
const ASSET_SRC_ATTRIBUTE = /(?:^|\s)data-asset-src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;
const EDIT_AS_IMAGE_ATTRIBUTE = /(?:^|\s)data-edit-as\s*=\s*(?:"image"|'image'|image)(?=[\s/>])/i;

function isImageEditTag(tag) {
  return EDIT_AS_IMAGE_ATTRIBUTE.test(tag);
}

function decodeHtmlEntities(value) {
  if (typeof value !== 'string') {
    return value;
  }
  return value.replace(
    /&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|(amp|quot|apos|lt|gt));?/g,
    (match, decimal, hexadecimal, named) => {
      if (decimal !== undefined) {
        const codePoint = Number.parseInt(decimal, 10);
        return codePoint >= 0 && codePoint <= 0x10FFFF
          && !(codePoint >= 0xD800 && codePoint <= 0xDFFF)
          ? String.fromCodePoint(codePoint)
          : '\uFFFD';
      }
      if (hexadecimal !== undefined) {
        const codePoint = Number.parseInt(hexadecimal, 16);
        return codePoint >= 0 && codePoint <= 0x10FFFF
          && !(codePoint >= 0xD800 && codePoint <= 0xDFFF)
          ? String.fromCodePoint(codePoint)
          : '\uFFFD';
      }
      const entities = {
        amp: '&',
        quot: '"',
        apos: "'",
        lt: '<',
        gt: '>',
      };
      return entities[named] ?? match;
    },
  );
}

function visitImages(node, callback) {
  node.toArray().forEach((child) => {
    if (child instanceof Y.XmlElement
      && child.nodeName === 'image'
      && child.getAttribute('editAs') !== 'image') {
      callback(child);
    }
    if (child instanceof Y.XmlElement || child instanceof Y.XmlFragment) {
      visitImages(child, callback);
    }
  });
}

function assetSrcsFromHtml(html) {
  return [...html.matchAll(IMAGE_TAG)]
    .filter(([tag]) => !isImageEditTag(tag))
    .map(([tag]) => {
      const match = tag.match(ASSET_SRC_ATTRIBUTE);
      return decodeHtmlEntities(match?.[1] ?? match?.[2] ?? match?.[3]);
    });
}

function parseImageSrcs(html) {
  const ydoc = new Y.Doc();
  try {
    aem2doc(html, ydoc);
    const images = [];
    const sourceAssetSrcs = assetSrcsFromHtml(html);
    let index = 0;
    visitImages(ydoc.getXmlFragment('prosemirror'), (image) => {
      const assetSrc = image.getAttribute('dataAssetSrc') || sourceAssetSrcs[index];
      const src = image.getAttribute('src');
      index += 1;
      if (typeof src === 'string') {
        images.push({
          assetSrc: typeof assetSrc === 'string' && assetSrc ? assetSrc : undefined,
          src,
        });
      }
    });
    return images;
  } finally {
    ydoc.destroy();
  }
}

export function collectImageSrcsFromDoc(ydoc) {
  const images = [];
  visitImages(ydoc.getXmlFragment('prosemirror'), (image) => {
    const assetSrc = image.getAttribute('dataAssetSrc');
    const src = image.getAttribute('src');
    if (typeof src === 'string') {
      images.push({
        assetSrc: typeof assetSrc === 'string' && assetSrc ? assetSrc : undefined,
        src,
      });
    }
  });
  return images;
}

export function restoreImageAssetSrcs(ydoc, html) {
  const sourceAssetSrcs = assetSrcsFromHtml(html);
  let index = 0;
  let restored = 0;
  ydoc.transact(() => {
    visitImages(ydoc.getXmlFragment('prosemirror'), (image) => {
      const existing = image.getAttribute('dataAssetSrc');
      const assetSrc = sourceAssetSrcs[index];
      index += 1;
      if (!existing && assetSrc) {
        image.setAttribute('dataAssetSrc', assetSrc);
        restored += 1;
      }
    });
  }, MEDIA_ADOPT_ORIGIN);
  return restored;
}

export function serializeImageAssetSrcs(html, ydoc) {
  const images = collectImageSrcsFromDoc(ydoc);
  let index = 0;
  return html.replace(IMAGE_TAG, (tag) => {
    if (isImageEditTag(tag)) {
      return tag;
    }
    const assetSrc = images[index]?.assetSrc;
    index += 1;
    if (!assetSrc || ASSET_SRC_ATTRIBUTE.test(tag)) {
      return tag;
    }
    const escapedAssetSrc = assetSrc.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
    return tag.replace(/\/?>$/, ` data-asset-src="${escapedAssetSrc}"$&`);
  });
}

export const collectImageSrcs = (html) => parseImageSrcs(html);

export const collectStoredImageSrcs = (html) => parseImageSrcs(html);

function groupByAssetSrc(images) {
  const groups = new Map();
  images.forEach(({ assetSrc, src }) => {
    if (!assetSrc || typeof src !== 'string') {
      return;
    }
    if (!groups.has(assetSrc)) {
      groups.set(assetSrc, []);
    }
    groups.get(assetSrc).push(src);
  });
  return groups;
}

function addAssetMappings(postedImages, storedImages, byAssetSrc) {
  const postedByAssetSrc = groupByAssetSrc(postedImages);
  const storedByAssetSrc = groupByAssetSrc(storedImages);
  postedByAssetSrc.forEach((posted, assetSrc) => {
    const stored = storedByAssetSrc.get(assetSrc) ?? [];
    if (posted.length !== stored.length) {
      return;
    }
    const srcPairs = new Map();
    posted.forEach((src, index) => {
      const storedSrc = stored[index];
      if (src !== 'about:error' && storedSrc.startsWith('./media_')) {
        srcPairs.set(src, storedSrc);
      }
    });
    if (srcPairs.size > 0) {
      byAssetSrc.set(assetSrc, srcPairs);
    }
  });
}

function addSourceMappings(postedImages, storedImages, deliveryHost, bySrc) {
  if (!isDeliveryHost(deliveryHost) || postedImages.length !== storedImages.length) {
    return;
  }
  const ambiguous = new Set();
  postedImages.forEach((posted, index) => {
    const stored = storedImages[index];
    if (posted.assetSrc || stored.assetSrc
      || typeof posted.src !== 'string'
      || typeof stored.src !== 'string'
      || !posted.src.startsWith(`https://${deliveryHost}/adobe/assets/`)
      || !stored.src.startsWith('./media_')) {
      return;
    }
    if (ambiguous.has(posted.src)) {
      return;
    }
    const existing = bySrc.get(posted.src);
    if (existing && existing !== stored.src) {
      bySrc.delete(posted.src);
      ambiguous.add(posted.src);
    } else {
      bySrc.set(posted.src, stored.src);
    }
  });
}

export function buildStoredMediaMap(postedImages, storedImages, { deliveryHost } = {}) {
  const byAssetSrc = new Map();
  const bySrc = new Map();
  addAssetMappings(postedImages, storedImages, byAssetSrc);
  addSourceMappings(postedImages, storedImages, deliveryHost, bySrc);
  return { byAssetSrc, bySrc };
}

export function adoptStoredMedia(ydoc, mediaMap) {
  let changed = 0;
  ydoc.transact(() => {
    visitImages(ydoc.getXmlFragment('prosemirror'), (image) => {
      const assetSrc = image.getAttribute('dataAssetSrc');
      const currentSrc = image.getAttribute('src');
      if (currentSrc === 'about:error') {
        return;
      }
      const storedSrc = assetSrc
        ? mediaMap.byAssetSrc.get(assetSrc)?.get(currentSrc)
        : mediaMap.bySrc.get(currentSrc);
      if (typeof storedSrc === 'string' && storedSrc && storedSrc !== currentSrc) {
        image.setAttribute('src', storedSrc);
        changed += 1;
      }
    });
  }, MEDIA_ADOPT_ORIGIN);
  return changed;
}
