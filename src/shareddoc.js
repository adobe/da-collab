/*
 * Copyright 2025 Adobe. All rights reserved.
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
import * as syncProtocol from 'y-protocols/sync.js';
import * as awarenessProtocol from 'y-protocols/awareness.js';
import * as encoding from 'lib0/encoding.js';
import * as decoding from 'lib0/decoding.js';
import {
  aem2doc, doc2aem, json2doc, doc2json,
} from '@adobe/da-parser';
import debounce from './debounce.js';
import {
  adoptStoredMedia, buildStoredMediaMap, collectImageSrcs, collectStoredImageSrcs,
  MEDIA_ADOPT_ORIGIN, restoreImageAssetSrcs, serializeImageAssetSrcs,
} from './adopt-media.js';
import { prepareHelixSave } from './project3s-save.js';

const wsReadyStateConnecting = 0;
const wsReadyStateOpen = 1;

/**
 * Convert a da-admin source path to the Helix path format.
 *
 * da-admin paths look like `/source/{org}/{site}/{rest}`; the equivalent Helix
 * path is `/{org}/sites/{site}/source/{rest}`. Paths already in Helix format
 * (`/{org}/sites/{site}/source/...`) and paths that don't match the da-admin
 * source shape are returned unchanged.
 * @param {string} pathname - the URL pathname (leading slash included)
 */
export const toHelixPath = (pathname) => {
  const segs = pathname.split('/').filter(Boolean);
  // Already Helix format: {org}/sites/{site}/source/...
  if (segs[1] === 'sites' && segs[3] === 'source') {
    return pathname;
  }
  // da-admin format: source/{org}/{site}/{rest}
  if (segs[0] === 'source' && segs.length >= 3) {
    const [, org, site, ...rest] = segs;
    return `/${org}/sites/${site}/source/${rest.join('/')}`;
  }
  return pathname;
};

/**
 * Manual local-testing override. Normal deployments leave IS_HELIX unset.
 * 'false' forces da-admin without rewriting URLs; 'true' and 'local' force
 * Helix at api.aem.live and localhost:3000, respectively.
 * @param {object} [env] - the worker environment
 * @returns {{
 *   isHelix: boolean,
 *   rewriteUrl: (url: string) => string,
 * } | undefined}
 */
function getLocalTestBackendOverride(env) {
  if (env?.IS_HELIX === undefined) {
    return undefined;
  }
  const mode = String(env.IS_HELIX);
  let substituteOrigin;
  if (mode === 'true') {
    substituteOrigin = 'https://api.aem.live';
  } else if (mode === 'local') {
    substituteOrigin = 'http://localhost:3000';
  }

  return {
    isHelix: substituteOrigin !== undefined,
    rewriteUrl: (url) => {
      if (!substituteOrigin) {
        return url;
      }
      const u = new URL(url);
      const t = `${substituteOrigin}${toHelixPath(u.pathname)}${u.search}`;
      return t;
    },
  };
}

/**
 * True for Helix documents, using the URL unless a local-testing override is set.
 * @param {string} docName - the document URL
 * @param {object} [env] - the worker environment (may carry `IS_HELIX`)
 */
export const isHelixDoc = (docName, env) => getLocalTestBackendOverride(env)?.isHelix
  ?? docName.startsWith('https://api.aem.live/');

/**
 * Resolve the content backend for a document.
 *
 * Documents under https://api.aem.live live in Helix and are reached over the
 * public internet (the global fetch); everything else is read and written
 * through the da-admin service binding.
 *
 * @param {string} docName - the document URL
 * @param {object} env - the worker environment; provides the da-admin service
 *   binding (`env.daadmin`) and optional local-testing backend configuration.
 * @returns {{
 *   fetch: (url: string, opts?: object) => Promise<Response>,
 *   putReqData: (content: string, mimeType: string) => { body: *, size: number, headers: object },
 * }}
 */
export function getBackend(docName, env) {
  const localTestOverride = getLocalTestBackendOverride(env);
  const isHelix = isHelixDoc(docName, env);

  return {
    // A fetch that already knows where to go.
    fetch: (url, opts) => (isHelix ? globalThis : env.daadmin)
      .fetch(localTestOverride?.rewriteUrl(url) ?? url, opts),

    // Build the body (and any body-specific headers) for a content PUT.
    // Helix takes the raw content with an explicit Content-Type; da-admin takes
    // multipart form-data with a `data` part (its boundary header is implicit).
    putReqData: (content, mimeType) => {
      if (isHelix) {
        return { body: content, size: content.length, headers: { 'Content-Type': mimeType } };
      }
      const blob = new Blob([content], { type: mimeType });
      const formData = new FormData();
      formData.append('data', blob);
      return { body: formData, size: blob.size, headers: {} };
    },
  };
}

/**
 * Returns true for Cloudflare platform events that are expected during normal operation
 * (deployments, DO live migrations) and should not be treated as errors.
 * @param {Error} err
 */
export const isExpectedPlatformEvent = (err) => {
  const msg = err?.message ?? '';
  return msg.includes('This script has been upgraded')
    || msg.includes('cannot access storage because object has moved to a different machine');
};

export const logError = (err, ...args) => {
  // eslint-disable-next-line no-console
  (isExpectedPlatformEvent(err) ? console.log : console.error)(...args);
};

// disable gc when using snapshots!
const gcEnabled = false;

// The local cache of ydocs
const docs = new Map();

const messageSync = 0;
const messageAwareness = 1;
export const messageFlushRequest = 2;
export const messageFlushResponse = 3;
const ERROR_ORIGIN = Symbol('error-notification');
const MAX_STORAGE_KEYS = 128;
const MAX_STORAGE_VALUE_SIZE = 131072;

/**
 * Write the `lastsync` marker to Durable Object storage, guarded against the
 * 128 KiB per-value cap. Cloudflare DO storage throws `RangeError` for any
 * value larger than `MAX_STORAGE_VALUE_SIZE` — that is platform-deterministic,
 * so we skip the write at `console.log` level rather than surfacing it as
 * `console.error` noise. The absence of `lastsync` already triggers the
 * documented da-admin restore fallback on DO restart, so skipping is safe.
 */
export const safePutLastsync = async (storage, value, docName, context) => {
  if (!storage?.put) {
    return;
  }
  if (value.length > MAX_STORAGE_VALUE_SIZE) {
    // eslint-disable-next-line no-console
    console.log(`[docroom] Skipping lastsync marker (${context}) - content exceeds DO value cap`, docName, `${value.length}b`);
    return;
  }
  try {
    await storage.put('lastsync', value);
  } catch (storageErr) {
    // non-fatal: worst case the restore falls back to da-admin
    logError(storageErr, `[docroom] Failed to write lastsync (${context})`, storageErr);
  }
};

/**
 * Serialize HTML the way da-collab writes it. The Helix source bus reformats
 * stored HTML (indentation, `&#x26;` for `&amp;`), so its raw response never
 * equals doc2aem output. Used only as the baseline for detecting no-op saves.
 * Falls back to the raw content if it cannot be parsed; the restore surfaces that error.
 */
const toCollabHtml = (html) => {
  const scratch = new Y.Doc();
  try {
    aem2doc(html, scratch);
    restoreImageAssetSrcs(scratch, html);
    return serializeImageAssetSrcs(doc2aem(scratch), scratch);
  } catch {
    return html;
  } finally {
    scratch.destroy();
  }
};
// Matches da-admin EMPTY_DOC_SIZE — the byte-length of doc2aem(empty ydoc).
// PUTs at or below this size are the deterministic empty stub; allowing one
// through when no client edit happened silently overwrites real customer content
// (and triggers da-admin's Restore Point fallback).
const EMPTY_DOC_SIZE = 83;

