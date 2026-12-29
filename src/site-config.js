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

const AEM_API = 'https://api.aem.live';
const CACHE_DURATION_MS = 300_000;
const TRANSIENT_CACHE_DURATION_MS = 30_000;
const MAX_CONFIG_CACHE_ENTRIES = 128;
const SAFE_SITE_SEGMENT = /^[a-z0-9-]+$/i;
const DELIVERY_HOST = /^delivery-[a-z0-9-]+\.adobeaemcloud\.com$/;
const configCache = new Map();

function configRows(config) {
  if (Array.isArray(config?.data)) {
    return config.data;
  }

  if (config?.[':type'] === 'multi-sheet') {
    const firstSheetName = Array.isArray(config[':names']) ? config[':names'][0] : undefined;
    const firstSheet = firstSheetName ? config[firstSheetName] : undefined;
    if (Array.isArray(firstSheet?.data)) {
      return firstSheet.data;
    }
  }

  return [];
}

function configValue(rows, key) {
  const value = rows.find((row) => row?.key === key)?.value;
  return value === undefined || value === null ? undefined : String(value).trim();
}

function cacheResult(cacheKey, value, now, duration) {
  configCache.delete(cacheKey);
  configCache.set(cacheKey, { value, expiresAt: now + duration });
  while (configCache.size > MAX_CONFIG_CACHE_ENTRIES) {
    const oldestKey = configCache.keys().next().value;
    configCache.delete(oldestKey);
  }
}

function warnLookupFailure(status) {
  // Keep config diagnostics useful without logging request headers or errors.
  // eslint-disable-next-line no-console
  console.warn('[docroom] 3S site config lookup failed', status);
}

export const isDeliveryHost = (host) => typeof host === 'string' && DELIVERY_HOST.test(host);

export function siteFromDocName(docName) {
  try {
    const url = new URL(docName);
    if (url.origin !== AEM_API) {
      return null;
    }
    const match = url.pathname.match(/^\/([^/]+)\/sites\/([^/]+)\/source(?:\/|$)/);
    if (!match || !SAFE_SITE_SEGMENT.test(match[1]) || !SAFE_SITE_SEGMENT.test(match[2])) {
      return null;
    }
    return { org: match[1], site: match[2] };
  } catch {
    return null;
  }
}

export async function getThreeSConfig({
  org,
  site,
  authorization,
  fetchFn = globalThis.fetch,
  now = Date.now,
}) {
  if (typeof org !== 'string' || !SAFE_SITE_SEGMENT.test(org)
    || typeof site !== 'string' || !SAFE_SITE_SEGMENT.test(site)) {
    return null;
  }

  const cacheKey = JSON.stringify([org, site]);
  const time = now();
  const cached = configCache.get(cacheKey);
  if (cached && cached.expiresAt > time) {
    return cached.value;
  }
  if (cached) {
    configCache.delete(cacheKey);
  }

  const options = {
    headers: authorization === undefined ? {} : { authorization },
  };
  try {
    const response = await fetchFn(
      `${AEM_API}/${org}/sites/${site}/config/editor/da.json`,
      options,
    );
    if (response.status === 401 || response.status === 403) {
      return null;
    }
    if (response.status >= 500) {
      cacheResult(cacheKey, null, time, TRANSIENT_CACHE_DURATION_MS);
      warnLookupFailure(response.status);
      return null;
    }
    if (response.status !== 200) {
      cacheResult(cacheKey, null, time, CACHE_DURATION_MS);
      return null;
    }

    let rows;
    try {
      rows = configRows(await response.json());
    } catch {
      cacheResult(cacheKey, null, time, TRANSIENT_CACHE_DURATION_MS);
      warnLookupFailure(response.status);
      return null;
    }

    const repositoryType = configValue(rows, 'aem.repositoryType');
    const repositoryId = configValue(rows, 'aem.repositoryId');
    const value = repositoryType === '3S' && isDeliveryHost(repositoryId)
      ? {
        deliveryHost: repositoryId,
        authorOrigin: `https://${repositoryId.replace(/^delivery-/, 'author-')}`,
      }
      : null;
    cacheResult(cacheKey, value, time, CACHE_DURATION_MS);
    return value;
  } catch (error) {
    const status = typeof error?.status === 'number' ? error.status : 0;
    if (status === 401 || status === 403) {
      return null;
    }
    cacheResult(cacheKey, null, time, TRANSIENT_CACHE_DURATION_MS);
    warnLookupFailure(status);
    return null;
  }
}

export function clearThreeSConfigCache() {
  configCache.clear();
}
