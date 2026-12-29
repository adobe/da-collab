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
import { getThreeSConfig, isDeliveryHost, siteFromDocName } from './site-config.js';

const SIGNATURE_PARAMS = new Set(['token']);
const URL_CHAR = '[^\\s"\'<>]';
const DELIVERY_ORIGIN_PREFIX = 'https://delivery-';

const escapeRegExp = (url) => url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function paramName(pair) {
  return new URLSearchParams(pair).keys().next().value;
}

function removeTokenParam(url) {
  const hashIndex = url.indexOf('#');
  const queryEnd = hashIndex === -1 ? url.length : hashIndex;
  const queryIndex = url.indexOf('?');
  if (queryIndex === -1 || queryIndex > queryEnd) {
    return url;
  }
  const pairs = url.slice(queryIndex + 1, queryEnd).split('&');
  const kept = pairs.filter((pair) => !SIGNATURE_PARAMS.has(paramName(pair)));
  if (kept.length === pairs.length) {
    return url;
  }
  const query = kept.length > 0 ? `?${kept.join('&')}` : '';
  return `${url.slice(0, queryIndex)}${query}${url.slice(queryEnd)}`;
}

function stripSignature(rawUrl) {
  const encoded = rawUrl.includes('&amp;');
  const url = encoded ? rawUrl.replaceAll('&amp;', '&') : rawUrl;
  const stripped = removeTokenParam(url);
  if (stripped === url) {
    return rawUrl;
  }
  return encoded ? stripped.replaceAll('&', '&amp;') : stripped;
}

export function stripDeliveryTokens(html, deliveryHost) {
  if (!isDeliveryHost(deliveryHost)) {
    return html;
  }
  const ownUrl = new RegExp(
    `(?<![^\\s"'<>,])https://${escapeRegExp(deliveryHost)}(?:[/?#]${URL_CHAR}*)?(?!${URL_CHAR})`,
    'g',
  );
  return html.replace(ownUrl, (match) => {
    const url = match.replace(/,+$/, '');
    return `${stripSignature(url)}${match.slice(url.length)}`;
  });
}

export async function prepareHelixSave({
  docName,
  html,
  authorization,
  fetchFn = globalThis.fetch,
}) {
  const unchanged = { html, headers: {}, deliveryHost: null };
  const site = siteFromDocName(docName);
  if (!site || !authorization || !html.includes(DELIVERY_ORIGIN_PREFIX)) {
    return unchanged;
  }

  try {
    const config = await getThreeSConfig({
      ...site,
      authorization,
      fetchFn,
    });
    if (!config) {
      return unchanged;
    }
    if (!html.includes(`https://${config.deliveryHost}`)) {
      return unchanged;
    }
    return {
      html: stripDeliveryTokens(html, config.deliveryHost),
      headers: {
        'x-content-source-authorization': authorization,
        'x-img-src-policy': `https://${config.deliveryHost}`,
      },
      deliveryHost: config.deliveryHost,
    };
  } catch {
    // Keep credentials out of save-preparation diagnostics.
    // eslint-disable-next-line no-console
    console.warn('[docroom] 3S save preparation skipped');
    return unchanged;
  }
}