function getDocType(docName) {
  if (docName.endsWith('.json')) {
    return 'json';
  }
  if (docName.endsWith('.html')) {
    return 'html';
  }
  return 'html'; // default
}

/**
 * Close the WebSocket connection for a document. If there are no connections left, remove
 * the ydoc from the local cache map.
 * @param {ydoc} doc - the ydoc to close the connection for.
 * @param {WebSocket} conn - the websocket connection to close.
 * @param {boolean} skipSave - skip flushing stale or re-entrant saves.
 * @param {object} [closeOptions] - optional WebSocket close code and reason.
 */
export const closeConn = async (doc, conn, skipSave = false, closeOptions = undefined) => {
  let capturedUsedClosingAuth;
  try {
    if (doc.conns.has(conn)) {
      const controlledIds = doc.conns.get(conn);
      const connectionKeys = typeof doc.conns.keys === 'function'
        ? Array.from(doc.conns.keys())
        : [];
      const remainingWritablePeer = connectionKeys.some(
        (peer) => peer !== conn && peer.readOnly !== true,
      );
      if (skipSave) {
        // Re-entrant closes follow an already-handled save and must not leave auth
        // behind for read-only peers to use.
        const capturedClosingAuth = doc.closingAuth;
        // eslint-disable-next-line no-param-reassign
        if (doc.closingAuth === capturedClosingAuth) {
          delete doc.closingAuth;
        }
      } else if (conn.readOnly !== true && conn.auth && !remainingWritablePeer) {
        // Keep the final writable connection's auth available to the close flush,
        // even when read-only peers remain connected.
        // eslint-disable-next-line no-param-reassign
        doc.closingAuth = { auth: conn.auth, owner: Symbol('closing') };
        capturedUsedClosingAuth = doc.closingAuth;
      } else if (remainingWritablePeer) {
        // A writable peer is now the active writer. Never retain stale close auth.
        const capturedClosingAuth = doc.closingAuth;
        if (capturedClosingAuth !== undefined
          && doc.closingAuth === capturedClosingAuth) {
          // eslint-disable-next-line no-param-reassign
          delete doc.closingAuth;
        }
      }
      doc.conns.delete(conn);
      try {
        awarenessProtocol.removeAwarenessStates(doc.awareness, Array.from(controlledIds), null);
        /* c8 ignore start */
      } catch (err) {
        // we can ignore an exception here, closing the connection will remove the awareness states
        logError(err, '[docroom] Error while removing awareness states', err);
        /* c8 ignore end */
      }

      const remainingKeys = typeof doc.conns.keys === 'function'
        ? Array.from(doc.conns.keys())
        : [];
      const writablePeersRemain = remainingKeys.some(
        (peer) => peer.readOnly !== true,
      );
      if (!writablePeersRemain) {
        try {
          // External changes must discard pending edits. Re-entrant closes from
          // persistence.update must also skip flushing to avoid awaiting their own save.
          // Read-only peers are allowed to remain while the final writer's close flush runs.
          if (doc.flushSave && !skipSave && !doc.discardPendingChanges) {
            await doc.flushSave();
          }
        } catch (err) {
          logError(err, '[docroom] Failed to flush on last writable connection close', doc.name, err);
        } finally {
          if (capturedUsedClosingAuth !== undefined
            && doc.closingAuth === capturedUsedClosingAuth) {
            // eslint-disable-next-line no-param-reassign
            delete doc.closingAuth;
          }
        }
      }
      if (doc.conns.size === 0) {
        const duration = conn.connectedAt ? Date.now() - conn.connectedAt : 0;
        // eslint-disable-next-line no-console
        console.log('[docroom] Last connection closed', doc.name, `duration: ${duration}ms`, `unsaved: ${!!doc.hasClientChanged}`);
        doc.destroy();
        docs.delete(doc.name);
      }
    }
    if (closeOptions) {
      conn.close(closeOptions.code, closeOptions.reason);
    } else {
      conn.close();
    }
  } catch (e) {
    /* c8 ignore start */
    // we can ignore an exception here, connection will be closed anyway
    logError(e, '[docroom] Error while closing connection', e);
    /* c8 ignore end */
  }
};

const send = (doc, conn, m) => {
  try {
    if (conn.readyState !== wsReadyStateConnecting && conn.readyState !== wsReadyStateOpen) {
      closeConn(doc, conn);
      return;
    }
    conn.send(m, (err) => err != null && closeConn(doc, conn));
  } catch (e) {
    logError(e, '[docroom] Error while sending message', e);
    closeConn(doc, conn);
  }
};

/**
 * Read the ydoc document state from durable object persistent storage. The format is as
 * in storeState function.
 * @param {string} docName - The document name
 * @param {TransactionalStorage} storage - The worker transactional storage
 * @returns {Promise<Uint8Array | undefined>} - The stored state or undefined if not found
 */
export const readState = async (docName, storage) => {
  const storedDoc = await storage.get('doc');
  if (storedDoc === undefined) {
    return undefined;
  }

  if (storedDoc !== docName) {
    // eslint-disable-next-line no-console
    console.log('[docroom] Docname mismatch in persistence. Expected:', docName, 'found:', storedDoc, 'Deleting storage');
    await storage.deleteAll();
    return undefined;
  }

  const docstore = await storage.get('docstore');
  if (docstore !== undefined) {
    return docstore;
  }

  const chunkCount = await storage.get('chunks');
  if (chunkCount === undefined) {
    return undefined;
  }

  const chunkKeys = Array.from({ length: chunkCount }, (_, i) => `chunk_${i}`);
  const chunksMap = await storage.get(chunkKeys);

  const data = [];
  for (let i = 0; i < chunkCount; i += 1) {
    const chunk = chunksMap.get(`chunk_${i}`);

    // Note cannot use the spread operator here, as that goes via the stack and may lead to
    // stack overflow.
    for (let j = 0; j < chunk.length; j += 1) {
      data.push(chunk[j]);
    }
  }
  return new Uint8Array(data);
};

/**
 * Store the document in durable object persistent storage. The document is stored as one or
 * more byte arrays. Durable persistent storage is tied to each durable object, so the storage only
 * applies to the current document.
 * The durable object storage saves an object (keys and values) but there is a limit to the size
 * of the values. So if the state is too large, it is split into chunks.
 * The layout of the stored object is as follows:
 * a. State size less than max storage value size:
 *    serialized.doc = document name
 *    serialized.docstore = state of the document
 * b. State size greater than max storage value size:
 *    serialized.doc = document name
 *    serialized.chunks = number of chunks
 *    serialized.chunk_0 = first chunk
 *    ...
 *    serialized.chunk_n = last chunk, where n = chunks - 1
 * @param {string} docName - The document name
 * @param {Uint8Array} state - The Yjs document state, as produced by Y.encodeStateAsUpdate()
 * @param {TransactionalStorage} storage - The worker transactional storage
 * @param {number} chunkSize - The chunk size
 */
