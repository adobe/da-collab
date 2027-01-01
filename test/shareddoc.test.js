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
import assert from 'node:assert';
import esmock from 'esmock';

import {
  aem2doc, doc2aem, doc2json, EMPTY_DOC, json2doc,
} from '@adobe/da-parser';
import {
  closeConn, getBackend, getYDoc, handleWebSocketMessage, isHelixDoc,
  invalidateFromAdmin, isExpectedPlatformEvent, messageFlushRequest,
  messageFlushResponse, messageListener, persistence,
  readState, safePutLastsync, setupWSConnection, setYDoc,
  showError, storeState, toHelixPath, updateHandler, WSSharedDoc,
} from '../src/shareddoc.js';

function isSubArray(full, sub) {
  if (sub.length === 0) {
    return true;
  }

  const candidateIdxs = [];
  for (let i = 0; i < full.length; i += 1) {
    if (full[i] === sub[0]) {
      candidateIdxs.push(i);
    }
  }

  /* eslint-disable */
  nextCandidate:
  for (let i = 0; i < candidateIdxs.length; i++) {
    for (let j = 0; j < sub.length; j++) {
      if (sub[j] !== full[candidateIdxs[i] + j]) {
        break nextCandidate;
      }
    }
    return true;
  }
  /* eslint-enable */
  /* eslint-disable no-unused-vars, no-underscore-dangle */

  return false;
}

function getAsciiChars(str) {
  const codes = [];

  const strArr = Array.from(str);
  for (const c of strArr) {
    codes.push(c.charCodeAt(0));
  }
  return codes;
}

function wait(milliseconds) {
  return new Promise((r) => {
    setTimeout(r, milliseconds);
  });
}

