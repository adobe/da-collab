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
import * as Y from 'yjs';
import { aem2doc } from '@adobe/da-parser';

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
      const numeric = decimal ?? hexadecimal;
      if (numeric !== undefined) {
        const codePoint = Number.parseInt(numeric, decimal !== undefined ? 10 : 16);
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

export function parseImageSrcs(html) {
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

function setUnique(map, ambiguous, key, value) {
  if (ambiguous.has(key)) {
    return;
  }
  const existing = map.get(key);
  if (existing && existing !== value) {
    map.delete(key);
    ambiguous.add(key);
  } else {
    map.set(key, value);
  }
}

// Temporary compatibility for @adobe/da-parser@2.2.1.
// Remove these helpers once @adobe/da-parser publishes adobe/da-tools#60.
export function restoreImageAssetSrcs(ydoc, html) {
  const sourceImages = parseImageSrcs(html);
  const liveImages = [];
  visitImages(ydoc.getXmlFragment('prosemirror'), (image) => {
    liveImages.push(image);
  });
  const exactSequence = liveImages.length === sourceImages.length
    && liveImages.every((image, index) => image.getAttribute('src') === sourceImages[index].src);
  const bySrc = new Map();
  if (!exactSequence) {
    const ambiguous = new Set();
    sourceImages.forEach(({ src, assetSrc }) => {
      if (!src || !assetSrc || ambiguous.has(src)) {
        return;
      }
      setUnique(bySrc, ambiguous, src, assetSrc);
    });
  }
  let restored = 0;
  ydoc.transact(() => {
    liveImages.forEach((image, index) => {
      if (image.getAttribute('dataAssetSrc')) {
        return;
      }
      const assetSrc = exactSequence
        ? sourceImages[index].assetSrc
        : bySrc.get(image.getAttribute('src'));
      if (assetSrc) {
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
    const ambiguous = new Set();
    posted.forEach((src, index) => {
      const storedSrc = stored[index];
      if (ambiguous.has(src) || src === 'about:error'
        || typeof storedSrc !== 'string' || !storedSrc.startsWith('./media_')) {
        return;
      }
      setUnique(srcPairs, ambiguous, src, storedSrc);
    });
    if (srcPairs.size > 0) {
      byAssetSrc.set(assetSrc, srcPairs);
    }
  });
}

function addSourceMappings(postedImages, storedImages, bySrc) {
  if (postedImages.length !== storedImages.length) {
    return;
  }
  const ambiguous = new Set();
  postedImages.forEach((posted, index) => {
    const stored = storedImages[index];
    if (posted.assetSrc || stored.assetSrc
      || typeof posted.src !== 'string'
      || typeof stored.src !== 'string'
      || !/^https:\/\//i.test(posted.src)
      || !stored.src.startsWith('./media_')) {
      return;
    }
    if (ambiguous.has(posted.src)) {
      return;
    }
    setUnique(bySrc, ambiguous, posted.src, stored.src);
  });
}

export function buildStoredMediaMap(postedImages, storedImages) {
  const byAssetSrc = new Map();
  const bySrc = new Map();
  addAssetMappings(postedImages, storedImages, byAssetSrc);
  addSourceMappings(postedImages, storedImages, bySrc);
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