export const storeState = async (docName, state, storage, chunkSize = MAX_STORAGE_VALUE_SIZE) => {
  const oldChunkCount = await storage.get('chunks');

  let serialized;
  if (state.byteLength < chunkSize) {
    serialized = { docstore: state };
    if (oldChunkCount !== undefined) {
      const staleKeys = ['chunks', ...Array.from({ length: oldChunkCount }, (_, i) => `chunk_${i}`)];
      await storage.delete(staleKeys);
    }
  } else {
    serialized = {};
    let j = 0;
    for (let i = 0; i < state.length; i += chunkSize, j += 1) {
      serialized[`chunk_${j}`] = state.slice(i, i + chunkSize);
    }

    if (j >= MAX_STORAGE_KEYS) {
      // eslint-disable-next-line no-console
      console.error('[docroom] Object too big for worker storage', docName, j, MAX_STORAGE_KEYS);
      throw new Error('Object too big for worker storage');
    }

    serialized.chunks = j;
    await storage.delete('docstore');
    if (oldChunkCount !== undefined && oldChunkCount > j) {
      const extraKeys = Array.from({ length: oldChunkCount - j }, (_, i) => `chunk_${j + i}`);
      await storage.delete(extraKeys);
    }
  }
  serialized.doc = docName;

  await storage.put(serialized);
};

export const showError = (ydoc, err) => {
  try {
    const em = ydoc.getMap('error');

    // Perform the change in a transaction to avoid seeing a partial error
    ydoc.transact(() => {
      em.set('timestamp', Date.now());
      em.set('message', err.message);
      if (ydoc.sendStackTraces) {
        em.set('stack', err.stack);
      }
    }, ERROR_ORIGIN);
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error('[docroom] Error while showing error', e, err);
  }
};

/**
 * Invalidate the worker storage for the document, which will ensure that when accessed
 * the worker will fetch the latest version of the document from the da-admin.
 * Invalidation is implemented by closing all client connections to the doc, which will
 * cause it to be reinitialised when accessed.
 * @param {string} docName - The name of the document
 * @param {boolean} discardPendingChanges - cancel pending saves instead of flushing them.
 * @returns true if the document was found and invalidated, false otherwise.
 */
export const invalidateFromAdmin = async (docName, discardPendingChanges = false) => {
  const ydoc = docs.get(docName);
  // eslint-disable-next-line no-console
  console.log('[worker] Invalidate document', docName, `open: ${!!ydoc}`, `connections: ${ydoc?.conns.size ?? 0}`, `discardPending: ${discardPendingChanges}`);
  if (ydoc) {
    if (discardPendingChanges) {
      ydoc.discardPendingChanges = true;
      ydoc.cancelSave?.();
    }
    // Remove the restore anchor before reconnecting, including when an external
    // replacement has identical content but must discard stored pending edits.
    const discardAnchor = discardPendingChanges && ydoc.storage?.delete
      ? ydoc.storage.delete('lastsync')
      : undefined;
    // Await all closeConn calls so that flushSave + docs.delete complete before
    // this function returns. Without this, an editor that reconnects during the
    // flushSave window finds the stale ydoc still in `docs` and reuses it
    // instead of creating a fresh one that loads the new da-admin content.
    await Promise.all([
      discardAnchor,
      ...Array.from(ydoc.conns.keys()).map((c) => closeConn(ydoc, c, discardPendingChanges)),
    ]);
    return true;
  }
  return false;
};

