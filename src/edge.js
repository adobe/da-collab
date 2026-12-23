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
// eslint-disable-next-line import/no-unresolved
import { DurableObject } from 'cloudflare:workers';
import {
  getBackend, handleWebSocketClose, handleWebSocketMessage,
  invalidateFromAdmin, isHelixDoc, logError, setupWSConnection, toHelixPath,
} from './shareddoc.js';

/**
 * This is the Edge Worker, built using Durable Objects!
 * ===============================
 * Required Environment
 * ===============================
 *
 * This worker, when deployed, must be configured with an environment binding:
 * - rooms: A Durable Object namespace binding mapped to the DocRoom class.
 */

/**
 * A little utility function that can wrap an HTTP request handler in a
 * try/catch and return errors to the client. You probably wouldn't want to use this in production
 * code but it is convenient when debugging and iterating.
 *
 * @param {Request} request
 * @param {Env} env
 * @param {Fetcher} handler
 * @returns {Promise<Response>}
 */
export async function handleErrors(request, env, handler) {
  try {
    return await handler(request, env);
  } catch (err) {
    console.log('Error handling request for %s:', request.url, err);
    const msg = String(env.RETURN_STACK_TRACES) === 'true'
      ? JSON.stringify({ error: err.stack })
      : 'Internal Server Error';
    if (request.headers.get('Upgrade') === 'websocket') {
      // Annoyingly, if we return an HTTP error in response to a WebSocket request,
      // Chrome devtools won't show us the response body! So... let's send a WebSocket
      // response with an error frame instead.
      // eslint-disable-next-line no-undef
      const pair = new WebSocketPair();
      pair[1].accept();
      pair[1].send(msg);
      pair[1].close(1011, 'Uncaught exception during session setup');
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    return new Response(msg, { status: 500, headers: { 'x-error': err.message } });
  }
}

/**
 * Admin APIs are forwarded to the durable object. They need the doc name as a query
 * parameter on the url.
 * @param {string} api
 * @param {URL} url
 * @param {Request} request
 * @param {Env} env
 */
async function adminAPI(api, url, request, env) {
  const doc = url.searchParams.get('doc');
  if (!doc) {
    return new Response('Bad', { status: 400 });
  }

  // check if shared token is configured and validate
  if (env.COLLAB_SHARED_SECRET) {
    if (request.headers.get('authorization') !== `token ${env.COLLAB_SHARED_SECRET}`) {
      return new Response('Unauthorized', { status: 401 });
    }
  }

  const id = env.rooms.idFromName(doc);

  const roomObject = env.rooms.get(id);
  // TODO: check for roomObject === null ?
  // note, that we cannot call DocRoom.handleApiCall directly w/o enabling
  // RPC on on the durable objects.
  const apiUrl = new URL(doc);
  apiUrl.searchParams.set('api', api);
  return roomObject.fetch(new Request(apiUrl));
}

/**
 * A simple Ping API to check that the worker responds.
 * @param {Env} env
 */
function ping(env) {
  const adminsb = env.daadmin !== undefined ? '"da-admin"' : '';

  const json = `{
  "status": "ok",
  "service_bindings": [${adminsb}]
}
`;
  return new Response(json, { status: 200 });
}

/** Handle the API calls. Supported API calls right now are:
 * /ping - returns a simple JSON response to check that the worker is up.
 * /syncadmin - sync the doc state with the state of da-admin. Any internal state
 *              for this document in the worker is cleared.
 * /deleteadmin - the document is deleted and should be removed from the worker internal state.
 * @param {URL} url - The request url
 * @param {Request} request - The request object
 * @param {Env} env - The worker environment
 * @return {Promise<Response>}
 */
async function handleApiCall(url, request, env) {
  switch (url.pathname) {
    case '/api/v1/ping':
      return ping(env);
    case '/api/v1/syncadmin':
      return adminAPI('syncAdmin', url, request, env);
    case '/api/v1/deleteadmin':
      return adminAPI('deleteAdmin', url, request, env);
    default:
      return new Response('Bad Request', { status: 400 });
  }
}

/**
 * Build a 101 response whose server-side WebSocket has already been closed
 * with a custom code. This lets the client distinguish auth failures
 * (CloseEvent.code 4401/4403) from generic handshake failures, which the
 * browser would otherwise surface only as opaque code 1006.
 *
 * @param {Headers} reqHeaders
 * @param {number} code - close code in the application range (4000-4999)
 * @param {string} reason
 */
export function wsAuthFailureResponse(reqHeaders, code, reason) {
  // eslint-disable-next-line no-undef
  const [client, server] = new WebSocketPair();
  server.accept();
  // Close with the auth failure code only AFTER the WebSocket is established.
  // Calling close() before the 101 response is sent causes CF Workers to throw
  // an unhandled "Network connection lost." runtime exception.
  // The y-websocket client sends a sync message immediately on open; use that
  // as the trigger. A 5-second safety timeout handles clients that never send.
  // eslint-disable-next-line no-undef
  const closeTimer = setTimeout(() => server.close(code, reason), 5000);
  server.addEventListener('message', () => {
    clearTimeout(closeTimer);
    server.close(code, reason);
  });
  server.addEventListener('error', () => {
    clearTimeout(closeTimer);
  });
  server.addEventListener('close', () => {
    clearTimeout(closeTimer);
  });
  const respHeaders = new Headers();
  const protocols = reqHeaders.get('sec-websocket-protocol')?.split(',');
  if (protocols?.includes('yjs')) {
    respHeaders.set('sec-websocket-protocol', 'yjs');
  }
  return new Response(null, { status: 101, headers: respHeaders, webSocket: client });
}

const HELIX_STATUS_TIMEOUT = 10000;

/**
 * Get the status URL of a Helix document. Helix source responses don't report what the
 * user may do; the status of the document's web path has it as `preview.permissions`.
 * @param {string} docName - the document URL
 * @returns {string | undefined} the status URL, or undefined if the document has none
 */
function getHelixStatusUrl(docName) {
  const { origin, hostname, pathname } = new URL(docName);
  const helixPath = hostname === 'api.aem.live' ? pathname : toHelixPath(pathname);
  const match = helixPath.match(/^(\/[^/]+\/sites\/[^/]+)\/source(\/.*)$/);
  if (!match) {
    return undefined;
  }
  const [, site, path] = match;
  const webPath = path.replace(/\/index\.html$/, '/').replace(/\.html$/, '');
  // The status of /page.md is the one of /page.
  if (/\.md$/i.test(webPath)) {
    return undefined;
  }
  return `${origin}${site}/status${webPath}`;
}

/**
 * This is where the requests for the worker come in. They can either be pure API requests or
 * requests to set up a session with a Durable Object through a Yjs WebSocket.
 *
 * @param request
 * @param env
 * @returns {Promise<*|Response>}
 */
export async function handleApiRequest(request, env) {
  let timingDaAdminHeadDuration;
  const timingStartTime = Date.now();

  // We've received a pure API request - handle it and return.
  const url = new URL(request.url);
  if (url.pathname.startsWith('/api/')) {
    return handleApiCall(url, request, env);
  }

  const protocols = request.headers.get('sec-websocket-protocol')?.split(',');
  const token = protocols?.find((hdr) => hdr !== 'yjs')?.trim();
  let auth = '';
  if (token) {
    auth = `Bearer ${token}`;
  } else {
    auth = url.searchParams.get('Authorization');
  }

  // We need to massage the path somewhat because on connections from localhost safari sends
  // a path with only one slash for some reason.
  let docName = request.url.substring(new URL(request.url).origin.length + 1)
    .replace('https:/admin.da.page', 'https://admin.da.page')
    .replace('https:/admin.da.live', 'https://admin.da.live')
    .replace('http:/localhost', 'http://localhost');

  if (docName.indexOf('?') > 0) {
    docName = docName.substring(0, docName.indexOf('?'));
  }

  // Make sure we only work with da.live, da.page or localhost
  if (!docName.startsWith('https://admin.da.live/')
      && !docName.startsWith('https://admin.da.page/')
      && !docName.startsWith('https://stage-admin.da.live/')
      && !docName.startsWith('https://api.aem.live/')
      && !docName.startsWith('http://localhost:')) {
    return new Response('unable to get resource', { status: 404 });
  }

  // Check if we have the authorization for the room (this is a poor man's solution as right now
  // only da-admin knows).
  let authActions;
  try {
    const opts = { method: 'HEAD' };
    if (auth) {
      opts.headers = new Headers({ Authorization: auth });
    }

    const timingBeforeDaAdminHead = Date.now();
    const backend = getBackend(docName, env);
    const statusUrl = isHelixDoc(docName, env) ? getHelixStatusUrl(docName) : undefined;
    const docPromise = backend.fetch(docName, opts);
    const statusAbort = new AbortController();
    const statusPromise = statusUrl && backend.fetch(statusUrl, {
      headers: opts.headers,
      signal: AbortSignal.any([statusAbort.signal, AbortSignal.timeout(HELIX_STATUS_TIMEOUT)]),
    });
    // The status can fail while the document is still loading, or not be needed at all.
    statusPromise?.catch(() => {});
    const docReq = await docPromise;
    if (!docReq.ok) {
      statusAbort.abort();
    }
    // Without a confirmed answer the client has to reconnect: a read-only connection
    // would drop the edits of an author, a writable one would accept those of a viewer.
    const statusReq = docReq.ok ? await statusPromise : undefined;
    const initialReq = statusReq ?? docReq;

    timingDaAdminHeadDuration = Date.now() - timingBeforeDaAdminHead;

    if (!initialReq.ok) {
      // 401/403/404 are expected auth/ACL/missing-document outcomes, already visible
      // in the CDN and da-admin logs.
      if (![401, 403, 404].includes(initialReq.status)) {
        // eslint-disable-next-line no-console
        console.log(`[worker] Unable to get resource ${docName}: ${initialReq.status} - ${initialReq.statusText}`);
      }
      // For WebSocket upgrades, signal auth failures via a CloseEvent code so the
      // client can refresh its token and reconnect (4401) or stop trying (4403).
      // Otherwise the browser sees only a generic 1006.
      if (request.headers.get('Upgrade') === 'websocket') {
        if (initialReq.status === 401) {
          return wsAuthFailureResponse(request.headers, 4401, 'auth');
        }
        if (initialReq.status === 403) {
          return wsAuthFailureResponse(request.headers, 4403, 'forbidden');
        }
      }
      const headers = initialReq.status >= 500
        ? { 'x-error': initialReq.headers.get('x-error') ?? initialReq.statusText }
        : undefined;
      return new Response('unable to get resource', { status: initialReq.status, headers });
    }

    // this seems to be required by CloudFlare to consider the request as completed
    const body = await initialReq.text();

    if (statusReq) {
      authActions = JSON.parse(body).preview?.permissions?.join();
    } else {
      const daActions = initialReq.headers.get('X-da-actions') ?? '';
      [, authActions] = daActions.split('=');
    }
  } catch (err) {
    logError(err, `[worker] Unable to handle API request ${docName}`, err);
    return new Response('unable to get resource', { status: 500, headers: { 'x-error': err.message } });
  }

  try {
    const timingBeforeDocRoomGet = Date.now();
    // Each Durable Object has a 256-bit unique ID. Route the request based on the path.
    const id = env.rooms.idFromName(docName);

    // Get the Durable Object stub for this room! The stub is a client object that can be used
    // to send messages to the remote Durable Object instance. The stub is returned immediately;
    // there is no need to await it. This is important because you would not want to wait for
    // a network round trip before you could start sending requests. Since Durable Objects are
    // created on-demand when the ID is first used, there's nothing to wait for anyway; we know
    // an object will be available somewhere to receive our requests.
    const roomObject = env.rooms.get(id);
    const timingDocRoomGetDuration = Date.now() - timingBeforeDocRoomGet;

    // Replace these headers: the room must not see values a client sent itself.
    const headers = new Headers(request.headers);
    headers.set('X-collab-room', docName);
    headers.set('X-timing-start', timingStartTime);
    headers.set('X-timing-da-admin-head-duration', timingDaAdminHeadDuration);
    headers.set('X-timing-docroom-get-duration', timingDocRoomGetDuration);
    headers.set('X-auth-actions', authActions);

    if (auth) {
      headers.set('Authorization', auth);
    }
    const createRequest = () => new Request(new URL(docName), { headers });
    // Send the request to the Durable Object. The `fetch()` method of a Durable Object stub has the
    // same signature as the global `fetch()` function, but the request is always sent to the
    // object, regardless of the hostname in the request's URL.
    try {
      return await roomObject.fetch(createRequest());
    } catch (err) {
      const message = err?.message ?? '';
      const isTransientPlatformError = /^internal error; reference = [a-z0-9]+$/i.test(message);
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket' || !isTransientPlatformError) {
        throw err;
      }

      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
      const retryRoomObject = env.rooms.get(id);
      const response = await retryRoomObject.fetch(createRequest());
      if (response.status >= 500) {
        // eslint-disable-next-line no-console
        console.error(`[worker] Durable Object WebSocket retry returned HTTP ${response.status}`, docName, response.headers.get('x-error'), err);
      } else {
        // eslint-disable-next-line no-console
        console.warn('[worker] Recovered Durable Object WebSocket fetch after transient error', docName, err);
      }
      return response;
    }
  } catch (err) {
    logError(err, `[worker] Error fetching the doc from the room ${docName}`, err);
    return new Response('unable to get resource', { status: 500, headers: { 'x-error': err.message } });
  }
}

