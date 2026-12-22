## [1.8.5](https://github.com/adobe/da-collab/compare/v1.8.4...v1.8.5) (2026-12-22)

### Bug Fixes

* **hlx6:** use retry-after and back off ETag polls on busy sites ([#220](https://github.com/adobe/da-collab/issues/220)) ([b81c17b](https://github.com/adobe/da-collab/commit/b81c17bb4af6333e8a0296145fb1474919c0b3e0))

## [1.8.4](https://github.com/adobe/da-collab/compare/v1.8.3...v1.8.4) (2026-12-11)


### Bug Fixes

* **deps:** update external fixes ([#194](https://github.com/adobe/da-collab/issues/194)) ([fcd7aba](https://github.com/adobe/da-collab/commit/fcd7abaa8f3cb35a4a85b1297a27d544653021b4))

## [1.8.3](https://github.com/adobe/da-collab/compare/v1.8.2...v1.8.3) (2026-12-04)


### Bug Fixes

* **shareddoc:** stop source-bus loads from re-saving unchanged documents ([#213](https://github.com/adobe/da-collab/issues/213)) ([49c9446](https://github.com/adobe/da-collab/commit/49c94462b14ffc0b7b445a2071bd06662c67cd60))

## [1.8.2](https://github.com/adobe/da-collab/compare/v1.8.1...v1.8.2) (2026-11-18)


### Bug Fixes

* **shareddoc:** bump da-parser to 2.2.1 to keep image focal points ([#208](https://github.com/adobe/da-collab/issues/208)) ([8f517bb](https://github.com/adobe/da-collab/commit/8f517bbd9ea208a5f3611b0173a11f4a6d1ff7bd))

## [1.8.1](https://github.com/adobe/da-collab/compare/v1.8.0...v1.8.1) (2026-10-15)


### Bug Fixes

* **hlx6:** Poll api.aem.live for changes ([#205](https://github.com/adobe/da-collab/issues/205)) ([f85785a](https://github.com/adobe/da-collab/commit/f85785ae98bba145863bbcc1b14dcecc58df0cd4))

# [1.8.0](https://github.com/adobe/da-collab/compare/v1.7.11...v1.8.0) (2026-10-09)


### Features

* **shareddoc:** bump da-parser to 2.2.0 for link-img support ([#202](https://github.com/adobe/da-collab/issues/202)) ([7f47f88](https://github.com/adobe/da-collab/commit/7f47f884c9c2ab735acb5f3b985e78f1e01b9963))

## [1.7.11](https://github.com/adobe/da-collab/compare/v1.7.10...v1.7.11) (2026-10-08)


### Bug Fixes

* **collab:** retry transient DO errors ([#204](https://github.com/adobe/da-collab/issues/204)) ([92aa796](https://github.com/adobe/da-collab/commit/92aa796d5f9a4f73ee032e8f59ceee20b14e6e19))

## [1.7.10](https://github.com/adobe/da-collab/compare/v1.7.9...v1.7.10) (2026-09-15)


### Bug Fixes

* force redeploy after da-parser bump ([#201](https://github.com/adobe/da-collab/issues/201)) ([c123fac](https://github.com/adobe/da-collab/commit/c123fac1dd817e0fc56dc836cb7ffcd43087b504))

## [1.7.9](https://github.com/adobe/da-collab/compare/v1.7.8...v1.7.9) (2026-09-02)


### Bug Fixes

* use single auth token for Helix Authorization header ([#197](https://github.com/adobe/da-collab/issues/197)) ([1a4f2e1](https://github.com/adobe/da-collab/commit/1a4f2e1aa18a570b3a9b03e32e1c15d345e3122e))

## [1.7.8](https://github.com/adobe/da-collab/compare/v1.7.7...v1.7.8) (2026-08-27)


### Bug Fixes

* always use POST to write to Helix ([#193](https://github.com/adobe/da-collab/issues/193)) ([7b2f60b](https://github.com/adobe/da-collab/commit/7b2f60b2c04f5d9bcde0df650064a9e7f620a605))

## [1.7.7](https://github.com/adobe/da-collab/compare/v1.7.6...v1.7.7) (2026-08-19)


### Bug Fixes

* set x-error response header on 500 paths ([#190](https://github.com/adobe/da-collab/issues/190)) ([503e882](https://github.com/adobe/da-collab/commit/503e88239af4ac95cbaa50ea11af5971ed04a040))

## [1.7.6](https://github.com/adobe/da-collab/compare/v1.7.5...v1.7.6) (2026-08-07)


### Bug Fixes

* register conn defensively in handleWebSocketMessage to close awareness race ([#185](https://github.com/adobe/da-collab/issues/185)) ([2c16f77](https://github.com/adobe/da-collab/commit/2c16f77e6758a0848dfc08c898881dd88156dca4))

## [1.7.5](https://github.com/adobe/da-collab/compare/v1.7.4...v1.7.5) (2026-08-05)


### Bug Fixes

* **deps:** update external fixes ([#115](https://github.com/adobe/da-collab/issues/115)) ([5515352](https://github.com/adobe/da-collab/commit/55153528cac3f94c085dc7244c3d1bea127ffd97))

## [1.7.4](https://github.com/adobe/da-collab/compare/v1.7.3...v1.7.4) (2026-06-26)


### Bug Fixes

* **docroom:** await all closeConns in invalidateFromAdmin to close race window ([#178](https://github.com/adobe/da-collab/issues/178)) ([7405cb1](https://github.com/adobe/da-collab/commit/7405cb179a50f2a6d5a20462f50410f72a174154))

## [1.7.3](https://github.com/adobe/da-collab/compare/v1.7.2...v1.7.3) (2026-06-18)


### Bug Fixes

* **docroom:** demote 401/403 from da-admin to non-error logs ([#175](https://github.com/adobe/da-collab/issues/175)) ([780f36d](https://github.com/adobe/da-collab/commit/780f36d65a37d24bbf7eaae70427a4a672ac7a40))
* **docroom:** guard lastsync writes against DO 128 KiB value cap ([#174](https://github.com/adobe/da-collab/issues/174)) ([0cf15e3](https://github.com/adobe/da-collab/commit/0cf15e3583d85e65de7d5440d6b8ddee15a49598))

## [1.7.2](https://github.com/adobe/da-collab/compare/v1.7.1...v1.7.2) (2026-06-16)


### Bug Fixes

* prevent bindState hang and auto-repair stale CF storage ([#173](https://github.com/adobe/da-collab/issues/173)) ([b29f7dd](https://github.com/adobe/da-collab/commit/b29f7ddfb7d83f287b425d0777bd8aee8ccc444c))

## [1.7.1](https://github.com/adobe/da-collab/compare/v1.7.0...v1.7.1) (2026-06-15)


### Bug Fixes

* Durable Object best practices — all 9 fixes ([#172](https://github.com/adobe/da-collab/issues/172)) ([0ac4fac](https://github.com/adobe/da-collab/commit/0ac4fac3a453c5d9e37150e3ed67b60ac6c223f1))

# [1.7.0](https://github.com/adobe/da-collab/compare/v1.6.0...v1.7.0) (2026-06-08)


### Features

* support Helix backend ([#160](https://github.com/adobe/da-collab/issues/160)) ([b62a603](https://github.com/adobe/da-collab/commit/b62a603786cd84d8e0cec2b1c40213857f7d8c27))

# [1.6.0](https://github.com/adobe/da-collab/compare/v1.5.3...v1.6.0) (2026-05-21)


### Features

* **dep:** replace lodash with a local debounce utility ([#158](https://github.com/adobe/da-collab/issues/158)) ([6131311](https://github.com/adobe/da-collab/commit/6131311d9796dc7697c4b20b778f3304c67c7c09))

## [1.5.3](https://github.com/adobe/da-collab/compare/v1.5.2...v1.5.3) (2026-05-20)


### Bug Fixes

* **edge,shareddoc:** ws auth close via message listener + flush save deadlock ([#157](https://github.com/adobe/da-collab/issues/157)) ([ed718ee](https://github.com/adobe/da-collab/commit/ed718ee1a57a681821722fd27610b75fd2437829))


### Reverts

* remove wsAuthFailureResponse ([#149](https://github.com/adobe/da-collab/issues/149)) ([#156](https://github.com/adobe/da-collab/issues/156)) ([cf6ad46](https://github.com/adobe/da-collab/commit/cf6ad462fc5ab68f6936aca1a8fd9c37330c6c3b))

## [1.5.2](https://github.com/adobe/da-collab/compare/v1.5.1...v1.5.2) (2026-05-19)


### Bug Fixes

* **edge:** send() before close() to prevent CF runtime exception ([38f8b90](https://github.com/adobe/da-collab/commit/38f8b907ccf65499dae120449c74aace488c6816))

## [1.5.1](https://github.com/adobe/da-collab/compare/v1.5.0...v1.5.1) (2026-05-19)


### Bug Fixes

* **edge:** suppress CF "Network connection lost." exceptions on WS auth failures ([#155](https://github.com/adobe/da-collab/issues/155)) ([d7b5b59](https://github.com/adobe/da-collab/commit/d7b5b595310c78ba7f7665a1982d000981ab5847))

# [1.5.0](https://github.com/adobe/da-collab/compare/v1.4.2...v1.5.0) (2026-05-19)


### Bug Fixes

* preserve pending Yjs changes across DO evictions via lastsync CF storage marker ([#153](https://github.com/adobe/da-collab/issues/153)) ([defb16c](https://github.com/adobe/da-collab/commit/defb16c3479b8b703b49c8962ceb83c4bfe5b8f0))


### Features

* adopt Cloudflare WebSocket Hibernation API ([#137](https://github.com/adobe/da-collab/issues/137)) ([61e6000](https://github.com/adobe/da-collab/commit/61e6000db0bd101a45bac63c95dc8505008bbad3))
* WebSocket flush protocol for force-save before Preview/Publish ([#152](https://github.com/adobe/da-collab/issues/152)) ([8bf0ff4](https://github.com/adobe/da-collab/commit/8bf0ff4b391de25fb031ce823497bea074d8818e))

## [1.4.2](https://github.com/adobe/da-collab/compare/v1.4.1...v1.4.2) (2026-05-15)


### Bug Fixes

* **edge:** signal WebSocket auth failures with custom close codes ([#149](https://github.com/adobe/da-collab/issues/149)) ([5b192a9](https://github.com/adobe/da-collab/commit/5b192a9f730702c5cbd247ff7c21506cd63a381d))

## [1.4.1](https://github.com/adobe/da-collab/compare/v1.4.0...v1.4.1) (2026-05-13)


### Bug Fixes

* **docroom:** include docName in da-admin restore failure log ([#146](https://github.com/adobe/da-collab/issues/146)) ([779963d](https://github.com/adobe/da-collab/commit/779963d7adc278c4594a0674d3162768737d808c))

# [1.4.0](https://github.com/adobe/da-collab/compare/v1.3.0...v1.4.0) (2026-05-13)


### Features

* flush pending save on last WebSocket connection close ([#148](https://github.com/adobe/da-collab/issues/148)) ([27b5fc0](https://github.com/adobe/da-collab/commit/27b5fc0b3151c9e783bcefdc85818c7135272264))

# [1.3.0](https://github.com/adobe/da-collab/compare/v1.2.7...v1.3.0) (2026-05-13)


### Features

* add targeted session logging to diagnose content-loss ([#147](https://github.com/adobe/da-collab/issues/147)) ([f96ce19](https://github.com/adobe/da-collab/commit/f96ce19bc39af7916726e5c74e1af58022a01e4b))

## [1.2.7](https://github.com/adobe/da-collab/compare/v1.2.6...v1.2.7) (2026-05-13)


### Bug Fixes

* guard persistence.put against empty-stub overwrites (COR-31) ([#142](https://github.com/adobe/da-collab/issues/142)) ([037976a](https://github.com/adobe/da-collab/commit/037976ac47fcf6a82dca747bd59f2b555c525486))

## [1.2.6](https://github.com/adobe/da-collab/compare/v1.2.5...v1.2.6) (2026-05-12)


### Bug Fixes

* **docroom:** include docName in update-failure log ([#143](https://github.com/adobe/da-collab/issues/143)) ([0c130c5](https://github.com/adobe/da-collab/commit/0c130c5b6040088c1999b8f987e9bdbf2f38a539))

## [1.2.5](https://github.com/adobe/da-collab/compare/v1.2.4...v1.2.5) (2026-05-11)


### Bug Fixes

* guard debounced save against concurrent PUT calls ([#140](https://github.com/adobe/da-collab/issues/140)) ([3eba8af](https://github.com/adobe/da-collab/commit/3eba8af5e819525bd4809e82c6939a7189e259d2))

## [1.2.4](https://github.com/adobe/da-collab/compare/v1.2.3...v1.2.4) (2026-05-05)


### Bug Fixes

* demote expected platform events to info and eliminate unknown worker outcomes ([#135](https://github.com/adobe/da-collab/issues/135)) ([f72ff4b](https://github.com/adobe/da-collab/commit/f72ff4b33e6092863236672bb1d894022300f96e))

## [1.2.3](https://github.com/adobe/da-collab/compare/v1.2.2...v1.2.3) (2026-05-05)


### Bug Fixes

* avoid storage.deleteAll() in storeState to prevent Cloudflare DO reset bug ([#133](https://github.com/adobe/da-collab/issues/133)) ([4ebbddc](https://github.com/adobe/da-collab/commit/4ebbddc51048109ceb96e212d1d9397cdd9787ee))

## [1.2.2](https://github.com/adobe/da-collab/compare/v1.2.1...v1.2.2) (2026-05-05)


### Bug Fixes

* skip stale da-admin reload when client pushes Y.js state after reconnect ([#136](https://github.com/adobe/da-collab/issues/136)) ([a8ddc23](https://github.com/adobe/da-collab/commit/a8ddc23256f91e8e020b6d34ca5fdd6e39c37f45))

## [1.2.1](https://github.com/adobe/da-collab/compare/v1.2.0...v1.2.1) (2026-04-30)


### Bug Fixes

* propagate HTTP status from persistence.get through DocRoom.fetch response ([#134](https://github.com/adobe/da-collab/issues/134)) ([eac219d](https://github.com/adobe/da-collab/commit/eac219d553991b8de7e9ae2812a7508173a028f2))

# [1.2.0](https://github.com/adobe/da-collab/compare/v1.1.2...v1.2.0) (2026-02-26)


### Features

* collab for sheets release ([#130](https://github.com/adobe/da-collab/issues/130)) ([2d79326](https://github.com/adobe/da-collab/commit/2d7932670176611bdfcbfcb6370fc8de12864d8b))

## [1.1.2](https://github.com/adobe/da-collab/compare/v1.1.1...v1.1.2) (2026-02-18)


### Bug Fixes

* Update to da-parser 1.1.1 to fix alt and title encoding ([#128](https://github.com/adobe/da-collab/issues/128)) ([5cabe4b](https://github.com/adobe/da-collab/commit/5cabe4b543e769d3aad0da3c12d6a823eec8bd7d))

## [1.1.1](https://github.com/adobe/da-collab/compare/v1.1.0...v1.1.1) (2026-02-05)


### Bug Fixes

* make issues writable ([c7568b0](https://github.com/adobe/da-collab/commit/c7568b07a6d2d83836c2e66ee6777c2e9a488d9d))

# [1.1.0](https://github.com/adobe/da-collab/compare/v1.0.3...v1.1.0) (2026-01-06)


### Features

* add support for header authentication ([#120](https://github.com/adobe/da-collab/issues/120)) ([73b8895](https://github.com/adobe/da-collab/commit/73b889550a7e7e7d0c66e6be7d7aba3e793724a5))

## [1.0.3](https://github.com/adobe/da-collab/compare/v1.0.2...v1.0.3) (2025-12-09)


### Bug Fixes

* remove doc from cache if error ([#118](https://github.com/adobe/da-collab/issues/118)) ([911e81e](https://github.com/adobe/da-collab/commit/911e81e47d4e79075fb4e502dec4763eebe7df37))

## [1.0.2](https://github.com/adobe/da-collab/compare/v1.0.1...v1.0.2) (2025-12-08)


### Bug Fixes

* deploy to prod ([088a3d7](https://github.com/adobe/da-collab/commit/088a3d7bb1d9337b4a36d2f2fa34e738e407edbd))

## [1.0.1](https://github.com/adobe/da-collab/compare/v1.0.0...v1.0.1) (2025-12-08)


### Bug Fixes

* bindings ([e7a2baa](https://github.com/adobe/da-collab/commit/e7a2baa46494a817ff53241e567119091fcd4ed7))

# 1.0.0 (2025-12-08)


### Bug Fixes

* add check for shared secret ([#108](https://github.com/adobe/da-collab/issues/108)) ([a79731f](https://github.com/adobe/da-collab/commit/a79731f45439376ead2fc4710491d5d955727c2d))
* add span to known HTML tags ([#101](https://github.com/adobe/da-collab/issues/101)) ([fbf016d](https://github.com/adobe/da-collab/commit/fbf016d89ec041c5102c3dadaebdf3676501f37b))
* do not empty document if error ([#90](https://github.com/adobe/da-collab/issues/90)) ([a406add](https://github.com/adobe/da-collab/commit/a406adde80b78473be6e4484b9b0bf4a45b0b471))
* encode HTML brackets ([#100](https://github.com/adobe/da-collab/issues/100)) ([6c5b5fd](https://github.com/adobe/da-collab/commit/6c5b5fd1abca1a77a91d4db0220b722ca4645cd2))
* encode HTML brackets ([#74](https://github.com/adobe/da-collab/issues/74)) ([015163e](https://github.com/adobe/da-collab/commit/015163efd579c96490461d53a18b312adf1ab08d))
* keep content if no main found in html ([#85](https://github.com/adobe/da-collab/issues/85)) ([9fd25ac](https://github.com/adobe/da-collab/commit/9fd25ac890efedd9785e14e20043f3655a749f0e))
* null doc crashes aem2doc ([#84](https://github.com/adobe/da-collab/issues/84)) ([6197114](https://github.com/adobe/da-collab/commit/6197114c798ced86d1fd891e75001a3bede38570))
* ommit stacktraces in error map for non-dev ([#110](https://github.com/adobe/da-collab/issues/110)) ([1f896ac](https://github.com/adobe/da-collab/commit/1f896ac8aadd075566a593a1ab4d8a9d02dc78fe))
* remove html comments ([#68](https://github.com/adobe/da-collab/issues/68)) ([cf05aae](https://github.com/adobe/da-collab/commit/cf05aae98d5aa84e804b9603df979b7df47c7acf))
* trigger release ([ca061d4](https://github.com/adobe/da-collab/commit/ca061d43da27bea31d42bb7c8373cf7a441c113a))


### Features

* disable stack traces on production ([#109](https://github.com/adobe/da-collab/issues/109)) ([79c40bd](https://github.com/adobe/da-collab/commit/79c40bd2974233ab9f098e15bdf162da14a5a893))
* Prevent implicit document creation via If-Match header ([#105](https://github.com/adobe/da-collab/issues/105)) ([b33ae65](https://github.com/adobe/da-collab/commit/b33ae65311ea1ad1df394fc6f04cb3f14f387fc9))

# 1.0.0 (2025-12-08)


### Bug Fixes

* add check for shared secret ([#108](https://github.com/adobe/da-collab/issues/108)) ([a79731f](https://github.com/adobe/da-collab/commit/a79731f45439376ead2fc4710491d5d955727c2d))
* add span to known HTML tags ([#101](https://github.com/adobe/da-collab/issues/101)) ([fbf016d](https://github.com/adobe/da-collab/commit/fbf016d89ec041c5102c3dadaebdf3676501f37b))
* do not empty document if error ([#90](https://github.com/adobe/da-collab/issues/90)) ([a406add](https://github.com/adobe/da-collab/commit/a406adde80b78473be6e4484b9b0bf4a45b0b471))
* encode HTML brackets ([#100](https://github.com/adobe/da-collab/issues/100)) ([6c5b5fd](https://github.com/adobe/da-collab/commit/6c5b5fd1abca1a77a91d4db0220b722ca4645cd2))
* encode HTML brackets ([#74](https://github.com/adobe/da-collab/issues/74)) ([015163e](https://github.com/adobe/da-collab/commit/015163efd579c96490461d53a18b312adf1ab08d))
* keep content if no main found in html ([#85](https://github.com/adobe/da-collab/issues/85)) ([9fd25ac](https://github.com/adobe/da-collab/commit/9fd25ac890efedd9785e14e20043f3655a749f0e))
* null doc crashes aem2doc ([#84](https://github.com/adobe/da-collab/issues/84)) ([6197114](https://github.com/adobe/da-collab/commit/6197114c798ced86d1fd891e75001a3bede38570))
* ommit stacktraces in error map for non-dev ([#110](https://github.com/adobe/da-collab/issues/110)) ([1f896ac](https://github.com/adobe/da-collab/commit/1f896ac8aadd075566a593a1ab4d8a9d02dc78fe))
* remove html comments ([#68](https://github.com/adobe/da-collab/issues/68)) ([cf05aae](https://github.com/adobe/da-collab/commit/cf05aae98d5aa84e804b9603df979b7df47c7acf))


### Features

* disable stack traces on production ([#109](https://github.com/adobe/da-collab/issues/109)) ([79c40bd](https://github.com/adobe/da-collab/commit/79c40bd2974233ab9f098e15bdf162da14a5a893))
* Prevent implicit document creation via If-Match header ([#105](https://github.com/adobe/da-collab/issues/105)) ([b33ae65](https://github.com/adobe/da-collab/commit/b33ae65311ea1ad1df394fc6f04cb3f14f387fc9))