const normalizeEtag = (etag) => (etag ? etag.replace(/^W\//, '') : null);

const ETAG_CHECK_MAX_RETRY_AFTER = 60000;
const ETAG_CHECK_BUSY_DELAY = 30000;

// The HEAD polls share the site's source rate limit with every editor and app:
// wait for retry-after after a 429, and back off while the site is busy.
const getEtagCheckDelay = (res) => {
  if (res.status === 429) {
    const seconds = Number(res.headers.get('retry-after'));
    return seconds > 0
      ? Math.min(seconds * 1000, ETAG_CHECK_MAX_RETRY_AFTER)
      : ETAG_CHECK_MAX_RETRY_AFTER;
  }
  const limit = Number(res.headers.get('x-ratelimit-limit'));
  const rate = Number(res.headers.get('x-ratelimit-rate'));
  return limit > 0 && rate >= limit / 2 ? ETAG_CHECK_BUSY_DELAY : 0;
};

function clearClosingAuthIfCurrent(ydoc, captured) {
  if (captured !== undefined && ydoc.closingAuth === captured) {
    // eslint-disable-next-line no-param-reassign
    delete ydoc.closingAuth;
  }
}

function resolvePutAuthorization(ydoc, isHelix) {
  const captured = ydoc.closingAuth;
  const keys = Array.from(ydoc.conns.keys());
  const writable = keys.filter((con) => con.readOnly !== true);
  if (writable.length > 0) {
    clearClosingAuthIfCurrent(ydoc, captured);
    const authorization = isHelix
      ? writable[0].auth
      : [...new Set(writable.map((con) => con.auth))].join(',');
    return { authorization, capturedClosingAuth: captured };
  }
  if (captured?.auth) {
    return { authorization: captured.auth, capturedClosingAuth: captured };
  }
  return { authorization: undefined, capturedClosingAuth: captured };
}

async function preparePutRequest(ydoc, backend, content, isHelix, isJson, authorization) {
  const prepared = isHelix && !isJson
    ? await prepareHelixSave({
      docName: ydoc.name,
      html: content,
      authorization,
      fetchFn: globalThis.fetch,
    })
    : { html: content, headers: {}, deliveryHost: null };
  const mimeType = isJson ? 'application/json' : 'text/html';
  const body = backend.putReqData(prepared.html, mimeType);
  return { prepared, body };
}

function beginHelixPut(ydoc, isHelix) {
  if (isHelix) {
    // eslint-disable-next-line no-param-reassign
    ydoc.saveGeneration = (ydoc.saveGeneration ?? 0) + 1;
    // eslint-disable-next-line no-param-reassign
    ydoc.pendingPuts = (ydoc.pendingPuts ?? 0) + 1;
  }
}

function endHelixPut(ydoc, isHelix) {
  if (isHelix) {
    // eslint-disable-next-line no-param-reassign
    ydoc.pendingPuts -= 1;
  }
}

function finalizePutResponse(ydoc, response, isHelix, authorization, prepared) {
  const {
    ok, status, statusText, body, headers,
  } = response;
  if (ok && isHelix) {
    const etag = headers.get('etag');
    // eslint-disable-next-line no-param-reassign
    ydoc.etag = normalizeEtag(etag);
    // eslint-disable-next-line no-param-reassign
    ydoc.etagUnverified = !etag;
    if (!etag) {
      // eslint-disable-next-line no-console
      console.warn('[docroom] Helix save response missing ETag; protected saves require a reload', ydoc.name);
    }
  }
  if (body) {
    body.cancel();
  }
  return {
    ok,
    status,
    statusText,
    ...(isHelix ? {
      etag: normalizeEtag(headers.get('etag')),
      authorization,
      deliveryHost: prepared.deliveryHost,
    } : {}),
  };
}

function needsMediaAdoption(images, deliveryHost) {
  return images?.some(({ assetSrc, src }) => typeof src === 'string'
    && src !== 'about:error'
    && ((assetSrc && !src.startsWith('./media_'))
      || (deliveryHost && src.startsWith(`https://${deliveryHost}/adobe/assets/`))));
}

async function adoptSavedMedia(
  ydoc,
  docName,
  content,
  etag,
  authorization,
  postedImages,
  deliveryHost,
) {
  let response;
  try {
    const options = {};
    if (authorization !== undefined) {
      options.headers = new Headers({ Authorization: authorization });
    }
    response = await getBackend(docName, ydoc).fetch(docName, options);
    if (response.status !== 200
      || normalizeEtag(response.headers.get('etag')) !== normalizeEtag(etag)) {
      // eslint-disable-next-line no-console
      console.warn('[docroom] Media adoption skipped, status:', response.status);
      if (response && !response.bodyUsed) {
        response.body?.cancel().catch(() => {});
      }
      return content;
    }

    const storedImages = collectStoredImageSrcs(await response.text());
    const mediaMap = buildStoredMediaMap(postedImages, storedImages, { deliveryHost });
    if (mediaMap.byAssetSrc.size === 0 && mediaMap.bySrc.size === 0) {
      return content;
    }

    adoptStoredMedia(ydoc, mediaMap);
    const savedDoc = new Y.Doc();
    try {
      aem2doc(content, savedDoc);
      restoreImageAssetSrcs(savedDoc, content);
      adoptStoredMedia(savedDoc, mediaMap);
      return serializeImageAssetSrcs(doc2aem(savedDoc), savedDoc);
    } finally {
      savedDoc.destroy();
    }
  } catch {
    // eslint-disable-next-line no-console
    console.warn('[docroom] Media adoption skipped, status:', response?.status ?? 'unknown');
    if (response && !response.bodyUsed) {
      response.body?.cancel().catch(() => {});
    }
    return content;
  }
}

async function handleUpdatePutFailure(ydoc, result, docName, isHelix) {
  const { status, statusText } = result;
  if (status === 412 && isHelix) {
    const conflict = new Error('412 - Helix document changed externally; reloading the document');
    // eslint-disable-next-line no-param-reassign
    ydoc.lastSaveError = conflict;
    // eslint-disable-next-line no-console
    console.warn('[docroom] Helix version conflict', docName, conflict.message);
    showError(ydoc, conflict);
    await invalidateFromAdmin(docName, true);
    return { conflict: true, closeAll: false, error: null };
  }
  if (status === 412 && ydoc.storage) {
    try {
      await ydoc.storage.deleteAll();
      // eslint-disable-next-line no-console
      console.log('[docroom] Cleaned worker storage after 412 (document deleted)');
    } catch (storageErr) {
      // eslint-disable-next-line no-console
      console.error('[docroom] Failed to clean storage', storageErr);
    }
  }
  return {
    conflict: false,
    closeAll: status === 401 || status === 403 || status === 412,
    error: new Error(`${status} - ${statusText}`),
  };
}

function logUpdateError(err, docName, isHelix, ydoc) {
  if (isHelix) {
    // eslint-disable-next-line no-param-reassign
    ydoc.lastSaveError = err;
  }
  if (err?.message?.startsWith('401')) {
    // eslint-disable-next-line no-console
    console.warn('[docroom] Failed to update document', docName, err.message);
  } else if (err?.message?.startsWith('403')) {
    // eslint-disable-next-line no-console
    console.log('[docroom] Failed to update document', docName, err.message);
  } else {
    // eslint-disable-next-line no-console
    console.error('[docroom] Failed to update document', docName, err);
  }
  showError(ydoc, err);
}

async function closeFailedUpdatePeers(ydoc, closeConnFn) {
  for (const con of Array.from(ydoc.conns.keys())) {
    // eslint-disable-next-line no-await-in-loop
    await closeConnFn(ydoc, con, true);
  }
}

async function getHelixEtagBaseline(backend, docName, opts, initialResponse) {
  let response = initialResponse;
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const etag = normalizeEtag(response.headers.get('etag'));
      if (!response.ok || etag) {
        return { response, etag };
      }

      // Without a GET validator, bracket a fresh read with matching HEAD tags.
      // Adopting a HEAD tag for an earlier body could authorize a stale overwrite.
      // eslint-disable-next-line no-await-in-loop
      const before = await backend.fetch(docName, { ...opts, method: 'HEAD' });
      const beforeEtag = normalizeEtag(before.headers.get('etag'));
      before.body?.cancel();
      if (!before.ok) {
        response.body?.cancel();
        return { response: before, etag: null };
      }
      if (!beforeEtag) {
        break;
      }

      // eslint-disable-next-line no-await-in-loop
      const reloaded = await backend.fetch(docName, opts);
      response.body?.cancel();
      response = reloaded;
      const reloadedEtag = normalizeEtag(response.headers.get('etag'));
      if (!response.ok || reloadedEtag) {
        return { response, etag: reloadedEtag };
      }

      // eslint-disable-next-line no-await-in-loop
      const after = await backend.fetch(docName, { ...opts, method: 'HEAD' });
      const afterEtag = normalizeEtag(after.headers.get('etag'));
      after.body?.cancel();
      if (!after.ok) {
        response.body?.cancel();
        return { response: after, etag: null };
      }
      if (afterEtag === beforeEtag) {
        return { response, etag: afterEtag };
      }
    }
    // eslint-disable-next-line no-console
    console.warn('[docroom] Helix ETag baseline unavailable or unstable; protected saves require a reload', docName);
    return { response, etag: null };
  } catch (error) {
    response.body?.cancel();
    throw error;
  }
}