// In modules-syntax workers, we use `export default` to export our script's main event handlers.
// This is the main entry point for the worker.
export default {
  /**
   * @param {Request} request
   * @param {Env} env
   * @returns {Promise<Response>}
   */
  async fetch(request, env) {
    return handleErrors(request, env, handleApiRequest);
  },
};

// =======================================================================================
// The Durable Object Class

/**
 * Implements a Durable Object that coordinates an individual doc room. Participants
 * connect to the room using WebSockets, and the room broadcasts messages from each participant
 * to all others.
 *
 * @tpye {Fetcher}
 */
export class DocRoom extends DurableObject {
  /**
   * Handle the API calls. Supported API calls right now are to sync the doc with the da-admin
   * state or to indicate that the document has been deleted from da-admin.
   * The implementation of these two is currently identical.
   * @param {string} api
   * @param {string} docName
   * @param {Request} request
   * @returns {Promise<*>}
   */
  // eslint-disable-next-line no-unused-vars
  async handleApiCall(api, docName, request) {
    switch (api) {
      case 'deleteAdmin':
        if (await invalidateFromAdmin(docName)) {
          return new Response(null, { status: 204 });
        } else {
          return new Response('Not Found', { status: 404 });
        }
      case 'syncAdmin':
        if (await invalidateFromAdmin(docName)) {
          return new Response('OK', { status: 200 });
        } else {
          return new Response('Not Found', { status: 404 });
        }
      case 'clearStorage':
        // Wipe all CF DO storage for this document (ydoc state + lastsync anchor).
        // Required when the stored ydoc state is corrupted and causes doc2aem to hang,
        // making bindState never complete. After clearing, the next connection will
        // fall back to da-admin content via the !restored path in bindState.
        if (this.ctx?.storage) {
          await this.ctx.storage.deleteAll();
        }
        await invalidateFromAdmin(docName);
        return new Response('OK', { status: 200 });
      default:
        return new Response('Invalid API', { status: 400 });
    }
  }

