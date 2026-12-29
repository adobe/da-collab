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
import assert from 'node:assert';
import { clearThreeSConfigCache, getThreeSConfig, siteFromDocName } from '../src/site-config.js';
import { prepareHelixSave, stripDeliveryTokens } from '../src/project3s-save.js';

const DOC_NAME = 'https://api.aem.live/acme/sites/site/source/page.html';
const DELIVERY_HOST = 'delivery-project.adobeaemcloud.com';
const DELIVERY_URL = `https://${DELIVERY_HOST}/adobe/assets/urn:asset`;

function response(data, status = 200) {
  return { status, json: async () => data };
}

function threeSConfig() {
  return {
    data: [
      { key: 'aem.repositoryType', value: ' 3S ' },
      { key: 'aem.repositoryId', value: ` ${DELIVERY_HOST} ` },
    ],
  };
}

describe('Project 3S save preparation', () => {
  beforeEach(() => clearThreeSConfigCache());
  afterEach(() => clearThreeSConfigCache());

  it('resolves only valid HLX6 source document names', () => {
    assert.deepStrictEqual(siteFromDocName(DOC_NAME), { org: 'acme', site: 'site' });
    assert.equal(siteFromDocName('https://api.aem.live/acme/sites/site/about.html'), null);
    assert.equal(siteFromDocName('https://api.aem.live/bad_org/sites/site/source/a.html'), null);
  });

  it('reads the site-only config and caches it briefly', async () => {
    let calls = 0;
    let time = 10;
    const fetchFn = async (url, options) => {
      calls += 1;
      assert.equal(url, 'https://api.aem.live/acme/sites/site/config/editor/da.json');
      assert.deepStrictEqual(options, { headers: { authorization: 'Bearer editor' } });
      return response({
        ':type': 'multi-sheet',
        ':names': ['editor', 'other'],
        editor: { data: threeSConfig().data },
        other: { data: [{ key: 'aem.repositoryType', value: 'CS' }] },
      });
    };
    const config = await getThreeSConfig({
      org: 'acme', site: 'site', authorization: 'Bearer editor', fetchFn, now: () => time,
    });
    assert.deepStrictEqual(config, {
      deliveryHost: DELIVERY_HOST,
      authorOrigin: 'https://author-project.adobeaemcloud.com',
    });
    time += 299_999;
    await getThreeSConfig({
      org: 'acme', site: 'site', authorization: 'Bearer editor', fetchFn, now: () => time,
    });
    assert.equal(calls, 1);
  });

  it('does not cache 401 or 403 across authorizations', async () => {
    let calls = 0;
    const fetchFn = async (_url, options) => {
      calls += 1;
      return options.headers.authorization === 'Bearer denied'
        ? response({}, 403)
        : response(threeSConfig());
    };
    assert.equal(await getThreeSConfig({
      org: 'acme', site: 'site', authorization: 'Bearer denied', fetchFn,
    }), null);
    assert.equal((await getThreeSConfig({
      org: 'acme', site: 'site', authorization: 'Bearer allowed', fetchFn,
    })).deliveryHost, DELIVERY_HOST);
    assert.equal(calls, 2);
  });

  it('removes only token and preserves expiryTime', () => {
    const signed = `<img src="${DELIVERY_URL}?token=secret&amp;expiryTime=123&amp;keep=a#part">`;
    assert.equal(
      stripDeliveryTokens(signed, DELIVERY_HOST),
      `<img src="${DELIVERY_URL}?expiryTime=123&amp;keep=a#part">`,
    );
  });

  it('sends policy headers only for URLs on the configured delivery host', async () => {
    const fetchFn = async () => response(threeSConfig());
    const own = await prepareHelixSave({
      docName: DOC_NAME,
      html: `<img src="${DELIVERY_URL}?token=secret&amp;expiryTime=123">`,
      authorization: 'Bearer editor',
      fetchFn,
    });
    assert.equal(own.headers['x-content-source-authorization'], 'Bearer editor');
    assert.equal(own.headers['x-img-src-policy'], `https://${DELIVERY_HOST}`);
    assert(own.html.includes('expiryTime=123'));
    assert(!own.html.includes('token='));

    clearThreeSConfigCache();
    const external = await prepareHelixSave({
      docName: DOC_NAME,
      html: '<img src="https://delivery-other.adobeaemcloud.com/adobe/assets/urn:external">',
      authorization: 'Bearer editor',
      fetchFn,
    });
    assert.deepStrictEqual(external.headers, {});
  });
});