export const persistence = {
  closeConn,

  /**
   * Get the document from its backend.
   * @param {string} docName - The document name
   * @param {string} auth - The authorization header
   * @param {WSSharedDoc} ydoc - the ydoc; provides the da-admin service binding
   *   (`ydoc.daadmin`). Helix documents also receive a normalized ETag
   *   (`ydoc.etag`) for protected saves and HEAD-based change detection.
   * @returns {Promise<string>} - The content of the document
   * @throws {Error} - If the document cannot be retrieved (including 404)
   */
  get: async (docName, auth, ydoc) => {
    const docType = getDocType(docName);
    const initalOpts = {};
    if (auth) {
      initalOpts.headers = new Headers({ Authorization: auth });
    }

    const backend = getBackend(docName, ydoc);
    const isHelix = isHelixDoc(docName, ydoc);
    let initialReq = await backend.fetch(docName, initalOpts);
    let etag;
    if (isHelix && initialReq.ok) {
      const baseline = await getHelixEtagBaseline(backend, docName, initalOpts, initialReq);
      ({ response: initialReq, etag } = baseline);
      // eslint-disable-next-line no-param-reassign
      ydoc.etagUnverified = !etag;
    }
    if (initialReq.ok) {
      if (isHelix) {
        // eslint-disable-next-line no-param-reassign
        ydoc.etag = etag;
      }
      return docType === 'json' ? initialReq.json() : initialReq.text();
    } else {
      const msg = `[docroom] Unable to get resource from da-admin: ${initialReq.status} - ${initialReq.statusText}`;
      // 401/403 are auth/ACL outcomes the worker cannot bypass — operational
      // noise, not service errors. Mirror persistence.update's PUT demotion so
      // the error stream stays a real-signal channel (see #135).
      if (initialReq.status === 401) {
        // eslint-disable-next-line no-console
        console.warn(msg);
      } else if (initialReq.status === 403) {
        // eslint-disable-next-line no-console
        console.log(msg);
      } else {
        // eslint-disable-next-line no-console
        console.error(msg);
      }
      const err = new Error(`unable to get resource - status: ${initialReq.status}`);
      err.status = initialReq.status;
      throw err;
    }
  },

  /**
   * Store the content in its backend.
   * @param {WSSharedDoc} ydoc - The Yjs document, which among other things contains the service
   * binding to da-admin.
   * @param {string} content - The content to store
   * @returns {Promise<object>} The response from the backend.
   */
  put: async (ydoc, content) => {
    const backend = getBackend(ydoc.name, ydoc);
    const isHelix = isHelixDoc(ydoc.name, ydoc);
    const isJson = getDocType(ydoc.name) === 'json';
    const keys = Array.from(ydoc.conns.keys());
    const allReadOnly = keys.length > 0 && keys.every((con) => con.readOnly === true);
    const { closingAuth } = ydoc;
    if (allReadOnly && closingAuth === undefined) {
      // eslint-disable-next-line no-console
      console.log('[docroom] All connections are read only, not storing');
      return { ok: true };
    }

    const storedEtag = isHelix ? normalizeEtag(ydoc.etag) : null;
    if (isHelix && (!storedEtag || storedEtag === '*' || ydoc.etagUnverified)) {
      clearClosingAuthIfCurrent(ydoc, closingAuth);
      throw new Error('Cannot save Helix document without a verified ETag; reload the document');
    }
    const headers = {
      'If-Match': isHelix ? storedEtag : '*',
      'X-DA-Initiator': 'collab',
    };
    const { authorization, capturedClosingAuth } = resolvePutAuthorization(ydoc, isHelix);
    if (authorization !== undefined) {
      headers.Authorization = authorization;
    }

    try {
      const { prepared, body } = await preparePutRequest(
        ydoc,
        backend,
        content,
        isHelix,
        isJson,
        authorization,
      );
      const { body: putBody, size: bodySize, headers: bodyHeaders } = body;
      const opts = {
        method: isHelix ? 'POST' : 'PUT',
        body: putBody,
        headers: new Headers({ ...headers, ...bodyHeaders, ...prepared.headers }),
      };

      if (bodySize <= EMPTY_DOC_SIZE) {
        // eslint-disable-next-line no-console
        console.warn('[docroom] Writing back an empty document', ydoc.name, bodySize);
      }

      beginHelixPut(ydoc, isHelix);
      let response;
      try {
        response = await backend.fetch(ydoc.name, opts);
      } finally {
        endHelixPut(ydoc, isHelix);
      }
      return finalizePutResponse(ydoc, response, isHelix, authorization, prepared);
    } finally {
      clearClosingAuthIfCurrent(ydoc, capturedClosingAuth);
    }
  },

  /**
   * Issue a HEAD request to Helix and compare the document's current ETag
   * against the one stored on the ydoc (`ydoc.etag`). Ignore obsolete responses
   * and retry failed requests on the next polling interval. A 429 or a busy site
   * delays the next request (see getEtagCheckDelay).
   * @param {WSSharedDoc} ydoc - the ydoc holding the last known ETag.
   */
  checkEtag: async (ydoc) => {
    if (!isHelixDoc(ydoc.name, ydoc)
      || ydoc.isDestroyed || ydoc !== docs.get(ydoc.name) || ydoc.conns.size === 0
      || ydoc.etagCheckAbortController || ydoc.pendingPuts > 0
      || Date.now() < (ydoc.etagCheckNotBefore ?? 0)) {
      return;
    }
    const { etag, saveGeneration } = ydoc;
    const controller = new AbortController();
    // eslint-disable-next-line no-param-reassign
    ydoc.etagCheckAbortController = controller;
    try {
      const backend = getBackend(ydoc.name, ydoc);
      const auth = Array.from(ydoc.conns.keys())
        .map((con) => con.auth || '');
      const authorizations = [...new Set(auth)];
      let res;
      for (const authorization of authorizations) {
        if (ydoc.isDestroyed || controller.signal.aborted
          || ydoc !== docs.get(ydoc.name) || ydoc.conns.size === 0) {
          return;
        }
        const tokenIsActive = Array.from(ydoc.conns.keys())
          .some((con) => (con.auth || '') === authorization);
        if (tokenIsActive) {
          const opts = { method: 'HEAD', signal: controller.signal };
          if (authorization) {
            opts.headers = new Headers({ Authorization: authorization });
          }
          // eslint-disable-next-line no-await-in-loop
          res = await backend.fetch(ydoc.name, opts);
          res.body?.cancel();
          const delay = getEtagCheckDelay(res);
          if (delay) {
            // eslint-disable-next-line no-param-reassign
            ydoc.etagCheckNotBefore = Date.now() + delay;
          }
          if (ydoc.isDestroyed || controller.signal.aborted
            || ydoc !== docs.get(ydoc.name) || ydoc.conns.size === 0
            || ydoc.etag !== etag || ydoc.saveGeneration !== saveGeneration) {
            return;
          }
          if (res.status === 429) {
            // eslint-disable-next-line no-console
            console.warn(`[docroom] Etag HEAD 429 rate limited; next check in ${delay / 1000}s`, ydoc.name);
            return;
          }
          if (res.status === 401 || res.status === 403) {
            const reason = res.status === 401 ? 'unauthorized' : 'forbidden';
            const code = res.status === 401 ? 4401 : 4403;
            // eslint-disable-next-line no-console
            console.warn('[docroom] Etag HEAD authorization failed; reconnecting affected clients', ydoc.name, res.status);
            const rejected = Array.from(ydoc.conns.keys())
              .filter((con) => (con.auth || '') === authorization);
            // Skip flushing with rejected credentials; keep stored pending edits.
            // eslint-disable-next-line no-await-in-loop
            await Promise.all(rejected.map((con) => closeConn(ydoc, con, true, { code, reason })));
            res = undefined;
          } else {
            break;
          }
        }
      }
      if (!res) {
        return;
      }
      if (res.status === 404 || res.status === 410) {
        await invalidateFromAdmin(ydoc.name, true);
        return;
      }
      if (!res.ok) {
        // eslint-disable-next-line no-console
        console.error(`[docroom] Etag HEAD failed: ${res.status} - ${res.statusText}`, ydoc.name);
        return;
      }
      const currentEtag = normalizeEtag(res.headers.get('etag'));
      if (!currentEtag) {
        // eslint-disable-next-line no-console
        console.warn('[docroom] Etag HEAD response missing ETag', ydoc.name);
        return;
      }
      const storedEtag = normalizeEtag(etag);
      if (!storedEtag) {
        // A HEAD-only baseline is useful for polling, but must not authorize
        // writes to content loaded or saved without a matching validator.
        // eslint-disable-next-line no-param-reassign
        ydoc.etag = currentEtag;
        // eslint-disable-next-line no-param-reassign
        ydoc.etagUnverified = true;
        return;
      }
      if (currentEtag !== storedEtag) {
        // eslint-disable-next-line no-console
        console.log('[docroom] Etag check', ydoc.name, `stored=${etag}`, `current=${currentEtag}`, 'same=false');
        await invalidateFromAdmin(ydoc.name, true);
      }
    } catch (err) {
      if (!controller.signal.aborted || err !== controller.signal.reason) {
        logError(err, '[docroom] Etag check failed', ydoc.name, err);
      }
    } finally {
      // eslint-disable-next-line no-param-reassign
      delete ydoc.etagCheckAbortController;
    }
  },

  /**
   * An update to the document has been received. Store it in da-admin.
   * @param {WSSharedDoc} ydoc - the ydoc that has been updated.
   * @param {string} current - the current content of the document previously
   * obtained from da-admin
   * @param {string} docName - the name of the document
   * @returns {Promise<string>} - the new content of the document in da-admin.
   */
  update: async (ydoc, current, docName) => {
    const docType = getDocType(docName);
    const isHelix = isHelixDoc(docName, ydoc);
    if (isHelix) {
      // eslint-disable-next-line no-param-reassign
      ydoc.lastSaveError = null;
    }
    let closeAll = false;
    try {
      const serializedContent = docType === 'json' ? doc2json(ydoc) : doc2aem(ydoc);
      const content = isHelix && docType !== 'json'
        ? serializeImageAssetSrcs(serializedContent, ydoc)
        : serializedContent;

      // Never overwrite real content with the deterministic empty stub when no
      // client edit produced it. Defends customer content against COR-31:
      // bindState fallbacks, awareness/storage-only updates, or transient
      // server-side transacts can otherwise debounce a stub PUT through.
      if (!ydoc.hasClientChanged && content.length <= EMPTY_DOC_SIZE) {
        // eslint-disable-next-line no-console
        console.log('[docroom] Skipping empty-stub PUT - no client edit', docName, content.length);
        return current;
      }

      if (current !== content) {
        const postedImages = isHelix && docType !== 'json'
          ? collectImageSrcs(content)
          : undefined;
        // Only store the document if it was actually changed.
        const {
          ok, status, statusText, etag, authorization, deliveryHost,
        } = await persistence.put(ydoc, content);

        if (!ok) {
          const failure = await handleUpdatePutFailure(
            ydoc,
            { status, statusText },
            docName,
            isHelix,
          );
          if (failure.conflict) {
            return current;
          }
          closeAll = failure.closeAll;
          throw failure.error;
        }

        const savedContent = isHelix && docType !== 'json' && etag
          && needsMediaAdoption(postedImages, deliveryHost)
          ? await adoptSavedMedia(
            ydoc,
            docName,
            content,
            etag,
            authorization,
            postedImages,
            deliveryHost,
          )
          : content;

        // eslint-disable-next-line no-console
        console.log('[docroom] Saved to da-admin', docName, `${content.length}b`);
        // Record what we just PUT so that on DO restart we can tell whether
        // CF storage is ahead of da-admin (safe to use) vs. da-admin was
        // externally modified (must use da-admin).
        await safePutLastsync(ydoc.storage, savedContent, docName, 'after da-admin PUT');
        return savedContent;
      }
    } catch (err) {
      logUpdateError(err, docName, isHelix, ydoc);
    }
    if (closeAll) {
      await closeFailedUpdatePeers(ydoc, persistence.closeConn);
    }
    return current;
  },

  /**
   * Bind the Ydoc to the persistence layer.
   * @param {string} docName - the name of the document
   * @param {WSSharedDoc} ydoc - the new ydoc to be bound
   * @param {WebSocket} conn - the websocket connection
   * @param {TransactionalStorage} storage - the worker transactional storage object
   */
  bindState: async (docName, ydoc, conn, storage, ctx) => {
    const docType = getDocType(docName);
    const isHelix = isHelixDoc(docName, ydoc);
    let timingReadStateDuration;

    // Store storage reference for later use in persistence.update
    // eslint-disable-next-line no-param-reassign
    ydoc.storage = storage;

    let current;
    let restored = false; // True if restored from worker storage
    let freshRoom = false;
    let restoreAfterDelay;
    let restoreError;
    let backendRestored = false;

    // Get document from da-admin (throws on error including 404)
    const timingBeforeDaAdminGet = Date.now();
    current = await persistence.get(docName, conn.auth, ydoc);
    // Baseline for no-op save detection; restores and the lastsync anchor keep
    // using the raw backend content.
    let saved = isHelix && docType !== 'json' && current ? toCollabHtml(current) : current;
    const timingDaAdminGetDuration = Date.now() - timingBeforeDaAdminGet;

    // Read the stored state from internal worker storage (errors are non-fatal)
    try {
      const timingBeforeReadState = Date.now();
      const stored = await readState(docName, storage);
      timingReadStateDuration = Date.now() - timingBeforeReadState;
      if (isHelix && !stored?.length) {
        const [storedDoc, lastSynced] = await Promise.all([
          storage.get('doc'), storage.get('lastsync'),
        ]);
        freshRoom = storedDoc === undefined && lastSynced === undefined;
      }

      if (stored && stored.length > 0) {
        Y.applyUpdate(ydoc, stored);

        // CF storage is valid to use if da-admin still has the same content as the
        // last successful sync — meaning CF storage is either in sync with or ahead
        // of da-admin (unsaved pending changes built on top of it).
        // Using CF storage preserves those pending changes.
        // If da-admin was externally modified since the last sync, lastSynced !==
        // current, so we fall back to da-admin (external edit wins).
        //
        // NOTE: we intentionally do NOT call doc2aem/doc2json here. Those are
        // synchronous serialisers that can block the CF event loop for an extended
        // time when the stored ydoc state is large or structurally unexpected,
        // causing the DO to be terminated before bindState completes.
        // The lastsync anchor alone is sufficient to determine validity.
        const lastSynced = storage.get ? await storage.get('lastsync') : undefined;
        if (lastSynced === current) {
          restored = true;
          if (docType !== 'json' && typeof current === 'string') {
            restoreImageAssetSrcs(ydoc, current);
          }
          // eslint-disable-next-line no-console
          console.log('[docroom] Restored from worker persistence', docName, '(lastsync matches da-admin)');
        }
      }
    } catch (error) {
      logError(error, '[docroom] Problem restoring state from worker storage', error);
      if (!isExpectedPlatformEvent(error)) {
        showError(ydoc, error);
      }
    }

    if (!restored && current) {
      // The doc was not restored from worker persistence, so read it from da-admin.
      // Keep untrusted Helix state until its replacement is durable: a restart
      // during the delay must not mistake a reconnect for a fresh room.
      if (!isHelix && storage.deleteAll) {
        await storage.deleteAll();
      }
      // eslint-disable-next-line no-console
      console.log('[docroom] Could not be restored, trying to restore from da-admin', docName);

      // da-admin preserves client-first restores (e.g. a replaced image FPO).
      // Cached Helix state without a matching anchor must reload: a reconnect
      // can replay obsolete client state, which must not inherit the fresh ETag.
      const svBefore = Y.encodeStateVector(ydoc);

      const restoreFromBackend = async () => {
        if (ydoc === docs.get(docName) && !ydoc.isDestroyed && !ydoc.discardPendingChanges) {
          const svAfter = Y.encodeStateVector(ydoc);
          const clientHasUpdated = svBefore.length !== svAfter.length
            || svBefore.some((v, i) => v !== svAfter[i]);
          if (clientHasUpdated && !isHelix) {
            // eslint-disable-next-line no-console
            console.log('[docroom] Skipping da-admin reload: client state received', docName);
          } else {
            try {
              ydoc.transact(() => {
                if (docType === 'json') {
                  // Clear JSON structure
                  const ysheets = ydoc.getArray('sheets');
                  if (ysheets.length > 0) {
                    ysheets.delete(0, ysheets.length);
                  }
                  // restore from da-admin
                  json2doc(current, ydoc);
                } else {
                  // Clear HTML structure
                  const rootType = ydoc.getXmlFragment('prosemirror');
                  rootType.delete(0, rootType.length);
                  // clear all maps
                  ydoc.share.forEach((type) => {
                    if (type instanceof Y.Map) {
                      type.clear();
                    }
                  });
                  // Restore from da-admin
                  aem2doc(current, ydoc);
                  if (docType !== 'json') {
                    restoreImageAssetSrcs(ydoc, current);
                  }
                }
              });
              if (isHelix) {
                backendRestored = true;
                await storeState(docName, Y.encodeStateAsUpdate(ydoc), storage);
              }
              if (ydoc !== docs.get(docName) || ydoc.discardPendingChanges) {
                return;
              }

              // eslint-disable-next-line no-console
              console.log('[docroom] Restored from da-admin', docName, docType);
            } catch (error) {
              logError(error, '[docroom] Problem restoring state from da-admin', docName, error, current);
              if (!isExpectedPlatformEvent(error)) {
                showError(ydoc, error);
              }
              if (isHelix) {
                restoreError = error;
                // eslint-disable-next-line no-param-reassign
                ydoc.lastSaveError = error;
                // eslint-disable-next-line no-param-reassign
                ydoc.etagUnverified = true;
              }
              return;
            }
          }

          // Helix is anchored only after restoring the fetched content.
          // da-admin also anchors its intentional client-first continuation.
          await safePutLastsync(storage, current, docName, 'after da-admin fetch');
        }
      };

      if (isHelix && freshRoom) {
        await restoreFromBackend();
      } else {
        restoreAfterDelay = new Promise((resolve) => {
          setTimeout(resolve, 1000);
        }).then(restoreFromBackend);
        if (ctx?.waitUntil) {
          ctx.waitUntil(restoreAfterDelay);
        } else {
          restoreAfterDelay.catch(() => {});
        }
      }
    }

    ydoc.on('update', async () => {
      // Whenever we receive an update on the document store it in the local storage
      if (ydoc === docs.get(docName)
        && !(isHelix && restoreAfterDelay && !backendRestored)) {
        try {
          await storeState(docName, Y.encodeStateAsUpdate(ydoc), storage);
        } catch (err) {
          // eslint-disable-next-line no-console
          console.error('[docroom] Failed to persist state to storage', docName, err);
        }
      }
    });

    let saving = false;
    let savingPromise = null;
    const saveToAdmin = async () => {
      if (saving) {
        return;
      }
      if (!current || ydoc.discardPendingChanges || ydoc !== docs.get(docName)) {
        return;
      }
      saving = true;
      savingPromise = (async () => {
        try {
          if (isHelix) {
            if (restoreAfterDelay) {
              await restoreAfterDelay;
            }
            if (restoreError || ydoc.discardPendingChanges || ydoc !== docs.get(docName)) {
              return;
            }
          }
          saved = await persistence.update(ydoc, saved, docName);
          current = saved;
          if (!isHelixDoc(docName, ydoc) || !ydoc.lastSaveError) {
            // eslint-disable-next-line no-param-reassign
            ydoc.hasClientChanged = false;
          }
        } finally {
          saving = false;
          savingPromise = null;
        }
      })();
      await savingPromise;
    };

    const debouncedSave = debounce(saveToAdmin, 2000, { maxWait: 10000 });
    ydoc.on('update', (update, origin) => {
      if ((origin !== ERROR_ORIGIN && origin !== MEDIA_ADOPT_ORIGIN)
        || !isHelixDoc(docName, ydoc)) {
        debouncedSave(update, origin);
      }
    });

    ydoc.flushSave = async () => {
      debouncedSave.cancel();
      // If a save is already in flight, wait for it to complete before
      // starting a new one — ensures the ack is not sent before the PUT finishes.
      if (savingPromise) {
        await savingPromise;
        if (isHelixDoc(docName, ydoc) && ydoc.lastSaveError) {
          throw ydoc.lastSaveError;
        }
      }
      await saveToAdmin();
      if (isHelixDoc(docName, ydoc) && ydoc.lastSaveError) {
        throw ydoc.lastSaveError;
      }
    };

    ydoc.cancelSave = () => {
      debouncedSave.cancel();
    };

    // Periodically (every 5s) verify the document's ETag still matches the one we
    // last saw on get/put, logging the result. Cleared in WSSharedDoc.destroy.
    // Only Helix-backed documents carry an ETag, so skip scheduling otherwise.
    if (!ydoc.etagCheckInterval && isHelixDoc(docName, ydoc)
      && !ydoc.isDestroyed && ydoc === docs.get(docName) && ydoc.conns.size > 0) {
      // eslint-disable-next-line no-param-reassign
      ydoc.etagCheckInterval = setInterval(() => {
        if (ydoc === docs.get(docName)) {
          persistence.checkEtag(ydoc);
        }
      }, 5000);
    }

    const timingMap = new Map();
    timingMap.set('timingReadStateDuration', timingReadStateDuration);
    timingMap.set('timingDaAdminGetDuration', timingDaAdminGetDuration);
    return timingMap;
  },
};