describe('Collab Test Suite', () => {
  it('Test updateHandler', () => {
    const conn = {
      isClosed: false,
      message: null,
      readyState: 1, // wsReadyStateOpen
      has() {
        return true;
      },
      close() {
        this.isClosed = true;
      },
      send(m) {
        this.message = m;
      },
    };

    const deleted = [];
    const conns = {
      forEach(f) {
        f(null, conn);
      },
      has(c) {
        return c === conn;
      },
      get: () => 123,
      delete(id) { deleted.push(id); },
    };

    const update = new Uint8Array([21, 31]);
    const doc = { conns };

    updateHandler(update, null, doc);

    assert(conn.isClosed === false);
    assert.deepStrictEqual(deleted, []);
    assert.deepStrictEqual(update, conn.message.slice(-2));
  });

  it('Test updateHandler closes first', () => {
    const conn1 = {
      isClosed: false,
      readyState: 42, // unknown code, causes to close
      has() {
        return true;
      },
      close() {
        this.isClosed = true;
      },
    };
    const conn2 = { ...conn1 }; // clone conn1 into conn2

    // We have multiple connections here
    const fe = (func) => {
      func(null, conn1);
      func(null, conn2);
    };

    const deleted = [];
    const conns = {
      forEach: fe,
      has(c) {
        return c === conn1 || c === conn2;
      },
      get: () => 123,
      delete(id) { deleted.push(id); },
    };

    const update = new Uint8Array([99, 98, 97, 96]);
    const doc = { conns };

    updateHandler(update, null, doc);

    assert(conn1.isClosed === true);
    assert(conn2.isClosed === true);
    assert.deepStrictEqual(deleted, [conn1, conn2]);
  });

  it('Image focal point data attributes survive aem2doc and doc2aem', () => {
    const ydoc = new Y.Doc();
    aem2doc('<main><div><p><img src="https://example.com/a.png" data-focal-x="25.5" data-focal-y="75"></p></div></main>', ydoc);
    const html = doc2aem(ydoc);
    assert(html.includes('data-focal-x="25.5"'), html);
    assert(html.includes('data-focal-y="75"'), html);
  });

  it('Image data-edit-as attribute survives aem2doc and doc2aem', () => {
    const ydoc = new Y.Doc();
    aem2doc('<main><div><p><img src="https://example.com/a.png" data-edit-as="image"></p></div></main>', ydoc);
    const html = doc2aem(ydoc);
    assert(html.includes('data-edit-as="image"'), html);
  });

  it('Test persistence get ok', async () => {
    const daadmin = {};
    daadmin.fetch = async (url, opts) => {
      assert.equal(url, 'foo');
      assert.equal(opts.method, undefined);
      assert(opts.headers === undefined);
      return {
        ok: true, text: async () => 'content', status: 200, statusText: 'OK', headers: new Headers({ etag: 'W/"abc"' }),
      };
    };
    const ydoc = { daadmin };
    const result = await persistence.get('foo', undefined, ydoc);
    assert.equal(result, 'content');
    assert.equal(ydoc.etag, undefined, 'da-admin GET must not track ETags');
    assert.equal(ydoc.etagUnverified, undefined);
  });

  it('Test persistence get auth', async () => {
    const daadmin = {};
    daadmin.fetch = async (url, opts) => {
      assert.equal(url, 'foo');
      assert.equal(opts.method, undefined);
      assert.equal(opts.headers.get('authorization'), 'auth');
      return {
        ok: true, text: async () => 'content', status: 200, statusText: 'OK', headers: new Headers(),
      };
    };
    const result = await persistence.get('foo', 'auth', { daadmin });
    assert.equal(result, 'content');
  });

  it('Test persistence get 404', async () => {
    const daadmin = {};
    daadmin.fetch = async (url, opts) => {
      assert.equal(url, 'foo');
      assert.equal(opts.method, undefined);
      assert.equal(opts.headers.get('authorization'), 'auth');
      return {
        ok: false, text: async () => { throw new Error(); }, status: 404, statusText: 'Not Found',
      };
    };
    try {
      await persistence.get('foo', 'auth', { daadmin });
      assert.fail('Should have thrown an error');
    } catch (error) {
      assert(error.toString().includes('unable to get resource - status: 404'));
      assert.equal(404, error.status, 'Error must carry the HTTP status for upstream propagation');
    }
  });

  it('Test persistence get throws', async () => {
    const daadmin = {};
    daadmin.fetch = async (url, opts) => {
      assert.equal(url, 'foo');
      assert.equal(opts.method, undefined);
      assert.equal(opts.headers.get('authorization'), 'auth');
      return {
        ok: false, text: async () => { throw new Error(); }, status: 500, statusText: 'Error',
      };
    };
    try {
      await persistence.get('foo', 'auth', { daadmin });
      assert.fail('Expected get to throw');
    } catch (error) {
      // expected
      assert(error.toString().includes('unable to get resource - status: 500'));
      assert.equal(500, error.status, 'Error must carry the HTTP status for upstream propagation');
    }
  });

  it('Test persistence get 401 carries status for propagation', async () => {
    const daadmin = {
      fetch: async () => ({ ok: false, status: 401, statusText: 'Unauthorized' }),
    };
    try {
      await persistence.get('foo', 'auth', { daadmin });
      assert.fail('Should have thrown an error');
    } catch (error) {
      assert.equal(401, error.status, 'Error must carry 401 status');
      assert(error.message.includes('401'));
    }
  });

  it('Test persistence get 403 carries status for propagation', async () => {
    const daadmin = {
      fetch: async () => ({ ok: false, status: 403, statusText: 'Forbidden' }),
    };
    try {
      await persistence.get('foo', 'auth', { daadmin });
      assert.fail('Should have thrown an error');
    } catch (error) {
      assert.equal(403, error.status, 'Error must carry 403 status');
      assert(error.message.includes('403'));
    }
  });

  async function testGetLogLevel(status, statusText, expectedLevel) {
    const daadmin = {
      fetch: async () => ({ ok: false, status, statusText }),
    };
    const logged = [];
    const origWarn = console.warn;
    const origLog = console.log;
    const origError = console.error;
    console.warn = (...a) => logged.push(['warn', ...a]);
    console.log = (...a) => logged.push(['log', ...a]);
    console.error = (...a) => logged.push(['error', ...a]);
    try {
      await persistence.get('foo', 'auth', { daadmin });
      assert.fail('Should have thrown');
    } catch (_) {
      // expected
    } finally {
      console.warn = origWarn;
      console.log = origLog;
      console.error = origError;
    }
    const entry = logged.find(([, msg]) => typeof msg === 'string' && msg.includes('Unable to get resource from da-admin'));
    assert(entry, `Expected a log entry for status ${status}`);
    assert.equal(entry[0], expectedLevel, `Expected '${expectedLevel}' for status ${status}, got '${entry[0]}'`);
  }

  it('Test persistence get logs console.warn on 401', async () => {
    await testGetLogLevel(401, 'Unauthorized', 'warn');
  });

  it('Test persistence get logs console.log on 403 (ACL denial is operational noise)', async () => {
    await testGetLogLevel(403, 'Forbidden', 'log');
  });

  it('Test persistence get logs console.error on other failures', async () => {
    await testGetLogLevel(500, 'Internal Server Error', 'error');
  });

  it('Test persistence put ok', async () => {
    const daadmin = {};
    daadmin.fetch = async (url, opts) => {
      assert.equal(url, 'foo');
      assert.equal(opts.method, 'PUT');
      assert.equal(opts.headers.get('If-Match'), '*', 'Should include If-Match: * header');
      assert.equal(await opts.body.get('data').text(), 'test');
      return {
        ok: true, status: 200, statusText: 'OK - Stored', headers: new Headers(),
      };
    };
    const conns = new Map();
    // conns.set({}, new Set());
    const result = await persistence.put({ name: 'foo', conns, daadmin }, 'test');
    assert(result.ok);
    assert.equal(result.status, 200);
    assert.equal(result.statusText, 'OK - Stored');
  });

  it('Test persistence put ok with auth', async () => {
    const daadmin = {};
    daadmin.fetch = async (url, opts) => {
      assert.equal(url, 'foo');
      assert.equal(opts.method, 'PUT');
      assert.equal('myauth', opts.headers.get('Authorization'));
      assert.equal('collab', opts.headers.get('X-DA-Initiator'));
      assert.equal('*', opts.headers.get('If-Match'));
      assert.equal(await opts.body.get('data').text(), 'test');
      return {
        ok: true, status: 200, statusText: 'OK - Stored too', headers: new Headers(),
      };
    };
    const conns = new Map();
    conns.set({ auth: 'myauth' }, new Set());
    const result = await persistence.put({ name: 'foo', conns, daadmin }, 'test');
    assert(result.ok);
    assert.equal(result.status, 200);
    assert.equal(result.statusText, 'OK - Stored too');
  });

  it('Test persistence readonly does not put but is ok', async () => {
    const daadmin = {};
    daadmin.fetch = async (url, opts) => {
      assert.equal(url, 'foo');
      assert.equal(opts.method, 'PUT');
      assert.equal(opts.headers.get('If-Match'), '*');
      assert.equal(await opts.body.get('data').text(), 'test');
      return {
        ok: true, status: 200, statusText: 'OK', headers: new Headers(),
      };
    };
    const result = await persistence.put({ name: 'foo', conns: new Map(), daadmin }, 'test');
    assert(result.ok);
  });

  it('Test persistence put auth', async () => {
    const daadmin = {};
    daadmin.fetch = async (url, opts) => {
      assert.equal(url, 'foo');
      assert.equal(opts.method, 'PUT');
      assert.equal(opts.headers.get('authorization'), 'auth');
      assert.equal(opts.headers.get('X-DA-Initiator'), 'collab');
      assert.equal(opts.headers.get('If-Match'), '*');
      assert.equal(await opts.body.get('data').text(), 'test');
      return {
        ok: true, status: 200, statusText: 'okidoki', headers: new Headers(),
      };
    };
    const result = await persistence.put({
      name: 'foo',
      conns: new Map().set({ auth: 'auth', authActions: ['read', 'write'] }, new Set()),
      daadmin,
    }, 'test');
    assert(result.ok);
    assert.equal(result.status, 200);
    assert.equal(result.statusText, 'okidoki');
  });

  it('Test persistence put auth no perm', async () => {
    const fetchCalled = [];
    const daadmin = {};
    daadmin.fetch = async (url, opts) => {
      fetchCalled.push('true');
    };
    const result = await persistence.put({
      name: 'bar',
      conns: new Map().set({ auth: 'auth', readOnly: true }, new Set()),
      daadmin,
    }, 'toast');
    assert(result.ok);
    assert.equal(fetchCalled.length, 0, 'Should not have called fetch');
  });

  it('Test persistence update does not put if no change', async () => {
    const mockDoc2Aem = () => 'Svr content';
    const pss = await esmock('../src/shareddoc.js', {
      '@adobe/da-parser': {
        doc2aem: mockDoc2Aem,
      },
    });

    pss.persistence.put = async (ydoc, content) => {
      assert.fail('update should not have happend');
    };

    const mockYDoc = {
      conns: { keys() { return [{}]; } },
      name: 'http://foo.bar/0/123.html',
    };

    pss.persistence.put = async (ydoc, content) => {
      assert.fail('update should not have happend');
    };

    const result = await pss.persistence.update(mockYDoc, 'Svr content', 'test.html');
    assert.equal(result, 'Svr content');
  });

  it('Test persistence update does put if change', async () => {
    const mockDoc2Aem = () => 'Svr content update';
    const pss = await esmock('../src/shareddoc.js', {
      '@adobe/da-parser': {
        doc2aem: mockDoc2Aem,
      },
    });

    const mockYDoc = {
      conns: { keys() { return [{}]; } },
      name: 'http://foo.bar/0/123.html',
      hasClientChanged: true,
    };

    let called = false;
    pss.persistence.put = async (ydoc, content) => {
      assert.equal(ydoc, mockYDoc);
      assert.equal(content, 'Svr content update');
      called = true;
      return {
        ok: true, status: 201, statusText: 'Created', headers: new Headers(),
      };
    };

    let calledCloseCon = false;
    pss.persistence.closeConn = (doc, conn) => {
      calledCloseCon = true;
    };

    const result = await pss.persistence.update(mockYDoc, 'Svr content', 'test.html');
    assert.equal(result, 'Svr content update');
    assert(called);
    assert(!calledCloseCon);
  });

  async function testCloseAllOnAuthFailure(httpError) {
    const mockDoc2Aem = () => 'Svr content update';
    const pss = await esmock('../src/shareddoc.js', {
      '@adobe/da-parser': {
        doc2aem: mockDoc2Aem,
      },
    });

    const mockYDoc = {
      conns: new Map().set('foo', 'bar'),
      name: 'http://foo.bar/0/123.html',
      hasClientChanged: true,
      getMap(nm) { return nm === 'error' ? new Map() : null; },
      transact: (f) => f(),
    };

    let called = false;
    pss.persistence.put = async (ydoc, content) => {
      assert.equal(ydoc, mockYDoc);
      assert.equal(content, 'Svr content update');
      called = true;
      return { ok: false, status: httpError, statusText: 'Unauthorized' };
    };

    let calledCloseCon = false;
    pss.persistence.closeConn = (doc, conn) => {
      assert.equal(doc, mockYDoc);
      assert.equal(conn, 'foo');
      calledCloseCon = true;
    };

    const result = await pss.persistence.update(mockYDoc, 'Svr content', 'test.html');
    assert.equal(result, 'Svr content');
    assert(called);
    assert(calledCloseCon);
  }

  it('Test persistence update closes all on auth failure', async () => {
    await testCloseAllOnAuthFailure(401);
    await testCloseAllOnAuthFailure(403);
  });

  async function testUpdateLogLevel(status, statusText, expectedLevel) {
    const pss = await esmock('../src/shareddoc.js', {
      '@adobe/da-parser': { doc2aem: () => 'updated content' },
    });
    const mockYDoc = {
      conns: new Map(),
      name: 'http://foo.bar/log-level.html',
      hasClientChanged: true,
      getMap(nm) { return nm === 'error' ? new Map() : null; },
      transact: (f) => f(),
    };
    pss.persistence.put = async () => ({ ok: false, status, statusText });
    pss.persistence.closeConn = () => {};

    const logged = [];
    const origWarn = console.warn;
    const origLog = console.log;
    const origError = console.error;
    console.warn = (...a) => logged.push(['warn', ...a]);
    console.log = (...a) => logged.push(['log', ...a]);
    console.error = (...a) => logged.push(['error', ...a]);
    try {
      await pss.persistence.update(mockYDoc, 'old content', 'log-level.html');
    } finally {
      console.warn = origWarn;
      console.log = origLog;
      console.error = origError;
    }

    const updateLog = logged.find(([, msg]) => msg === '[docroom] Failed to update document');
    assert(updateLog, `Expected a log entry for status ${status}`);
    assert.equal(updateLog[0], expectedLevel, `Expected '${expectedLevel}' for status ${status}`);
    if (expectedLevel !== 'error') {
      assert.equal(typeof updateLog[3], 'string', `Expected string message for status ${status}, not an Error object`);
    }
  }

  it('Test persistence update logs console.warn (no stack) on 401', async () => {
    await testUpdateLogLevel(401, 'Unauthorized', 'warn');
  });

  it('Test persistence update logs console.log (no stack) on 403', async () => {
    await testUpdateLogLevel(403, 'Forbidden', 'log');
  });

  it('Test persistence update logs console.error (with stack) on other failures', async () => {
    await testUpdateLogLevel(500, 'Internal Server Error', 'error');
  });

  it('closeConn called re-entrantly from persistence.update closeAll skips flushSave without deadlock', async () => {
    // Regression guard: when persistence.update closes all connections after a 401/403,
    // closeConn must skip flushSave (isReentrant=true). Awaiting flushSave here would
    // deadlock because savingPromise cannot resolve until persistence.update returns.
    const mockdebounce = (f) => {
      const debounced = async () => f();
      debounced.cancel = () => {};
      return debounced;
    };
    const pss = await esmock('../src/shareddoc.js', {
      '../src/debounce.js': { default: mockdebounce },
      '@adobe/da-parser': {
        doc2aem: () => '<main><div><p>content</p></div></main>',
        doc2json: () => '{}',
        aem2doc,
        json2doc: () => {},
      },
    });

    const docName = 'https://admin.da.live/source/reentrant.html';
    const storage = { list: async () => new Map(), get: async () => undefined };
    const ydoc = new pss.WSSharedDoc(docName);
    pss.setYDoc(docName, ydoc);

    pss.persistence.get = async () => '<main><div><p>initial</p></div></main>';

    let putResolved = false;
    pss.persistence.put = async () => ({ ok: false, status: 401, statusText: 'Unauthorized' });

    const conn = { auth: undefined, close() {} };
    await pss.persistence.bindState(docName, ydoc, conn, storage);
    ydoc.hasClientChanged = true;

    // This must resolve — no deadlock — even though closeConn is called
    // from within persistence.update while the save is in-flight.
    const result = await Promise.race([
      ydoc.flushSave().then(() => 'resolved'),
      new Promise((r) => { setTimeout(r, 500, 'timeout'); }),
    ]);
    putResolved = true;
    assert.equal(result, 'resolved', 'flushSave must resolve; deadlock detected if timeout fires');
    assert(putResolved);
  });

  it('Test persistence update skips PUT when content is empty stub and no client edit', async () => {
    // Reproduces the unedited-ydoc case: a document whose doc2aem output is the
    // deterministic empty stub must NOT overwrite real content in da-admin.
    const EMPTY_STUB = '\n<body>\n  <header></header>\n  <main><div></div></main>\n  <footer></footer>\n</body>\n';
    const mockDoc2Aem = () => EMPTY_STUB;
    const pss = await esmock('../src/shareddoc.js', {
      '@adobe/da-parser': {
        doc2aem: mockDoc2Aem,
      },
    });

    const mockYDoc = {
      conns: { keys() { return [{}]; } },
      name: 'http://foo.bar/0/123.html',
      hasClientChanged: false,
    };

    let putCalled = false;
    pss.persistence.put = async () => {
      putCalled = true;
      return { ok: true, status: 200, headers: new Headers() };
    };

    const real = '<body><main><div><p>real customer content</p></div></main></body>';
    const result = await pss.persistence.update(mockYDoc, real, 'test.html');
    assert.equal(false, putCalled, 'Empty stub PUT must be blocked when no client edit produced it');
    assert.equal(result, real, 'Returns current unchanged when guard blocks the PUT');
  });

  it('Test persistence update still PUTs empty content when client edit produced it', async () => {
    // Defence-in-depth: the guard must not block legitimate empty writes
    // (e.g. user deletes all content) when hasClientChanged is true.
    const EMPTY_STUB = '\n<body>\n  <header></header>\n  <main><div></div></main>\n  <footer></footer>\n</body>\n';
    const mockDoc2Aem = () => EMPTY_STUB;
    const pss = await esmock('../src/shareddoc.js', {
      '@adobe/da-parser': {
        doc2aem: mockDoc2Aem,
      },
    });

    const mockYDoc = {
      conns: { keys() { return [{}]; } },
      name: 'http://foo.bar/0/123.html',
      hasClientChanged: true,
    };

    const putCalls = [];
    pss.persistence.put = async (yd, c) => {
      putCalls.push(c);
      return { ok: true, status: 200, headers: new Headers() };
    };

    const result = await pss.persistence.update(mockYDoc, '<main><div><p>old</p></div></main>', 'test.html');
    assert.equal(1, putCalls.length, 'PUT must run when client really emptied the doc');
    assert.equal(putCalls[0], EMPTY_STUB);
    assert.equal(result, EMPTY_STUB);
  });

  it('Test messageListener flips hasClientChanged on non-no-op sync update', () => {
    const ydoc = new WSSharedDoc('test.html');
    assert.equal(false, ydoc.hasClientChanged, 'Precondition: starts false');

    // Donor doc to encode an authoritative update from
    const donor = new Y.Doc();
    donor.getMap('content').set('foo', 'bar');
    const update = Y.encodeStateAsUpdate(donor);

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0); // messageSync
    syncProtocol.writeUpdate(encoder, update);
    const message = encoding.toUint8Array(encoder);

    const conn = { readyState: 1, send: () => {} };
    messageListener(conn, ydoc, message);

    assert.equal(true, ydoc.hasClientChanged, 'Non-no-op sync update must flip the flag');
  });

  it('Test messageListener does NOT flip hasClientChanged on no-op sync (step 1)', () => {
    const ydoc = new WSSharedDoc('test.html');
    assert.equal(false, ydoc.hasClientChanged, 'Precondition: starts false');

    // Sync step 1 only writes a reply; it does NOT mutate the receiving doc.
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0); // messageSync
    syncProtocol.writeSyncStep1(encoder, ydoc);
    const message = encoding.toUint8Array(encoder);

    const conn = { readyState: 1, send: () => {} };
    messageListener(conn, ydoc, message);

    assert.equal(false, ydoc.hasClientChanged, 'Sync step 1 (no doc mutation) must not flip the flag');
  });

  it('Test persistence update closes all and cleans storage on 412', async () => {
    const docName = 'https://admin.da.live/source/foo.html';
    const ydoc = new WSSharedDoc(docName);

    const storageDeleteAllCalled = [];
    ydoc.storage = {
      deleteAll: async () => storageDeleteAllCalled.push('deleteAll'),
    };

    const closeCalled = [];
    const conn1 = { close: () => closeCalled.push('close1'), readOnly: false };
    const conn2 = { close: () => closeCalled.push('close2'), readOnly: false };
    ydoc.conns.set(conn1, new Set(['client1']));
    ydoc.conns.set(conn2, new Set(['client2']));

    // Register the doc in the global map
    const docs = setYDoc(docName, ydoc);
    assert(docs.has(docName), 'Precondition: doc should be in global map');

    ydoc.daadmin = {
      fetch: async () => ({ ok: false, status: 412, statusText: 'Precondition Failed' }),
    };

    aem2doc('<main><div><p>test content</p></div></main>', ydoc);

    const result = await persistence.update(ydoc, '<main><div><p>old content</p></div></main>', 'test.html');

    // Should have cleaned storage
    assert.equal(storageDeleteAllCalled.length, 1, 'Should have called storage.deleteAll');

    // Should have closed all connections
    assert.equal(closeCalled.length, 2, 'Should have closed both connections');

    // Connections should be removed from ydoc.conns
    assert.equal(ydoc.conns.size, 0, 'All connections should be removed from ydoc.conns');

    // Doc should be removed from global docs map when last connection closes
    assert(!docs.has(docName), 'Doc should be removed from global docs map');

    // Should return the original content (update failed)
    assert.equal(result, '<main><div><p>old content</p></div></main>');
  });

  it('Test 412 cleanup allows fresh connection attempt', async () => {
    const docName = 'https://admin.da.live/source/bar.html';

    // First connection and 412 scenario
    const ydoc = new WSSharedDoc(docName);
    ydoc.storage = {
      deleteAll: async () => {},
    };

    const conn1 = { close: () => {}, readOnly: false };
    ydoc.conns.set(conn1, new Set(['client1']));

    const docs = setYDoc(docName, ydoc);
    assert(docs.has(docName), 'Precondition');

    ydoc.daadmin = {
      fetch: async () => ({ ok: false, status: 412, statusText: 'Precondition Failed' }),
    };

    aem2doc('<main><div><p>content</p></div></main>', ydoc);

    // Trigger 412 - should close all connections and remove from global map
    await persistence.update(ydoc, '<main><div><p>old</p></div></main>', 'test.html');

    assert.equal(ydoc.conns.size, 0, 'All connections should be closed');
    assert(!docs.has(docName), 'Doc should be removed from global map after last connection closes');

    // Now simulate a fresh connection attempt
    // This should create a NEW ydoc since the old one was removed from the global map
    const conn2 = { close: () => {}, readOnly: false };
    const newYdoc = docs.get(docName);
    assert.equal(newYdoc, undefined, 'Old ydoc should not be in map');
  });

  it('Test ydoc error map is set on 412', async () => {
    const docName = 'https://admin.da.live/source/baz.html';
    const ydoc = new WSSharedDoc(docName);
    ydoc.storage = { deleteAll: async () => {} };

    const conn1 = { close: () => {}, readOnly: false };
    ydoc.conns.set(conn1, new Set());
    setYDoc(docName, ydoc);

    ydoc.daadmin = {
      fetch: async () => ({ ok: false, status: 412, statusText: 'Precondition Failed' }),
    };

    aem2doc('<main><div><p>content</p></div></main>', ydoc);

    // Before 412, error map should be empty
    const errorMap = ydoc.getMap('error');
    assert.equal(errorMap.size, 0, 'Precondition: error map should be empty');

    await persistence.update(ydoc, '<main><div><p>old</p></div></main>', 'test.html');

    // After 412, error map should contain error details
    assert(errorMap.size > 0, 'Error map should have entries');
    assert(errorMap.has('timestamp'), 'Should have timestamp');
    assert(errorMap.has('message'), 'Should have message');
    assert(!errorMap.has('stack'), 'Should not have stack');
    assert(errorMap.get('message').includes('412'), 'Error message should mention 412');
  });

  it('Test update handlers stop after 412 cleanup', async () => {
    const mockdebounce = (f) => {
      const debounced = async () => f();
      debounced.cancel = () => {};
      return debounced;
    };
    const pss = await esmock('../src/shareddoc.js', {
      '../src/debounce.js': {
        default: mockdebounce,
      },
    });

    const docName = 'https://admin.da.live/source/qux.html';
    const ydoc = new pss.WSSharedDoc(docName);
    ydoc.storage = { deleteAll: async () => {} };

    const conn1 = { close: () => {}, readOnly: false };
    ydoc.conns.set(conn1, new Set());

    const docs = pss.setYDoc(docName, ydoc);
    assert(docs.has(docName), 'Precondition');

    // Mock da-admin to return 412
    ydoc.daadmin = {
      fetch: async () => ({ ok: false, status: 412, statusText: 'Precondition Failed' }),
    };

    const updateHandlers = [];
    const originalOn = ydoc.on.bind(ydoc);
    ydoc.on = (event, handler) => {
      if (event === 'update') {
        updateHandlers.push(handler);
      }
      return originalOn(event, handler);
    };

    // Set up bindState which registers update handlers
    const storage = {
      list: async () => new Map(),
      get: async () => undefined,
      deleteAll: async () => {},
      put: async () => {},
    };
    pss.persistence.get = async () => '<main><div><p>initial</p></div></main>';

    await pss.persistence.bindState(docName, ydoc, conn1, storage);

    assert.equal(updateHandlers.length, 2, 'Should have two update handlers registered');

    // Modify document
    aem2doc('<main><div><p>modified</p></div></main>', ydoc);

    // Trigger 412 which closes all connections and removes from global map
    await pss.persistence.update(ydoc, '<main><div><p>initial</p></div></main>', 'test.html');

    // Flush pending microtasks: the flushSave path inside closeConn (triggered by the
    // aem2doc update event above) is async and may still be completing.
    await new Promise((r) => {
      setTimeout(r, 0);
    });

    assert(!docs.has(docName), 'Doc should be removed from global map');

    // Now try to call the update handlers -
    // they should not execute because ydoc is no longer in global map
    const putCalls = [];
    pss.persistence.put = async () => {
      putCalls.push('put');
      return { ok: true, headers: new Headers() };
    };

    // Simulate another update after 412
    aem2doc('<main><div><p>another change</p></div></main>', ydoc);

    // Call the debounced update handler
    if (updateHandlers[1]) {
      await updateHandlers[1]();
    }

    // Put should NOT have been called because ydoc is not in global map anymore
    assert.equal(putCalls.length, 0, 'PUT should not be called after doc removed from global map');
  });

  it('Test 412 closes all clients including readonly', async () => {
    const docName = 'https://admin.da.live/source/multi.html';
    const ydoc = new WSSharedDoc(docName);
    ydoc.storage = { deleteAll: async () => {} };

    const closeCalled = [];
    const conn1 = { close: () => closeCalled.push('conn1'), readOnly: false, auth: 'auth1' };
    const conn2 = { close: () => closeCalled.push('conn2'), readOnly: false, auth: 'auth2' };
    const conn3 = { close: () => closeCalled.push('conn3'), readOnly: true, auth: 'auth3' };

    ydoc.conns.set(conn1, new Set(['client1']));
    ydoc.conns.set(conn2, new Set(['client2']));
    ydoc.conns.set(conn3, new Set(['client3']));

    const docs = setYDoc(docName, ydoc);

    ydoc.daadmin = {
      fetch: async () => ({ ok: false, status: 412, statusText: 'Precondition Failed' }),
    };

    aem2doc('<main><div><p>content</p></div></main>', ydoc);

    await persistence.update(ydoc, '<main><div><p>old</p></div></main>', 'test.html');

    // All connections should be closed (including readonly)
    assert.equal(closeCalled.length, 3, 'Should have closed all 3 connections');
    assert(closeCalled.includes('conn1'), 'Should close conn1');
    assert(closeCalled.includes('conn2'), 'Should close conn2');
    assert(closeCalled.includes('conn3'), 'Should close readonly conn3');

    // All connections removed from ydoc
    assert.equal(ydoc.conns.size, 0, 'All connections should be removed');

    // Doc removed from global map
    assert(!docs.has(docName), 'Doc should be removed from global map');
  });

  it('Test invalidateFromAdmin', async () => {
    const docName = 'http://blah.di.blah/a/ha.html';

    const closeCalled = [];
    const conn1 = { close: () => closeCalled.push('close1') };
    const conn2 = { close: () => closeCalled.push('close2') };
    const conns = new Map();
    conns.set(conn1, new Set());
    conns.set(conn2, new Set());

    const testYDoc = new WSSharedDoc(docName);
    testYDoc.conns = conns;

    const m = setYDoc(docName, testYDoc);

    assert(m.has(docName), 'Precondition');
    invalidateFromAdmin(docName);
    assert(!m.has(docName), 'Document should have been removed from global map');

    const res1 = ['close1', 'close2'];
    const res2 = ['close2', 'close1'];
    assert(res1.toString() === closeCalled.toString()
      || res2.toString() === closeCalled.toString());
  });

  it('logs one invalidation line with open state and connection count', async () => {
    const logged = [];
    const savedLog = console.log;
    console.log = (...args) => logged.push(args);
    try {
      const docName = 'http://blah.di.blah/a/logged.html';
      const ydoc = new WSSharedDoc(docName);
      ydoc.conns = new Map([[{ close() {} }, new Set()]]);
      setYDoc(docName, ydoc);
      await invalidateFromAdmin(docName, true);
      await invalidateFromAdmin('http://blah.di.blah/a/missing.html');
    } finally {
      console.log = savedLog;
    }
    const lines = logged.filter(([msg]) => msg === '[worker] Invalidate document');
    assert.deepStrictEqual(lines, [
      ['[worker] Invalidate document', 'http://blah.di.blah/a/logged.html', 'open: true', 'connections: 1', 'discardPending: true'],
      ['[worker] Invalidate document', 'http://blah.di.blah/a/missing.html', 'open: false', 'connections: 0', 'discardPending: false'],
    ]);
  });

  it('Test close connection', async () => {
    const awarenessEmitted = [];
    const mockDoc = {
      destroyed: false,
      awareness: {
        emit(_, chg) { awarenessEmitted.push(chg); },
        name: 'http://foo.bar/q/r.html',
        states: new Map(),
      },
      conns: new Map(),
      destroy() {
        this.destroyed = true;
      },
    };
    mockDoc.awareness.states.set('123', null);
    const docs = setYDoc(mockDoc.name, mockDoc);

    const called = [];
    const mockConn = {
      close() { called.push('close'); },
    };
    const ids = new Set();
    ids.add('123');
    mockDoc.conns.set(mockConn, ids);

    assert.equal(0, called.length, 'Precondition');
    assert(docs.get(mockDoc.name), 'Precondition');
    await closeConn(mockDoc, mockConn);
    assert.deepStrictEqual(['close'], called);
    assert.equal(0, mockDoc.conns.size);
    assert.deepStrictEqual(
      ['123'],
      awarenessEmitted[0][0].removed,
      'removeAwarenessStates should be called',
    );

    assert.equal(
      docs.get(mockDoc.name),
      undefined,
      'Document should be removed from global map',
    );

    assert(docs.get(mockDoc.name) === undefined, 'Should have been removed from docs map');
    assert(mockDoc.destroyed, true, 'Should have been destroyed.');
  });

  it('Test close unknown connection', async () => {
    const mockDoc = {
      conns: new Map(),
    };

    const called = [];
    const mockConn = {
      close() { called.push('close'); },
    };

    assert.equal(0, called.length, 'Precondition');
    closeConn(mockDoc, mockConn);
    assert.deepStrictEqual(['close'], called);
  });

  it('Flush fires on last connection close', async () => {
    const flushCalled = [];
    const destroyCalled = [];
    const mockDoc = {
      name: 'http://flush.test/doc.html',
      destroyed: false,
      awareness: {
        emit() {},
        states: new Map(),
      },
      conns: new Map(),
      destroy() {
        destroyCalled.push('destroy');
        this.destroyed = true;
      },
      flushSave: async () => {
        flushCalled.push('flush');
      },
    };

    const docs = setYDoc(mockDoc.name, mockDoc);
    const mockConn = { close() {} };
    mockDoc.conns.set(mockConn, new Set());

    assert.equal(0, flushCalled.length, 'Precondition: flush not yet called');
    assert(docs.has(mockDoc.name), 'Precondition: doc in global map');

    await closeConn(mockDoc, mockConn);

    assert.deepStrictEqual(['flush'], flushCalled, 'flushSave must be called');
    assert.deepStrictEqual(['destroy'], destroyCalled, 'destroy must be called after flush');
    assert(!docs.has(mockDoc.name), 'Doc must be removed from global map');
  });

  it('A failed last-connection flush still destroys the document and closes the socket', async () => {
    const name = 'https://api.aem.live/o/sites/r/source/failed-close-flush.html';
    const ydoc = new WSSharedDoc(name);
    const docs = setYDoc(name, ydoc);
    let closed = false;
    const closeToken = 'close-flush';
    const conn = {
      auth: `Bearer ${closeToken}`,
      close() { closed = true; },
    };
    ydoc.conns.set(conn, new Set());
    ydoc.flushSave = async () => {
      throw new Error('Cannot save without a verified ETag');
    };
    const errors = [];
    const savedError = console.error;
    console.error = (...args) => errors.push(args);
    try {
      await closeConn(ydoc, conn);

      assert(closed);
      assert(ydoc.isDestroyed);
      assert.equal(docs.get(name), undefined);
      assert.equal(ydoc.closingAuth, undefined);
      assert.equal(errors.length, 1);
      assert(errors[0][0].includes('Failed to flush'));
    } finally {
      console.error = savedError;
      docs.delete(name);
      ydoc.destroy();
    }
  });

  it('closeConn preserves the last writable authorization through its flush and clears closingAuth', async () => {
    const savedFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url, opts });
      return new Response(null, { status: 201, headers: { etag: '"saved"' } });
    };
    const docName = 'https://api.aem.live/o/sites/r/source/closing-auth.html';
    const ydoc = new WSSharedDoc(docName);
    const docs = setYDoc(docName, ydoc);
    ydoc.etag = '"old"';
    const editorToken = 'last-editor';
    const editorAuth = `Bearer ${editorToken}`;
    const conn = {
      auth: editorAuth,
      readOnly: false,
      close() {},
    };
    ydoc.conns.set(conn, new Set());
    ydoc.flushSave = () => persistence.put(
      ydoc,
      '<main><div><p>last close save with enough content to avoid the empty-stub warning</p></div></main>',
    );

    try {
      await closeConn(ydoc, conn);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].opts.headers.get('Authorization'), editorAuth);
      assert.equal(ydoc.closingAuth, undefined);
    } finally {
      globalThis.fetch = savedFetch;
      docs.delete(docName);
      ydoc.destroy();
    }
  });

  it('closeConn preserves writer authorization when a read-only viewer leaves last', async () => {
    const savedFetch = globalThis.fetch;
    const posts = [];
    const initialHtml = '<main><div><p>initial content long enough to avoid empty warnings</p></div></main>';
    globalThis.fetch = async (url, opts) => {
      if (opts?.method === 'POST') {
        posts.push({ url, opts });
        return new Response(null, { status: 201, headers: { etag: '"saved"' } });
      }
      return new Response(initialHtml, { status: 200, headers: { etag: '"old"' } });
    };
    const docName = 'https://api.aem.live/o/sites/r/source/writer-then-viewer.html';
    const ydoc = new WSSharedDoc(docName);
    const docs = setYDoc(docName, ydoc);
    const writerAuth = `Bearer ${'writer-token'}`;
    const viewerAuth = `Bearer ${'viewer-token'}`;
    const writer = {
      auth: writerAuth, readOnly: false, readyState: 1, send() {}, close() {},
    };
    const viewer = {
      auth: viewerAuth, readOnly: true, readyState: 1, send() {}, close() {},
    };
    const store = new Map();
    const storage = {
      get: async (k) => store.get(k),
      put: async (k, v) => {
        if (typeof k === 'string') {
          store.set(k, v);
        } else {
          Object.entries(k).forEach(([ek, ev]) => store.set(ek, ev));
        }
      },
      delete: async (k) => store.delete(k),
      deleteAll: async () => store.clear(),
    };
    ydoc.conns.set(writer, new Set());
    ydoc.conns.set(viewer, new Set());

    try {
      await persistence.bindState(docName, ydoc, writer, storage);

      // Apply a client edit via sync message from the writer
      const clientDoc = new Y.Doc();
      Y.applyUpdate(clientDoc, Y.encodeStateAsUpdate(ydoc));
      const svBefore = Y.encodeStateVector(clientDoc);
      const frag = clientDoc.getXmlFragment('prosemirror');
      frag.delete(0, frag.length);
      aem2doc('<main><div><p>writer edit long enough to avoid empty warnings</p></div></main>', clientDoc);
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 0);
      syncProtocol.writeUpdate(enc, Y.encodeStateAsUpdate(clientDoc, svBefore));
      await messageListener(writer, ydoc, encoding.toUint8Array(enc));
      clientDoc.destroy();

      // Writer disconnects while read-only viewer remains
      await closeConn(ydoc, writer);
      assert.equal(posts.length, 1, 'Last writable disconnect must flush while read-only viewer remains');
      assert.equal(ydoc.conns.size, 1);
      assert.equal(ydoc.closingAuth, undefined);
      assert.equal(ydoc.isDestroyed, false);

      // Read-only viewer leaves last: room teardown follows the zero-connections state
      await closeConn(ydoc, viewer);
      assert.equal(posts.length, 1);
      assert.equal(posts[0].opts.headers.get('Authorization'), writerAuth);
      assert.equal(ydoc.closingAuth, undefined);
      assert(ydoc.isDestroyed);
    } finally {
      globalThis.fetch = savedFetch;
      ydoc.conns.clear();
      ydoc.destroy();
      docs.delete(docName);
    }
  });

  it('persistence.put uses closingAuth when only read-only viewers remain after a writer left', async () => {
    const savedFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url, opts });
      return new Response(null, { status: 201, headers: { etag: '"saved"' } });
    };
    const docName = 'https://api.aem.live/o/sites/r/source/debounced-with-viewer.html';
    const ydoc = new WSSharedDoc(docName);
    const docs = setYDoc(docName, ydoc);
    ydoc.etag = '"old"';
    const writerAuth = `Bearer ${'writer-departed'}`;
    const viewerAuth = `Bearer ${'viewer-remaining'}`;
    const writer = { auth: writerAuth, readOnly: false, close() {} };
    const viewer = { auth: viewerAuth, readOnly: true, close() {} };
    ydoc.conns.set(writer, new Set());
    ydoc.conns.set(viewer, new Set());

    try {
      await closeConn(ydoc, writer);
      ydoc.closingAuth = { auth: writerAuth, owner: Symbol('closing') };
      const res = await persistence.put(
        ydoc,
        '<main><div><p>debounced writer edit while read-only viewer stays open</p></div></main>',
      );
      assert(res.ok);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].opts.headers.get('Authorization'), writerAuth);
    } finally {
      globalThis.fetch = savedFetch;
      ydoc.conns.clear();
      ydoc.destroy();
      docs.delete(docName);
    }
  });

  it('closeConn never captures closingAuth from a read-only connection', async () => {
    const docName = 'https://api.aem.live/o/sites/r/source/readonly-close.html';
    const ydoc = new WSSharedDoc(docName);
    const docs = setYDoc(docName, ydoc);
    let authSeenDuringFlush;
    ydoc.flushSave = async () => {
      authSeenDuringFlush = ydoc.closingAuth;
    };
    const viewer1 = { auth: `Bearer ${'ro-1'}`, readOnly: true, close() {} };
    const viewer2 = { auth: `Bearer ${'ro-2'}`, readOnly: true, close() {} };
    ydoc.conns.set(viewer1, new Set());
    ydoc.conns.set(viewer2, new Set());

    try {
      await closeConn(ydoc, viewer1);
      assert.equal(ydoc.closingAuth, undefined, 'Read-only disconnect must not set closingAuth');

      await closeConn(ydoc, viewer2);
      assert.equal(authSeenDuringFlush, undefined, 'Final flush must not receive read-only closingAuth');
      assert.equal(ydoc.closingAuth, undefined);
    } finally {
      ydoc.conns.clear();
      ydoc.destroy();
      docs.delete(docName);
    }
  });

  it('reconnecting writable client clears stale closingAuth while read-only join preserves it', async () => {
    const docName = 'https://admin.da.live/source/reconnect-closing-auth.html';
    const ydoc = new WSSharedDoc(docName);
    const docs = setYDoc(docName, ydoc);
    ydoc.promise = Promise.resolve(new Map());

    const writer1Auth = `Bearer ${'writer-1'}`;
    const writer2Auth = `Bearer ${'writer-2'}`;
    const writer3Auth = `Bearer ${'writer-3'}`;
    const viewer1 = { auth: `Bearer ${'viewer-1'}`, readOnly: true, close() {} };
    const viewer2 = { auth: `Bearer ${'viewer-2'}`, readOnly: true, close() {} };
    const writer1 = { auth: writer1Auth, readOnly: false, close() {} };
    const writer2 = { auth: writer2Auth, readOnly: false, close() {} };
    const writer3 = {
      auth: writer3Auth, readOnly: false, readyState: 1, send() {}, close() {},
    };
    ydoc.conns.set(writer1, new Set());
    ydoc.conns.set(viewer1, new Set());

    try {
      let releaseWriter1Flush;
      ydoc.flushSave = () => new Promise((resolve) => {
        releaseWriter1Flush = resolve;
      });
      const closeWriter1 = closeConn(ydoc, writer1);
      assert.equal(ydoc.closingAuth?.auth, writer1Auth);

      // Read-only join must not clear the departed writer's closingAuth
      await getYDoc(docName, viewer2, {}, {});
      assert.equal(ydoc.closingAuth?.auth, writer1Auth);
      releaseWriter1Flush();
      await closeWriter1;
      assert.equal(ydoc.closingAuth, undefined);

      // Reconnecting writable client via getYDoc clears stale closingAuth
      await getYDoc(docName, writer2, {}, {});
      assert.equal(ydoc.closingAuth, undefined);

      // Reconnecting writable client via handleWebSocketMessage race path also clears closingAuth
      let releaseWriter2Flush;
      ydoc.flushSave = () => new Promise((resolve) => {
        releaseWriter2Flush = resolve;
      });
      const closeWriter2 = closeConn(ydoc, writer2);
      assert.equal(ydoc.closingAuth?.auth, writer2Auth);
      const syncStep1 = encoding.createEncoder();
      encoding.writeVarUint(syncStep1, 0);
      syncProtocol.writeSyncStep1(syncStep1, new Y.Doc());
      await handleWebSocketMessage(writer3, docName, {}, {}, encoding.toUint8Array(syncStep1));
      assert.equal(ydoc.closingAuth, undefined);
      releaseWriter2Flush();
      await closeWriter2;

      // Destroying the doc directly also clears closingAuth
      ydoc.closingAuth = { auth: writer3Auth, owner: Symbol('closing') };
      ydoc.destroy();
      assert.equal(ydoc.closingAuth, undefined);
    } finally {
      ydoc.conns.clear();
      ydoc.destroy();
      docs.delete(docName);
    }
  });

  it('overlapping stale close flush cannot clobber newer writer closingAuth', async () => {
    const savedFetch = globalThis.fetch;
    const docName = 'https://api.aem.live/o/sites/r/source/overlap-closing-auth.html';
    const ydoc = new WSSharedDoc(docName);
    const docs = setYDoc(docName, ydoc);
    ydoc.promise = Promise.resolve(new Map());
    ydoc.etag = '"old"';

    const staleToken = 'stale-close';
    const staleAuth = `Bearer ${staleToken}`;
    const viewerToken = 'remaining-viewer';
    const viewerAuth = `Bearer ${viewerToken}`;
    const newerToken = 'newer-writer';
    const newerAuth = `Bearer ${newerToken}`;
    const staleWriter = { auth: staleAuth, readOnly: false, close() {} };
    const viewer = { auth: viewerAuth, readOnly: true, close() {} };
    const newerWriter = { auth: newerAuth, readOnly: false, close() {} };
    ydoc.conns.set(staleWriter, new Set());
    ydoc.conns.set(viewer, new Set());

    let releaseStalePost;
    let notifyStalePostStarted;
    const stalePostStarted = new Promise((resolve) => {
      notifyStalePostStarted = resolve;
    });
    globalThis.fetch = async (url, opts) => {
      if (opts?.method === 'POST') {
        assert.equal(opts.headers.get('Authorization'), staleAuth);
        notifyStalePostStarted();
        await new Promise((resolve) => {
          releaseStalePost = resolve;
        });
        return new Response(null, { status: 201, headers: { etag: '"stale-saved"' } });
      }
      return new Response('', { status: 200, headers: { etag: '"old"' } });
    };
    ydoc.flushSave = () => persistence.put(
      ydoc,
      '<main><div><p>stale close flush content long enough to avoid empty warning</p></div></main>',
    );

    try {
      const staleClose = closeConn(ydoc, staleWriter);
      await stalePostStarted;

      await getYDoc(docName, newerWriter, {}, {});
      let releaseNewerFlush;
      ydoc.flushSave = () => new Promise((resolve) => {
        releaseNewerFlush = resolve;
      });
      const newerClose = closeConn(ydoc, newerWriter);
      const newerClosingAuth = ydoc.closingAuth;
      assert.equal(newerClosingAuth?.auth, newerAuth);

      releaseStalePost();
      await staleClose;

      assert.equal(ydoc.closingAuth, newerClosingAuth);
      assert.equal(ydoc.closingAuth?.auth, newerAuth);

      releaseNewerFlush();
      await newerClose;
      assert.equal(ydoc.closingAuth, undefined);
    } finally {
      globalThis.fetch = savedFetch;
      ydoc.conns.clear();
      ydoc.destroy();
      docs.delete(docName);
    }
  });

  it('edit arriving during an in-flight saveToAdmin keeps hasClientChanged and triggers a follow-up save', async () => {
    const savedFetch = globalThis.fetch;
    let pendingSave;
    let scheduleCount = 0;
    const mockDebounce = (fn) => {
      const debounced = (...args) => {
        scheduleCount += 1;
        pendingSave = () => fn(...args);
      };
      debounced.cancel = () => {
        pendingSave = undefined;
      };
      return debounced;
    };
    const pss = await esmock('../src/shareddoc.js', {
      '../src/debounce.js': { default: mockDebounce },
    });

    const docName = 'https://api.aem.live/o/sites/r/source/inflight-edit.html';
    const initialHtml = '<main><div><p>initial content long enough to avoid empty warnings</p></div></main>';
    const ydoc = new pss.WSSharedDoc(docName);
    const docs = pss.setYDoc(docName, ydoc);
    const writerAuth = `Bearer ${'inflight-writer'}`;
    const conn = {
      auth: writerAuth, readOnly: false, readyState: 1, send() {}, close() {},
    };
    ydoc.conns.set(conn, new Set());
    const store = new Map();
    const storage = {
      get: async (k) => store.get(k),
      put: async (k, v) => {
        if (typeof k === 'string') {
          store.set(k, v);
        } else {
          Object.entries(k).forEach(([ek, ev]) => store.set(ek, ev));
        }
      },
      delete: async (k) => store.delete(k),
      deleteAll: async () => store.clear(),
    };

    let releaseFirstPost;
    let signalFirstPostStarted;
    const firstPostStarted = new Promise((resolve) => {
      signalFirstPostStarted = resolve;
    });
    const posts = [];
    globalThis.fetch = async (url, opts) => {
      if (opts?.method === 'POST') {
        posts.push({ url, body: opts.body, ifMatch: opts.headers.get('If-Match') });
        if (posts.length === 1) {
          signalFirstPostStarted();
          await new Promise((resolve) => {
            releaseFirstPost = resolve;
          });
          return new Response(null, { status: 201, headers: { etag: '"v2"' } });
        }
        return new Response(null, { status: 201, headers: { etag: '"v3"' } });
      }
      return new Response(initialHtml, { status: 200, headers: { etag: '"v1"' } });
    };

    const sendClientEdit = async (html) => {
      const clientDoc = new Y.Doc();
      Y.applyUpdate(clientDoc, Y.encodeStateAsUpdate(ydoc));
      const svBefore = Y.encodeStateVector(clientDoc);
      const frag = clientDoc.getXmlFragment('prosemirror');
      frag.delete(0, frag.length);
      aem2doc(html, clientDoc);
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, 0);
      syncProtocol.writeUpdate(enc, Y.encodeStateAsUpdate(clientDoc, svBefore));
      await pss.messageListener(conn, ydoc, encoding.toUint8Array(enc));
      clientDoc.destroy();
    };

    try {
      await pss.persistence.bindState(docName, ydoc, conn, storage);

      // First edit schedules save 1
      await sendClientEdit('<main><div><p>first edit content long enough to avoid empty warnings</p></div></main>');
      assert.equal(ydoc.hasClientChanged, true);
      assert.equal(ydoc.clientChangeGeneration, 1);
      const runFirstSave = pendingSave;
      pendingSave = undefined;

      // Start save 1 and wait until its POST is in flight
      const firstSavePromise = runFirstSave();
      await firstPostStarted;

      // Second edit arrives while save 1 is in flight; simulate its debounce firing during save 1
      await sendClientEdit('<main><div><p>second edit content long enough to avoid empty warnings</p></div></main>');
      assert.equal(ydoc.clientChangeGeneration, 2);
      const overlappedDebounce = pendingSave;
      pendingSave = undefined;
      await overlappedDebounce();
      assert.equal(posts.length, 1, 'Concurrent debounced save must not overlap in-flight POST');

      // Finish save 1: hasClientChanged must remain true and a follow-up save must be queued
      const schedulesBeforeFinish = scheduleCount;
      releaseFirstPost();
      await firstSavePromise;

      assert.equal(ydoc.hasClientChanged, true, 'In-flight edit must keep hasClientChanged true');
      assert.equal(scheduleCount, schedulesBeforeFinish + 1, 'Follow-up debouncedSave must be scheduled');
      assert.equal(typeof pendingSave, 'function');
      assert(posts[0].body.includes('first edit content'));
      assert(!posts[0].body.includes('second edit content'));

      // Run the follow-up save and verify edit 2 is persisted and not dropped
      const runFollowUpSave = pendingSave;
      pendingSave = undefined;
      const schedulesBeforeFollowUp = scheduleCount;
      await runFollowUpSave();

      assert.equal(posts.length, 2, 'Follow-up save must persist the edit that arrived in flight');
      assert(posts[1].body.includes('second edit content'));
      assert.equal(posts[1].ifMatch, '"v2"');
      assert.equal(ydoc.hasClientChanged, false, 'hasClientChanged clears once no further edits arrive');
      assert.equal(scheduleCount, schedulesBeforeFollowUp, 'No further save should be scheduled');
    } finally {
      globalThis.fetch = savedFetch;
      ydoc.conns.clear();
      ydoc.destroy();
      docs.delete(docName);
    }
  });

  it('Flush is a no-op when nothing is pending', async () => {
    const unchangedContent = '<main><div><p>unchanged</p></div></main>';
    const mockdebounce = (f) => {
      const debounced = async () => f();
      debounced.cancel = () => {};
      return debounced;
    };
    const pss = await esmock('../src/shareddoc.js', {
      '../src/debounce.js': { default: mockdebounce },
      '@adobe/da-parser': {
        doc2aem: () => unchangedContent,
        doc2json: () => '{}',
        aem2doc,
        json2doc: () => {},
      },
    });

    const docName = 'https://admin.da.live/source/flush-noop.html';
    const storage = { list: async () => new Map(), get: async () => undefined };
    const ydoc = new pss.WSSharedDoc(docName);
    pss.setYDoc(docName, ydoc);

    const putCalls = [];
    pss.persistence.get = async () => unchangedContent;
    pss.persistence.put = async () => {
      putCalls.push('put');
      return { ok: true, status: 200, headers: new Headers() };
    };

    const conn = { auth: undefined, close() {} };
    await pss.persistence.bindState(docName, ydoc, conn, storage);

    assert(typeof ydoc.flushSave === 'function', 'flushSave should be defined after bindState');

    await ydoc.flushSave();

    assert.equal(0, putCalls.length, 'PUT must not be called when nothing has changed');
  });

  it('Flush saves unsaved changes when debounce has not fired', async () => {
    let cancelCalled = false;
    const mockdebounce = (f) => {
      const debounced = async () => f();
      debounced.cancel = () => {
        cancelCalled = true;
      };
      return debounced;
    };
    const pss = await esmock('../src/shareddoc.js', {
      '../src/debounce.js': { default: mockdebounce },
      '@adobe/da-parser': {
        doc2aem: () => '<main><div><p>updated content</p></div></main>',
        doc2json: () => '{}',
        aem2doc,
        json2doc: () => {},
      },
    });

    const docName = 'https://admin.da.live/source/flush-saves.html';
    const storage = { list: async () => new Map(), get: async () => undefined };
    const ydoc = new pss.WSSharedDoc(docName);
    pss.setYDoc(docName, ydoc);

    const putCalls = [];
    pss.persistence.get = async () => '<main><div><p>initial content</p></div></main>';
    pss.persistence.put = async (doc, content) => {
      putCalls.push(content);
      return { ok: true, status: 200, headers: new Headers() };
    };

    const conn = { auth: undefined, close() {} };
    await pss.persistence.bindState(docName, ydoc, conn, storage);

    assert(typeof ydoc.flushSave === 'function', 'flushSave must be set after bindState');

    ydoc.hasClientChanged = true;
    await ydoc.flushSave();

    assert.equal(1, putCalls.length, 'PUT must be called once with pending changes');
    assert(putCalls[0].includes('updated content'), 'PUT body must contain the changed content');
  });

  it('Flush cancels the pending debounce', async () => {
    let cancelCalled = false;
    const mockdebounce = (f) => {
      const debounced = async () => f();
      debounced.cancel = () => {
        cancelCalled = true;
      };
      return debounced;
    };
    const pss = await esmock('../src/shareddoc.js', {
      '../src/debounce.js': { default: mockdebounce },
    });

    const docName = 'https://admin.da.live/source/flush-cancel.html';
    const storage = { list: async () => new Map(), get: async () => undefined };
    const ydoc = new pss.WSSharedDoc(docName);
    pss.setYDoc(docName, ydoc);

    pss.persistence.get = async () => '<main><div><p>content</p></div></main>';
    pss.persistence.put = async () => ({ ok: true, status: 200 });

    const conn = { auth: undefined, close() {} };
    await pss.persistence.bindState(docName, ydoc, conn, storage);

    assert(!cancelCalled, 'Precondition: cancel not yet called');

    await ydoc.flushSave();

    assert(cancelCalled, 'debouncedSave.cancel() must be called during flush');
  });

  it('Flush waits for an in-flight save before resolving', async () => {
    let resolvePut;
    let putStarted = false;

    const mockdebounce = (f) => {
      const debounced = async () => f();
      debounced.cancel = () => {};
      return debounced;
    };
    const pss = await esmock('../src/shareddoc.js', {
      '../src/debounce.js': { default: mockdebounce },
      '@adobe/da-parser': {
        doc2aem: () => '<main><div><p>content</p></div></main>',
        doc2json: () => '{}',
        aem2doc,
        json2doc: () => {},
      },
    });

    const docName = 'https://admin.da.live/source/flush-inflight.html';
    const storage = { list: async () => new Map(), get: async () => undefined };
    const ydoc = new pss.WSSharedDoc(docName);
    pss.setYDoc(docName, ydoc);

    pss.persistence.get = async () => '<main><div><p>initial</p></div></main>';
    pss.persistence.put = async () => {
      putStarted = true;
      // Stall until released by the test
      await new Promise((res) => {
        resolvePut = res;
      });
      return { ok: true, status: 200, headers: new Headers() };
    };

    const conn = { auth: undefined, close() {} };
    await pss.persistence.bindState(docName, ydoc, conn, storage);

    ydoc.hasClientChanged = true;
    // Kick off the first save (in-flight, stalls inside PUT)
    let firstFlushDone = false;
    const firstSave = ydoc.flushSave().then(() => {
      firstFlushDone = true;
    });

    // Yield so the first save enters the in-flight state
    await new Promise((r) => {
      setTimeout(r, 0);
    });
    assert(putStarted, 'Precondition: first PUT must have started');
    assert(!firstFlushDone, 'First flush must not be done while PUT is stalled');

    // Second flush while first is in-flight — must wait
    let secondFlushDone = false;
    const secondSave = ydoc.flushSave().then(() => {
      secondFlushDone = true;
    });

    // Yield once more — second flush is waiting on savingPromise
    await new Promise((r) => {
      setTimeout(r, 0);
    });
    assert(!secondFlushDone, 'Second flush must not resolve while first PUT is still in-flight');

    // Release the stalled PUT
    resolvePut();
    await firstSave;
    await secondSave;

    assert(firstFlushDone, 'First flush must be done after PUT resolves');
    assert(secondFlushDone, 'Second flush must also be done after PUT resolves');
  });

  it('Non-last connection close does not flush', async () => {
    const flushCalled = [];
    const mockDoc = {
      name: 'http://flush.test/multi-conn.html',
      awareness: {
        emit() {},
        states: new Map(),
      },
      conns: new Map(),
      destroy() {},
      flushSave: async () => { flushCalled.push('flush'); },
    };

    const docs = setYDoc(mockDoc.name, mockDoc);
    const conn1 = { close() {} };
    const conn2 = { close() {} };
    mockDoc.conns.set(conn1, new Set());
    mockDoc.conns.set(conn2, new Set());

    assert.equal(2, mockDoc.conns.size, 'Precondition: two connections');

    await closeConn(mockDoc, conn1);

    assert.equal(0, flushCalled.length, 'flushSave must NOT be called when connections remain');
    assert.equal(1, mockDoc.conns.size, 'One connection must remain');
    assert(docs.has(mockDoc.name), 'Doc must still be in global map');
  });

  it('Test bindState read from da-admin for doc', async () => {
    const aem2DocCalled = [];
    const mockAem2Doc = (sc, yd) => aem2DocCalled.push(sc, yd);
    const pss = await esmock('../src/shareddoc.js', {
      '@adobe/da-parser': {
        aem2doc: mockAem2Doc,
      },
    });

    const docName = 'http://lalala.com/ha/ha/ha.html';
    const testYDoc = new Y.Doc();
    testYDoc.daadmin = 'daadmin';
    const mockConn = {
      auth: 'myauth',
      authActions: ['read'],
    };
    pss.setYDoc(docName, testYDoc);

    const mockStorage = { list: () => new Map(), get: async () => undefined };

    pss.persistence.get = async (nm, au, yd) => `Get: ${nm}-${au}-${yd.daadmin}`;
    const updated = new Map();
    pss.persistence.update = async (d, v) => updated.set(d, v);

    assert.equal(0, updated.size, 'Precondition');
    await pss.persistence.bindState(docName, testYDoc, mockConn, mockStorage);

    assert.equal(0, aem2DocCalled.length, 'Precondition, it\'s important to handle the doc setting async');

    // give the async methods a change to finish
    await wait(1500);

    assert.equal(2, aem2DocCalled.length);
    assert.equal('Get: http://lalala.com/ha/ha/ha.html-myauth-daadmin', aem2DocCalled[0]);
    assert.equal(testYDoc, aem2DocCalled[1]);
  });

  it('Test bindState read from da-admin for json', async () => {
    const json2DocCalled = [];
    const mockJson2Doc = (sc, yd) => json2DocCalled.push(sc, yd);
    const pss = await esmock('../src/shareddoc.js', {
      '@adobe/da-parser': {
        json2doc: mockJson2Doc,
      },
    });

    const docName = 'http://lalala.com/ha/ha/ha.json';
    const testYDoc = new Y.Doc();
    testYDoc.daadmin = 'daadmin';
    const mockConn = {
      auth: 'myauth',
      authActions: ['read'],
    };
    pss.setYDoc(docName, testYDoc);

    const mockStorage = { list: () => new Map(), get: async () => undefined };

    pss.persistence.get = async (nm, au, yd) => `Get: ${nm}-${au}-${yd.daadmin}`;
    const updated = new Map();
    pss.persistence.update = async (d, v) => updated.set(d, v);

    assert.equal(0, updated.size, 'Precondition');
    await pss.persistence.bindState(docName, testYDoc, mockConn, mockStorage);

    assert.equal(0, json2DocCalled.length, 'Precondition, it\'s important to handle the doc setting async');

    // give the async methods a change to finish
    await wait(1500);

    assert.equal(2, json2DocCalled.length);
    assert.equal('Get: http://lalala.com/ha/ha/ha.json-myauth-daadmin', json2DocCalled[0]);
    assert.equal(testYDoc, json2DocCalled[1]);
  });

  it('Test bindState skips da-admin reload when client sends Y.js update before timeout', async () => {
    const aem2DocCalled = [];
    const mockAem2Doc = (sc, yd) => aem2DocCalled.push(sc, yd);
    const pss = await esmock('../src/shareddoc.js', {
      '@adobe/da-parser': {
        aem2doc: mockAem2Doc,
      },
    });

    const docName = 'http://lalala.com/ha/ha/ha.html';
    const testYDoc = new Y.Doc();
    testYDoc.daadmin = 'daadmin';
    const mockConn = {
      auth: 'myauth',
      authActions: ['read'],
    };
    pss.setYDoc(docName, testYDoc);

    const mockStorage = { list: () => new Map(), get: async () => undefined };
    pss.persistence.get = async (nm, au, yd) => `Get: ${nm}-${au}-${yd.daadmin}`;
    pss.persistence.update = async () => {};

    await pss.persistence.bindState(docName, testYDoc, mockConn, mockStorage);

    assert.equal(0, aem2DocCalled.length, 'Precondition');

    // Simulate a client Y.js update arriving before the 1-second timeout fires.
    // This represents the client pushing its authoritative state (e.g. an image
    // whose FPO was just replaced) to a freshly reconnected DO whose storage was cleared.
    testYDoc.transact(() => {
      testYDoc.getMap('clientstate').set('img', 'real-url.png');
    });

    await wait(1500);

    assert.equal(0, aem2DocCalled.length, 'da-admin reload should be skipped when the client sent state first');
  });

  it('Test bindState still reloads from da-admin when no client update arrives before timeout', async () => {
    const aem2DocCalled = [];
    const mockAem2Doc = (sc, yd) => aem2DocCalled.push(sc, yd);
    const pss = await esmock('../src/shareddoc.js', {
      '@adobe/da-parser': {
        aem2doc: mockAem2Doc,
      },
    });

    const docName = 'http://lalala.com/ha/ha/ha2.html';
    const testYDoc = new Y.Doc();
    testYDoc.daadmin = 'daadmin';
    const mockConn = {
      auth: 'myauth',
      authActions: ['read'],
    };
    pss.setYDoc(docName, testYDoc);

    const mockStorage = { list: () => new Map(), get: async () => undefined };
    pss.persistence.get = async (nm, au, yd) => `Get: ${nm}-${au}-${yd.daadmin}`;
    pss.persistence.update = async () => {};

    await pss.persistence.bindState(docName, testYDoc, mockConn, mockStorage);

    assert.equal(0, aem2DocCalled.length, 'Precondition — reload is deferred');

    // No client update fired; the timeout must proceed and restore from da-admin.
    await wait(1500);

    assert.equal(2, aem2DocCalled.length, 'da-admin reload must still run when no client state arrived');
    assert.equal('Get: http://lalala.com/ha/ha/ha2.html-myauth-daadmin', aem2DocCalled[0]);
    assert.equal(testYDoc, aem2DocCalled[1]);
  });

  it('Test bindState includes docName when aem2doc throws while restoring from da-admin', async () => {
    const throwing = () => {
      throw new TypeError("Cannot read properties of undefined (reading 'toLowerCase')");
    };
    const pss = await esmock('../src/shareddoc.js', {
      '@adobe/da-parser': {
        aem2doc: throwing,
      },
    });

    const docName = 'http://lalala.com/ha/ha/failing.html';
    const testYDoc = new Y.Doc();
    testYDoc.daadmin = 'daadmin';
    const mockConn = {
      auth: 'myauth',
      authActions: ['read'],
    };
    pss.setYDoc(docName, testYDoc);

    const mockStorage = { list: () => new Map(), get: async () => undefined };
    pss.persistence.get = async (nm, au, yd) => `Get: ${nm}-${au}-${yd.daadmin}`;
    pss.persistence.update = async () => {};

    const logged = [];
    const savedError = console.error;
    console.error = (...args) => logged.push(args);
    try {
      await pss.persistence.bindState(docName, testYDoc, mockConn, mockStorage);
      // Wait for the 1s deferred reload + a buffer.
      await wait(1500);
    } finally {
      console.error = savedError;
    }

    const daAdminLogs = logged.filter((args) => args[0] === '[docroom] Problem restoring state from da-admin');
    assert.equal(1, daAdminLogs.length, 'da-admin restore failure should be logged exactly once');
    assert.equal(docName, daAdminLogs[0][1], 'docName must appear in the da-admin restore failure log (Coralogix uses it to identify the failing doc)');
    assert(daAdminLogs[0][2] instanceof TypeError, 'the underlying error must still be logged for stack capture');
  });

  it('Test bindstate read from worker storage for doc', async () => {
    const docName = 'https://admin.da.live/source/foo/bar.html';

    // Prepare the (mocked) storage
    const testDoc = new Y.Doc();
    testDoc.getMap('foo').set('someattr', 'somevalue');
    const storedYDoc = Y.encodeStateAsUpdate(testDoc);
    const stored = new Map();
    stored.set('docstore', storedYDoc);
    stored.set('doc', docName);

    // Create a new YDoc which will be initialised from storage
    const ydoc = new Y.Doc();
    const conn = {};
    const storage = {
      list: async () => stored,
      get: async (keyOrKeys) => {
        if (Array.isArray(keyOrKeys)) {
          const result = new Map();
          keyOrKeys.forEach((k) => {
            if (stored.has(k)) {
              result.set(k, stored.get(k));
            }
          });
          return result;
        }
        return stored.get(keyOrKeys);
      },
    };

    const savedGet = persistence.get;
    try {
      // eslint-disable-next-line consistent-return
      persistence.get = (d) => {
        if (d === docName) {
          return `
<body>
  <header></header>
  <main><div></div></main>
  <footer></footer>
</body>
`;
        }
      };

      await persistence.bindState(docName, ydoc, conn, storage);

      assert.equal('somevalue', ydoc.getMap('foo').get('someattr'));
    } finally {
      persistence.get = savedGet;
    }
  });

  it('Test bindstate read from worker storage for json', async () => {
    const docName = 'https://admin.da.live/source/foo/bar.json';

    // Prepare the (mocked) storage: empty ydoc (no sheets data) so doc2json(ydoc) === '{}'
    const testDoc = new Y.Doc();
    const storedYDoc = Y.encodeStateAsUpdate(testDoc);
    const stored = new Map();
    stored.set('docstore', storedYDoc);
    stored.set('doc', docName);

    const ydoc = new Y.Doc();
    const conn = {};
    const storage = {
      list: async () => stored,
      get: async (keyOrKeys) => {
        if (Array.isArray(keyOrKeys)) {
          const result = new Map();
          keyOrKeys.forEach((k) => {
            if (stored.has(k)) {
              result.set(k, stored.get(k));
            }
          });
          return result;
        }
        return stored.get(keyOrKeys);
      },
    };

    const savedGet = persistence.get;
    try {
      // eslint-disable-next-line consistent-return
      persistence.get = (d) => {
        if (d === docName) {
          return '{}';
        }
      };

      await persistence.bindState(docName, ydoc, conn, storage);

      assert.strictEqual(doc2json(ydoc), '{}', 'empty ydoc restores as empty JSON');
    } finally {
      persistence.get = savedGet;
    }
  });

  it('Test bindstate falls back to daadmin on worker storage error', async () => {
    const docName = 'https://admin.da.live/source/foo/bar.html';
    const ydoc = new Y.Doc();
    setYDoc(docName, ydoc);

    const storage = {
      list: async () => {
        throw new Error('yikes');
      },
      get: async () => {
        throw new Error('yikes');
      },
    };

    const savedGet = persistence.get;
    const savedSetTimeout = globalThis.setTimeout;
    try {
      let timeoutPromise;
      globalThis.setTimeout = (f) => {
        timeoutPromise = f();
      }; // run timeout method instantly

      persistence.get = async () => `
        <body>
        <header></header>
        <main><div>From daadmin</div></main>
        <footer></footer>
        </body>`;
      await persistence.bindState(docName, ydoc, {}, storage);
      await timeoutPromise; // wait for async callback to complete

      assert(doc2aem(ydoc).includes('<div><p>From daadmin</p></div>'));
    } finally {
      persistence.get = savedGet;
      globalThis.setTimeout = savedSetTimeout;
    }
  });

  it('test persistence update on storage update', async () => {
    const mockdebounce = (f) => async () => f();
    const pss = await esmock('../src/shareddoc.js', {
      '../src/debounce.js': {
        default: mockdebounce,
      },
    });

    const docName = 'https://admin.da.live/source/foo/bar.html';
    const storage = { list: async () => new Map(), get: async () => undefined };
    const updObservers = [];
    const ydoc = new Y.Doc();
    ydoc.on = (ev, fun) => {
      if (ev === 'update') {
        updObservers.push(fun);
      }
    };
    pss.setYDoc(docName, ydoc);

    const savedSetTimeout = globalThis.setTimeout;
    const savedGet = pss.persistence.get;
    const savedPut = pss.persistence.put;
    try {
      globalThis.setTimeout = (f) => {
        // Restore the global function
        globalThis.setTimeout = savedSetTimeout;
        f();
      };

      pss.persistence.get = async () => '<main><div>oldcontent</div></main>';
      const putCalls = [];
      // eslint-disable-next-line consistent-return
      pss.persistence.put = async (yd, c) => {
        if (yd === ydoc && c.includes('newcontent')) {
          putCalls.push(c);
          return { ok: true, status: 200, headers: new Headers() };
        }
      };

      await pss.persistence.bindState(docName, ydoc, {}, storage);

      aem2doc('<main><div>newcontent</div></main>', ydoc);

      assert.equal(2, updObservers.length);
      await updObservers[0]();
      await updObservers[1]();
      assert.equal(1, putCalls.length);
      assert.equal(`<body>
  <header></header>
  <main><div><p>newcontent</p></div></main>
  <footer></footer>
</body>`, putCalls[0].trim());
    } finally {
      globalThis.setTimeout = savedSetTimeout;
      pss.persistence.get = savedGet;
      pss.persistence.put = savedPut;
    }
  });

  it('Test concurrent save calls are guarded by saving flag', async () => {
    // Scenario: debounced handler fires while a previous PUT is still in flight.
    // Without the saving flag, both calls race to PUT concurrently.
    const mockdebounce = (f) => async () => f();
    const pss = await esmock('../src/shareddoc.js', {
      '../src/debounce.js': {
        default: mockdebounce,
      },
    });

    const docName = 'https://admin.da.live/source/foo/bar.html';
    const storage = { list: async () => new Map(), get: async () => undefined };
    const updObservers = [];
    const ydoc = new Y.Doc();
    ydoc.on = (ev, fun) => {
      if (ev === 'update') {
        updObservers.push(fun);
      }
    };
    pss.setYDoc(docName, ydoc);

    const savedSetTimeout = globalThis.setTimeout;
    const savedGet = pss.persistence.get;
    const savedPut = pss.persistence.put;
    try {
      globalThis.setTimeout = (f) => {
        globalThis.setTimeout = savedSetTimeout;
        f();
      };

      pss.persistence.get = async () => '<main><div>initial</div></main>';

      let concurrentPuts = 0;
      let maxConcurrentPuts = 0;
      pss.persistence.put = async () => {
        concurrentPuts += 1;
        maxConcurrentPuts = Math.max(maxConcurrentPuts, concurrentPuts);
        await new Promise((resolve) => {
          savedSetTimeout(resolve, 30);
        });
        concurrentPuts -= 1;
        return { ok: true, status: 200, headers: new Headers() };
      };

      await pss.persistence.bindState(docName, ydoc, {}, storage);

      aem2doc('<main><div>content1</div></main>', ydoc);

      assert.equal(2, updObservers.length, 'Two update observers must be registered');

      // Fire the debounced da-admin handler twice concurrently — simulates rapid
      // updates while a prior save is still in flight.
      const p1 = updObservers[1]();
      const p2 = updObservers[1]();
      await Promise.all([p1, p2]);

      assert.equal(1, maxConcurrentPuts, 'At most one PUT must be in-flight at a time');
    } finally {
      globalThis.setTimeout = savedSetTimeout;
      pss.persistence.get = savedGet;
      pss.persistence.put = savedPut;
    }
  });

  it('test persist state in worker storage on update', async () => {
    const docName = 'https://admin.da.live/source/foo/bar.html';

    const updObservers = [];
    const ydoc = new Y.Doc();
    // mock out the 'on' function on the ydoc
    ydoc.on = (ev, fun) => {
      if (ev === 'update') {
        updObservers.push(fun);
      }
    };
    setYDoc(docName, ydoc);

    const conn = {};
    const called = [];
    const storage = {
      get: async () => undefined,
      list: async () => new Map(),
      put: async (obj) => called.push(obj),
    };

    const savedSetTimeout = globalThis.setTimeout;
    const savedGet = persistence.get;
    try {
      let timeoutPromise;
      globalThis.setTimeout = (f) => {
        // Restore the global function
        globalThis.setTimeout = savedSetTimeout;
        timeoutPromise = f();
      };
      persistence.get = async () => '<main><div>myinitial</div></main>';

      await persistence.bindState(docName, ydoc, conn, storage);
      await timeoutPromise; // wait for async callback to complete
      assert(doc2aem(ydoc).includes('myinitial'));
      assert.equal(2, updObservers.length);

      ydoc.getMap('yah').set('a', 'bcd');
      await updObservers[0]();
      await updObservers[1]();

      // check that it was stored (filter out lastsync put calls)
      const statePuts = called.filter((c) => c?.docstore);
      assert.equal(1, statePuts.length);

      const ydoc2 = new Y.Doc();
      Y.applyUpdate(ydoc2, statePuts[0].docstore);

      assert.equal('bcd', ydoc2.getMap('yah').get('a'));
      assert(doc2aem(ydoc2).includes('myinitial'));
    } finally {
      globalThis.setTimeout = savedSetTimeout;
      persistence.get = savedGet;
    }
  });

  it('Test getYDoc', async () => {
    const savedBS = persistence.bindState;

    try {
      const bsCalls = [];
      persistence.bindState = async (dn, d, c) => {
        bsCalls.push({ dn, d, c });
      };

      const docName = 'http://www.acme.org/somedoc.html';
      const mockConn = {};

      assert.equal(0, bsCalls.length, 'Precondition');
      const logged = [];
      const savedLog = console.log;
      console.log = (...args) => logged.push(args);
      let doc;
      try {
        const otherToken = 'other';
        doc = await getYDoc(docName, mockConn, {}, {});
        await getYDoc(docName, { auth: `Bearer ${otherToken}`, readOnly: true }, {}, {});
      } finally {
        console.log = savedLog;
      }
      assert.deepStrictEqual(logged.filter(([msg]) => msg === '[docroom] Session start'), [
        ['[docroom] Session start', docName, 'connections: 1', 'users: 1', 'readOnly: false'],
        ['[docroom] Session start', docName, 'connections: 2', 'users: 2', 'readOnly: true'],
      ]);
      assert.equal(1, bsCalls.length);
      assert.equal(bsCalls[0].dn, docName);
      assert.equal(bsCalls[0].d, doc);
      assert.equal(bsCalls[0].c, mockConn);

      const daadmin = { foo: 'bar' };
      const env = { daadmin };
      const doc2 = await getYDoc(docName, mockConn, env, {});
      assert.equal(1, bsCalls.length, 'Should not have called bindstate again');
      assert.equal(doc, doc2);
      assert.equal('bar', doc.daadmin.foo, 'Should have bound daadmin now');
    } finally {
      persistence.bindState = savedBS;
    }
  });

  it('handleWebSocketMessage registers conn in doc.conns even when doc already exists', async () => {
    // Reproduces the reload-duplicate-awareness bug: initSession's ctx.waitUntil(...)
    // registers the conn into doc.conns asynchronously and isn't awaited before the
    // 101 response returns. If the doc is already cached (another tab connected) and
    // the client's first awareness message wins that race, handleWebSocketMessage used
    // to skip registration entirely (it only ran setupWSConnection when `doc` was
    // missing), so the new clientID got broadcast/stored but never attributed to any
    // conn — leaving closeConn with an empty controlledIds set and leaking the
    // awareness entry forever.
    const docName = 'http://www.acme.org/racedoc.html';
    const ydoc = new WSSharedDoc(docName);
    setYDoc(docName, ydoc);

    // Simulate an already-connected peer (the other open tab).
    const existingConn = { readyState: 1, send: () => {}, close: () => {} }; // wsReadyStateOpen
    ydoc.conns.set(existingConn, new Set());

    // Build a real awareness update, as a newly-connecting tab would send it.
    const clientDoc = new Y.Doc();
    const clientAwareness = new awarenessProtocol.Awareness(clientDoc);
    clientAwareness.setLocalState({ user: { id: 'u1', name: 'User One' } });
    const update = awarenessProtocol.encodeAwarenessUpdate(clientAwareness, [clientDoc.clientID]);
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 1); // messageAwareness
    encoding.writeVarUint8Array(encoder, update);
    const message = encoding.toUint8Array(encoder);

    // newConn's own doc.conns registration has NOT happened yet — the race being tested.
    const newConn = { readyState: 1, send: () => {}, close: () => {} }; // wsReadyStateOpen
    await handleWebSocketMessage(newConn, docName, {}, {}, message, {});

    assert(ydoc.conns.has(newConn), 'conn should be registered even though doc already existed');
    assert.deepStrictEqual(Array.from(ydoc.conns.get(newConn)), [clientDoc.clientID]);
    assert(ydoc.awareness.getStates().has(clientDoc.clientID));

    // The new conn closes (e.g. tab reloads again) — its awareness state must go with it.
    await closeConn(ydoc, newConn);
    assert(
      !ydoc.awareness.getStates().has(clientDoc.clientID),
      'awareness state must be cleaned up on close, not leaked',
    );

    clientAwareness.destroy();
    clientDoc.destroy();
  });

  it('Test WSSharedDoc', () => {
    const doc = new WSSharedDoc('hello');
    assert.equal(doc.name, 'hello');
    assert.equal(doc.awareness.getLocalState(), null);

    const conn = {
      isClosed: false,
      message: null,
      readyState: 1, // wsReadyStateOpen
      has() {
        return true;
      },
      close() {
        this.isClosed = true;
      },
      send(m) {
        this.message = m;
      },
    };

    doc.conns.set(conn, 'conn1');
    doc.awareness.setLocalState('foo');
    assert(conn.isClosed === false);
    const fooAsUint8Arr = new Uint8Array(getAsciiChars('foo'));
    assert(isSubArray(conn.message, fooAsUint8Arr));
  });

  it('Test WSSharedDoc awarenessHandler', () => {
    const docName = 'http://a.b.c/d.html';

    const doc = new WSSharedDoc(docName);
    doc.awareness.setLocalState('barrr');

    assert.deepStrictEqual([updateHandler], Array.from(doc._observers.get('update')));
    const ah = Array.from(doc.awareness._observers.get('update'));
    assert.equal(1, ah.length);

    assert.equal(0, doc.conns.size, 'Should not yet be any connections');

    const sentMessages = [];
    const mockConn = {
      readyState: 1, // wsReadyStateOpen
      send(m, e) { sentMessages.push({ m, e }); },
    };
    doc.conns.set(mockConn, new Set());

    ah[0]({ added: [], updated: [doc.clientID], removed: [] }, mockConn);

    const barrAsUint8Arr = new Uint8Array(getAsciiChars('barrr'));
    assert(isSubArray(sentMessages[0].m, barrAsUint8Arr));
  });

  it('Test setupWSConnection', async () => {
    const savedBind = persistence.bindState;

    try {
      const bindCalls = [];
      persistence.bindState = async (nm, d, c, s) => {
        bindCalls.push({
          nm, d, c, s,
        });
        return new Map();
      };

      const docName = 'https://somewhere.com/somedoc.html';
      const eventListeners = new Map();
      const closeCalls = [];
      const mockConn = {
        addEventListener(msg, fun) { eventListeners.set(msg, fun); },
        close() { closeCalls.push('close'); },
        readyState: 1, // wsReadyStateOpen
        send() {},
      };

      const daadmin = { a: 'b' };
      const env = { daadmin };
      const storage = { foo: 'bar' };

      assert.equal(0, bindCalls.length, 'Precondition');
      assert.equal(0, eventListeners.size, 'Precondition');
      await setupWSConnection(mockConn, docName, env, storage);

      assert.equal('arraybuffer', mockConn.binaryType);
      assert.equal(1, bindCalls.length);
      assert.equal(docName, bindCalls[0].nm);
      assert.equal(docName, bindCalls[0].d.name);
      assert.equal('b', bindCalls[0].d.daadmin.a);
      assert.equal(mockConn, bindCalls[0].c);
      assert.deepStrictEqual(storage, bindCalls[0].s);

      const closeLsnr = eventListeners.get('close');
      assert(closeLsnr);
      const messageLsnr = eventListeners.get('message');
      assert(messageLsnr);

      assert.equal(0, closeCalls.length, 'Should not yet have recorded any close calls');
      closeLsnr();
      assert.deepStrictEqual(['close'], closeCalls);
    } finally {
      persistence.bindState = savedBind;
    }
  });

  it('Test setupWSConnection sync step 1', async () => {
    const savedBind = persistence.bindState;

    try {
      persistence.bindState = async (nm, d, c, s) => new Map();

      const docName = 'https://somewhere.com/myotherdoc.html';
      const closeCalls = [];
      const sendCalls = [];
      const mockConn = {
        addEventListener() {},
        close() { closeCalls.push('close'); },
        readyState: 1, // wsReadyStateOpen
        send(m, e) { sendCalls.push({ m, e }); },
      };

      const awarenessStates = new Map();
      awarenessStates.set('foo', 'blahblahblah');
      const awareness = {
        getStates: () => awarenessStates,
        meta: awarenessStates,
        states: awarenessStates,
      };

      const ydoc = await getYDoc(docName, mockConn, {}, {}, true);
      ydoc.awareness = awareness;

      await setupWSConnection(mockConn, docName, {}, {});

      assert.equal(0, closeCalls.length);
      assert.equal(2, sendCalls.length);
      assert.deepStrictEqual([0, 0, 1, 0], Array.from(sendCalls[0].m));
      assert(isSubArray(sendCalls[1].m, getAsciiChars('blahblahblah')));
    } finally {
      persistence.bindState = savedBind;
    }
  });

  it('Test Sync Step1', () => {
    const connSent = [];
    const conn = {
      readyState: 0, // wsReadyState
      send(m, r) { connSent.push({ m, r }); },
    };

    const emitted = [];
    const doc = new Y.Doc();
    doc.emit = (t, e) => emitted.push({ t, e });
    doc.getMap('foo').set('bar', 'hello');

    const message = [0, 0, 1, 0];

    messageListener(conn, doc, new Uint8Array(message));
    assert.equal(1, connSent.length);
    assert(isSubArray(connSent[0].m, new Uint8Array(getAsciiChars('hello'))));

    for (let i = 0; i < emitted.length; i += 1) {
      assert(emitted[i].t !== 'error');
    }
  });

  it('Test Sync Step1 readonly connection', () => {
    const connSent = [];
    const conn = {
      readyState: 0, // wsReadyState
      send(m, r) { connSent.push({ m, r }); },
      readOnly: true,
    };

    const emitted = [];
    const doc = new Y.Doc();
    doc.emit = (t, e) => emitted.push({ t, e });
    doc.getMap('foo').set('bar', 'hello');

    const message = [0, 0, 1, 0];

    messageListener(conn, doc, new Uint8Array(message));
    assert.equal(1, connSent.length, 'Readonly connection should still call sync step 1');
    assert(isSubArray(connSent[0].m, new Uint8Array(getAsciiChars('hello'))));

    for (let i = 0; i < emitted.length; i += 1) {
      assert(emitted[i].t !== 'error');
    }
  });

  const testSyncStep2 = async (doc, readonly) => {
    const ss2Called = [];
    // eslint-disable-next-line no-shadow
    const mockSS2 = (dec, doc) => {
      ss2Called.push({ dec, doc });
    };

    const shd = await esmock('../src/shareddoc.js', {
      '@adobe/da-parser': {
        aem2doc,
        doc2aem,
      },
      'y-protocols/sync.js': {
        messageYjsSyncStep1: 0,
        messageYjsSyncStep2: 1,
        messageYjsUpdate: 2,
        readSyncStep1: () => {},
        readSyncStep2: mockSS2,
        readUpdate: () => {},
        writeSyncStep1: () => {},
        writeUpdate: () => {},
      },
    });

    const conn = {};
    if (readonly) {
      conn.readOnly = true;
    }

    const message = [0, 1, 1, 0];

    assert.equal(ss2Called.length, 0, 'Precondition');
    shd.messageListener(conn, doc, new Uint8Array(message));
    return ss2Called;
  };

  it('Test Sync Step2', async () => {
    const doc = new Y.Doc();
    const ss2Called = await testSyncStep2(doc, false);
    assert.equal(ss2Called.length, 1);
    assert(ss2Called[0].dec);
    assert(ss2Called[0].doc === doc);
  });

  it('Test Sync Step2 readonly connection', async () => {
    const doc = new Y.Doc();
    const ss2Called = await testSyncStep2(doc, true);
    assert.equal(ss2Called.length, 0, 'Sync step 2 should not be called for a readonly connection');
  });

  const testYjsUpdate = async (doc, readonly) => {
    const updCalled = [];
    // eslint-disable-next-line no-shadow
    const mockUpd = (dec, doc) => {
      updCalled.push({ dec, doc });
    };

    const shd = await esmock('../src/shareddoc.js', {
      '@adobe/da-parser': {
        aem2doc,
        doc2aem,
      },
      'y-protocols/sync.js': {
        messageYjsSyncStep1: 0,
        messageYjsSyncStep2: 1,
        messageYjsUpdate: 2,
        readSyncStep1: () => {},
        readSyncStep2: () => {},
        readUpdate: mockUpd,
        writeSyncStep1: () => {},
        writeUpdate: () => {},
      },
    });

    const conn = {};
    if (readonly) {
      conn.readOnly = true;
    }

    const message = [0, 2, 1, 0];

    assert.equal(updCalled.length, 0, 'Precondition');
    shd.messageListener(conn, doc, new Uint8Array(message));
    return updCalled;
  };

  it('Test YJS Update', async () => {
    const doc = new Y.Doc();
    const updCalled = await testYjsUpdate(doc, false);
    assert.equal(updCalled.length, 1);
    assert(updCalled[0].dec);
    assert(updCalled[0].doc === doc);
  });

  it('Test YJS Update readonly connection', async () => {
    const doc = new Y.Doc();
    const updCalled = await testYjsUpdate(doc, true);
    assert.equal(updCalled.length, 0, 'YJS update should not be called for a readonly connection');
  });

  it('Test message listener awareness', () => {
    // A fabricated message
    const message = [
      1, 247, 1, 1, 187, 143, 251, 213, 14, 21, 238, 1, 123, 34, 99, 117, 114, 115, 111,
      114, 34, 58, 123, 34, 97, 110, 99, 104, 111, 114, 34, 58, 123, 34, 116, 121, 112,
      101, 34, 58, 123, 34, 99, 108, 105, 101, 110, 116, 34, 58, 51, 49, 51, 52, 57, 50,
      57, 54, 56, 55, 44, 34, 99, 108, 111, 99, 107, 34, 58, 49, 57, 125, 44, 34, 116,
      110, 97, 109, 101, 34, 58, 110, 117, 108, 108, 44, 34, 105, 116, 101, 109, 34, 58,
      123, 34, 99, 108, 105, 101, 110, 116, 34, 58, 51, 49, 51, 52, 57, 50, 57, 54, 56,
      55, 44, 34, 99, 108, 111, 99, 107, 34, 58, 50, 48, 125, 44, 34, 97, 115, 115, 111,
      99, 34, 58, 48, 125, 44, 34, 104, 101, 97, 100, 34, 58, 123, 34, 116, 121, 112,
      101, 34, 58, 123, 34, 99, 108, 105, 101, 110, 116, 34, 58, 51, 49, 51, 52, 57, 50,
      57, 54, 56, 55, 44, 34, 99, 108, 111, 99, 107, 34, 58, 49, 57, 125, 44, 34, 116,
      110, 97, 109, 101, 34, 58, 110, 117, 108, 108, 44, 34, 105, 116, 101, 109, 34, 58,
      123, 34, 99, 108, 105, 101, 110, 116, 34, 58, 51, 49, 51, 52, 57, 50, 57, 54, 56,
      55, 44, 34, 99, 108, 111, 99, 107, 34, 58, 50, 48, 125, 44, 34, 97, 115, 115, 111,
      99, 34, 58, 48, 125, 125, 125];

    const awarenessEmitted = [];
    const awareness = {
      emit(t, d) { awarenessEmitted.push({ t, d }); },
      meta: new Map(),
      states: new Map(),
    };

    const docEmitted = [];
    const doc = new Y.Doc();
    doc.awareness = awareness;
    doc.emit = (t, e) => docEmitted.push({ t, e });

    const conn = {};
    messageListener(conn, doc, new Uint8Array(message));

    assert(awarenessEmitted.length > 0);
    for (let i = 0; i < awarenessEmitted.length; i += 1) {
      assert(awarenessEmitted[i].t === 'change'
        || awarenessEmitted[i].t === 'update');
      assert.deepStrictEqual([3938371515], awarenessEmitted[i].d[0].added);
      assert.equal(awarenessEmitted[i].d[1], conn);
    }

    for (let i = 0; i < docEmitted.length; i += 1) {
      assert(docEmitted[i].t !== 'error');
    }
  });

  it('messageFlushRequest sends flush response ack with ok=1 after flushSave', async () => {
    const flushed = [];
    const sent = [];

    const doc = new Y.Doc();
    doc.conns = new Map();
    doc.awareness = { getStates: () => new Map(), on: () => {}, off: () => {} };
    doc.flushSave = async () => {
      flushed.push('flush');
    };

    const conn = {
      readyState: 1,
      send(data) { sent.push(data); },
    };
    doc.conns.set(conn, new Set());

    const message = new Uint8Array([messageFlushRequest]);
    await messageListener(conn, doc, message);

    assert.deepStrictEqual(['flush'], flushed, 'flushSave must be called');
    assert.equal(1, sent.length, 'exactly one ack message must be sent');

    // Decode the ack: first varint = messageFlushResponse, second varint = 1 (ok)
    const decoder = decoding.createDecoder(sent[0]);
    assert.equal(messageFlushResponse, decoding.readVarUint(decoder), 'ack type must be messageFlushResponse');
    assert.equal(1, decoding.readVarUint(decoder), 'ok flag must be 1');
  });

  it('messageFlushRequest sends flush response with ok=0 when flushSave throws', async () => {
    const sent = [];

    const doc = new Y.Doc();
    doc.conns = new Map();
    doc.awareness = { getStates: () => new Map(), on: () => {}, off: () => {} };
    doc.flushSave = async () => {
      throw new Error('save failed');
    };

    const conn = {
      readyState: 1,
      send(data) { sent.push(data); },
    };
    doc.conns.set(conn, new Set());

    const message = new Uint8Array([messageFlushRequest]);
    await messageListener(conn, doc, message);

    assert.equal(1, sent.length, 'exactly one ack message must be sent');

    const decoder = decoding.createDecoder(sent[0]);
    assert.equal(messageFlushResponse, decoding.readVarUint(decoder), 'ack type must be messageFlushResponse');
    assert.equal(0, decoding.readVarUint(decoder), 'ok flag must be 0 on error');
    assert.equal('save failed', decoding.readVarString(decoder), 'error message must be included');
  });

  it('messageFlushRequest works when doc has no flushSave (still sends ok ack)', async () => {
    const sent = [];

    const doc = new Y.Doc();
    doc.conns = new Map();
    doc.awareness = { getStates: () => new Map(), on: () => {}, off: () => {} };
    // no flushSave defined

    const conn = {
      readyState: 1,
      send(data) { sent.push(data); },
    };
    doc.conns.set(conn, new Set());

    const message = new Uint8Array([messageFlushRequest]);
    await messageListener(conn, doc, message);

    assert.equal(1, sent.length);

    const decoder = decoding.createDecoder(sent[0]);
    assert.equal(messageFlushResponse, decoding.readVarUint(decoder));
    assert.equal(1, decoding.readVarUint(decoder), 'ok must be 1 when no flushSave (nothing to flush)');
  });

  function makeStorage(data = {}) {
    const map = new Map(Object.entries(data));
    return {
      async list() { return map; },
      async get(keyOrKeys) {
        if (Array.isArray(keyOrKeys)) {
          const result = new Map();
          keyOrKeys.forEach((k) => {
            if (map.has(k)) {
              result.set(k, map.get(k));
            }
          });
          return result;
        }
        return map.get(keyOrKeys);
      },
      async put(d, value) {
        if (typeof d === 'string') {
          map.set(d, value);
        } else {
          Object.entries(d).forEach(([k, v]) => map.set(k, v));
        }
      },
      async delete(keys) {
        (Array.isArray(keys) ? keys : [keys]).forEach((k) => map.delete(k));
      },
      async deleteAll() { map.clear(); },
    };
  }

  it('readState not chunked', async () => {
    const docName = 'http://foo.bar/doc123.html';
    const storage = makeStorage({
      docstore: new Uint8Array([254, 255]),
      chunks: 17, // should be ignored
      doc: docName,
    });

    const data = await readState(docName, storage);
    assert.deepStrictEqual(new Uint8Array([254, 255]), data);
  });

  it('readState no stored doc returns undefined', async () => {
    const storage = makeStorage({});

    const data = await readState('http://foo.bar/doc123.html', storage);
    assert.equal(data, undefined);
  });

  it('readState doc mismatch', async () => {
    const docName = 'http://foo.bar/doc123.html';
    const storageCalled = [];
    const storage = makeStorage({
      docstore: new Uint8Array([254, 255]),
      chunks: 17, // should be ignored
      doc: 'http://foo.bar/doc456.html',
    });
    const origDeleteAll = storage.deleteAll.bind(storage);
    storage.deleteAll = async () => {
      storageCalled.push('deleteAll');
      return origDeleteAll();
    };

    const data = await readState(docName, storage);
    assert.equal(data, undefined);
    assert.deepStrictEqual(['deleteAll'], storageCalled);
  });

  it('readState chunked', async () => {
    const storage = makeStorage({
      chunk_0: new Uint8Array([1, 2, 3]),
      chunk_1: new Uint8Array([4, 5]),
      chunks: 2,
      doc: 'mydoc',
    });

    const data = await readState('mydoc', storage);
    assert.deepStrictEqual(new Uint8Array([1, 2, 3, 4, 5]), data);
  });

  it('storeState not chunked', async () => {
    const docName = 'https://some.where/far/away.html';
    const state = new Uint8Array([1, 2, 3, 4, 5]);

    const putCalled = [];
    const deleteCalled = [];
    const storage = {
      get: async () => undefined,
      put: (obj) => putCalled.push(obj),
      delete: async (key) => deleteCalled.push(key),
    };

    await storeState(docName, state, storage, 10);

    assert.equal(1, putCalled.length);
    assert.deepStrictEqual(state, putCalled[0].docstore);
    assert.equal(docName, putCalled[0].doc);
    assert.equal(0, deleteCalled.length, 'non-chunked store should not call delete when no old chunks exist');
  });

  it('storeState chunked', async () => {
    const state = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]);

    const putCalled = [];
    const deleteCalled = [];
    const storage = {
      get: async () => undefined,
      put: (obj) => putCalled.push(obj),
      delete: async (key) => deleteCalled.push(key),
    };

    await storeState('somedoc', state, storage, 4);

    assert.equal(1, putCalled.length);
    assert.equal(3, putCalled[0].chunks);
    assert.equal('somedoc', putCalled[0].doc);
    assert.deepStrictEqual(new Uint8Array([1, 2, 3, 4]), putCalled[0].chunk_0);
    assert.deepStrictEqual(new Uint8Array([5, 6, 7, 8]), putCalled[0].chunk_1);
    assert.deepStrictEqual(new Uint8Array([9]), putCalled[0].chunk_2);
    assert.deepStrictEqual(['docstore'], deleteCalled, 'chunked store must delete old docstore key');
  });

  it('storeState large-to-small cleans up old chunk keys', async () => {
    const docName = 'https://some.where/far/away.html';
    const state = new Uint8Array([1, 2, 3]); // small, fits in single docstore

    const putCalled = [];
    const deleteCalled = [];
    const storage = {
      get: async (key) => (key === 'chunks' ? 3 : undefined),
      put: (obj) => putCalled.push(obj),
      delete: async (key) => deleteCalled.push(key),
    };

    await storeState(docName, state, storage, 10);

    assert.equal(1, putCalled.length);
    assert.deepStrictEqual(state, putCalled[0].docstore);
    assert.equal(1, deleteCalled.length, 'should call delete once for stale chunk keys');
    assert.deepStrictEqual(
      ['chunks', 'chunk_0', 'chunk_1', 'chunk_2'],
      deleteCalled[0],
      'should delete chunks count key and all chunk data keys',
    );
  });

  it('storeState large-to-smaller-large cleans up extra chunk keys', async () => {
    // 20 bytes: with chunkSize=6 → 4 chunks, with chunkSize=4 → 5 chunks
    const state = new Uint8Array(Array.from({ length: 20 }, (_, i) => i + 1));

    const putCalled = [];
    const deleteCalled = [];
    const storage = {
      get: async (key) => (key === 'chunks' ? 5 : undefined), // previously had 5 chunks
      put: (obj) => putCalled.push(obj),
      delete: async (key) => deleteCalled.push(key),
    };

    await storeState('somedoc', state, storage, 4); // chunkSize=4 → 5 chunks for 20 bytes

    // state.length=20, chunkSize=4 → exactly 5 chunks (same as before, no extras to delete)
    // Use chunkSize=6 to get 4 chunks (ceil(20/6)=4), so old chunk_4 must be deleted
    const putCalled2 = [];
    const deleteCalled2 = [];
    const storage2 = {
      get: async (key) => (key === 'chunks' ? 5 : undefined),
      put: (obj) => putCalled2.push(obj),
      delete: async (key) => deleteCalled2.push(key),
    };

    await storeState('somedoc', state, storage2, 6); // chunkSize=6 → 4 chunks (chunk_0..chunk_3)

    assert.equal(1, putCalled2.length);
    assert.equal(4, putCalled2[0].chunks);
    // delete should be called for docstore (no docstore) and for extra chunk_4
    const allDeleted = deleteCalled2.flat ? deleteCalled2.flat() : [].concat(...deleteCalled2);
    assert.ok(allDeleted.includes('chunk_4'), 'must delete stale chunk_4 when doc shrank from 5 to 4 chunks');
  });

  it('storeState error is caught and logged when storage fails', async () => {
    const docName = 'https://some.where/fail.html';
    const state = new Uint8Array([1, 2, 3]);
    const storageError = new Error('cannot access storage because object has moved to a different machine');
    const storage = {
      get: async () => undefined,
      put: async () => { throw storageError; },
      delete: async () => {},
    };

    const logged = [];
    const savedError = console.error;
    console.error = (...args) => logged.push(args);
    try {
      await assert.rejects(() => storeState(docName, state, storage), storageError);
    } finally {
      console.error = savedError;
    }
  });

  it('Test showError', () => {
    const errorMap = new Map();
    const called = [];
    const mockYDoc = {
      sendStackTraces: true,
      getMap(nm) { return nm === 'error' ? errorMap : null; },
      transact(f) {
        called.push('transact');
        f();
      },
    };

    const error = new Error('foo');

    showError(mockYDoc, error);
    assert.equal('foo', errorMap.get('message'));
    assert(errorMap.get('timestamp') > 0);
    assert(
      errorMap.get('stack').includes('shareddoc.test.js'),
      'The stack trace should contain the name of this test file',
    );
    assert.deepStrictEqual(['transact'], called);
  });

  it('test no empty document if daadmin fetch crashes', async () => {
    const docName = 'https://admin.da.live/source/foo/bar.html';

    const updObservers = [];
    const ydoc = new Y.Doc();
    // mock out the 'on' function on the ydoc
    ydoc.on = (ev, fun) => {
      if (ev === 'update') {
        updObservers.push(fun);
      }
    };
    setYDoc(docName, ydoc);

    const conn = {};
    const called = [];
    const storage = {
      get: async () => undefined,
      list: async () => new Map(),
      put: async (obj) => called.push(obj),
    };

    const savedSetTimeout = globalThis.setTimeout;
    const savedGet = persistence.get;
    try {
      let timeoutPromise;
      globalThis.setTimeout = (f) => {
        // Restore the global function
        globalThis.setTimeout = savedSetTimeout;
        timeoutPromise = f();
      };
      let calledGet = 0;
      persistence.get = async () => {
        // eslint-disable-next-line no-plusplus
        if (calledGet++ > 0) {
          throw new Error('unexpected crash');
        }
        return `
<body>
  <header></header>
  <main><div>initial</div></main>
  <footer></footer>
</body>
`;
      };

      await persistence.bindState(docName, ydoc, conn, storage);
      await timeoutPromise; // wait for async callback to complete
      // strip line breaks
      const doc2aemStr = doc2aem(ydoc).replace(/\n\s*/g, '');
      assert.notEqual(doc2aemStr, EMPTY_DOC);
      assert(doc2aemStr.includes('initial'), true);
      assert.equal(2, updObservers.length);

      ydoc.getMap('yah').set('a', 'bcd');
      await updObservers[0]();
      await updObservers[1]();

      // check that it was stored (filter out lastsync put calls)
      const statePuts = called.filter((c) => c?.docstore);
      assert.equal(1, statePuts.length);

      const ydoc2 = new Y.Doc();
      Y.applyUpdate(ydoc2, statePuts[0].docstore);

      assert.equal('bcd', ydoc2.getMap('yah').get('a'));
      const doc2aemStr2 = doc2aem(ydoc2).replace(/\n\s*/g, '');
      assert.notEqual(doc2aemStr2, EMPTY_DOC);
      assert(doc2aemStr2.includes('initial'), true);
    } finally {
      globalThis.setTimeout = savedSetTimeout;
      persistence.get = savedGet;
    }
  });

  it('Test bindstate restores from CF storage when ahead of da-admin (pending unsaved changes)', async () => {
    const docName = 'https://admin.da.live/source/foo/bar.html';

    const daAdminContent = '<body>\n  <header></header>\n  <main><div><p>original</p></div></main>\n  <footer></footer>\n</body>\n';

    // Build a Yjs doc with pending changes (text changed from 'original' to 'pending edit')
    const pendingDoc = new Y.Doc();
    aem2doc(daAdminContent, pendingDoc);
    // Mutate it to create pending content
    const rootType = pendingDoc.getXmlFragment('prosemirror');
    const pendingState = Y.encodeStateAsUpdate(pendingDoc);
    const pendingContent = doc2aem(pendingDoc);
    assert.notEqual(daAdminContent, pendingContent, 'Precondition: CF state differs from da-admin');

    // Prepare the stored state: CF storage has the pendingDoc, lastsync = daAdminContent
    const stored = new Map();
    stored.set('docstore', pendingState);
    stored.set('doc', docName);

    const ydoc = new Y.Doc();
    setYDoc(docName, ydoc);
    const conn = {};
    const storage = {
      list: async () => stored,
      get: async (keyOrKeys) => {
        if (Array.isArray(keyOrKeys)) {
          const result = new Map();
          keyOrKeys.forEach((k) => {
            if (stored.has(k)) {
              result.set(k, stored.get(k));
            }
          });
          return result;
        }
        if (keyOrKeys === 'lastsync') {
          return daAdminContent;
        }
        return stored.get(keyOrKeys);
      },
    };

    const savedSetTimeout = globalThis.setTimeout;
    const savedGet = persistence.get;
    try {
      // Suppress the da-admin fallback timeout — not needed in this test
      globalThis.setTimeout = () => {};
      persistence.get = async () => daAdminContent;

      await persistence.bindState(docName, ydoc, conn, storage);

      // CF storage should have been used (lastsync === da-admin content)
      // so the pending mutations are preserved
      const result = doc2aem(ydoc);
      assert.equal(result, pendingContent, 'Should restore from CF storage preserving pending changes');
    } finally {
      globalThis.setTimeout = savedSetTimeout;
      persistence.get = savedGet;
    }
  });

  it('bindState clears stale CF storage when lastsync does not match da-admin', async () => {
    const docName = 'https://admin.da.live/source/foo/stale.html';
    const daAdminContent = '<body>\n  <header></header>\n  <main><div><p>current</p></div></main>\n  <footer></footer>\n</body>\n';

    // CF storage has state from an older da-admin version
    const staleDoc = new Y.Doc();
    aem2doc('<body>\n  <header></header>\n  <main><div><p>stale</p></div></main>\n  <footer></footer>\n</body>\n', staleDoc);
    const staleState = Y.encodeStateAsUpdate(staleDoc);

    const deleteAllCalled = [];
    const stored = new Map([
      ['doc', docName],
      ['docstore', staleState],
      // lastsync is intentionally absent → lastsync !== current → !restored
    ]);
    const storage = {
      list: async () => stored,
      get: async (keyOrKeys) => {
        if (Array.isArray(keyOrKeys)) {
          const result = new Map();
          keyOrKeys.forEach((k) => {
            if (stored.has(k)) {
              result.set(k, stored.get(k));
            }
          });
          return result;
        }
        return stored.get(keyOrKeys);
      },
      deleteAll: async () => { deleteAllCalled.push(true); },
    };

    const ydoc = new Y.Doc();
    setYDoc(docName, ydoc);
    const conn = {};

    const savedSetTimeout = globalThis.setTimeout;
    const savedGet = persistence.get;
    try {
      globalThis.setTimeout = () => {}; // suppress async da-admin restore
      persistence.get = async () => daAdminContent;

      await persistence.bindState(docName, ydoc, conn, storage);

      assert.deepStrictEqual(deleteAllCalled, [true], 'storage.deleteAll() must be called to clear stale CF storage');
    } finally {
      globalThis.setTimeout = savedSetTimeout;
      persistence.get = savedGet;
    }
  });

  it('bindState writes lastsync after initial da-admin restore so a later DO reset can recover pending changes', async () => {
    const docName = 'https://admin.da.live/source/foo/bar.html';
    const daAdminContent = '<body>\n  <header></header>\n  <main><div><p>synced</p></div></main>\n  <footer></footer>\n</body>\n';

    const ydoc = new Y.Doc();
    setYDoc(docName, ydoc);
    const conn = {};

    const putCalls = [];
    const storage = {
      list: async () => new Map(), // empty — triggers da-admin fallback path
      get: async () => undefined,
      put: async (...args) => putCalls.push(args),
    };

    const savedSetTimeout = globalThis.setTimeout;
    const savedGet = persistence.get;
    try {
      let timeoutFn;
      globalThis.setTimeout = (f) => {
        timeoutFn = f;
      };
      persistence.get = async () => daAdminContent;

      await persistence.bindState(docName, ydoc, conn, storage);
      assert(timeoutFn, 'setTimeout callback should have been registered');

      await timeoutFn();

      // storage.put('lastsync', daAdminContent) must have been called
      const lastsyncPuts = putCalls.filter(([key]) => key === 'lastsync');
      assert.equal(1, lastsyncPuts.length, 'lastsync should be written exactly once');
      assert.equal(daAdminContent, lastsyncPuts[0][1], 'lastsync value must equal the da-admin content');
    } finally {
      globalThis.setTimeout = savedSetTimeout;
      persistence.get = savedGet;
    }
  });

  // ---------------------------------------------------------------------------
  // safePutLastsync helper + size-cap guard at both call sites
  //
  // Durable Object storage rejects values > 131072 bytes with a RangeError.
  // This used to surface as `[docroom] Failed to write lastsync …` console.error
  // at both call sites (`persistence.update` after da-admin PUT, and
  // `persistence.bindState` after the da-admin restore fetch). The helper
  // skips the put for oversize content and logs the skip at log-level. The
  // absence of the `lastsync` key is already the documented trigger for the
  // da-admin restore fallback, so skipping is safe.
  // ---------------------------------------------------------------------------

  it('safePutLastsync skips put + logs at log-level when value exceeds DO value cap', async () => {
    const oversize = `<body>${'x'.repeat(140 * 1024)}</body>`;
    assert(oversize.length > 131072, 'Precondition: oversize > 131072 bytes');

    const putCalls = [];
    const storage = {
      put: async (...args) => {
        putCalls.push(args);
        throw new RangeError(
          `Values cannot be larger than 131072 bytes. A value of size ${args[1].length} was provided.`,
        );
      },
    };

    const errors = [];
    const logs = [];
    const savedError = console.error;
    const savedLog = console.log;
    console.error = (...args) => errors.push(args);
    console.log = (...args) => logs.push(args);

    try {
      await safePutLastsync(storage, oversize, 'oversize-doc.html', 'unit-test');

      assert.equal(0, putCalls.length, 'storage.put must not be called for oversize value');
      assert.equal(0, errors.filter(
        (args) => typeof args[0] === 'string' && args[0].includes('Failed to write lastsync'),
      ).length, 'No console.error must fire for the platform-deterministic size cap');
      const skipLog = logs.find(
        (args) => typeof args[0] === 'string' && args[0].includes('Skipping lastsync marker'),
      );
      assert(skipLog, 'A console.log explaining the skip should fire');
      assert(skipLog[0].includes('unit-test'), 'Skip log should include the call-site context');
    } finally {
      console.error = savedError;
      console.log = savedLog;
    }
  });

  it('safePutLastsync writes once when value fits the DO value cap', async () => {
    const small = 'small content';
    const putCalls = [];
    const storage = { put: async (...args) => putCalls.push(args) };

    await safePutLastsync(storage, small, 'small-doc.html', 'unit-test');

    assert.equal(1, putCalls.length, 'storage.put must be called for in-cap value');
    assert.equal('lastsync', putCalls[0][0], 'key must be lastsync');
    assert.equal(small, putCalls[0][1], 'value must equal the input');
  });

  it('safePutLastsync is a no-op when storage has no .put method', async () => {
    // Should not throw, regardless of value size.
    await safePutLastsync(undefined, 'whatever', 'no-storage.html', 'unit-test');
    await safePutLastsync({}, 'whatever', 'no-storage.html', 'unit-test');
  });

  it('persistence.update skips lastsync put when saved content exceeds DO value cap', async () => {
    const oversize = `<body>${'y'.repeat(140 * 1024)}</body>`;
    assert(oversize.length > 131072, 'Precondition: oversize > 131072 bytes');

    const pss = await esmock('../src/shareddoc.js', {
      '@adobe/da-parser': {
        doc2aem: () => oversize,
      },
    });

    const putCalls = [];
    const mockYDoc = {
      conns: { keys() { return [{}]; } },
      name: 'http://foo.bar/0/oversize-save.html',
      hasClientChanged: true,
      storage: {
        put: async (...args) => {
          putCalls.push(args);
          throw new RangeError(
            `Values cannot be larger than 131072 bytes. A value of size ${args[1].length} was provided.`,
          );
        },
      },
    };

    pss.persistence.put = async () => ({ ok: true, status: 200, statusText: 'OK' });

    const errors = [];
    const logs = [];
    const savedError = console.error;
    const savedLog = console.log;
    console.error = (...args) => errors.push(args);
    console.log = (...args) => logs.push(args);

    try {
      const result = await pss.persistence.update(mockYDoc, 'old content', 'oversize-save.html');
      assert.equal(oversize, result);

      const lastsyncPuts = putCalls.filter(([key]) => key === 'lastsync');
      assert.equal(0, lastsyncPuts.length, 'lastsync put must be skipped for oversize content');
      assert.equal(0, errors.filter(
        (args) => typeof args[0] === 'string' && args[0].includes('Failed to write lastsync'),
      ).length, 'No console.error for the platform-deterministic size cap');
      assert(logs.find(
        (args) => typeof args[0] === 'string' && args[0].includes('Skipping lastsync marker'),
      ), 'console.log skip message must fire');
    } finally {
      console.error = savedError;
      console.log = savedLog;
    }
  });

  it('persistence.update still writes lastsync when saved content fits the DO value cap', async () => {
    const small = 'new content';
    const pss = await esmock('../src/shareddoc.js', {
      '@adobe/da-parser': {
        doc2aem: () => small,
      },
    });

    const putCalls = [];
    const mockYDoc = {
      conns: { keys() { return [{}]; } },
      name: 'http://foo.bar/0/small-save.html',
      hasClientChanged: true,
      storage: {
        put: async (...args) => putCalls.push(args),
      },
    };

    pss.persistence.put = async () => ({ ok: true, status: 200, statusText: 'OK' });

    const result = await pss.persistence.update(mockYDoc, 'old content', 'small-save.html');
    assert.equal(small, result);

    const lastsyncPuts = putCalls.filter(([key]) => key === 'lastsync');
    assert.equal(1, lastsyncPuts.length, 'lastsync must be written for in-cap content');
    assert.equal(small, lastsyncPuts[0][1]);
  });

  it('bindState after da-admin fetch skips lastsync put when content exceeds DO value cap', async () => {
    const docName = 'https://admin.da.live/source/foo/oversize.html';
    const oversize = `<body>${'z'.repeat(140 * 1024)}</body>`;
    assert(oversize.length > 131072, 'Precondition: oversize > 131072 bytes');

    const ydoc = new Y.Doc();
    setYDoc(docName, ydoc);
    const conn = {};

    const putCalls = [];
    const storage = {
      list: async () => new Map(),
      get: async () => undefined,
      put: async (...args) => {
        putCalls.push(args);
        throw new RangeError(
          `Values cannot be larger than 131072 bytes. A value of size ${args[1].length} was provided.`,
        );
      },
    };

    const errors = [];
    const logs = [];
    const savedError = console.error;
    const savedLog = console.log;
    console.error = (...args) => errors.push(args);
    console.log = (...args) => logs.push(args);

    const savedSetTimeout = globalThis.setTimeout;
    const savedGet = persistence.get;
    try {
      let timeoutFn;
      globalThis.setTimeout = (f) => {
        timeoutFn = f;
      };
      persistence.get = async () => oversize;

      await persistence.bindState(docName, ydoc, conn, storage);
      assert(timeoutFn, 'setTimeout callback should have been registered');

      await timeoutFn();
      // The .then chain after the timeout resolves contains an awaited
      // safePutLastsync; wait two microtasks to give it time to settle.
      await Promise.resolve();
      await Promise.resolve();

      const lastsyncPuts = putCalls.filter(([key]) => key === 'lastsync');
      assert.equal(0, lastsyncPuts.length, 'lastsync put must be skipped for oversize content');
      assert.equal(0, errors.filter(
        (args) => typeof args[0] === 'string' && args[0].includes('Failed to write lastsync'),
      ).length, 'No console.error for the platform-deterministic size cap');
      assert(logs.find(
        (args) => typeof args[0] === 'string' && args[0].includes('Skipping lastsync marker'),
      ), 'console.log skip message must fire');
    } finally {
      console.error = savedError;
      console.log = savedLog;
      globalThis.setTimeout = savedSetTimeout;
      persistence.get = savedGet;
    }
  });

  it('isExpectedPlatformEvent returns true for Cloudflare deployment event', () => {
    const err = new Error('This script has been upgraded');
    assert.equal(true, isExpectedPlatformEvent(err));
  });

  it('isExpectedPlatformEvent returns true for DO live migration event', () => {
    const err = new Error('cannot access storage because object has moved to a different machine');
    assert.equal(true, isExpectedPlatformEvent(err));
  });

  it('isExpectedPlatformEvent returns false for regular errors', () => {
    assert.equal(false, isExpectedPlatformEvent(new Error('some unexpected error')));
    assert.equal(false, isExpectedPlatformEvent(new Error()));
    assert.equal(false, isExpectedPlatformEvent(null));
    assert.equal(false, isExpectedPlatformEvent(undefined));
  });

  it('setupWSConnection sets connectedAt on conn', async () => {
    const savedBind = persistence.bindState;
    try {
      persistence.bindState = async () => new Map();

      const docName = 'https://somewhere.com/connectedat.html';
      const mockConn = {
        addEventListener() {},
        close() {},
        readyState: 1,
        send() {},
      };

      const before = Date.now();
      await setupWSConnection(mockConn, docName, {}, {});
      const after = Date.now();

      assert(typeof mockConn.connectedAt === 'number', 'connectedAt should be a number');
      assert(mockConn.connectedAt >= before, 'connectedAt should be >= before timestamp');
      assert(mockConn.connectedAt <= after, 'connectedAt should be <= after timestamp');
    } finally {
      persistence.bindState = savedBind;
    }
  });

  it('closeConn logs duration and unsaved: false when hasClientChanged is false', () => {
    const logged = [];
    const savedLog = console.log;
    console.log = (...args) => logged.push(args);

    try {
      const docName = 'http://foo.bar/logtest.html';
      const mockDoc = {
        hasClientChanged: false,
        name: docName,
        conns: new Map(),
        awareness: { states: new Map() },
        destroy() {},
      };

      const mockConn = {
        connectedAt: Date.now() - 1500,
        close() {},
      };
      mockDoc.conns.set(mockConn, new Set());
      setYDoc(docName, mockDoc);

      closeConn(mockDoc, mockConn);

      const lastCloseLog = logged.find((args) => args[0] === '[docroom] Last connection closed');
      assert(lastCloseLog, 'Should have logged last connection closed');
      assert.equal(lastCloseLog[1], docName);
      assert.match(lastCloseLog[2], /^duration: \d+ms$/);
      assert.equal(lastCloseLog[3], 'unsaved: false');
    } finally {
      console.log = savedLog;
    }
  });

  it('closeConn logs unsaved: true when hasClientChanged is true', () => {
    const logged = [];
    const savedLog = console.log;
    console.log = (...args) => logged.push(args);

    try {
      const docName = 'http://foo.bar/logtest-dirty.html';
      const mockDoc = {
        hasClientChanged: true,
        name: docName,
        conns: new Map(),
        awareness: { states: new Map() },
        destroy() {},
      };

      const mockConn = {
        connectedAt: Date.now() - 500,
        close() {},
      };
      mockDoc.conns.set(mockConn, new Set());
      setYDoc(docName, mockDoc);

      closeConn(mockDoc, mockConn);

      const lastCloseLog = logged.find((args) => args[0] === '[docroom] Last connection closed');
      assert(lastCloseLog, 'Should have logged last connection closed');
      assert.equal(lastCloseLog[1], docName);
      assert.equal(lastCloseLog[3], 'unsaved: true');
    } finally {
      console.log = savedLog;
    }
  });

  it('persistence.update logs save success when content changed', async () => {
    const mockDoc2Aem = () => 'new content';
    const pss = await esmock('../src/shareddoc.js', {
      '@adobe/da-parser': {
        doc2aem: mockDoc2Aem,
      },
    });

    const mockYDoc = {
      conns: { keys() { return [{}]; } },
      name: 'http://foo.bar/0/save-log.html',
      hasClientChanged: true,
    };

    pss.persistence.put = async () => ({ ok: true, status: 200, statusText: 'OK' });

    const logged = [];
    const savedLog = console.log;
    console.log = (...args) => logged.push(args);

    try {
      const result = await pss.persistence.update(mockYDoc, 'old content', 'save-log.html');
      assert.equal(result, 'new content');

      const saveLog = logged.find((args) => args[0] === '[docroom] Saved to da-admin');
      assert(saveLog, 'Should have logged save success');
      assert.equal(saveLog[1], 'save-log.html');
      assert.equal(saveLog[2], `${'new content'.length}b`);
    } finally {
      console.log = savedLog;
    }
  });

  it('debounced save skips concurrent saves (only one PUT in-flight)', async () => {
    const mockdebounce = (f) => {
      const debounced = async () => f();
      debounced.cancel = () => {};
      return debounced;
    };
    const pss = await esmock('../src/shareddoc.js', {
      '../src/debounce.js': {
        default: mockdebounce,
      },
    });

    const docName = 'https://admin.da.live/source/skip-save.html';
    const storage = { list: async () => new Map(), get: async () => undefined };
    const updObservers = [];
    const ydoc = new pss.WSSharedDoc(docName);
    const originalOn = ydoc.on.bind(ydoc);
    ydoc.on = (ev, handler) => {
      if (ev === 'update') {
        updObservers.push(handler);
      }
      return originalOn(ev, handler);
    };
    pss.setYDoc(docName, ydoc);

    const savedSetTimeout = globalThis.setTimeout;
    try {
      globalThis.setTimeout = (f) => {
        globalThis.setTimeout = savedSetTimeout;
        f();
      };

      pss.persistence.get = async () => '<main><div>initial</div></main>';

      let putCallCount = 0;
      pss.persistence.put = async () => {
        putCallCount += 1;
        await new Promise((resolve) => {
          savedSetTimeout(resolve, 50);
        });
        return {
          ok: true, status: 200, statusText: 'OK', headers: new Headers(),
        };
      };

      await pss.persistence.bindState(docName, ydoc, {}, storage);
      assert.equal(updObservers.length, 2, 'Precondition: two update observers registered');

      const p1 = updObservers[1]();
      const p2 = updObservers[1]();
      await Promise.all([p1, p2]);

      assert.equal(putCallCount, 1, 'Only one PUT should have been made');
    } finally {
      globalThis.setTimeout = savedSetTimeout;
    }
  });

  // ---------------------------------------------------------------------------
  // Backend resolution (api-live-switch branch)
  //
  // Normal routing follows the doc URL. The manual local-testing override can
  // force backend selection and, for Helix, rewrite the request URL.
  // ---------------------------------------------------------------------------

  it('getBackend routes da-admin docs through the daadmin binding', async () => {
    const calls = [];
    const daadmin = {
      fetch: async (url, opts) => {
        calls.push({ url, opts });
        return 'da-resp';
      },
    };
    const backend = getBackend('https://admin.da.live/x.html', { daadmin });
    const resp = await backend.fetch('https://admin.da.live/x.html', { method: 'HEAD' });

    assert.equal('da-resp', resp);
    assert.equal(1, calls.length);
    assert.equal('https://admin.da.live/x.html', calls[0].url);
  });

  it('getBackend routes api.aem.live docs through the global fetch', async () => {
    const savedFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url, opts });
      return 'helix-resp';
    };
    try {
      const daadmin = {
        fetch: async () => { assert.fail('daadmin.fetch must not be called for Helix docs'); },
      };
      const backend = getBackend('https://api.aem.live/o/r/p.html', { daadmin });
      const resp = await backend.fetch('https://api.aem.live/o/r/p.html', { method: 'HEAD' });

      assert.equal('helix-resp', resp);
      assert.equal(1, calls.length);
      assert.equal('https://api.aem.live/o/r/p.html', calls[0].url);
    } finally {
      globalThis.fetch = savedFetch;
    }
  });

  it('toHelixPath converts da-admin source paths and leaves Helix paths untouched', () => {
    // da-admin /source/{org}/{site}/{rest} -> /{org}/sites/{site}/source/{rest}
    assert.equal(toHelixPath('/source/o/r/p.html'), '/o/sites/r/source/p.html');
    assert.equal(toHelixPath('/source/o/r/a/b/c.html'), '/o/sites/r/source/a/b/c.html');
    // Already in Helix format -> unchanged.
    assert.equal(toHelixPath('/o/sites/r/source/p.html'), '/o/sites/r/source/p.html');
    // Not a da-admin source path -> unchanged.
    assert.equal(toHelixPath('/something/else.html'), '/something/else.html');
  });

  it('getBackend rewrites the URL to api.aem.live when IS_HELIX=true', async () => {
    const savedFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url, opts });
      return 'helix-resp';
    };
    try {
      const backend = getBackend('https://admin.da.live/source/o/r/p.html', { IS_HELIX: 'true' });
      const resp = await backend.fetch('https://admin.da.live/source/o/r/p.html?x=1', { method: 'HEAD' });

      assert.equal('helix-resp', resp);
      assert.equal(1, calls.length);
      assert.equal('https://api.aem.live/o/sites/r/source/p.html?x=1', calls[0].url, 'host swapped to api.aem.live and path converted to Helix format, query preserved');
    } finally {
      globalThis.fetch = savedFetch;
    }
  });

  it('getBackend rewrites the URL to localhost:3000 when IS_HELIX=local', async () => {
    const savedFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url, opts });
      return 'local-resp';
    };
    try {
      const backend = getBackend('https://admin.da.live/source/o/r/p.html', { IS_HELIX: 'local' });
      const resp = await backend.fetch('https://admin.da.live/source/o/r/p.html?x=1', { method: 'HEAD' });

      assert.equal('local-resp', resp);
      assert.equal(1, calls.length);
      assert.equal('http://localhost:3000/o/sites/r/source/p.html?x=1', calls[0].url, 'host swapped to localhost:3000 and path converted to Helix format, query preserved');
    } finally {
      globalThis.fetch = savedFetch;
    }
  });

  it('getBackend with IS_HELIX=false routes to da-admin without rewriting the URL', async () => {
    const calls = [];
    const daadmin = {
      fetch: async (url, opts) => {
        calls.push({ url, opts });
        return 'da-resp';
      },
    };
    const savedFetch = globalThis.fetch;
    globalThis.fetch = async () => {
      assert.fail('global fetch must not be used when IS_HELIX=false');
    };
    try {
      const backend = getBackend('https://api.aem.live/o/r/p.html', { IS_HELIX: 'false', daadmin });
      const resp = await backend.fetch('https://api.aem.live/o/r/p.html?x=1', { method: 'HEAD' });

      assert.equal('da-resp', resp);
      assert.equal(1, calls.length);
      assert.equal('https://api.aem.live/o/r/p.html?x=1', calls[0].url, 'URL left untouched for da-admin');
    } finally {
      globalThis.fetch = savedFetch;
    }
  });

  for (const mode of [undefined, 'false', 'true', 'local']) {
    it(`getBackend routes requests without diagnostic logging (IS_HELIX=${mode})`, async () => {
      const savedFetch = globalThis.fetch;
      const savedLog = console.log;
      const calls = [];
      const logged = [];
      const fetch = async (url, opts) => {
        calls.push({ url, opts });
        return new Response(null);
      };
      globalThis.fetch = fetch;
      console.log = (...args) => logged.push(args);
      const url = 'https://api.aem.live/o/sites/r/source/p.html?x=1';
      const env = { daadmin: { fetch }, IS_HELIX: mode };
      const opts = { method: 'HEAD', headers: new Headers({ 'X-test': 'value' }) };
      const expectedUrl = mode === 'local'
        ? 'http://localhost:3000/o/sites/r/source/p.html?x=1'
        : url;
      try {
        await getBackend(url, env).fetch(url, opts);

        assert.equal(calls.length, 1);
        assert.equal(calls[0].url, expectedUrl);
        assert.strictEqual(calls[0].opts, opts);
        assert.deepStrictEqual(logged, [], 'Backend routing must not emit diagnostic logs');
      } finally {
        globalThis.fetch = savedFetch;
        console.log = savedLog;
      }
    });
  }

  it('getBackend.putReqData builds multipart form-data for da-admin docs', () => {
    const backend = getBackend('https://admin.da.live/x.html', {});
    const { body, size, headers } = backend.putReqData('hello world', 'text/html');

    assert(body instanceof FormData, 'da-admin PUT body must be FormData');
    assert.equal(size, new Blob(['hello world']).size);
    assert.deepStrictEqual(headers, {}, 'da-admin path must not set Content-Type (FormData boundary handles it)');
  });

  it('getBackend.putReqData sends raw body + Content-Type for Helix docs', () => {
    const backend = getBackend('https://api.aem.live/o/r/p.html', {});
    const { body, size, headers } = backend.putReqData('hello world', 'text/html');

    assert.strictEqual(body, 'hello world', 'Helix PUT body must be the raw content string');
    assert.equal(size, 'hello world'.length);
    assert.deepStrictEqual(headers, { 'Content-Type': 'text/html' });
  });

  it('isHelixDoc is true only for api.aem.live doc URLs', () => {
    assert.equal(isHelixDoc('https://api.aem.live/o/r/p.html'), true);
    assert.equal(isHelixDoc('https://admin.da.live/x.html'), false);
    assert.equal(isHelixDoc('http://localhost:8080/x.html'), false);
  });

  it('isHelixDoc IS_HELIX env overrides the URL heuristic', () => {
    // IS_HELIX=true forces every doc onto Helix, even a da-admin URL.
    assert.equal(isHelixDoc('https://admin.da.live/x.html', { IS_HELIX: 'true' }), true);
    // IS_HELIX=local also routes through Helix (rewritten to localhost downstream).
    assert.equal(isHelixDoc('https://admin.da.live/x.html', { IS_HELIX: 'local' }), true);
    // IS_HELIX=false forces every doc onto da-admin, even an api.aem.live URL.
    assert.equal(isHelixDoc('https://api.aem.live/o/r/p.html', { IS_HELIX: 'false' }), false);
    // An env without IS_HELIX falls back to the URL heuristic.
    assert.equal(isHelixDoc('https://api.aem.live/o/r/p.html', {}), true);
    assert.equal(isHelixDoc('https://admin.da.live/x.html', {}), false);
  });

  it('persistence.get routes to the global fetch for an api.aem.live doc', async () => {
    const savedFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true, text: async () => 'helix content', status: 200, statusText: 'OK', headers: new Headers({ etag: '"initial"' }),
      };
    };
    try {
      const daadmin = {
        fetch: async () => { assert.fail('daadmin.fetch must not be called for Helix docs'); },
      };
      const ydoc = { daadmin };
      const token = 't';
      const auth = `Bearer ${token}`;
      const result = await persistence.get(
        'https://api.aem.live/owner/repo/page.html',
        auth,
        ydoc,
      );
      assert.equal(result, 'helix content');
      assert.equal(ydoc.etag, '"initial"');
      assert.equal(ydoc.etagUnverified, false);
      assert.equal(1, calls.length);
      assert.equal(calls[0].url, 'https://api.aem.live/owner/repo/page.html');
      assert.equal(calls[0].opts.headers.get('Authorization'), auth);
    } finally {
      globalThis.fetch = savedFetch;
    }
  });

  it('persistence.put for a Helix doc sends raw body and Content-Type header', async () => {
    const savedFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true, status: 200, statusText: 'OK', headers: new Headers({ etag: '"saved"' }),
      };
    };
    try {
      const conns = new Map();
      const abcToken = 'abc';
      const abcAuth = `Bearer ${abcToken}`;
      conns.set({ auth: abcAuth }, new Set());
      const ydoc = {
        name: 'https://api.aem.live/owner/repo/page.html',
        etag: 'W/"initial"',
        conns,
        daadmin: {
          fetch: async () => { assert.fail('daadmin.fetch must not be called for Helix docs'); },
        },
      };
      const body = '<main><div><p>some helix content that is long enough to avoid the empty-stub warning padding</p></div></main>';
      const result = await persistence.put(ydoc, body);

      assert(result.ok);
      assert.equal(1, calls.length);
      const { url, opts } = calls[0];
      assert.equal(url, 'https://api.aem.live/owner/repo/page.html');
      assert.equal(opts.method, 'POST');
      assert.strictEqual(opts.body, body, 'Helix POST body must be the raw content string, not FormData');
      assert.equal(opts.headers.get('Content-Type'), 'text/html');
      assert.equal(opts.headers.get('If-Match'), '"initial"');
      assert.equal(opts.headers.get('X-DA-Initiator'), 'collab');
      assert.equal(opts.headers.get('Authorization'), abcAuth);
    } finally {
      globalThis.fetch = savedFetch;
    }
  });

  it('persistence.put for a Helix doc with multiple connections uses only the first auth (no comma-join)', async () => {
    const savedFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true, status: 200, statusText: 'OK', headers: new Headers({ etag: '"saved"' }),
      };
    };
    try {
      const conns = new Map();
      const abcToken = 'abc';
      const xyzToken = 'xyz';
      const abcAuth = `Bearer ${abcToken}`;
      conns.set({ auth: abcAuth }, new Set());
      conns.set({ auth: `Bearer ${xyzToken}` }, new Set());
      const ydoc = {
        name: 'https://api.aem.live/owner/repo/page.html',
        etag: '"initial"',
        conns,
        daadmin: {
          fetch: async () => { assert.fail('daadmin.fetch must not be called for Helix docs'); },
        },
      };
      const body = '<main><div><p>some helix content that is long enough to avoid the empty-stub warning padding</p></div></main>';
      const result = await persistence.put(ydoc, body);

      assert(result.ok);
      assert.equal(1, calls.length);
      const { opts } = calls[0];
      assert.equal(opts.headers.get('Authorization'), abcAuth);
      assert(
        !opts.headers.get('Authorization').includes(','),
        'Helix Authorization header must not be a comma-joined multi-auth value',
      );
    } finally {
      globalThis.fetch = savedFetch;
    }
  });

  it('persistence.put for a Helix .json doc sets application/json Content-Type', async () => {
    const savedFetch = globalThis.fetch;
    let captured;
    globalThis.fetch = async (url, opts) => {
      captured = opts;
      return {
        ok: true, status: 200, statusText: 'OK', headers: new Headers({ etag: '"saved"' }),
      };
    };
    try {
      const conns = new Map();
      conns.set({ auth: 'a' }, new Set());
      const ydoc = {
        name: 'https://api.aem.live/o/r/d.json',
        etag: '"initial"',
        conns,
        daadmin: {},
      };
      const longBody = '{"data":"long enough to not trigger empty stub warning padding padding padding"}';
      await persistence.put(ydoc, longBody);
      assert.equal(captured.headers.get('Content-Type'), 'application/json');
      assert.strictEqual(captured.body, longBody);
    } finally {
      globalThis.fetch = savedFetch;
    }
  });

  it('persistence.put for a da-admin doc uses FormData and omits Content-Type', async () => {
    const calls = [];
    const daadmin = {
      fetch: async (url, opts) => {
        calls.push({ url, opts });
        return {
          ok: true, status: 200, statusText: 'OK', headers: new Headers({ etag: '"unused"' }),
        };
      },
    };
    const conns = new Map([
      [{ auth: 'auth-a' }, new Set()],
      [{ auth: 'auth-b' }, new Set()],
      [{ auth: 'auth-a' }, new Set()],
      [{ auth: 'read-only', readOnly: true }, new Set()],
    ]);
    const ydoc = { name: 'https://admin.da.live/source/x.html', conns, daadmin };
    const body = 'plain html content larger than empty stub padding padding padding padding padding padding';
    await persistence.put(ydoc, body);

    assert.equal(1, calls.length);
    assert(calls[0].opts.body instanceof FormData, 'da-admin PUT must use FormData');
    assert.equal(
      await calls[0].opts.body.get('data').text(),
      body,
      'FormData data part must contain the content',
    );
    assert.equal(
      calls[0].opts.headers.get('Content-Type'),
      null,
      'da-admin path must not set Content-Type explicitly (FormData boundary handles it)',
    );
    assert.equal(calls[0].opts.method, 'PUT');
    assert.equal(calls[0].opts.headers.get('Authorization'), 'auth-a,auth-b');
    assert.equal(calls[0].opts.headers.get('If-Match'), '*');
    assert.equal(ydoc.etag, undefined, 'da-admin PUT must not track ETags');
    assert.equal(ydoc.etagUnverified, undefined);
    assert.equal(ydoc.saveGeneration, undefined);
    assert.equal(ydoc.pendingPuts, undefined);
  });

  for (const mode of ['true', 'local', 'false']) {
    it(`persistence.put honours IS_HELIX=${mode} for method, body and auth`, async () => {
      const savedFetch = globalThis.fetch;
      const calls = [];
      const fetch = async (url, opts) => {
        calls.push({ url, opts });
        return new Response(null, { headers: { etag: '"saved"' } });
      };
      globalThis.fetch = fetch;
      const isHelix = mode !== 'false';
      const name = isHelix
        ? 'https://admin.da.live/source/o/r/p.html'
        : 'https://api.aem.live/o/sites/r/source/p.html';
      const conns = new Map([
        [{ auth: 'auth-a' }, new Set()],
        [{ auth: 'auth-b' }, new Set()],
      ]);
      const ydoc = {
        name, conns, IS_HELIX: mode, daadmin: { fetch }, etag: 'W/"initial"',
      };
      const body = '<main><div><p>content long enough to avoid the empty-stub warning padding padding</p></div></main>';
      try {
        const result = await persistence.put(ydoc, body);

        assert(result.ok);
        assert.equal(calls.length, 1);
        const { url, opts } = calls[0];
        const origin = mode === 'local' ? 'http://localhost:3000' : 'https://api.aem.live';
        assert.equal(url, isHelix ? `${origin}/o/sites/r/source/p.html` : name);
        assert.equal(opts.method, isHelix ? 'POST' : 'PUT');
        assert.equal(opts.headers.get('If-Match'), isHelix ? '"initial"' : '*');
        assert.equal(opts.headers.get('Authorization'), isHelix ? 'auth-a' : 'auth-a,auth-b');
        if (isHelix) {
          assert.strictEqual(opts.body, body);
          assert.equal(opts.headers.get('Content-Type'), 'text/html');
        } else {
          assert(opts.body instanceof FormData);
          assert.equal(await opts.body.get('data').text(), body);
          assert.equal(opts.headers.get('Content-Type'), null);
        }
        assert.equal(ydoc.etag, isHelix ? '"saved"' : 'W/"initial"');
      } finally {
        globalThis.fetch = savedFetch;
      }
    });
  }

  for (const mode of [undefined, 'true', 'local']) {
    it(`persistence.checkEtag uses a single Helix token with IS_HELIX=${mode}`, async () => {
      const savedFetch = globalThis.fetch;
      const calls = [];
      const fetch = async (url, opts) => {
        calls.push({ url, opts });
        return new Response(null, { headers: { etag: '"current"' } });
      };
      globalThis.fetch = fetch;
      const name = mode === 'true' || mode === 'local'
        ? 'https://admin.da.live/source/o/r/p.html'
        : 'https://api.aem.live/o/sites/r/source/p.html';
      const conns = new Map([
        [{ auth: 'auth-a' }, new Set()],
        [{ auth: 'auth-b' }, new Set()],
      ]);
      const ydoc = {
        name, conns, IS_HELIX: mode, daadmin: { fetch }, etag: '"current"',
      };
      const docs = setYDoc(name, ydoc);
      try {
        await persistence.checkEtag(ydoc);

        assert.equal(calls.length, 1);
        const { url, opts } = calls[0];
        const origin = mode === 'local' ? 'http://localhost:3000' : 'https://api.aem.live';
        assert.equal(url, `${origin}/o/sites/r/source/p.html`);
        assert.equal(opts.method, 'HEAD');
        assert.equal(opts.headers.get('Authorization'), 'auth-a');
      } finally {
        globalThis.fetch = savedFetch;
        docs.delete(name);
      }
    });
  }

  for (const [name, mode] of [
    ['https://admin.da.live/source/o/r/p.html', undefined],
    ['https://api.aem.live/o/sites/r/source/p.html', 'false'],
  ]) {
    it(`persistence.checkEtag ignores da-admin documents with IS_HELIX=${mode}`, async () => {
      const savedFetch = globalThis.fetch;
      const fetch = async () => assert.fail('da-admin documents must not issue polling HEAD requests');
      globalThis.fetch = fetch;
      const conns = new Map([
        [{ auth: 'auth-a' }, new Set()],
        [{ auth: 'auth-b' }, new Set()],
      ]);
      const ydoc = {
        name, conns, IS_HELIX: mode, daadmin: { fetch }, etag: '"unused"',
      };
      const docs = setYDoc(name, ydoc);
      try {
        await persistence.checkEtag(ydoc);

        assert.equal(conns.size, 2);
        assert.equal(ydoc.etagCheckAbortController, undefined);
      } finally {
        globalThis.fetch = savedFetch;
        docs.delete(name);
      }
    });
  }

  describe('Helix ETag polling', () => {
    let savedFetch;
    const opened = [];

    function makeConn(auth = 'auth-a') {
      return {
        auth,
        readyState: 1,
        closed: false,
        send() {},
        close(code, reason) {
          this.closed = true;
          this.closeCode = code;
          this.closeReason = reason;
        },
      };
    }

    function makeDoc(slug, etag = '"old"', type = 'html') {
      const name = `https://api.aem.live/o/sites/r/source/${slug}.${type}`;
      const ydoc = new WSSharedDoc(name);
      ydoc.etag = etag;
      const conn = makeConn();
      ydoc.conns.set(conn, new Set());
      const docs = setYDoc(name, ydoc);
      opened.push({ ydoc, docs });
      return { ydoc, conn, docs };
    }

    function deferred() {
      let resolve;
      let reject;
      const promise = new Promise((r, j) => {
        resolve = r;
        reject = j;
      });
      return { promise, resolve, reject };
    }

    beforeEach(() => {
      savedFetch = globalThis.fetch;
    });

    afterEach(() => {
      globalThis.fetch = savedFetch;
      opened.splice(0).forEach(({ ydoc, docs }) => {
        ydoc.conns.clear();
        ydoc.destroy();
        if (docs.get(ydoc.name) === ydoc) {
          docs.delete(ydoc.name);
        }
      });
    });

    for (const [stored, current] of [['W/"old"', '"old"'], ['"old"', 'W/"old"']]) {
      it(`equivalent weak/strong ETags (${stored}, ${current}) do not invalidate`, async () => {
        const { ydoc, conn } = makeDoc('equivalent-etag', stored);
        globalThis.fetch = async () => new Response(null, { headers: { etag: current } });

        await persistence.checkEtag(ydoc);

        assert.equal(conn.closed, false);
      });
    }

    it('a missing stored ETag adopts a polling baseline without authorizing stale writes', async () => {
      const { ydoc, conn } = makeDoc('unknown-baseline', null);
      let calls = 0;
      globalThis.fetch = async () => {
        calls += 1;
        return new Response(null, { headers: { etag: 'W/"observed"' } });
      };

      await persistence.checkEtag(ydoc);

      assert.equal(conn.closed, false);
      assert.equal(ydoc.etag, '"observed"');
      assert.equal(ydoc.etagUnverified, true);
      await assert.rejects(
        persistence.put(ydoc, '<main><div><p>Pending local edit</p></div></main>'),
        /without a verified ETag/,
      );
      assert.equal(calls, 1, 'An unverified baseline must not send a POST');
    });

    for (const type of ['html', 'json']) {
      it(`a ${type} GET without ETag establishes a matching fresh content/version baseline`, async () => {
        const { ydoc, conn } = makeDoc(`missing-get-etag-${type}`, null, type);
        const stale = type === 'json' ? '{"value":"stale"}' : '<main><div><p>Stale content</p></div></main>';
        const fresh = type === 'json' ? '{"value":"current"}' : '<main><div><p>Current content</p></div></main>';
        const responses = [
          new Response(stale),
          new Response(null, { headers: { etag: '"current"' } }),
          new Response(fresh),
          new Response(null, { headers: { etag: 'W/"current"' } }),
        ];
        const requests = [];
        globalThis.fetch = async (_url, opts) => {
          requests.push(opts.method ?? 'GET');
          assert.equal(opts.headers.get('Authorization'), conn.auth);
          return responses.shift();
        };

        const content = await persistence.get(ydoc.name, conn.auth, ydoc);

        assert.deepStrictEqual(content, type === 'json' ? { value: 'current' } : fresh);
        assert.equal(ydoc.etag, '"current"');
        assert.equal(ydoc.etagUnverified, false);
        assert.deepStrictEqual(requests, ['GET', 'HEAD', 'GET', 'HEAD']);
        globalThis.fetch = async () => new Response(null, { headers: { etag: '"current"' } });
        await persistence.checkEtag(ydoc);
        assert.equal(conn.closed, false);
      });
    }

    it('a refreshed GET with an ETag supplies its own authoritative baseline', async () => {
      const { ydoc, conn } = makeDoc('refreshed-get-etag', null);
      const responses = [
        new Response('stale'),
        new Response(null, { headers: { etag: '"before"' } }),
        new Response('fresh', { headers: { etag: 'W/"fresh"' } }),
      ];
      globalThis.fetch = async () => responses.shift();

      assert.equal(await persistence.get(ydoc.name, conn.auth, ydoc), 'fresh');
      assert.equal(ydoc.etag, '"fresh"');
      assert.equal(ydoc.etagUnverified, false);
      assert.equal(responses.length, 0);
    });

    it('retries a missing-GET-tag baseline when the backend changes during the fresh read', async () => {
      const { ydoc, conn } = makeDoc('baseline-race', null);
      const responses = [
        new Response('stale'),
        new Response(null, { headers: { etag: '"first"' } }),
        new Response('first'),
        new Response(null, { headers: { etag: '"second"' } }),
        new Response(null, { headers: { etag: '"second"' } }),
        new Response('second'),
        new Response(null, { headers: { etag: '"second"' } }),
      ];
      globalThis.fetch = async () => responses.shift();

      assert.equal(await persistence.get(ydoc.name, conn.auth, ydoc), 'second');
      assert.equal(ydoc.etag, '"second"');
      assert.equal(ydoc.etagUnverified, false);
      assert.equal(responses.length, 0);
    });

    it('an unstable baseline is bounded, logged, and cannot authorize a save', async () => {
      const { ydoc, conn } = makeDoc('unstable-baseline', null);
      const responses = [
        new Response('stale'),
        new Response(null, { headers: { etag: '"first"' } }),
        new Response('first'),
        new Response(null, { headers: { etag: '"second"' } }),
        new Response(null, { headers: { etag: '"second"' } }),
        new Response('second'),
        new Response(null, { headers: { etag: '"third"' } }),
      ];
      const warnings = [];
      const savedWarn = console.warn;
      console.warn = (...args) => warnings.push(args);
      globalThis.fetch = async () => responses.shift();
      try {
        assert.equal(await persistence.get(ydoc.name, conn.auth, ydoc), 'second');
        assert.equal(ydoc.etag, null);
        assert.equal(ydoc.etagUnverified, true);
        assert.equal(responses.length, 0);
        assert.equal(warnings.length, 1);
        globalThis.fetch = async () => assert.fail('No unconditional POST is allowed');
        await assert.rejects(
          persistence.put(ydoc, '<main><div><p>Pending edit</p></div></main>'),
          /without a verified ETag/,
        );
        assert.equal(conn.closed, false);
      } finally {
        console.warn = savedWarn;
      }
    });

    it('a missing HEAD tag during baseline establishment keeps the read available and blocks saves', async () => {
      const { ydoc, conn } = makeDoc('no-tags', null);
      const responses = [new Response('content'), new Response(null)];
      const savedWarn = console.warn;
      const warnings = [];
      console.warn = (...args) => warnings.push(args);
      globalThis.fetch = async () => responses.shift();
      try {
        assert.equal(await persistence.get(ydoc.name, conn.auth, ydoc), 'content');
        assert.equal(ydoc.etag, null);
        assert.equal(ydoc.etagUnverified, true);
        assert.equal(warnings.length, 1);
        assert.equal(conn.closed, false);
      } finally {
        console.warn = savedWarn;
      }
    });

    for (const stage of ['before', 'reload', 'after']) {
      it(`baseline ${stage} failures preserve normal HTTP error reporting`, async () => {
        const { ydoc, conn } = makeDoc(`baseline-failure-${stage}`, null);
        const responses = [new Response('stale')];
        if (stage !== 'before') {
          responses.push(new Response(null, { headers: { etag: '"initial"' } }));
        }
        if (stage === 'after') {
          responses.push(new Response('reloaded'));
        }
        responses.push(new Response(null, { status: 403 }));
        globalThis.fetch = async () => responses.shift();

        await assert.rejects(
          persistence.get(ydoc.name, conn.auth, ydoc),
          (error) => error.status === 403,
        );
        assert.equal(responses.length, 0);
      });
    }

    it('a baseline fetch error cancels the unread document body and propagates the failure', async () => {
      const { ydoc, conn } = makeDoc('baseline-network-failure', null);
      let cancelled = false;
      let calls = 0;
      globalThis.fetch = async () => {
        calls += 1;
        if (calls === 1) {
          return {
            ok: true,
            headers: new Headers(),
            body: { cancel() { cancelled = true; } },
          };
        }
        throw new Error('Baseline fetch failed');
      };

      await assert.rejects(persistence.get(ydoc.name, conn.auth, ydoc), /Baseline fetch failed/);
      assert(cancelled);
      assert.equal(calls, 2);
    });

    it('successful Helix saves advance the normalized ETag and do not invalidate on the next poll', async () => {
      const { ydoc, conn } = makeDoc('successful-versioned-save', 'W/"old"');
      const requests = [];
      globalThis.fetch = async (_url, opts) => {
        requests.push(opts.method);
        if (opts.method === 'POST') {
          assert.equal(opts.headers.get('If-Match'), '"old"');
          return new Response(null, { status: 201, headers: { etag: 'W/"saved"' } });
        }
        return new Response(null, { headers: { etag: '"saved"' } });
      };

      await persistence.put(ydoc, '<main><div><p>Content long enough to avoid the empty document warning when saved</p></div></main>');
      await persistence.checkEtag(ydoc);

      assert.equal(ydoc.etag, '"saved"');
      assert.equal(ydoc.etagUnverified, false);
      assert.equal(conn.closed, false);
      assert.deepStrictEqual(requests, ['POST', 'HEAD']);
    });

    it('an unexpected save response without ETag does not retain the old version or disconnect on the next poll', async () => {
      const { ydoc, conn } = makeDoc('missing-save-etag');
      let posts = 0;
      const warnings = [];
      const savedWarn = console.warn;
      console.warn = (...args) => warnings.push(args);
      globalThis.fetch = async (_url, opts) => {
        if (opts.method === 'POST') {
          posts += 1;
          return new Response(null, { status: 201 });
        }
        return new Response(null, { headers: { etag: '"saved"' } });
      };
      try {
        const content = '<main><div><p>Content long enough to avoid the empty document warning when saved</p></div></main>';
        await persistence.put(ydoc, content);
        assert.equal(ydoc.etag, null);
        assert.equal(ydoc.etagUnverified, true);
        await persistence.checkEtag(ydoc);

        assert.equal(ydoc.etag, '"saved"');
        assert.equal(conn.closed, false);
        assert.equal(warnings.length, 1);
        await assert.rejects(persistence.put(ydoc, content), /without a verified ETag/);
        assert.equal(posts, 1);
      } finally {
        console.warn = savedWarn;
      }
    });

    for (const etag of [undefined, null, '*']) {
      it(`a Helix save cannot fall back to unconditional If-Match for ETag ${etag}`, async () => {
        const { ydoc } = makeDoc('no-write-validator');
        ydoc.etag = etag;
        globalThis.fetch = async () => assert.fail('Do not send an unprotected Helix save');

        await assert.rejects(
          persistence.put(ydoc, '<main><div><p>Pending edit</p></div></main>'),
          /without a verified ETag/,
        );
      });
    }

    it('read-only Helix sessions still skip saves without requiring a write validator', async () => {
      const { ydoc, conn } = makeDoc('readonly-no-validator', null);
      conn.readOnly = true;
      globalThis.fetch = async () => assert.fail('A read-only session must not POST');

      assert.deepStrictEqual(
        await persistence.put(ydoc, '<main><div><p>Read-only content</p></div></main>'),
        { ok: true },
      );
    });

    it('a version conflict before the next poll preserves external content and invalidates without another save', async () => {
      const { ydoc, conn, docs } = makeDoc('version-conflict');
      aem2doc('<main><div><p>Original source content</p></div></main>', ydoc);
      const original = doc2aem(ydoc);
      const storage = makeStorage({
        doc: ydoc.name,
        docstore: Y.encodeStateAsUpdate(ydoc),
        lastsync: original,
      });
      let remoteContent = original;
      let remoteEtag = '"old"';
      let posts = 0;
      globalThis.fetch = async (_url, opts) => {
        if (opts.method === 'POST') {
          posts += 1;
          assert.equal(opts.headers.get('If-Match'), '"old"');
          assert.notEqual(opts.headers.get('If-Match'), remoteEtag);
          return new Response(null, { status: 412 });
        }
        return new Response(remoteContent, { headers: { etag: remoteEtag } });
      };
      await persistence.bindState(ydoc.name, ydoc, conn, storage);
      ydoc.hasClientChanged = true;
      const fragment = ydoc.getXmlFragment('prosemirror');
      fragment.delete(0, fragment.length);
      aem2doc('<main><div><p>Unsaved client changes</p></div></main>', ydoc);
      remoteContent = '<main><div><p>Externally replaced source</p></div></main>';
      remoteEtag = '"external"';
      const warnings = [];
      const savedWarn = console.warn;
      console.warn = (...args) => warnings.push(args);
      try {
        await assert.rejects(ydoc.flushSave(), /changed externally/);
        await assert.rejects(ydoc.flushSave(), /changed externally/);

        assert.equal(posts, 1);
        assert.equal(remoteContent, '<main><div><p>Externally replaced source</p></div></main>');
        assert(conn.closed);
        assert.equal(docs.get(ydoc.name), undefined);
        assert.equal(await storage.get('lastsync'), undefined);
        assert.equal(ydoc.discardPendingChanges, true);
        assert(ydoc.getMap('error').get('message').includes('changed externally'));
        assert.equal(warnings.length, 1);
        assert(warnings[0][0].includes('version conflict'));
      } finally {
        console.warn = savedWarn;
      }
    });

    it('changed ETags cancel saves and finish closing all connections without flushing', async () => {
      const { ydoc, conn, docs } = makeDoc('changed');
      const secondConn = {
        closed: false,
        close() { this.closed = true; },
      };
      ydoc.conns.set(secondConn, new Set());
      let cancelled = false;
      ydoc.cancelSave = () => {
        cancelled = true;
      };
      ydoc.flushSave = async () => assert.fail('External invalidation must not flush stale edits');
      globalThis.fetch = async () => new Response(null, { headers: { etag: '"new"' } });

      await persistence.checkEtag(ydoc);

      assert(cancelled);
      assert(conn.closed);
      assert(secondConn.closed);
      assert.equal(docs.get(ydoc.name), undefined);
    });

    it('re-entrant awareness cleanup cannot flush edits during external invalidation', async () => {
      const { ydoc, conn, docs } = makeDoc('reentrant-invalidation');
      const secondConn = {
        readyState: 1,
        closed: false,
        send() {},
        close() { this.closed = true; },
      };
      ydoc.conns.set(secondConn, new Set());
      ydoc.awareness.setLocalState({ user: 'test' });
      ydoc.conns.get(conn).add(ydoc.clientID);
      secondConn.readyState = 3;
      let flushed = false;
      ydoc.flushSave = async () => {
        flushed = true;
      };
      globalThis.fetch = async () => new Response(null, { headers: { etag: '"new"' } });

      await persistence.checkEtag(ydoc);

      assert.equal(flushed, false);
      assert(conn.closed);
      assert(secondConn.closed);
      assert.equal(docs.get(ydoc.name), undefined);
    });

    for (const [status, sameContent] of [[200, false], [200, true], [404, false], [410, false]]) {
      it(`HEAD ${status} external invalidation${sameContent ? ' with identical content' : ''} cannot POST pending client edits`, async () => {
        const { ydoc, conn, docs } = makeDoc(`pending-${status}`);
        const snapshot = new Y.Doc();
        aem2doc('<main><div><p>Original document before client edits</p></div></main>', snapshot);
        const original = doc2aem(snapshot);
        const storage = makeStorage({
          doc: ydoc.name,
          docstore: Y.encodeStateAsUpdate(snapshot),
          lastsync: original,
        });
        snapshot.destroy();
        let externalContent = null;
        if (status === 200) {
          externalContent = sameContent
            ? original
            : '<main><div><p>Externally replaced document</p></div></main>';
        }
        let backendContent = original;
        let backendEtag = '"old"';
        const writes = [];
        globalThis.fetch = async (_url, opts) => {
          if (opts.method === 'HEAD') {
            return new Response(null, {
              status,
              headers: status === 200 ? { etag: '"external"' } : {},
            });
          }
          if (opts.method === 'POST') {
            writes.push(opts.body);
            backendContent = opts.body;
            return new Response(null, { headers: { etag: '"saved"' } });
          }
          return new Response(backendContent, { headers: { etag: backendEtag } });
        };

        await persistence.bindState(ydoc.name, ydoc, conn, storage);
        ydoc.hasClientChanged = true;
        const fragment = ydoc.getXmlFragment('prosemirror');
        fragment.delete(0, fragment.length);
        aem2doc('<main><div><p>Unsaved client edit from the old document</p></div></main>', ydoc);
        backendContent = externalContent;
        backendEtag = '"external"';

        await persistence.checkEtag(ydoc);
        await ydoc.flushSave();

        assert.deepStrictEqual(writes, []);
        assert.strictEqual(backendContent, externalContent);
        assert(conn.closed);
        assert.equal(docs.get(ydoc.name), undefined);
        assert.equal(await storage.get('lastsync'), undefined);

        if (sameContent) {
          const { ydoc: reconnected, conn: newConn } = makeDoc(`pending-${status}`, backendEtag);
          const restoring = [];
          await persistence.bindState(reconnected.name, reconnected, newConn, storage, {
            waitUntil: (promise) => restoring.push(promise),
          });
          await Promise.all(restoring);

          assert.equal(doc2aem(reconnected), original, 'Stored pending edits must not survive invalidation');
          assert.equal(await storage.get('lastsync'), original);
          assert.deepStrictEqual(writes, []);
        }
      });
    }

    for (const type of ['html', 'json']) {
      it(`a fresh Helix ${type} room preserves client edits made before the restore timeout`, async () => {
        const { ydoc, conn } = makeDoc(`fresh-client-edits-${type}`, null, type);
        const storage = makeStorage();
        const source = type === 'html'
          ? '<main><div><p>Initial source before the first client edit</p></div></main>'
          : { ':type': 'sheet', data: [{ message: 'Initial source' }] };
        const client = new Y.Doc();
        const writes = [];
        globalThis.fetch = async (_url, opts) => {
          if (opts.method === 'POST') {
            assert.equal(opts.headers.get('If-Match'), '"initial"');
            writes.push(opts.body);
            return new Response(null, { status: 201, headers: { etag: '"saved"' } });
          }
          return new Response(type === 'html' ? source : JSON.stringify(source), {
            headers: { etag: '"initial"' },
          });
        };
        const savedSetTimeout = globalThis.setTimeout;
        const restoreTimers = [];
        globalThis.setTimeout = (fn, delay, ...args) => {
          if (delay === 1000) {
            restoreTimers.push(fn);
            return undefined;
          }
          return savedSetTimeout(fn, delay, ...args);
        };
        try {
          const restoring = [];
          await persistence.bindState(ydoc.name, ydoc, conn, storage, {
            waitUntil: (promise) => restoring.push(promise),
          });
          Y.applyUpdate(client, Y.encodeStateAsUpdate(ydoc));
          if (type === 'html') {
            const fragment = client.getXmlFragment('prosemirror');
            fragment.delete(0, fragment.length);
            aem2doc('<main><div><p>Initial source with a legitimate first client edit</p></div></main>', client);
          } else {
            const sheets = client.getArray('sheets');
            sheets.delete(0, sheets.length);
            json2doc({ ':type': 'sheet', data: [{ message: 'A legitimate first client edit' }] }, client);
          }
          const serialize = type === 'html' ? doc2aem : doc2json;
          const edited = serialize(client);
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, 0);
          syncProtocol.writeSyncStep2(encoder, client, Y.encodeStateVector(ydoc));
          await messageListener(conn, ydoc, encoding.toUint8Array(encoder));
          assert.equal(serialize(ydoc), edited);

          restoreTimers.forEach((fn) => fn());
          await Promise.all(restoring);
          assert.equal(serialize(ydoc), edited, 'The first client edit must survive initialization');
          await ydoc.flushSave();

          assert.deepStrictEqual(writes, [edited]);
          assert.equal(await storage.get('lastsync'), edited);
          assert.deepStrictEqual(restoreTimers, [], 'A fresh room must be initialized before its first client sync');
        } finally {
          globalThis.setTimeout = savedSetTimeout;
          client.destroy();
        }
      });
    }

    for (const [sameContent, flushEarly] of [[false, false], [true, false], [false, true]]) {
      it(`Helix reconnect restores external content despite unseen client updates${sameContent ? ' with identical source' : ''}${flushEarly ? ' and an early flush' : ''}`, async () => {
        const slug = `reconnect-client-update-${sameContent}-${flushEarly}`;
        const { ydoc, conn } = makeDoc(slug);
        aem2doc('<main><div><p>Original document before the external replacement</p></div></main>', ydoc);
        const original = doc2aem(ydoc);
        const client = new Y.Doc();
        Y.applyUpdate(client, Y.encodeStateAsUpdate(ydoc));
        const external = new Y.Doc();
        aem2doc('<main><div><p>External replacement must survive the reconnect</p></div></main>', external);
        const source = sameContent ? original : doc2aem(external);
        const storage = makeStorage({
          doc: ydoc.name,
          docstore: Y.encodeStateAsUpdate(ydoc),
          lastsync: original,
        });
        const persisting = deferred();
        const persisted = deferred();
        const { put } = storage;
        let holdStateWrite = flushEarly;
        storage.put = async (key, value) => {
          if (holdStateWrite && key.docstore) {
            holdStateWrite = false;
            persisting.resolve();
            await persisted.promise;
          }
          await put(key, value);
        };
        let backendContent = original;
        let backendEtag = '"old"';
        const writes = [];
        globalThis.fetch = async (_url, opts) => {
          if (opts.method === 'POST') {
            assert.equal(opts.headers.get('If-Match'), backendEtag);
            writes.push(opts.body);
            backendContent = opts.body;
            backendEtag = '"saved"';
            return new Response(null, { status: 201, headers: { etag: backendEtag } });
          }
          return new Response(opts.method === 'HEAD' ? null : backendContent, {
            headers: { etag: backendEtag },
          });
        };
        const savedSetTimeout = globalThis.setTimeout;
        let restore;
        globalThis.setTimeout = (fn, delay, ...args) => {
          if (delay === 1000) {
            restore = fn;
            return undefined;
          }
          return savedSetTimeout(fn, delay, ...args);
        };
        try {
          await persistence.bindState(ydoc.name, ydoc, conn, storage);
          backendContent = source;
          backendEtag = '"external"';
          await persistence.checkEtag(ydoc);
          assert(conn.closed);

          const fragment = client.getXmlFragment('prosemirror');
          fragment.delete(0, fragment.length);
          aem2doc('<main><div><p>Unseen client edits based on the obsolete document</p></div></main>', client);

          const { ydoc: reconnected, conn: newConn } = makeDoc(slug, backendEtag);
          const acknowledgements = [];
          newConn.send = (message) => {
            const decoder = decoding.createDecoder(message);
            const type = decoding.readVarUint(decoder);
            if (type === 0) {
              syncProtocol.readSyncMessage(decoder, encoding.createEncoder(), client, null);
            } else if (type === messageFlushResponse) {
              acknowledgements.push(decoding.readVarUint(decoder));
            }
          };
          const restoring = [];
          await persistence.bindState(reconnected.name, reconnected, newConn, storage, {
            waitUntil: (promise) => restoring.push(promise),
          });
          const sendClientState = async () => {
            const encoder = encoding.createEncoder();
            encoding.writeVarUint(encoder, 0);
            syncProtocol.writeSyncStep2(encoder, client, Y.encodeStateVector(reconnected));
            await messageListener(newConn, reconnected, encoding.toUint8Array(encoder));
          };
          await sendClientState();
          const staleState = Y.encodeStateAsUpdate(client);
          assert(doc2aem(reconnected).includes('Unseen client edits'));
          assert.equal(await storage.get('lastsync'), undefined);
          assert.deepStrictEqual(
            await storage.get('docstore'),
            Y.encodeStateAsUpdate(ydoc),
            'Keep the old snapshot until reload succeeds without persisting client replay',
          );

          const flushing = flushEarly
            ? messageListener(newConn, reconnected, new Uint8Array([messageFlushRequest]))
            : undefined;
          await Promise.resolve();
          assert.deepStrictEqual(writes, [], 'A flush must not POST before the authoritative restore');
          assert.deepStrictEqual(acknowledgements, [], 'A flush must wait for the restore before acknowledging');

          restore();
          if (flushEarly) {
            await persisting.promise;
            assert.deepStrictEqual(writes, []);
            assert.deepStrictEqual(acknowledgements, [], 'Flush must also wait for durable state persistence');
            assert.equal(await storage.get('lastsync'), undefined, 'An anchor must not precede the restored state');
            persisted.resolve();
          }
          await Promise.all([...restoring, flushing]);
          await reconnected.flushSave();
          assert.equal(doc2aem(reconnected), source);
          assert.equal(doc2aem(client), source, 'The existing browser Y.Doc must receive the replacement');
          assert.equal(await storage.get('lastsync'), source);
          const persistedDoc = new Y.Doc();
          Y.applyUpdate(persistedDoc, await storage.get('docstore'));
          assert.equal(doc2aem(persistedDoc), source, 'The new anchor must describe the durably restored document');
          persistedDoc.destroy();
          assert.equal(backendContent, source);
          assert.deepStrictEqual(writes, [], 'Obsolete client edits must not be saved with the fresh ETag');
          assert.deepStrictEqual(acknowledgements, flushEarly ? [1] : []);

          const replay = encoding.createEncoder();
          encoding.writeVarUint(replay, 0);
          syncProtocol.writeUpdate(replay, staleState);
          await messageListener(newConn, reconnected, encoding.toUint8Array(replay));
          await reconnected.flushSave();
          assert.equal(doc2aem(reconnected), source, 'Replaying a pre-reload update must remain harmless');
          assert.deepStrictEqual(writes, []);

          fragment.delete(0, fragment.length);
          aem2doc('<main><div><p>A legitimate edit after receiving the external replacement</p></div></main>', client);
          await sendClientState();
          await reconnected.flushSave();
          assert.deepStrictEqual(writes, [doc2aem(client)], 'New edits must remain saveable');
        } finally {
          persisted.resolve();
          globalThis.setTimeout = savedSetTimeout;
          client.destroy();
          external.destroy();
        }
      });
    }

    for (const marker of ['doc', 'lastsync']) {
      it(`a Helix room with only a ${marker} marker is not treated as fresh`, async () => {
        const { ydoc, conn } = makeDoc(`partial-cache-${marker}`);
        const storage = makeStorage({
          [marker]: marker === 'doc' ? ydoc.name : 'Previous source snapshot',
        });
        const source = new Y.Doc();
        aem2doc('<main><div><p>The current backend source for a partial cache</p></div></main>', source);
        const content = doc2aem(source);
        globalThis.fetch = async (_url, opts) => {
          assert.notEqual(opts.method, 'POST', 'Partial cache metadata must not authorize stale writes');
          return new Response(content, { headers: { etag: '"external"' } });
        };
        const savedSetTimeout = globalThis.setTimeout;
        let restore;
        globalThis.setTimeout = (fn, delay, ...args) => {
          if (delay === 1000) {
            restore = fn;
            return undefined;
          }
          return savedSetTimeout(fn, delay, ...args);
        };
        try {
          const restoring = [];
          await persistence.bindState(ydoc.name, ydoc, conn, storage, {
            waitUntil: (promise) => restoring.push(promise),
          });
          assert.equal(typeof restore, 'function', 'Partial metadata requires the guarded reconnect restore');
          const client = new Y.Doc();
          aem2doc('<main><div><p>Obsolete client content from the partial cache</p></div></main>', client);
          const encoder = encoding.createEncoder();
          encoding.writeVarUint(encoder, 0);
          syncProtocol.writeSyncStep2(encoder, client, Y.encodeStateVector(ydoc));
          client.destroy();
          await messageListener(conn, ydoc, encoding.toUint8Array(encoder));

          restore();
          await Promise.all(restoring);
          await ydoc.flushSave();
          assert.equal(doc2aem(ydoc), content);
        } finally {
          globalThis.setTimeout = savedSetTimeout;
          source.destroy();
        }
      });
    }

    it('a fresh Helix room waits for initialization before answering its first sync request', async () => {
      const { ydoc, conn } = makeDoc('fresh-initial-sync');
      const client = new Y.Doc();
      const get = deferred();
      globalThis.fetch = async () => get.promise;
      let syncReplies = 0;
      conn.send = (message) => {
        const decoder = decoding.createDecoder(message);
        if (decoding.readVarUint(decoder) === 0) {
          const syncType = decoding.readVarUint(decoder);
          if (syncType === syncProtocol.messageYjsSyncStep2) {
            syncReplies += 1;
            syncProtocol.readSyncStep2(decoder, client);
          } else {
            assert.equal(syncType, syncProtocol.messageYjsUpdate);
            syncProtocol.readUpdate(decoder, client);
          }
        }
      };
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 0);
      syncProtocol.writeSyncStep1(encoder, client);
      const loading = getYDoc(ydoc.name, conn, {}, makeStorage());
      const receiving = handleWebSocketMessage(
        conn,
        ydoc.name,
        {},
        ydoc.storage,
        encoding.toUint8Array(encoder),
      );
      try {
        await Promise.resolve();
        assert.equal(syncReplies, 0, 'A fresh room must not synchronize its temporary empty state');
        get.resolve(new Response('<main><div><p>Source content for the first sync</p></div></main>', {
          headers: { etag: '"initial"' },
        }));
        await Promise.all([loading, receiving]);

        assert.equal(syncReplies, 1);
        assert.equal(doc2aem(client), doc2aem(ydoc));
        assert(doc2aem(client).includes('Source content for the first sync'));
      } finally {
        get.resolve(new Response(null));
        await Promise.all([loading, receiving]);
        client.destroy();
      }
    });

    it('a queued sync is discarded if the initializing Helix room closes', async () => {
      const { ydoc, conn } = makeDoc('closing-before-initial-sync');
      const client = new Y.Doc();
      const initializing = deferred();
      ydoc.promise = initializing.promise;
      const sent = [];
      conn.send = (message) => sent.push(message);
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, 0);
      syncProtocol.writeSyncStep1(encoder, client);
      const receiving = handleWebSocketMessage(
        conn,
        ydoc.name,
        {},
        makeStorage(),
        encoding.toUint8Array(encoder),
      );
      try {
        await Promise.resolve();
        assert.deepStrictEqual(sent, []);
        await closeConn(ydoc, conn, true);
        initializing.resolve();
        await receiving;

        assert.deepStrictEqual(sent, [], 'An obsolete room must not answer the queued sync');
      } finally {
        initializing.resolve();
        await receiving;
        client.destroy();
      }
    });

    it('an interrupted untrusted Helix reload cannot become a fresh room on reconnect', async () => {
      const slug = 'interrupted-helix-reload';
      const { ydoc, conn } = makeDoc(slug);
      const snapshot = new Y.Doc();
      aem2doc('<main><div><p>Old source before an interrupted reload</p></div></main>', snapshot);
      const original = doc2aem(snapshot);
      const state = Y.encodeStateAsUpdate(snapshot);
      const client = new Y.Doc();
      Y.applyUpdate(client, state);
      const external = new Y.Doc();
      aem2doc('<main><div><p>External source must win after interrupted reload</p></div></main>', external);
      const source = doc2aem(external);
      const storage = makeStorage({
        doc: ydoc.name, docstore: state, lastsync: original,
      });
      globalThis.fetch = async (_url, opts) => {
        assert.notEqual(opts.method, 'POST', 'An interrupted reload must not authorize stale writes');
        return new Response(source, { headers: { etag: '"external"' } });
      };
      const savedSetTimeout = globalThis.setTimeout;
      const restoreTimers = [];
      globalThis.setTimeout = (fn, delay, ...args) => {
        if (delay === 1000) {
          restoreTimers.push(fn);
          return undefined;
        }
        return savedSetTimeout(fn, delay, ...args);
      };
      try {
        const restoring = [];
        const ctx = { waitUntil: (promise) => restoring.push(promise) };
        await persistence.bindState(ydoc.name, ydoc, conn, storage, ctx);
        await closeConn(ydoc, conn, true);
        assert.deepStrictEqual(await storage.get('docstore'), state);

        const { ydoc: reconnected, conn: newConn } = makeDoc(slug);
        await persistence.bindState(reconnected.name, reconnected, newConn, storage, ctx);
        assert.equal(restoreTimers.length, 2, 'Both attempts must treat the cached state as untrusted');
        const fragment = client.getXmlFragment('prosemirror');
        fragment.delete(0, fragment.length);
        aem2doc('<main><div><p>Stale replay during the second reload attempt</p></div></main>', client);
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, 0);
        syncProtocol.writeSyncStep2(encoder, client, Y.encodeStateVector(reconnected));
        await messageListener(newConn, reconnected, encoding.toUint8Array(encoder));

        restoreTimers.forEach((fn) => fn());
        await Promise.all(restoring);
        await reconnected.flushSave();
        assert.equal(doc2aem(reconnected), source);
        assert.equal(await storage.get('lastsync'), source);
      } finally {
        globalThis.setTimeout = savedSetTimeout;
        snapshot.destroy();
        client.destroy();
        external.destroy();
      }
    });

    for (const [failure, fresh] of [
      ['parser', false], ['storage', false], ['parser', true], ['storage', true],
    ]) {
      it(`a failed Helix ${fresh ? 'fresh room' : 'reconnect'} ${failure} restore cannot authorize saves or re-anchor stale state`, async () => {
        const error = new Error(`Helix restore ${failure} failed`);
        const pss = await esmock('../src/shareddoc.js', {
          '@adobe/da-parser': {
            aem2doc: (content, doc) => {
              if (failure === 'parser') {
                throw error;
              }
              return aem2doc(content, doc);
            },
          },
        });
        const name = `https://api.aem.live/o/sites/r/source/failed-reconnect-${failure}.html`;
        const doc = new pss.WSSharedDoc(name);
        const docs = pss.setYDoc(name, doc);
        const connection = makeConn();
        const sent = [];
        connection.send = (message) => sent.push(message);
        doc.conns.set(connection, new Set());
        if (!fresh) {
          aem2doc('<main><div><p>Obsolete client content before a failed reload</p></div></main>', doc);
        }
        const storage = makeStorage(fresh ? {} : {
          doc: name,
          docstore: Y.encodeStateAsUpdate(doc),
        });
        const { put } = storage;
        storage.put = async (key, value) => {
          if (failure === 'storage' && key.docstore) {
            throw error;
          }
          await put(key, value);
        };
        globalThis.fetch = async (_url, opts) => {
          assert.notEqual(opts.method, 'POST', 'A failed restore must not authorize a write');
          return new Response('<main><div><p>The external version with the fresh ETag</p></div></main>', {
            headers: { etag: '"external"' },
          });
        };
        const restoring = [];
        const savedSetTimeout = globalThis.setTimeout;
        const savedError = console.error;
        const logged = [];
        let restore;
        globalThis.setTimeout = (fn, delay, ...args) => {
          if (delay === 1000) {
            restore = fn;
            return undefined;
          }
          return savedSetTimeout(fn, delay, ...args);
        };
        console.error = (...args) => logged.push(args);
        try {
          await pss.persistence.bindState(name, doc, connection, storage, {
            waitUntil: (promise) => restoring.push(promise),
          });
          restore?.();
          await Promise.all(restoring);
          await assert.rejects(doc.flushSave(), { message: error.message });
          await pss.messageListener(connection, doc, new Uint8Array([messageFlushRequest]));

          assert.equal(await storage.get('lastsync'), undefined);
          assert(logged.some((args) => args[0] === '[docroom] Problem restoring state from da-admin'));
          const decoder = decoding.createDecoder(sent.at(-1));
          assert.equal(decoding.readVarUint(decoder), messageFlushResponse);
          assert.equal(decoding.readVarUint(decoder), 0);
          assert.equal(decoding.readVarString(decoder), error.message);
        } finally {
          globalThis.setTimeout = savedSetTimeout;
          console.error = savedError;
          doc.conns.clear();
          doc.destroy();
          docs.delete(name);
        }
      });
    }

    // The Helix source bus stores HTML in its own serialization (indentation,
    // `&#x26;` instead of `&amp;`), so a load must not be mistaken for an edit.
    const helixFormatted = `<body>
  <header></header>
  <main>
    <div>
      <p>Mining &#x26; sensing R&#x26;D</p>
    </div>
  </main>
  <footer></footer>
</body>
`;

    function recordHelixWrites(backend = { content: helixFormatted, etag: '"old"' }) {
      const writes = [];
      globalThis.fetch = async (_url, opts) => {
        if (opts.method === 'POST') {
          writes.push(opts.body);
          return new Response(null, { status: 201, headers: { etag: '"saved"' } });
        }
        return new Response(backend.content, { headers: { etag: backend.etag } });
      };
      return writes;
    }

    function closeRoom(ydoc, docs) {
      ydoc.conns.clear();
      ydoc.destroy();
      docs.delete(ydoc.name);
    }

    it('a fresh Helix room does not save content that only differs in backend serialization', async () => {
      const { ydoc, conn } = makeDoc('fresh-noop-save');
      const writes = recordHelixWrites();

      await persistence.bindState(ydoc.name, ydoc, conn, makeStorage());
      await ydoc.flushSave();

      assert.deepStrictEqual(writes, [], 'Opening an unchanged document must not create a new version');
      assert(doc2aem(ydoc).includes('Mining &amp; sensing R&amp;D'));
    });

    it('a Helix reconnect after a save does not save the reformatted backend content again', async () => {
      const backend = { content: helixFormatted, etag: '"old"' };
      const writes = recordHelixWrites(backend);
      const storage = makeStorage();
      const { ydoc, conn, docs } = makeDoc('reconnect-noop-save');
      await persistence.bindState(ydoc.name, ydoc, conn, storage);
      const [text] = ydoc.getXmlFragment('prosemirror').createTreeWalker((n) => n instanceof Y.XmlText);
      text.insert(0, 'Edited ');
      ydoc.hasClientChanged = true;
      await ydoc.flushSave();
      closeRoom(ydoc, docs);
      backend.content = helixFormatted.replace('Mining', 'Edited Mining');
      backend.etag = '"saved"';

      const { ydoc: reconnected, conn: newConn } = makeDoc('reconnect-noop-save');
      const restoring = [];
      await persistence.bindState(reconnected.name, reconnected, newConn, storage, {
        waitUntil: (promise) => restoring.push(promise),
      });
      await Promise.all(restoring);
      await reconnected.flushSave();

      assert.equal(writes.length, 1, 'Reconnecting to an unchanged document must not create a new version');
      assert(doc2aem(reconnected).includes('Edited Mining'));
    });

    it('a Helix reconnect does not restore a snapshot older than the saved revision', async () => {
      const backend = { content: helixFormatted, etag: '"old"' };
      const writes = recordHelixWrites(backend);
      const storage = makeStorage();
      const put = storage.put.bind(storage);
      let failSnapshots = false;
      storage.put = async (d, value) => {
        if (failSnapshots && typeof d === 'object' && 'doc' in d) {
          throw new Error('storage unavailable');
        }
        return put(d, value);
      };
      const savedError = console.error;
      console.error = () => {};
      try {
        const { ydoc, conn, docs } = makeDoc('reconnect-stale-snapshot');
        await persistence.bindState(ydoc.name, ydoc, conn, storage);
        failSnapshots = true;
        const [text] = ydoc.getXmlFragment('prosemirror').createTreeWalker((n) => n instanceof Y.XmlText);
        text.insert(0, 'Edited ');
        ydoc.hasClientChanged = true;
        await ydoc.flushSave();
        closeRoom(ydoc, docs);
        failSnapshots = false;
        backend.content = helixFormatted.replace('Mining', 'Edited Mining');
        backend.etag = '"saved"';

        const { ydoc: reconnected, conn: newConn } = makeDoc('reconnect-stale-snapshot');
        const restoring = [];
        await persistence.bindState(reconnected.name, reconnected, newConn, storage, {
          waitUntil: (promise) => restoring.push(promise),
        });
        await Promise.all(restoring);
        await reconnected.flushSave();

        assert.equal(restoring.length, 1, 'A stale snapshot must not be trusted');
        assert.equal(writes.length, 1, 'The older snapshot must not be saved over the new revision');
        assert(doc2aem(reconnected).includes('Edited Mining'));
      } finally {
        console.error = savedError;
      }
    });

    it('a committed Helix save without ETag is acknowledged even if anchor cleanup fails', async () => {
      const { ydoc, conn } = makeDoc('save-cleanup-failure');
      const storage = makeStorage();
      storage.delete = async () => {
        throw new Error('storage unavailable');
      };
      const writes = [];
      globalThis.fetch = async (_url, opts) => {
        if (opts.method === 'POST') {
          writes.push(opts.body);
          return new Response(null, { status: 201 });
        }
        return new Response(helixFormatted, { headers: { etag: '"old"' } });
      };
      const savedError = console.error;
      const savedWarn = console.warn;
      console.error = () => {};
      console.warn = () => {};
      try {
        await persistence.bindState(ydoc.name, ydoc, conn, storage);
        const [text] = ydoc.getXmlFragment('prosemirror').createTreeWalker((n) => n instanceof Y.XmlText);
        text.insert(0, 'Edited ');
        ydoc.hasClientChanged = true;

        await ydoc.flushSave();

        assert.equal(writes.length, 1);
        assert.equal(ydoc.lastSaveError, null);
      } finally {
        console.error = savedError;
        console.warn = savedWarn;
      }
    });

    it('a Helix reconnect does not restore a draft over an external edit hidden by normalization', async () => {
      const link = (attrs) => `<body><header></header><main><div><p><a href="https://example.com/"${attrs}>Example</a></p></div></main><footer></footer></body>`;
      const { ydoc, conn } = makeDoc('reconnect-hidden-external-edit');
      aem2doc(link(''), ydoc);
      const synced = doc2aem(ydoc);
      const [text] = ydoc.getXmlFragment('prosemirror').createTreeWalker((n) => n instanceof Y.XmlText);
      text.insert(0, 'Stale draft ');
      const storage = makeStorage({
        doc: ydoc.name,
        docstore: Y.encodeStateAsUpdate(ydoc),
        lastsync: synced,
      });
      const writes = recordHelixWrites({ content: link(' target="_blank"'), etag: '"external"' });
      const restoring = [];

      await persistence.bindState(ydoc.name, ydoc, conn, storage, {
        waitUntil: (promise) => restoring.push(promise),
      });
      await Promise.all(restoring);
      ydoc.hasClientChanged = true;
      await ydoc.flushSave();

      assert.equal(restoring.length, 1, 'An external revision must reload from the backend');
      assert(!doc2aem(ydoc).includes('Stale draft'));
      assert.deepStrictEqual(writes, []);
    });

    it('a Helix reconnect keeps pending drafts anchored to the raw backend content', async () => {
      const { ydoc, conn } = makeDoc('reconnect-legacy-anchor');
      aem2doc(helixFormatted, ydoc);
      const [text] = ydoc.getXmlFragment('prosemirror').createTreeWalker((n) => n instanceof Y.XmlText);
      text.insert(0, 'Pending draft ');
      const storage = makeStorage({
        doc: ydoc.name,
        docstore: Y.encodeStateAsUpdate(ydoc),
        lastsync: helixFormatted,
      });
      const writes = recordHelixWrites();
      const restoring = [];

      await persistence.bindState(ydoc.name, ydoc, conn, storage, {
        waitUntil: (promise) => restoring.push(promise),
      });
      ydoc.hasClientChanged = true;
      await ydoc.flushSave();

      assert.deepStrictEqual(restoring, [], 'A raw content anchor must still match the unchanged backend');
      assert.equal(writes.length, 1);
      assert(writes[0].includes('Pending draft Mining'));
    });

    it('a Helix room still saves a real edit after loading reformatted backend content', async () => {
      const { ydoc, conn } = makeDoc('real-edit-after-noop');
      const writes = recordHelixWrites();

      await persistence.bindState(ydoc.name, ydoc, conn, makeStorage());
      const [text] = ydoc.getXmlFragment('prosemirror').createTreeWalker((n) => n instanceof Y.XmlText);
      text.insert(0, 'Edited ');
      ydoc.hasClientChanged = true;
      await ydoc.flushSave();

      assert.equal(writes.length, 1);
      assert(writes[0].includes('Edited'));
    });

    it('Helix reconnect preserves pending drafts when their stored anchor still matches', async () => {
      const { ydoc, conn } = makeDoc('reconnect-valid-anchor');
      aem2doc('<main><div><p>The unchanged backend version behind a pending draft</p></div></main>', ydoc);
      const original = doc2aem(ydoc);
      const fragment = ydoc.getXmlFragment('prosemirror');
      fragment.delete(0, fragment.length);
      aem2doc('<main><div><p>A valid pending draft from the unchanged backend version</p></div></main>', ydoc);
      const draft = doc2aem(ydoc);
      const storage = makeStorage({
        doc: ydoc.name,
        docstore: Y.encodeStateAsUpdate(ydoc),
        lastsync: original,
      });
      const writes = [];
      globalThis.fetch = async (_url, opts) => {
        if (opts.method === 'POST') {
          assert.equal(opts.headers.get('If-Match'), '"old"');
          writes.push(opts.body);
          return new Response(null, { status: 201, headers: { etag: '"saved"' } });
        }
        return new Response(original, { headers: { etag: '"old"' } });
      };
      const restoring = [];
      await persistence.bindState(ydoc.name, ydoc, conn, storage, {
        waitUntil: (promise) => restoring.push(promise),
      });
      assert.deepStrictEqual(restoring, [], 'A matching anchor must not force a backend reload');
      assert.equal(doc2aem(ydoc), draft);

      ydoc.hasClientChanged = true;
      await ydoc.flushSave();
      assert.deepStrictEqual(writes, [draft]);
    });

    it('Helix JSON reconnect replaces obsolete client sheets before allowing a save', async () => {
      const { ydoc, conn } = makeDoc('reconnect-json', '"old"', 'json');
      json2doc({ ':type': 'sheet', data: [{ message: 'Original sheet' }] }, ydoc);
      const client = new Y.Doc();
      Y.applyUpdate(client, Y.encodeStateAsUpdate(ydoc));
      const source = { ':type': 'sheet', data: [{ message: 'External sheet replacement' }] };
      const external = new Y.Doc();
      json2doc(source, external);
      const expected = doc2json(external);
      const storage = makeStorage({
        doc: ydoc.name,
        docstore: Y.encodeStateAsUpdate(ydoc),
        lastsync: doc2json(ydoc),
      });
      ydoc.storage = storage;
      const writes = [];
      globalThis.fetch = async (_url, opts) => {
        if (opts.method === 'POST') {
          assert.equal(opts.headers.get('If-Match'), '"external"');
          assert.equal(opts.headers.get('Content-Type'), 'application/json');
          writes.push(opts.body);
          return new Response(null, { status: 201, headers: { etag: '"saved"' } });
        }
        return new Response(opts.method === 'HEAD' ? null : JSON.stringify(source), {
          headers: { etag: '"external"' },
        });
      };
      const savedSetTimeout = globalThis.setTimeout;
      let restore;
      globalThis.setTimeout = (fn, delay, ...args) => {
        if (delay === 1000) {
          restore = fn;
          return undefined;
        }
        return savedSetTimeout(fn, delay, ...args);
      };
      try {
        await persistence.checkEtag(ydoc);
        assert(conn.closed);
        const sheets = client.getArray('sheets');
        sheets.delete(0, sheets.length);
        json2doc({ ':type': 'sheet', data: [{ message: 'Obsolete client sheet' }] }, client);

        const { ydoc: reconnected, conn: newConn } = makeDoc('reconnect-json', '"external"', 'json');
        const restoring = [];
        await persistence.bindState(reconnected.name, reconnected, newConn, storage, {
          waitUntil: (promise) => restoring.push(promise),
        });
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, 0);
        syncProtocol.writeSyncStep2(encoder, client, Y.encodeStateVector(reconnected));
        await messageListener(newConn, reconnected, encoding.toUint8Array(encoder));
        assert(doc2json(reconnected).includes('Obsolete client sheet'));

        restore();
        await Promise.all(restoring);
        assert.equal(doc2json(reconnected), expected);
        await reconnected.flushSave();
        assert(writes.every((content) => content === expected), 'No save may contain the obsolete client sheets');
      } finally {
        globalThis.setTimeout = savedSetTimeout;
        client.destroy();
        external.destroy();
      }
    });

    for (const status of [404, 410]) {
      it(`HEAD ${status} invalidates even without a stored ETag`, async () => {
        const { ydoc, conn, docs } = makeDoc(`deleted-${status}`, null);
        globalThis.fetch = async () => new Response(null, { status });

        await persistence.checkEtag(ydoc);

        assert(conn.closed);
        assert.equal(docs.get(ydoc.name), undefined);
      });
    }

    for (const status of [401, 403]) {
      it(`HEAD ${status} refreshes rejected clients and falls back to a valid peer`, async () => {
        const { ydoc, conn, docs } = makeDoc(`auth-fallback-${status}`);
        const peer = makeConn('auth-valid');
        ydoc.conns.set(peer, new Set());
        const tokens = [];
        globalThis.fetch = async (_url, opts) => {
          const token = opts.headers.get('Authorization');
          tokens.push(token);
          return token === conn.auth
            ? new Response(null, { status })
            : new Response(null, { headers: { etag: '"old"' } });
        };

        await persistence.checkEtag(ydoc);
        await persistence.checkEtag(ydoc);

        assert.deepStrictEqual(tokens, ['auth-a', 'auth-valid', 'auth-valid']);
        assert(conn.closed);
        assert.equal(conn.closeCode, status === 401 ? 4401 : 4403);
        assert.equal(conn.closeReason, status === 401 ? 'unauthorized' : 'forbidden');
        assert.equal(peer.closed, false);
        assert.strictEqual(docs.get(ydoc.name), ydoc);
      });
    }

    it('auth fallback still detects an external change using another connection token', async () => {
      const { ydoc, conn, docs } = makeDoc('auth-fallback-change');
      const peer = makeConn('auth-valid');
      ydoc.conns.set(peer, new Set());
      globalThis.fetch = async (_url, opts) => (opts.headers.get('Authorization') === conn.auth
        ? new Response(null, { status: 401 })
        : new Response(null, { headers: { etag: '"external"' } }));

      await persistence.checkEtag(ydoc);

      assert.equal(conn.closeCode, 4401);
      assert(peer.closed);
      assert.equal(ydoc.discardPendingChanges, true);
      assert.equal(docs.get(ydoc.name), undefined);
    });

    it('all rejected tokens close the session without flushing or discarding stored drafts', async () => {
      const { ydoc, conn, docs } = makeDoc('all-auth-rejected');
      const peer = makeConn('auth-denied');
      ydoc.conns.set(peer, new Set());
      const draft = new Uint8Array([1, 2, 3]);
      ydoc.storage = makeStorage({ docstore: draft, lastsync: 'original' });
      ydoc.hasClientChanged = true;
      ydoc.flushSave = async () => assert.fail('Do not flush with rejected credentials');
      let heads = 0;
      globalThis.fetch = async (_url, opts) => {
        assert.equal(opts.method, 'HEAD');
        heads += 1;
        return new Response(null, {
          status: opts.headers.get('Authorization') === conn.auth ? 401 : 403,
        });
      };

      await persistence.checkEtag(ydoc);
      await persistence.checkEtag(ydoc);

      assert.equal(heads, 2);
      assert.equal(conn.closeCode, 4401);
      assert.equal(peer.closeCode, 4403);
      assert.equal(docs.get(ydoc.name), undefined);
      assert.equal(ydoc.discardPendingChanges, undefined);
      assert.equal(await ydoc.storage.get('lastsync'), 'original');
      assert.deepStrictEqual(await ydoc.storage.get('docstore'), draft);
      assert.equal(ydoc.etagCheckAbortController, undefined);
    });

    it('one rejected shared token closes all its connections and is tried only once', async () => {
      const { ydoc, conn } = makeDoc('duplicate-auth');
      const duplicate = makeConn(conn.auth);
      const peer = makeConn('auth-valid');
      peer.readOnly = true;
      ydoc.conns.set(duplicate, new Set());
      ydoc.conns.set(peer, new Set());
      const tokens = [];
      globalThis.fetch = async (_url, opts) => {
        const token = opts.headers.get('Authorization');
        tokens.push(token);
        return token === conn.auth
          ? new Response(null, { status: 401 })
          : new Response(null, { headers: { etag: ydoc.etag } });
      };

      await persistence.checkEtag(ydoc);

      assert.deepStrictEqual(tokens, ['auth-a', 'auth-valid']);
      assert.equal(conn.closeCode, 4401);
      assert.equal(duplicate.closeCode, 4401);
      assert.equal(peer.closed, false);
      assert.equal(ydoc.conns.size, 1);
    });

    it('anonymous HEAD authorization failure requests authentication without repeated polling', async () => {
      const { ydoc, conn } = makeDoc('anonymous-auth');
      conn.auth = undefined;
      let calls = 0;
      globalThis.fetch = async (_url, opts) => {
        calls += 1;
        assert.equal(opts.headers, undefined);
        return new Response(null, { status: 401 });
      };

      await persistence.checkEtag(ydoc);
      await persistence.checkEtag(ydoc);

      assert.equal(calls, 1);
      assert.equal(conn.closeCode, 4401);
    });

    it('da-admin documents do not poll or close connections on backend auth failure', async () => {
      const { ydoc, conn } = makeDoc('admin-auth');
      ydoc.IS_HELIX = 'false';
      const peer = makeConn('auth-other');
      ydoc.conns.set(peer, new Set());
      let calls = 0;
      ydoc.daadmin = {
        fetch: async () => {
          calls += 1;
          return new Response(null, { status: 403 });
        },
      };

      await persistence.checkEtag(ydoc);
      await persistence.checkEtag(ydoc);

      assert.equal(calls, 0);
      assert.equal(conn.closed, false);
      assert.equal(peer.closed, false);
    });

    for (const status of [500, 503]) {
      it(`HEAD ${status} is logged without invalidating and permits the next poll`, async () => {
        const { ydoc, conn, docs } = makeDoc(`failed-${status}`);
        const logged = [];
        const savedError = console.error;
        console.error = (...args) => logged.push(args);
        let calls = 0;
        globalThis.fetch = async () => {
          calls += 1;
          return calls === 1
            ? new Response(null, { status })
            : new Response(null, { headers: { etag: ydoc.etag } });
        };
        try {
          await persistence.checkEtag(ydoc);
          await persistence.checkEtag(ydoc);

          assert.equal(conn.closed, false);
          assert.strictEqual(docs.get(ydoc.name), ydoc);
          assert.equal(calls, 2);
          assert.equal(logged.length, 1);
          assert(logged[0][0].includes(String(status)));
        } finally {
          console.error = savedError;
        }
      });
    }

    for (const [retryAfter, pause] of [
      ['20', 20000],
      [null, 60000],
      ['300', 60000],
      ['0', 60000],
      // 20 s after the mocked clock: the HTTP-date form is not parsed
      ['Thu, 01 Jan 1970 00:17:00 GMT', 60000],
      ['soon', 60000],
    ]) {
      it(`HEAD 429 with retry-after ${retryAfter} waits ${pause / 1000} s before the next poll`, async () => {
        const { ydoc, conn, docs } = makeDoc(`rate-limited-${retryAfter}`);
        const logged = [];
        const savedWarn = console.warn;
        const savedError = console.error;
        const savedNow = Date.now;
        const errors = [];
        console.warn = (...args) => logged.push(args);
        console.error = (...args) => errors.push(args);
        let now = 1000000;
        Date.now = () => now;
        let calls = 0;
        globalThis.fetch = async () => {
          calls += 1;
          return calls === 1
            ? new Response(null, { status: 429, headers: retryAfter ? { 'retry-after': retryAfter } : {} })
            : new Response(null, { headers: { etag: ydoc.etag } });
        };
        try {
          await persistence.checkEtag(ydoc);
          now += pause - 1;
          await persistence.checkEtag(ydoc);
          assert.equal(calls, 1);
          now += 1;
          await persistence.checkEtag(ydoc);

          assert.equal(calls, 2);
          assert.equal(conn.closed, false);
          assert.strictEqual(docs.get(ydoc.name), ydoc);
          assert.equal(errors.length, 0);
          assert.equal(logged.length, 1);
          assert(logged[0][0].includes('429'));
        } finally {
          console.warn = savedWarn;
          console.error = savedError;
          Date.now = savedNow;
        }
      });
    }

    it('a HEAD 429 overlapping a save still waits for retry-after', async () => {
      const { ydoc } = makeDoc('rate-limited-during-save');
      const savedWarn = console.warn;
      const savedNow = Date.now;
      console.warn = () => {};
      let now = 1000000;
      Date.now = () => now;
      let calls = 0;
      globalThis.fetch = async () => {
        calls += 1;
        ydoc.saveGeneration = (ydoc.saveGeneration ?? 0) + 1;
        return new Response(null, { status: 429, headers: { 'retry-after': '60' } });
      };
      try {
        await persistence.checkEtag(ydoc);
        now += 59999;
        await persistence.checkEtag(ydoc);

        assert.equal(calls, 1);
      } finally {
        console.warn = savedWarn;
        Date.now = savedNow;
      }
    });

    it('x-ratelimit-rate at half of x-ratelimit-limit delays the next poll by 30 s', async () => {
      const { ydoc, conn } = makeDoc('busy-site');
      const savedNow = Date.now;
      let now = 1000000;
      Date.now = () => now;
      let calls = 0;
      globalThis.fetch = async () => {
        calls += 1;
        return new Response(null, {
          headers: { etag: ydoc.etag, 'x-ratelimit-limit': '30', 'x-ratelimit-rate': '15.000' },
        });
      };
      try {
        await persistence.checkEtag(ydoc);
        now += 29999;
        await persistence.checkEtag(ydoc);
        assert.equal(calls, 1);
        now += 1;
        await persistence.checkEtag(ydoc);

        assert.equal(calls, 2);
        assert.equal(conn.closed, false);
      } finally {
        Date.now = savedNow;
      }
    });

    it('x-ratelimit-rate below half of x-ratelimit-limit keeps the next poll on time', async () => {
      const { ydoc } = makeDoc('quiet-site');
      let calls = 0;
      globalThis.fetch = async () => {
        calls += 1;
        return new Response(null, {
          headers: { etag: ydoc.etag, 'x-ratelimit-limit': '30', 'x-ratelimit-rate': '14.900' },
        });
      };

      await persistence.checkEtag(ydoc);
      await persistence.checkEtag(ydoc);

      assert.equal(calls, 2);
    });

    for (const [status, etag] of [[404, null], [410, null], [200, '"new"']]) {
      it(`HEAD ${status}${etag ? ' with a changed ETag' : ''} on a busy site still invalidates at once`, async () => {
        const { ydoc, conn, docs } = makeDoc(`busy-invalidate-${status}`);
        const headers = { 'x-ratelimit-limit': '30', 'x-ratelimit-rate': '15.000' };
        if (etag) {
          headers.etag = etag;
        }
        globalThis.fetch = async () => new Response(null, { status, headers });

        await persistence.checkEtag(ydoc);

        assert(conn.closed);
        assert.equal(docs.get(ydoc.name), undefined);
      });
    }

    describe('Helix flush acknowledgements', () => {
      let ydoc;
      let conn;
      let docs;
      let storage;
      let original;
      let sent;
      let posts;
      let saveResponse;

      function acknowledgements() {
        return sent.flatMap((message) => {
          const decoder = decoding.createDecoder(message);
          if (decoding.readVarUint(decoder) !== messageFlushResponse) {
            return [];
          }
          const ok = decoding.readVarUint(decoder);
          return [{ ok, error: ok ? undefined : decoding.readVarString(decoder) }];
        });
      }

      beforeEach(async () => {
        ({ ydoc, conn, docs } = makeDoc('flush-ack'));
        aem2doc('<main><div><p>Original source content for flush acknowledgement tests</p></div></main>', ydoc);
        original = doc2aem(ydoc);
        storage = makeStorage({
          doc: ydoc.name,
          docstore: Y.encodeStateAsUpdate(ydoc),
          lastsync: original,
        });
        posts = 0;
        saveResponse = async () => new Response(null, {
          status: 201, headers: { etag: '"saved"' },
        });
        globalThis.fetch = async (_url, opts) => {
          if (opts.method === 'POST') {
            posts += 1;
            return saveResponse(opts);
          }
          return new Response(original, { headers: { etag: '"old"' } });
        };
        await persistence.bindState(ydoc.name, ydoc, conn, storage);
        ydoc.hasClientChanged = true;
        const fragment = ydoc.getXmlFragment('prosemirror');
        fragment.delete(0, fragment.length);
        aem2doc('<main><div><p>Changed source content waiting to be saved by the client</p></div></main>', ydoc);
        sent = [];
        conn.send = (message) => sent.push(message);
      });

      it('refused saves return failure acknowledgements and retain unsaved changes', async () => {
        ydoc.etag = null;
        ydoc.etagUnverified = true;

        await messageListener(conn, ydoc, new Uint8Array([messageFlushRequest]));
        await messageListener(conn, ydoc, new Uint8Array([messageFlushRequest]));

        const replies = acknowledgements();
        assert.equal(replies.length, 2);
        assert(replies.every(({ ok, error }) => ok === 0 && error.includes('verified ETag')));
        assert.equal(posts, 0);
        assert.equal(ydoc.hasClientChanged, true);
        assert(ydoc.lastSaveError instanceof Error);
        assert.equal(await storage.get('lastsync'), original);
        assert.equal(conn.closed, false);
      });

      it('a successful retry clears the save error and returns a successful acknowledgement', async () => {
        saveResponse = async () => new Response(null, { status: 503 });
        await messageListener(conn, ydoc, new Uint8Array([messageFlushRequest]));
        assert.equal(acknowledgements()[0].ok, 0);
        assert.equal(ydoc.hasClientChanged, true);
        assert(ydoc.lastSaveError);

        saveResponse = async () => new Response(null, {
          status: 201, headers: { etag: '"saved"' },
        });
        await messageListener(conn, ydoc, new Uint8Array([messageFlushRequest]));

        assert.deepStrictEqual(acknowledgements().map(({ ok }) => ok), [0, 1]);
        assert.equal(posts, 2);
        assert.equal(ydoc.lastSaveError, null);
        assert.equal(ydoc.hasClientChanged, false);
        assert.notEqual(await storage.get('lastsync'), original);
      });

      it('a flush waiting for an in-flight failed save is not acknowledged or retried as success', async () => {
        const started = deferred();
        const response = deferred();
        saveResponse = async () => {
          started.resolve();
          return response.promise;
        };
        const firstFlush = assert.rejects(ydoc.flushSave(), /503/);
        await started.promise;
        const requesting = messageListener(conn, ydoc, new Uint8Array([messageFlushRequest]));
        await Promise.resolve();
        assert.equal(acknowledgements().length, 0);

        response.resolve(new Response(null, { status: 503 }));
        await Promise.all([firstFlush, requesting]);

        assert.equal(posts, 1);
        assert.equal(acknowledgements().length, 1);
        assert.equal(acknowledgements()[0].ok, 0);
        assert(acknowledgements()[0].error.includes('503'));
        assert.equal(ydoc.hasClientChanged, true);
      });

      it('a 412 flush rejects after invalidation without a second write', async () => {
        saveResponse = async () => new Response(null, { status: 412 });

        await assert.rejects(ydoc.flushSave(), /changed externally/);
        await assert.rejects(ydoc.flushSave(), /changed externally/);

        assert.equal(posts, 1);
        assert(conn.closed);
        assert.equal(docs.get(ydoc.name), undefined);
        assert.equal(ydoc.hasClientChanged, true);
        assert(ydoc.lastSaveError.message.includes('changed externally'));
      });
    });

    it('background save refusal resolves safely and error notifications do not reschedule saves', async () => {
      let pending;
      let scheduled = 0;
      const mockDebounce = (fn) => {
        const debounced = (...args) => {
          scheduled += 1;
          pending = () => fn(...args);
        };
        debounced.cancel = () => {
          pending = undefined;
        };
        return debounced;
      };
      const pss = await esmock('../src/shareddoc.js', {
        '../src/debounce.js': { default: mockDebounce },
      });
      const name = 'https://api.aem.live/o/sites/r/source/background-save-refusal.html';
      const doc = new pss.WSSharedDoc(name);
      const docs = pss.setYDoc(name, doc);
      const connection = makeConn();
      doc.conns.set(connection, new Set());
      aem2doc('<main><div><p>Original content for background refusal</p></div></main>', doc);
      const original = doc2aem(doc);
      const storage = makeStorage({
        doc: name, docstore: Y.encodeStateAsUpdate(doc), lastsync: original,
      });
      globalThis.fetch = async (_url, opts) => {
        assert.notEqual(opts.method, 'POST', 'No unverified write is allowed');
        return new Response(original, { headers: { etag: '"initial"' } });
      };
      try {
        await pss.persistence.bindState(name, doc, connection, storage);
        doc.etag = null;
        doc.etagUnverified = true;
        doc.hasClientChanged = true;
        const fragment = doc.getXmlFragment('prosemirror');
        fragment.delete(0, fragment.length);
        aem2doc('<main><div><p>Changed content for background refusal</p></div></main>', doc);
        const backgroundSave = pending;
        scheduled = 0;
        pending = undefined;

        await backgroundSave();

        assert(doc.lastSaveError.message.includes('verified ETag'));
        assert.equal(doc.hasClientChanged, true);
        assert.equal(scheduled, 0, 'Server error-map updates must not schedule another save');
        assert.equal(pending, undefined);
        assert.equal(await storage.get('lastsync'), original);

        doc.getMap('clientmetadata').set('changed', true);
        assert(scheduled > 0, 'A real subsequent client update can schedule a retry');
      } finally {
        doc.conns.clear();
        doc.destroy();
        docs.delete(name);
      }
    });

    it('a successful HEAD without an ETag warns without invalidating', async () => {
      const { ydoc, conn, docs } = makeDoc('missing-etag');
      const logged = [];
      const savedWarn = console.warn;
      console.warn = (...args) => logged.push(args);
      globalThis.fetch = async () => new Response(null);
      try {
        await persistence.checkEtag(ydoc);

        assert.equal(conn.closed, false);
        assert.strictEqual(docs.get(ydoc.name), ydoc);
        assert.equal(logged.length, 1);
        assert(logged[0][0].includes('missing ETag'));
      } finally {
        console.warn = savedWarn;
      }
    });

    it('a failed fetch is logged and does not block later polls', async () => {
      const { ydoc, conn } = makeDoc('fetch-error');
      const logged = [];
      const savedError = console.error;
      console.error = (...args) => logged.push(args);
      let calls = 0;
      globalThis.fetch = async () => {
        calls += 1;
        if (calls === 1) {
          throw new Error('Network failure');
        }
        return new Response(null, { headers: { etag: ydoc.etag } });
      };
      try {
        await persistence.checkEtag(ydoc);
        await persistence.checkEtag(ydoc);

        assert.equal(conn.closed, false);
        assert.equal(calls, 2);
        assert.equal(logged.length, 1);
        assert(logged[0][0].includes('Etag check failed'));
      } finally {
        console.error = savedError;
      }
    });

    it('only one HEAD request can be in flight for a document', async () => {
      const { ydoc, conn } = makeDoc('single-flight');
      const head = deferred();
      let calls = 0;
      globalThis.fetch = async () => {
        calls += 1;
        return head.promise;
      };

      const checking = persistence.checkEtag(ydoc);
      await persistence.checkEtag(ydoc);
      assert.equal(calls, 1);
      head.resolve(new Response(null, { headers: { etag: ydoc.etag } }));
      await checking;
      await persistence.checkEtag(ydoc);

      assert.equal(calls, 2);
      assert.equal(conn.closed, false);
    });

    it('does not poll a closed session', async () => {
      const { ydoc, conn } = makeDoc('closed');
      globalThis.fetch = async () => assert.fail('A closed session must not be polled');

      await closeConn(ydoc, conn);
      await persistence.checkEtag(ydoc);
    });

    it('does not poll a destroyed document still present in the cache', async () => {
      const { ydoc } = makeDoc('destroyed');
      globalThis.fetch = async () => assert.fail('A destroyed document must not be polled');

      ydoc.destroy();
      await persistence.checkEtag(ydoc);
    });

    for (const action of ['close', 'destroy']) {
      it(`${action} aborts a pending HEAD without logging an expected cancellation`, async () => {
        const { ydoc, conn } = makeDoc(`abort-${action}`);
        const head = deferred();
        const logged = [];
        const savedError = console.error;
        console.error = (...args) => logged.push(args);
        let signal;
        globalThis.fetch = async (_url, opts) => {
          signal = opts.signal;
          signal?.addEventListener('abort', () => head.reject(signal.reason), { once: true });
          return head.promise;
        };
        const checking = persistence.checkEtag(ydoc);
        try {
          assert(signal instanceof AbortSignal, 'The backend HEAD must receive an AbortSignal');
          if (action === 'close') {
            await closeConn(ydoc, conn);
          } else {
            ydoc.destroy();
          }
          assert(signal.aborted, 'Destruction must cancel the outstanding backend request');
          await checking;

          assert.equal(ydoc.etagCheckAbortController, undefined);
          assert.deepStrictEqual(logged, []);
        } finally {
          head.resolve(new Response(null, { headers: { etag: ydoc.etag } }));
          await checking;
          console.error = savedError;
        }
      });
    }

    it('keeps a pending HEAD until the last collaborator disconnects', async () => {
      const { ydoc, conn } = makeDoc('abort-last-collaborator');
      const secondConn = {
        readyState: 1,
        send() {},
        close() {},
      };
      ydoc.conns.set(secondConn, new Set());
      const head = deferred();
      let signal;
      globalThis.fetch = async (_url, opts) => {
        signal = opts.signal;
        signal?.addEventListener('abort', () => head.reject(signal.reason), { once: true });
        return head.promise;
      };
      const checking = persistence.checkEtag(ydoc);
      try {
        assert(signal instanceof AbortSignal);
        await closeConn(ydoc, conn);
        assert.equal(signal.aborted, false);
        assert.strictEqual(ydoc.etagCheckAbortController.signal, signal);

        await closeConn(ydoc, secondConn);
        assert(signal.aborted);
        await checking;
        assert.equal(ydoc.etagCheckAbortController, undefined);
      } finally {
        head.resolve(new Response(null, { headers: { etag: ydoc.etag } }));
        await checking;
      }
    });

    it('releases a completed HEAD controller without aborting it on later destruction', async () => {
      const { ydoc, conn } = makeDoc('completed-head');
      let signal;
      globalThis.fetch = async (_url, opts) => {
        signal = opts.signal;
        return new Response(null, { headers: { etag: ydoc.etag } });
      };

      await persistence.checkEtag(ydoc);
      assert(signal instanceof AbortSignal);
      assert.equal(ydoc.etagCheckAbortController, undefined);
      await closeConn(ydoc, conn);
      assert.equal(signal.aborted, false);
    });

    it('still logs an unrelated HEAD error after the session closes', async () => {
      const { ydoc, conn } = makeDoc('error-after-close');
      const head = deferred();
      const logged = [];
      const savedError = console.error;
      console.error = (...args) => logged.push(args);
      const error = new Error('Transport failure');
      globalThis.fetch = async () => head.promise;
      const checking = persistence.checkEtag(ydoc);
      try {
        await closeConn(ydoc, conn);
        head.reject(error);
        await checking;

        assert.equal(logged.length, 1);
        assert(logged[0].includes(error));
        assert.equal(ydoc.etagCheckAbortController, undefined);
      } finally {
        head.resolve(new Response(null, { headers: { etag: ydoc.etag } }));
        await checking;
        console.error = savedError;
      }
    });

    describe('initialization lifecycle', () => {
      let savedSetInterval;
      let savedClearInterval;
      const scheduled = [];
      const cleared = [];

      beforeEach(() => {
        scheduled.length = 0;
        cleared.length = 0;
        savedSetInterval = globalThis.setInterval;
        savedClearInterval = globalThis.clearInterval;
        globalThis.setInterval = (callback, delay, ...args) => {
          const handle = savedSetInterval(callback, delay, ...args);
          scheduled.push({ handle, delay });
          return handle;
        };
        globalThis.clearInterval = (handle) => {
          cleared.push(handle);
          savedClearInterval(handle);
        };
      });

      afterEach(() => {
        scheduled.forEach(({ handle }) => savedClearInterval(handle));
        globalThis.setInterval = savedSetInterval;
        globalThis.clearInterval = savedClearInterval;
      });

      for (const transition of ['disconnected', 'replaced', 'no-connections', 'destroyed']) {
        it(`does not start polling when initialization finishes for a ${transition} session`, async () => {
          const { ydoc, conn, docs } = makeDoc(`initializing-${transition}`);
          const get = deferred();
          globalThis.fetch = async () => get.promise;
          const loading = getYDoc(ydoc.name, conn, {}, makeStorage());
          try {
            if (transition === 'disconnected') {
              await closeConn(ydoc, conn);
            } else if (transition === 'replaced') {
              makeDoc(`initializing-${transition}`);
            } else if (transition === 'no-connections') {
              ydoc.conns.clear();
            } else {
              ydoc.destroy();
            }
            get.resolve(new Response('<main><div><p>Source content</p></div></main>', {
              headers: { etag: '"source"' },
            }));
            await loading;

            assert.equal(scheduled.filter(({ delay }) => delay === 5000).length, 0);
            assert.equal(ydoc.etagCheckInterval, undefined);
            if (transition === 'disconnected') {
              assert.equal(docs.get(ydoc.name), undefined);
              assert(scheduled.every(({ handle }) => cleared.includes(handle)));
            }
            if (transition === 'replaced') {
              assert.notStrictEqual(docs.get(ydoc.name), ydoc);
            }
          } finally {
            get.resolve(new Response(null));
            await loading;
          }
        });
      }

      it('does not start polling after disconnecting during the initial storage read', async () => {
        const { ydoc, conn } = makeDoc('initializing-storage');
        const reading = deferred();
        const stored = deferred();
        const storage = makeStorage();
        const get = storage.get.bind(storage);
        storage.get = async (key) => {
          if (key === 'doc') {
            reading.resolve();
            await stored.promise;
          }
          return get(key);
        };
        globalThis.fetch = async () => new Response('<main><div><p>Source content</p></div></main>', {
          headers: { etag: '"source"' },
        });
        const loading = getYDoc(ydoc.name, conn, {}, storage);
        try {
          await reading.promise;
          await closeConn(ydoc, conn);
          stored.resolve();
          await loading;

          assert.equal(scheduled.filter(({ delay }) => delay === 5000).length, 0);
          assert.equal(ydoc.etagCheckInterval, undefined);
        } finally {
          stored.resolve();
          await loading;
        }
      });

      it('starts a five-second poll for a live session and clears it on last close', async () => {
        const { ydoc, conn } = makeDoc('live-polling');
        globalThis.fetch = async () => new Response('<main><div><p>Source content</p></div></main>', {
          headers: { etag: ydoc.etag },
        });

        await getYDoc(ydoc.name, conn, {}, makeStorage());
        const polling = scheduled.filter(({ delay }) => delay === 5000);
        assert.equal(polling.length, 1);
        assert.strictEqual(ydoc.etagCheckInterval, polling[0].handle);

        await closeConn(ydoc, conn);
        assert(cleared.includes(polling[0].handle));
      });
    });

    it('ignores an old HEAD after the session was replaced', async () => {
      const { ydoc: oldDoc, conn: oldConn } = makeDoc('replacement');
      const head = deferred();
      globalThis.fetch = async () => head.promise;

      const checking = persistence.checkEtag(oldDoc);
      await closeConn(oldDoc, oldConn);
      const { ydoc: newDoc, conn: newConn, docs } = makeDoc('replacement', '"replacement"');
      head.resolve(new Response(null, { headers: { etag: '"new"' } }));
      await checking;

      assert.equal(newConn.closed, false);
      assert.strictEqual(docs.get(newDoc.name), newDoc);
    });

    it('ignores a HEAD whose ETag baseline changed while it was in flight', async () => {
      const { ydoc, conn } = makeDoc('changed-baseline');
      const head = deferred();
      globalThis.fetch = async () => head.promise;

      const checking = persistence.checkEtag(ydoc);
      ydoc.etag = '"new-baseline"';
      head.resolve(new Response(null, { headers: { etag: '"old"' } }));
      await checking;

      assert.equal(conn.closed, false);
    });

    for (const [label, responseEtag] of [['changed', '"saved"'], ['same', '"old"'], ['missing', null]]) {
      it(`ignores a HEAD overlapping a local save with response ETag ${responseEtag}`, async () => {
        const { ydoc, conn } = makeDoc(`own-save-${label}`);
        const head = deferred();
        globalThis.fetch = async (_url, opts) => {
          if (opts.method === 'HEAD') {
            return head.promise;
          }
          return new Response(null, {
            headers: responseEtag ? { etag: responseEtag } : {},
          });
        };

        const checking = persistence.checkEtag(ydoc);
        await persistence.put(ydoc, '<main><div><p>New local content with enough padding to avoid empty warnings</p></div></main>');
        head.resolve(new Response(null, { headers: { etag: '"different"' } }));
        await checking;

        assert.equal(conn.closed, false);
        assert.equal(ydoc.pendingPuts, 0);
      });
    }

    it('does not poll during an in-flight save and ignores a HEAD preceding that save', async () => {
      const { ydoc, conn } = makeDoc('in-flight-save');
      const head = deferred();
      const post = deferred();
      let headCalls = 0;
      globalThis.fetch = async (_url, opts) => {
        if (opts.method === 'HEAD') {
          headCalls += 1;
          return head.promise;
        }
        return post.promise;
      };

      const checking = persistence.checkEtag(ydoc);
      const saving = persistence.put(ydoc, '<main><div><p>New local content with enough padding to avoid empty warnings</p></div></main>');
      await persistence.checkEtag(ydoc);
      assert.equal(headCalls, 1);
      head.resolve(new Response(null, { headers: { etag: '"different"' } }));
      await checking;
      assert.equal(conn.closed, false);
      post.resolve(new Response(null, { headers: { etag: '"saved"' } }));
      await saving;
      await persistence.checkEtag(ydoc);

      assert.equal(headCalls, 2);
      assert.equal(ydoc.pendingPuts, 0);
      assert(conn.closed, 'The next poll must still detect an external change');
    });

    it('a failed local save releases the polling guard', async () => {
      const { ydoc, conn } = makeDoc('failed-save');
      let headCalls = 0;
      globalThis.fetch = async (_url, opts) => {
        if (opts.method === 'HEAD') {
          headCalls += 1;
          return new Response(null, { headers: { etag: ydoc.etag } });
        }
        throw new Error('Write failed');
      };

      await assert.rejects(
        persistence.put(ydoc, '<main><div><p>New local content with enough padding to avoid empty warnings</p></div></main>'),
        /Write failed/,
      );
      await persistence.checkEtag(ydoc);

      assert.equal(ydoc.pendingPuts, 0);
      assert.equal(headCalls, 1);
      assert.equal(conn.closed, false);
    });
  });

  it('persistence.bindState reads a Helix doc through the global fetch', async () => {
    const savedFetch = globalThis.fetch;
    const savedUpdate = persistence.update;
    const docName = 'https://api.aem.live/o/r/bindstate.html';
    const ydoc = new WSSharedDoc(docName);
    const docs = setYDoc(docName, ydoc);
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url, opts });
      return {
        ok: true, text: async () => 'helix content', status: 200, statusText: 'OK', headers: new Headers({ etag: '"initial"' }),
      };
    };
    persistence.update = async () => {};
    try {
      ydoc.daadmin = {
        fetch: async () => { assert.fail('daadmin.fetch must not be called for Helix docs'); },
      };
      const token = 'x';
      const auth = `Bearer ${token}`;
      const mockConn = { auth };
      Object.assign(mockConn, {
        readyState: 1,
        send() {},
        close() {},
      });
      ydoc.conns.set(mockConn, new Set());
      const storage = makeStorage();

      await persistence.bindState(docName, ydoc, mockConn, storage);

      assert.equal(1, calls.length, 'bindState must read the doc via the Helix backend');
      assert.equal(ydoc.isDestroyed, false);
      assert.equal(docName, calls[0].url);
      assert.equal(auth, calls[0].opts.headers.get('Authorization'));
    } finally {
      globalThis.fetch = savedFetch;
      persistence.update = savedUpdate;
      ydoc.conns.clear();
      ydoc.destroy();
      docs.delete(docName);
    }
  });
});