  // Isolated for testing
  static newWebSocketPair() {
    // eslint-disable-next-line no-undef
    return new WebSocketPair();
  }

  /**
   * The system will call fetch() whenever an HTTP request is sent to this Object. Such requests
   * can only be sent from other Worker code, such as the code above; these requests don't come
   * directly from the internet. In the future, we will support other formats than HTTP for these
   * communications, but we started with HTTP for its familiarity.
   *
   * Note that strangely enough in a unit testing env returning a Response with status 101 isn't
   * allowed by the runtime, so we can set an alternative 'success' code here for testing.
   * @param {Request} request
   * @param {object} _opts
   * @param {Number} successCode
   * @returns {Promise<Response>}
   */
  async fetch(request, _opts, successCode = 101) {
    try {
      // If it's a pure API call then handle it and return.
      const url = new URL(request.url);
      const api = url.searchParams.get('api');
      if (api) {
        url.searchParams.delete('api');
        return this.handleApiCall(api, url.href, request);
      }

      // If we get here, we're expecting this to be a WebSocket request.
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('expected websocket', { status: 400 });
      }
      const auth = request.headers.get('Authorization');
      const docName = request.headers.get('X-collab-room');

      if (!docName) {
        return new Response('expected docName', { status: 400 });
      }

      const authActions = request.headers.get('X-auth-actions') ?? '';

      // To accept the WebSocket request, we create a WebSocketPair (which is like a socketpair,
      // i.e. two WebSockets that talk to each other), we return one end of the pair in the
      // response, and we operate on the other end. Note that this API is not part of the
      // Fetch API standard; unfortunately, the Fetch API / Service Workers specs do not define
      // any way to act as a WebSocket server today.
      const [client, server] = DocRoom.newWebSocketPair();

      // Register with CF Hibernation API: the DO can sleep between messages
      // without losing its WebSocket connections.
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ docName, auth, authActions });

      server.auth = auth;
      if (!authActions.split(',').includes('write')) {
        // eslint-disable-next-line no-param-reassign
        server.readOnly = true;
      }

      // Kick off async document initialization; response is returned immediately.
      this.ctx.waitUntil(this.initSession(server, docName));

      const reqHeaders = request.headers;
      const respheaders = new Headers({
        'X-1-timing-da-admin-head-duration': reqHeaders.get('X-timing-da-admin-head-duration'),
        'X-2-timing-docroom-get-duration': reqHeaders.get('X-timing-docroom-get-duration'),
      });
      const protocols = reqHeaders.get('sec-websocket-protocol')?.split(',');
      if (protocols?.includes('yjs')) {
        respheaders.set('sec-websocket-protocol', 'yjs');
      }

      return new Response(null, { status: successCode, headers: respheaders, webSocket: client });
    } catch (err) {
      logError(err, '[docroom] Error while fetching', err);
      const status = err.status ?? 500;
      const body = status === 500 ? 'Internal Server Error' : err.message;
      const headers = status >= 500 ? { 'x-error': err.message } : undefined;
      return new Response(body, { status, headers });
    }
  }

  /**
   * Async document initialization, called after CF Hibernation API has accepted the WebSocket.
   * Auth properties must already be set on webSocket before calling this.
   * @param {WebSocket} webSocket - The WebSocket connection to the client
   * @param {string} docName - The document name
   */
  async initSession(webSocket, docName) {
    try {
      await setupWSConnection(webSocket, docName, this.env, this.ctx?.storage, this.ctx, true);
    } catch (err) {
      // 401/403 from da-admin are auth/ACL outcomes the worker cannot bypass —
      // operational noise, not service errors. Mirrors persistence.get/update.
      if (err?.status === 401) {
        // eslint-disable-next-line no-console
        console.warn('[docroom] Error during session setup', docName, err.message);
      } else if (err?.status === 403) {
        // eslint-disable-next-line no-console
        console.log('[docroom] Error during session setup', docName, err.message);
      } else {
        logError(err, '[docroom] Error during session setup', docName, err);
      }
      try {
        webSocket.close(1011, err.message);
      } catch (_) { /* already closed */ }
    }
  }

  /**
   * CF Hibernation API: called when a message arrives on a hibernated WebSocket.
   * Re-hydrates the Yjs session if the DO was evicted since the last message.
   * @param {WebSocket} webSocket
   * @param {ArrayBuffer|string} message
   */
  async webSocketMessage(webSocket, message) {
    const { docName, auth, authActions } = webSocket.deserializeAttachment();
    // eslint-disable-next-line no-param-reassign
    webSocket.auth = auth;
    if (!authActions.split(',').includes('write')) {
      // eslint-disable-next-line no-param-reassign
      webSocket.readOnly = true;
    }
    // eslint-disable-next-line max-len
    await handleWebSocketMessage(webSocket, docName, this.env, this.ctx?.storage, message, this.ctx);
  }

  /**
   * CF Hibernation API: called when a hibernated WebSocket closes.
   * @param {WebSocket} webSocket
   */
  // eslint-disable-next-line class-methods-use-this
  async webSocketClose(webSocket) {
    const { docName } = webSocket.deserializeAttachment();
    await handleWebSocketClose(webSocket, docName);
  }

  /**
   * CF Hibernation API: called when a hibernated WebSocket encounters an error.
   * @param {WebSocket} webSocket
   * @param {Error} error
   */
  // eslint-disable-next-line class-methods-use-this
  async webSocketError(webSocket, error) {
    logError(error, '[docroom] WebSocket error', error);
    const { docName } = webSocket.deserializeAttachment();
    await handleWebSocketClose(webSocket, docName);
  }
}