export const updateHandler = (update, _origin, doc) => {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageSync);
  syncProtocol.writeUpdate(encoder, update);
  const message = encoding.toUint8Array(encoder);
  doc.conns.forEach((_, conn) => send(doc, conn, message));
};

/**
 * Our specialisation of the YDoc.
 */
export class WSSharedDoc extends Y.Doc {
  /**
   * Controls if showError should send stack traces
   * @type {boolean}
   */
  sendStackTraces = false;

  constructor(name) {
    super({ gc: gcEnabled });
    this.name = name;
    this.conns = new Map();
    // Flipped by messageListener whenever a sync message advances the state
    // vector. Gates the empty-stub PUT guard in persistence.update — see COR-31.
    this.hasClientChanged = false;
    this.awareness = new awarenessProtocol.Awareness(this);
    this.awareness.setLocalState(null);

    const awarenessChangeHandler = ({ added, updated, removed }, conn) => {
      const changedClients = added.concat(updated, removed);
      if (conn !== null) {
        const connControlledIDs = (this.conns.get(conn));
        if (connControlledIDs !== undefined) {
          added.forEach((clientID) => {
            connControlledIDs.add(clientID);
          });
          removed.forEach((clientID) => {
            connControlledIDs.delete(clientID);
          });
        }
      }
      // broadcast awareness update
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, messageAwareness);
      encoding.writeVarUint8Array(encoder, awarenessProtocol
        .encodeAwarenessUpdate(this.awareness, changedClients));
      const buff = encoding.toUint8Array(encoder);
      this.conns.forEach((_, c) => {
        send(this, c, buff);
      });
    };
    this.awareness.on('update', awarenessChangeHandler);
    this.on('update', updateHandler);
  }

  destroy() {
    this.cancelSave?.();
    clearInterval(this.etagCheckInterval);
    this.etagCheckAbortController?.abort();
    super.destroy();
    this.awareness.destroy();
  }
}

/**
 *
 * @param {string} docname - The name of the document
 * @param {WebSocket} conn - the WebSocket connection being initiated
 * @param {object} env - the durable object environment object
 * @param {TransactionalStorage} storage - the durable object storage object
 * @param {Map} [timingData] - optional map to receive bindState timing measurements
 * @param {boolean} gc - whether garbage collection is enabled
 * @returns The Yjs document object, which may be shared across multiple sockets.
 */
export const getYDoc = async (docname, conn, env, storage, timingData, ctx, gc = true) => {
  let doc = docs.get(docname);
  if (doc === undefined) {
    // The doc is not yet in the cache, create a new one.
    doc = new WSSharedDoc(docname);
    doc.gc = gc;
    doc.sendStackTraces = String(env.RETURN_STACK_TRACES) === 'true';
    docs.set(docname, doc);
  }

  if (!doc.conns.get(conn)) {
    doc.conns.set(conn, new Set());
    if (conn.readOnly !== true) {
      // A new writable peer supersedes auth captured from a writer that already left.
      // eslint-disable-next-line no-param-reassign
      delete doc.closingAuth;
    }
    const users = new Set([...doc.conns.keys()].map((c) => c.auth || 'none')).size;
    // eslint-disable-next-line no-console
    console.log('[docroom] Session start', docname, `connections: ${doc.conns.size}`, `users: ${users}`, `readOnly: ${!!conn.readOnly}`);
  }

  // Store the service binding to da-admin which we receive through the environment in the doc
  doc.daadmin = env.daadmin;
  // Carry the IS_HELIX backend override too, so backend resolution can honour it
  // without holding a reference to the whole environment. Together with daadmin,
  // this makes the ydoc usable directly as the `env` argument to getBackend.
  doc.IS_HELIX = env.IS_HELIX;
  if (!doc.promise) {
    // The doc is not yet bound to the persistence layer, do so now. The promise will be resolved
    // when bound.
    doc.promise = persistence.bindState(docname, doc, conn, storage, ctx);
  }

  // We wait for the promise, for second and subsequent connections to the same doc, this will
  // already be resolved.
  try {
    const timings = await doc.promise;
    if (timingData) {
      timings.forEach((v, k) => timingData.set(k, v));
    }
  } catch (e) {
    // Remove the connection before destroy to prevent the awareness broadcast
    // (triggered by destroy) from calling send() → closeConn() on this conn.
    doc.conns.delete(conn);
    // ensure to cleanup event handlers and timers
    doc.destroy();
    docs.delete(docname);
    throw e;
  }
  return doc;
};

// For testing
export const setYDoc = (docname, ydoc) => docs.set(docname, ydoc);

// This read sync message handles readonly connections
const readSyncMessage = (decoder, encoder, doc, readOnly, transactionOrigin) => {
  const messageType = decoding.readVarUint(decoder);
  switch (messageType) {
    case syncProtocol.messageYjsSyncStep1:
      syncProtocol.readSyncStep1(decoder, encoder, doc);
      break;
    case syncProtocol.messageYjsSyncStep2:
      if (!readOnly) {
        syncProtocol.readSyncStep2(decoder, doc, transactionOrigin);
      }
      break;
    case syncProtocol.messageYjsUpdate:
      if (!readOnly) {
        syncProtocol.readUpdate(decoder, doc, transactionOrigin);
      }
      break;
    default:
      throw new Error('Unknown message type');
  }
  return messageType;
};

export const messageListener = async (conn, doc, message) => {
  let messageType;
  try {
    const encoder = encoding.createEncoder();
    const decoder = decoding.createDecoder(message);
    messageType = decoding.readVarUint(decoder);
    switch (messageType) {
      case messageSync: {
        encoding.writeVarUint(encoder, messageSync);
        const onChange = () => {
          doc.hasClientChanged = true;
        };
        doc.on('update', onChange);
        readSyncMessage(decoder, encoder, doc, conn.readOnly);
        doc.off('update', onChange);

        // If the `encoder` only contains the type of reply message and no
        // message, there is no need to send the message. When `encoder` only
        // contains the type of reply, its length is 1.
        if (encoding.length(encoder) > 1) {
          send(doc, conn, encoding.toUint8Array(encoder));
        }
        break;
      }
      case messageAwareness: {
        awarenessProtocol
          .applyAwarenessUpdate(doc.awareness, decoding.readVarUint8Array(decoder), conn);
        break;
      }
      case messageFlushRequest: {
        const ackEncoder = encoding.createEncoder();
        encoding.writeVarUint(ackEncoder, messageFlushResponse);
        try {
          if (doc.flushSave) {
            await doc.flushSave();
          }
          encoding.writeVarUint(ackEncoder, 1); // ok
        } catch (flushErr) {
          logError(flushErr, '[docroom] flushSave failed', flushErr);
          encoding.writeVarUint(ackEncoder, 0); // not ok
          encoding.writeVarString(ackEncoder, flushErr.message || 'flush failed');
        }
        send(doc, conn, encoding.toUint8Array(ackEncoder));
        break;
      }
      default:
        break;
    }
  } catch (err) {
    logError(err, '[docroom] messageListener - Message', err.stack, err);
    if (!isExpectedPlatformEvent(err)) {
      showError(doc, err);
    }
  }
};

/**
 * Called when a new (Yjs) WebSocket connection is being established.
 * @param {WebSocket} conn - The WebSocket connection
 * @param {string} docName - The name of the document
 * @param {object} env - The durable object environment object
 * @param {TransactionalStorage} storage - The worker transactional storage object
 * @param {boolean} hibernation - When true, skip event listener registration (CF Hibernation API
 *   handles message/close routing via class methods instead of addEventListener).
 * @returns {Promise<void>} - The return value of this
 */
export const setupWSConnection = async (conn, docName, env, storage, ctx, hibernation = false) => {
  const timingData = new Map();

  // eslint-disable-next-line no-param-reassign
  conn.binaryType = 'arraybuffer';
  // eslint-disable-next-line no-param-reassign
  conn.connectedAt = Date.now();

  if (!hibernation) {
    // Register close listener BEFORE any async operation so cleanup always fires,
    // even if the client disconnects while the document is still loading.
    conn.addEventListener('close', () => {
      const doc = docs.get(docName);
      if (doc) {
        closeConn(doc, conn);
      }
    });
  }

  // get doc, initialize if it does not exist yet
  const doc = await getYDoc(docName, conn, env, storage, timingData, ctx, true);

  if (!hibernation) {
    // listen and reply to events
    conn.addEventListener('message', (message) => messageListener(conn, doc, new Uint8Array(message.data)));
  }

  // put the following in a variables in a block so the interval handlers don't keep in in
  // scope
  try {
    // send sync step 1
    let encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, messageSync);
    syncProtocol.writeSyncStep1(encoder, doc);
    send(doc, conn, encoding.toUint8Array(encoder));
    const awarenessStates = doc.awareness.getStates();
    if (awarenessStates.size > 0) {
      encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, messageAwareness);
      encoding.writeVarUint8Array(encoder, awarenessProtocol
        .encodeAwarenessUpdate(doc.awareness, Array.from(awarenessStates.keys())));
      send(doc, conn, encoding.toUint8Array(encoder));
    }
  } catch (err) {
    logError(err, '[docroom] Error while setting up WSConnection', docName, err);
  }

  return timingData;
};

/**
 * Handle an incoming WebSocket message from the Cloudflare Hibernation API.
 * Re-establishes the Yjs session if the DO was hibernated (doc not in memory).
 * @param {WebSocket} conn - The WebSocket connection
 * @param {string} docName - The document name
 * @param {object} env - The durable object environment
 * @param {TransactionalStorage} storage - The durable object storage
 * @param {ArrayBuffer|string} message - The raw message from the WebSocket
 */
export const handleWebSocketMessage = async (conn, docName, env, storage, message, ctx) => {
  let doc = docs.get(docName);
  if (!doc) {
    // DO was hibernated; re-establish Yjs state without re-registering event listeners
    await setupWSConnection(conn, docName, env, storage, ctx, true);
    doc = docs.get(docName);
  } else if (!doc.conns.has(conn)) {
    // The doc was already cached (another connection got there first), so the setup
    // path above was skipped. Register conn defensively — without this, a client that
    // wins the race against ctx.waitUntil(initSession(...)) can have its awareness
    // update processed before initSession's own doc.conns registration runs, leaving
    // its clientID attributed to no conn and leaking it forever on close.
    doc.conns.set(conn, new Set());
    if (conn.readOnly !== true) {
      // eslint-disable-next-line no-param-reassign
      delete doc.closingAuth;
    }
  }
  if (doc?.promise) {
    await doc.promise;
  }
  if (doc && doc === docs.get(docName) && !doc.isDestroyed) {
    await messageListener(conn, doc, new Uint8Array(message));
  }
};

/**
 * Handle a WebSocket close event from the Cloudflare Hibernation API.
 * @param {WebSocket} conn - The WebSocket connection
 * @param {string} docName - The document name
 */
export const handleWebSocketClose = async (conn, docName) => {
  const doc = docs.get(docName);
  if (doc) {
    await closeConn(doc, conn);
  }
};
