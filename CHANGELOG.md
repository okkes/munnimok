# Changelog

## [5.48.1](https://github.com/okkes/munnimok/compare/v5.48.0...v5.48.1) (2026-12-30)


### 🐞 Bug Fixes

* **web:** a payment added to a shared event keeps its claim while another pass is under way ([e3e8471](https://github.com/okkes/munnimok/commit/e3e847183b4646c489593d3f9e44c0399687294f))
* **web:** a payment added to a shared event keeps its claim while another pass is under way ([76012d7](https://github.com/okkes/munnimok/commit/76012d7c21103be2ebe5597c519d34b942e29795))

## [5.48.0](https://github.com/okkes/munnimok/compare/v5.47.0...v5.48.0) (2026-12-30)


### ✨ Features

* a space keeps each main category it switched off on its own, so what two devices change both stands ([153ef0f](https://github.com/okkes/munnimok/commit/153ef0f44be98b28ffde222b6610526c3b139d81)), refs [#865](https://github.com/okkes/munnimok/issues/865)
* a space keeps what its people file a receipt line under ([82d2b9f](https://github.com/okkes/munnimok/commit/82d2b9f4ca447abb226a24bbe2cf7e7a202fe410)), refs [#858](https://github.com/okkes/munnimok/issues/858)
* **admin:** the bank connections page shows how each shop's runs over older receipts ended ([ea1dc88](https://github.com/okkes/munnimok/commit/ea1dc88cbb07553ede7014d47626347ae8c2161a)), refs [#838](https://github.com/okkes/munnimok/issues/838)
* **api:** a change asked again under its key is answered, not done a second time ([24b80c8](https://github.com/okkes/munnimok/commit/24b80c8ba8ed4c61bc3178aac697ec80adbbf21e)), refs [#844](https://github.com/okkes/munnimok/issues/844)
* **api:** a photo read that is asked again is answered from the first read ([788b836](https://github.com/okkes/munnimok/commit/788b836731cc2479a71a992da7f3178a91b9ec73)), refs [#866](https://github.com/okkes/munnimok/issues/866)
* **api:** a scheduled fetch munni's own side broke off is tried again, and is never the bank's failure ([aedcbfe](https://github.com/okkes/munnimok/commit/aedcbfe5ae8721637dc5983c73de601f59e3dd8b)), refs [#847](https://github.com/okkes/munnimok/issues/847)
* **api:** a shop's older receipts go on at the next sync after munni broke them off, and how runs end is counted ([2e6dc39](https://github.com/okkes/munnimok/commit/2e6dc39ecba6cbea6ff58ce73da64e4c947ef522)), refs [#838](https://github.com/okkes/munnimok/issues/838)
* **api:** a space made after a backup is made again by its owner only ([db87a1d](https://github.com/okkes/munnimok/commit/db87a1de35735dd99a47382cf3b03327cf251ef4)), refs [#829](https://github.com/okkes/munnimok/issues/829)
* **api:** apps can read whether who has access was taken over after a restore ([2b5c5f5](https://github.com/okkes/munnimok/commit/2b5c5f52d0e2d7896a5a40082d55cbae2ccae257)), refs [#829](https://github.com/okkes/munnimok/issues/829)
* **api:** room for the outcome of a keyed request, a fetch's retries and the counts of history runs ([5537495](https://github.com/okkes/munnimok/commit/5537495c1758912aaa1bf8acb0528729d649d5bc)), refs [#844](https://github.com/okkes/munnimok/issues/844)
* **api:** the rule for who has access after a backup is put back: who lost it since stays without it ([00385f2](https://github.com/okkes/munnimok/commit/00385f28fa16dd18f3572d448048275f9001847b)), refs [#829](https://github.com/okkes/munnimok/issues/829)
* **api:** who lost access since a backup was made stays without it when the backup is put back ([875a1cf](https://github.com/okkes/munnimok/commit/875a1cfeab9521f96b37f1a0a0727f0702cc69f3)), refs [#829](https://github.com/okkes/munnimok/issues/829)
* **connector:** a finished result handed over twice is acknowledged twice, and leases survive a standstill ([dbea7e5](https://github.com/okkes/munnimok/commit/dbea7e570f1a17e2ed33478e7790211402b5d93d)), refs [#847](https://github.com/okkes/munnimok/issues/847)
* **connector:** an agent keeps a finished run's result until the control plane says it has it ([6a5475e](https://github.com/okkes/munnimok/commit/6a5475e8cf41b8e1fe152dbe36766a7027c71c16)), refs [#847](https://github.com/okkes/munnimok/issues/847)
* **infra:** a swap names the database it set aside beside the mark it leaves for the apps ([14c9cce](https://github.com/okkes/munnimok/commit/14c9cce77e36254040d1a4a49e9ff4619bb79f40)), refs [#829](https://github.com/okkes/munnimok/issues/829)
* **infra:** the NAS notes who was busy every half minute until the end of February ([c5973d4](https://github.com/okkes/munnimok/commit/c5973d4bdce6f3c1a8a25755089cccf44a335af7)), refs [#847](https://github.com/okkes/munnimok/issues/847)
* **infra:** the nightly backup's hour and the days kept are set in the wizard ([cb6ba83](https://github.com/okkes/munnimok/commit/cb6ba83021b9e1be5011176799cb6bb6ad65e937)), refs [#860](https://github.com/okkes/munnimok/issues/860)
* protocol 22, a space's picks are kept member by member and a receipt line's preference is a row ([88a6db8](https://github.com/okkes/munnimok/commit/88a6db88d8419f94e05f829e569779b917d7c24e)), refs [#865](https://github.com/okkes/munnimok/issues/865) [#858](https://github.com/okkes/munnimok/issues/858)
* safe to spend keeps each account it sums on its own, so what two devices tick both stands ([21faca5](https://github.com/okkes/munnimok/commit/21faca5b5baeb604772ae1bed24b24bb15897b43)), refs [#865](https://github.com/okkes/munnimok/issues/865)
* safe to spend keeps each set-aside on its own, so what two devices switch both stands ([6455b80](https://github.com/okkes/munnimok/commit/6455b80ba826d03dcd2a10be535efe873cdc0d89)), refs [#865](https://github.com/okkes/munnimok/issues/865)
* the balance band keeps each picked account on its own, so what two devices tick both stands ([bbfd921](https://github.com/okkes/munnimok/commit/bbfd9218689f0f487b0435add9d8a85dad549820)), refs [#865](https://github.com/okkes/munnimok/issues/865)
* the goals' pool keeps each savings account on its own, so what two devices tick both stands ([3fc76ce](https://github.com/okkes/munnimok/commit/3fc76ce7d42446ffbd16b7dcd964c326c70a949d)), refs [#865](https://github.com/okkes/munnimok/issues/865)
* the planning pool keeps each account on its own, so what two devices tick both stands ([df75ffe](https://github.com/okkes/munnimok/commit/df75ffe681c9daee3153a15804e58dcb8cda7dde)), refs [#865](https://github.com/okkes/munnimok/issues/865)
* **web:** a change kept while the server is away reads "Saved locally, waiting to sync" everywhere ([edf8a99](https://github.com/okkes/munnimok/commit/edf8a99dc5bb7ae1d2c92faee65de42e485b0bb7)), refs [#844](https://github.com/okkes/munnimok/issues/844)
* **web:** a change whose answer got lost is told apart from one that failed ([a5674cd](https://github.com/okkes/munnimok/commit/a5674cd73f0b791cfefdf77bb01bb46a11ab2740)), refs [#844](https://github.com/okkes/munnimok/issues/844)
* **web:** a corrected receipt line is suggested as the space filed it from then on ([e1e7e79](https://github.com/okkes/munnimok/commit/e1e7e7994492b5fecee40b7738531b71fa1ba32c)), refs [#858](https://github.com/okkes/munnimok/issues/858)
* **web:** a counterparty ask looks at the account, the direction and the category together ([1079c06](https://github.com/okkes/munnimok/commit/1079c060311670fe8cca92e1c0e90c555246b77a)), refs [#861](https://github.com/okkes/munnimok/issues/861)
* **web:** a photo is read once, also when its answer gets lost on the way ([ddbec52](https://github.com/okkes/munnimok/commit/ddbec526ba53eb4cb13095f075aff88200af2718)), refs [#866](https://github.com/okkes/munnimok/issues/866)
* **web:** after a restore the owner of a shared space is asked to check who has access, where the server could not carry that over ([6db7995](https://github.com/okkes/munnimok/commit/6db7995c238f8300df47980551cea1a1e9c50299)), refs [#829](https://github.com/okkes/munnimok/issues/829)
* **web:** an amount that can be read two ways says how it was read, or asks ([9b15602](https://github.com/okkes/munnimok/commit/9b156024174befce918f6f6de5984dc002c886bd)), refs [#843](https://github.com/okkes/munnimok/issues/843)
* **web:** changes that were never sent wait for the person's word after the server was set back on purpose ([1dec277](https://github.com/okkes/munnimok/commit/1dec277bb233e669b0cb193ec6ae9c1f9c267bbf)), refs [#829](https://github.com/okkes/munnimok/issues/829)
* **web:** munni says when it was munni, not the bank or shop, that could not do something ([5a67ff2](https://github.com/okkes/munnimok/commit/5a67ff278ce75dec703fa98b635c39e65b4b94ff)), refs [#847](https://github.com/okkes/munnimok/issues/847)
* **web:** the amount of a movement is changed from either side, and both sides follow in one save ([2e30a4c](https://github.com/okkes/munnimok/commit/2e30a4c90b96fb31cd999c3aab7444f79d860b4e)), refs [#862](https://github.com/okkes/munnimok/issues/862)
* **web:** the Sync page asks what to do with changes from before the server was set back ([7b56c18](https://github.com/okkes/munnimok/commit/7b56c186e4ee95a8dc1b6146fd85f60526f34130)), refs [#829](https://github.com/okkes/munnimok/issues/829)


### 🐞 Bug Fixes

* **api:** a retry that has to wait for the bank's next day leaves the schedule at its hourly pace ([fddcf98](https://github.com/okkes/munnimok/commit/fddcf98fa7a3e9d75fb39acb2762654007f52fa1)), refs [#847](https://github.com/okkes/munnimok/issues/847)
* **connector:** an agent lost in the middle of a fetch ends the run, not the person's sign-in ([e0c53a6](https://github.com/okkes/munnimok/commit/e0c53a622bffe9d346f9eae0f0f16cf1fbed36b3)), refs [#847](https://github.com/okkes/munnimok/issues/847)
* **infra:** a backup somebody asks for no longer takes the night's place ([cd2ea29](https://github.com/okkes/munnimok/commit/cd2ea29bb5512f60c2a6306a96a5402e0491cdb5)), refs [#870](https://github.com/okkes/munnimok/issues/870)
* **infra:** a job that reaches its limit says whether the NAS failed or it could not confirm ([a717bc9](https://github.com/okkes/munnimok/commit/a717bc96c13560cfd6366a14619104b964b0c3a9)), refs [#851](https://github.com/okkes/munnimok/issues/851)
* **infra:** a throwaway database server is asked on its address before anything is restored into it ([aec8efd](https://github.com/okkes/munnimok/commit/aec8efd60efbb7c795cb21a4e625e0581fe989ca))
* **infra:** a throwaway database server is asked on its address before anything is restored into it ([3c8aa30](https://github.com/okkes/munnimok/commit/3c8aa3076c5e35f892f2195e895bd16b2988a3fb)), refs [#850](https://github.com/okkes/munnimok/issues/850)
* **infra:** the line under Save goes when a backup field is changed after it ([632c897](https://github.com/okkes/munnimok/commit/632c89765b25edaeab8ebb382974f3c8ed2a8d54)), refs [#860](https://github.com/okkes/munnimok/issues/860)
* **web:** a "no" in the receipt walk that was not stored says so ([ffef07f](https://github.com/okkes/munnimok/commit/ffef07f0fcaacc390b566d88b36bd727fb5763ea))
* **web:** a connection's name is held like every field that saves by itself ([4bf4264](https://github.com/okkes/munnimok/commit/4bf42642345e08d0ef53b9e599572054837f4d0f)), refs [#842](https://github.com/okkes/munnimok/issues/842)
* **web:** a counterparty set on another device meanwhile is kept or asked about when a category is confirmed ([ae8c134](https://github.com/okkes/munnimok/commit/ae8c134a3cd391a9367601572b2e9ae7aa874b01)), refs [#834](https://github.com/okkes/munnimok/issues/834)
* **web:** a field that saves by itself is never left with its text lost ([91d9e79](https://github.com/okkes/munnimok/commit/91d9e79c722831e81e93af93bb3baf6dbabbb024)), refs [#842](https://github.com/okkes/munnimok/issues/842)
* **web:** a graph's accounts line is drawn once the accounts are known, so it is never empty first ([abcc4bc](https://github.com/okkes/munnimok/commit/abcc4bc25463d545d762bc28080edfcd7b0d7b29))
* **web:** a later change to a row the server does not have waits with that row, not on its own ([9c27c8a](https://github.com/okkes/munnimok/commit/9c27c8a7a4805c0252189c94bd308ae00e188d6b)), refs [#829](https://github.com/okkes/munnimok/issues/829)
* **web:** a merge takes every row without a twin along, munni's own entries included ([5198b44](https://github.com/okkes/munnimok/commit/5198b446b9bb6136842234a3a19e0375ecda24aa)), refs [#864](https://github.com/okkes/munnimok/issues/864)
* **web:** a payment names the account of another space, by its number and by hand, whatever each space files it as ([bfd2f66](https://github.com/okkes/munnimok/commit/bfd2f66398d356b24b65668446ac2369091d63a5)), refs [#857](https://github.com/okkes/munnimok/issues/857)
* **web:** a payment with reimbursements linked to it keeps its direction, on either side of them ([5ebcf81](https://github.com/okkes/munnimok/commit/5ebcf81551839c1b0f13e5e81fce016905fb186b)), refs [#863](https://github.com/okkes/munnimok/issues/863)
* **web:** a person's own marks have a name among the changes held after a rollback ([3f84c5e](https://github.com/okkes/munnimok/commit/3f84c5e0544f6841bbc89c23b31e7bc64a0f577b))
* **web:** a price per piece keeps the decimals it is quoted with ([502ed65](https://github.com/okkes/munnimok/commit/502ed65d1d45fa87feb9649918152e67013cde9b)), refs [#823](https://github.com/okkes/munnimok/issues/823)
* **web:** a row that is picked is pressed as a whole and at least 44 px high ([dfa9a20](https://github.com/okkes/munnimok/commit/dfa9a20241aabd3532cb1f21efd537020df1f145)), refs [#856](https://github.com/okkes/munnimok/issues/856)
* **web:** a share or an import whose answer got lost says it could not be confirmed ([f1c5896](https://github.com/okkes/munnimok/commit/f1c58961549449cce2a2b862c0270fcf1ea33fa8)), refs [#844](https://github.com/okkes/munnimok/issues/844)
* **web:** a space deleted before the backup leaves a device that was away since then ([ac4c121](https://github.com/okkes/munnimok/commit/ac4c12132c9269fecce9928bf0438099eb94ad0e)), refs [#829](https://github.com/okkes/munnimok/issues/829)
* **web:** a split says what became of a change, and looks at the event before it repeats one ([0467ce1](https://github.com/okkes/munnimok/commit/0467ce118993aaee19577d5c307ae94004553db9)), refs [#844](https://github.com/okkes/munnimok/issues/844)
* **web:** an account under Home's balance is picked by its whole row, at a finger's height ([befa304](https://github.com/okkes/munnimok/commit/befa304f11dad27a571f0e9c6854c45df1b9687f))
* **web:** attaching, detaching and joining a split no longer say "failed" of an answer that got lost ([b5140c7](https://github.com/okkes/munnimok/commit/b5140c7545e628e16392531f85c32a54974e3ec4)), refs [#844](https://github.com/okkes/munnimok/issues/844)
* **web:** devices, connection sync, an account's source and deleting an account say when an answer got lost ([e35eadf](https://github.com/okkes/munnimok/commit/e35eadf5919e289c86bc1cc761c5b69af68ba07e)), refs [#844](https://github.com/okkes/munnimok/issues/844)
* **web:** friends, invitations and members say what became of a change, and look before they repeat it ([9b7efcb](https://github.com/okkes/munnimok/commit/9b7efcb697c23158901d24353f889476dd101319)), refs [#844](https://github.com/okkes/munnimok/issues/844)
* **web:** interest, fees and a dividend turn into nothing by themselves when their payment is turned around ([7c3630b](https://github.com/okkes/munnimok/commit/7c3630bbff1a660f2a7189c71ba05f908d239ea3)), refs [#843](https://github.com/okkes/munnimok/issues/843)
* **web:** what is over stays as readable as what is live ([b1aa931](https://github.com/okkes/munnimok/commit/b1aa931e3f225b7639890f1b550abc4a2bf117c0)), refs [#835](https://github.com/okkes/munnimok/issues/835)
* **web:** zero is taken where it is a value: a budget set to nothing, a worthless holding ([404a2c0](https://github.com/okkes/munnimok/commit/404a2c04aad1ee2d9021a09a53e10b580ae98442)), refs [#843](https://github.com/okkes/munnimok/issues/843)

## [5.47.0](https://github.com/okkes/munnimok/compare/v5.46.0...v5.47.0) (2026-12-29)


### ✨ Features

* **admin:** the receipt-reading page takes the price of the model in use ([69b2348](https://github.com/okkes/munnimok/commit/69b2348731a96c588a8f701c3adf79de5b4968f6)), refs [#858](https://github.com/okkes/munnimok/issues/858)
* **api,connector:** a request that cannot reach the database is answered "later", and health goes on answering ([961d065](https://github.com/okkes/munnimok/commit/961d0650483150239bcc6c627c44e80e23f07066)), refs [#847](https://github.com/okkes/munnimok/issues/847)
* **api,connector:** a round that cannot reach the database is told once when it lasts, not at every try ([1a3629b](https://github.com/okkes/munnimok/commit/1a3629ba40fc2894fac55ad84abc42a6e5ab0379)), refs [#847](https://github.com/okkes/munnimok/issues/847)
* **api:** a read of a receipt's lines carries the device's own id and is made once ([8eeba6c](https://github.com/okkes/munnimok/commit/8eeba6c5b1d3ffb1c587c5e8170dec06acbc43af)), refs [#858](https://github.com/okkes/munnimok/issues/858)
* **api:** a shop's first fetch brings the last thirty days and the older receipts follow by themselves ([d3f0895](https://github.com/okkes/munnimok/commit/d3f08955ec687da5dacb0a45ff69bc03a5d8a375)), refs [#838](https://github.com/okkes/munnimok/issues/838)
* **api:** the app can ask how many reads a person has left and what one costs ([83b5035](https://github.com/okkes/munnimok/commit/83b5035683cc6d27d6ee74e71886a7284db5302b)), refs [#858](https://github.com/okkes/munnimok/issues/858)
* **connector:** older records of a new connection are read in steps that follow each other by themselves ([6d83291](https://github.com/okkes/munnimok/commit/6d832916bcdc578483ad6106badbdcbb4e3167e0)), refs [#838](https://github.com/okkes/munnimok/issues/838)
* **infra:** a night can be put back on a server made anew ([678eb40](https://github.com/okkes/munnimok/commit/678eb4055800c6220a39fabb4cac0456a2be6d33))
* **infra:** a swap restore has a limit of its own, and a rehearsal measures it ([e9c73d8](https://github.com/okkes/munnimok/commit/e9c73d8474d6c886a0ee0a905fa3eebb05d27cfe)), refs [#850](https://github.com/okkes/munnimok/issues/850)
* **infra:** the NAS says what it is doing, and a deploy waits its turn ([54e8e1e](https://github.com/okkes/munnimok/commit/54e8e1ed270846e1b74219571c5d9e386fe0340d)), refs [#851](https://github.com/okkes/munnimok/issues/851)
* **infra:** the NAS's record names the five programs that hold the most memory ([e7e8887](https://github.com/okkes/munnimok/commit/e7e8887b266b4de2be32e7375f421f7a916cc81a)), refs [#847](https://github.com/okkes/munnimok/issues/847)
* **infra:** the poller keeps a week of what the NAS had to carry ([d4b7c97](https://github.com/okkes/munnimok/commit/d4b7c979bbbaaded8df57859626a4b150d142097)), refs [#847](https://github.com/okkes/munnimok/issues/847)
* **lab:** the jobs list knows a new connection's runs for older records ([6a4bdfa](https://github.com/okkes/munnimok/commit/6a4bdfaf619d0e3202f0b66fb86b0c2847676d48)), refs [#838](https://github.com/okkes/munnimok/issues/838)
* protocol 21, a graph's ticks are rows and fields of their own ([462c388](https://github.com/okkes/munnimok/commit/462c388d9aa08ac720c50d57d6a573654d35f24c)), refs [#841](https://github.com/okkes/munnimok/issues/841)
* ticks made in one graph on two devices all stand ([36251a8](https://github.com/okkes/munnimok/commit/36251a88c93338e09d44cf45179459c11b96d068)), refs [#841](https://github.com/okkes/munnimok/issues/841)
* **web:** a read whose answer got lost is asked for again, not read again ([6ddd62c](https://github.com/okkes/munnimok/commit/6ddd62c7f20dc50ebd7eabca7ef9e1a42b563985)), refs [#858](https://github.com/okkes/munnimok/issues/858)
* **web:** a set of ticks can be kept member by member ([e43254d](https://github.com/okkes/munnimok/commit/e43254d82f54a3391076de374e05093cca626fad)), refs [#841](https://github.com/okkes/munnimok/issues/841)
* **web:** a shop's card tells how far back its older receipts are in ([d4cd69c](https://github.com/okkes/munnimok/commit/d4cd69cdd43e43919f0f9e12317077bf78f6e2f2)), refs [#838](https://github.com/okkes/munnimok/issues/838)
* **web:** all due receipts are categorised in one go, in the background ([328fab2](https://github.com/okkes/munnimok/commit/328fab2485a3982290a6bf7be4ec7c10591b90f4)), refs [#858](https://github.com/okkes/munnimok/issues/858)
* **web:** one way for a form to save: it closes once the write is on the device, and says so when it is not ([ce602dd](https://github.com/okkes/munnimok/commit/ce602dd004228b6f619562bbad425fafbef917fe)), refs [#842](https://github.com/okkes/munnimok/issues/842)


### 🐞 Bug Fixes

* **api,connector:** a database that stops answering is an outage too, and health answers beside it ([435869a](https://github.com/okkes/munnimok/commit/435869a957b19e663a448b99b92c42cb0601a0ca)), refs [#847](https://github.com/okkes/munnimok/issues/847)
* **api,connector:** the outage line names a request's method from a fixed list ([96ec67f](https://github.com/okkes/munnimok/commit/96ec67f73db0ecf39e2a4aa80fe6b84822f453a8)), refs [#847](https://github.com/okkes/munnimok/issues/847)
* **api:** an account deletion that the database drops out of is answered as taken up ([12e548f](https://github.com/okkes/munnimok/commit/12e548f3bd26565208681ec08d66de2a5465765e)), refs [#847](https://github.com/okkes/munnimok/issues/847)
* **connector:** an agent keeps offering a finished run's result for a quarter of a minute ([74b6881](https://github.com/okkes/munnimok/commit/74b688175aefdcdad621e5893d98ba51c264e2aa)), refs [#847](https://github.com/okkes/munnimok/issues/847)
* **connector:** every run of a session goes on the newest sign-in material ([a726cd5](https://github.com/okkes/munnimok/commit/a726cd52fec83d15f07c04abdadd21b47af3b9f5)), refs [#838](https://github.com/okkes/munnimok/issues/838)
* **infra:** a restore check gives its throwaway server the night's roles first ([b41aa2b](https://github.com/okkes/munnimok/commit/b41aa2bd32b0ee1e094af4257dc6008e9e1ba7a4)), refs [#849](https://github.com/okkes/munnimok/issues/849)
* **infra:** the backups' restore drill fits its limit and a check knows the stack's roles ([a892c0c](https://github.com/okkes/munnimok/commit/a892c0c473007450070be005616f789bcb5991ad))
* **infra:** the restore drill's throwaway server waits for no disk ([03b7ff8](https://github.com/okkes/munnimok/commit/03b7ff83e707dfabfe2ac6da7df618681dbeab35)), refs [#848](https://github.com/okkes/munnimok/issues/848)
* **infra:** the wizard's strip speaks only of what somebody saved, and says the backup plan in words ([f48e980](https://github.com/okkes/munnimok/commit/f48e9804b6a6a18b73783e82c26a40977b4d3dca)), refs [#860](https://github.com/okkes/munnimok/issues/860)
* **web:** a category suggested for the other direction becomes its other half and nothing else ([abe0f4c](https://github.com/okkes/munnimok/commit/abe0f4c7dc00b6017d4605aaaecc630022e97708)), refs [#843](https://github.com/okkes/munnimok/issues/843)
* **web:** a category, a space, its settings and the Home choices say so when the device could not store them ([50eedf2](https://github.com/okkes/munnimok/commit/50eedf2b44058bbf2d32e350348319a43c04c280)), refs [#842](https://github.com/okkes/munnimok/issues/842)
* **web:** a counterparty's missing entry is made from the typed amount, wherever it is typed ([228d5e3](https://github.com/okkes/munnimok/commit/228d5e36e3f028117cc8cd7cb34664be160dc58f)), refs [#840](https://github.com/okkes/munnimok/issues/840)
* **web:** a friend, member, device or computer change that did not go through says so where it was pressed ([553b549](https://github.com/okkes/munnimok/commit/553b549f2f093d7ca9c9e73810654615bf30809b)), refs [#844](https://github.com/okkes/munnimok/issues/844)
* **web:** a graph in Trends that the device could not store stays in its editor, which says so ([b592432](https://github.com/okkes/munnimok/commit/b592432404edef4ddabf9c8104419d307fc41a50)), refs [#842](https://github.com/okkes/munnimok/issues/842)
* **web:** a list no longer jumps while its search rides along ([0559bec](https://github.com/okkes/munnimok/commit/0559bec3a3aebe165d1f4e51a2aa9caccb602643)), refs [#859](https://github.com/okkes/munnimok/issues/859)
* **web:** a missed look at a shop's sign-in or a running fetch does not end it ([ba2a308](https://github.com/okkes/munnimok/commit/ba2a308448455134037cbd121a533beb9def99fd)), refs [#844](https://github.com/okkes/munnimok/issues/844)
* **web:** a movement repeated on similar rows reaches only rows on the same kind of account ([9503043](https://github.com/okkes/munnimok/commit/950304328eab3e86b950fa190c8e4a1c54e681d1)), refs [#857](https://github.com/okkes/munnimok/issues/857)
* **web:** a payment edited from another space is changed where it is kept ([a1afde1](https://github.com/okkes/munnimok/commit/a1afde18d136630bd78980e1cce4f0eb6fb7e2e0)), refs [#839](https://github.com/okkes/munnimok/issues/839)
* **web:** a payment on a savings account can name nearly any account as its other side ([18715e1](https://github.com/okkes/munnimok/commit/18715e1211a682f5f3fe695e843e57f056398875)), refs [#857](https://github.com/okkes/munnimok/issues/857)
* **web:** a payment turned around is filed as its new direction allows ([d569f9c](https://github.com/okkes/munnimok/commit/d569f9c44d31d021d1d1790eab136333ac321107)), refs [#843](https://github.com/okkes/munnimok/issues/843)
* **web:** a payment's title, note, categories, split and links say so when the device could not store them ([9ea9c01](https://github.com/okkes/munnimok/commit/9ea9c01eed7f0d0544fee25ef111b4992b419f8d)), refs [#842](https://github.com/okkes/munnimok/issues/842)
* **web:** a receipt's typed facts that the device could not store stay typed and say so ([1406a88](https://github.com/okkes/munnimok/commit/1406a888f46245854c5382fe051d2fe717479c90)), refs [#842](https://github.com/okkes/munnimok/issues/842)
* **web:** a request without an answer ends the same way everywhere, and is reported only when it lasts ([02175f1](https://github.com/okkes/munnimok/commit/02175f1999555b7162704456aff783c557ab7f89)), refs [#844](https://github.com/okkes/munnimok/issues/844)
* **web:** a shop's card no longer says "Nothing fetched yet" beside "Older receipts are still coming in" ([1fc6bc1](https://github.com/okkes/munnimok/commit/1fc6bc1ac53382acfdb2ac0c1c5bbb3f32ddcab6)), refs [#838](https://github.com/okkes/munnimok/issues/838)
* **web:** a split's part keeps the whole width of its amount field ([58c8802](https://github.com/okkes/munnimok/commit/58c88026b365ebef3cd2a37e56dbd5d9fe5ac51d)), refs [#843](https://github.com/okkes/munnimok/issues/843)
* **web:** an account is detached here only when the server said that it is ([7320378](https://github.com/okkes/munnimok/commit/73203787d82258a3fff1a836eaf76a89f0ba0ee7)), refs [#844](https://github.com/okkes/munnimok/issues/844)
* **web:** an account's name, icon, type or removal that the device could not store says so and stays open ([a5fa979](https://github.com/okkes/munnimok/commit/a5fa97925cc803342cdbff14c2c022e316d7f62b)), refs [#842](https://github.com/okkes/munnimok/issues/842)
* **web:** an amount is typed as it is written: digits are whole units, the decimal mark starts the fraction ([62d1c88](https://github.com/okkes/munnimok/commit/62d1c88f3d9ab272154e772a17ee57529bfa4d6d)), refs [#843](https://github.com/okkes/munnimok/issues/843)
* **web:** asked where lines are sent, the reader's notice names lines, not a photo ([8b48c89](https://github.com/okkes/munnimok/commit/8b48c893f5f978353501e236a36aebc418d17ea4)), refs [#858](https://github.com/okkes/munnimok/issues/858)
* **web:** every amount field is the one amount field: goals, budgets, events, the plan, splits, the filter and a receipt's facts ([4aad7a4](https://github.com/okkes/munnimok/commit/4aad7a4c6a963a54b760d898ba7dde71e6ba4145)), refs [#843](https://github.com/okkes/munnimok/issues/843)
* **web:** every choice wears the same mark, a square for several and a round one for one ([4f8232d](https://github.com/okkes/munnimok/commit/4f8232dda4dee91a42325910f07841b24ef528d2)), refs [#856](https://github.com/okkes/munnimok/issues/856)
* **web:** every save of the plan says so when the device could not store it, and writes all of itself or nothing ([dcc15ca](https://github.com/okkes/munnimok/commit/dcc15ca071f10649e9ab1cb8c4ba5ecade9c65c2)), refs [#842](https://github.com/okkes/munnimok/issues/842)
* **web:** goals, budgets, events, recurring costs and holdings keep their form open when the device could not store the save ([eb8552a](https://github.com/okkes/munnimok/commit/eb8552a1186d29cfa213c7d82f01b86415964ec6)), refs [#842](https://github.com/okkes/munnimok/issues/842)
* **web:** matched loan payments, set-aside switches, dismissals and the first sign-in's form say so when a save fails ([3f24b65](https://github.com/okkes/munnimok/commit/3f24b6551152f8c33b31dc8bed7f7896ebfd20ab)), refs [#842](https://github.com/okkes/munnimok/issues/842)
* **web:** one note for one problem with an amount: an amount is asked for only where none is typed ([69e7833](https://github.com/okkes/munnimok/commit/69e7833ba4d99bb7c803b24660bb8a5bd762fe5f)), refs [#843](https://github.com/okkes/munnimok/issues/843)
* **web:** the mark of a row in "Link an expense" is named after its payment for a screen reader ([b42c794](https://github.com/okkes/munnimok/commit/b42c794b1fb87880f728334fb9bc8db849d15070)), refs [#856](https://github.com/okkes/munnimok/issues/856)
* **web:** the note under a run's estimate says in plain words that it is on the high side ([d9315e6](https://github.com/okkes/munnimok/commit/d9315e6c4bb5f2aa020afe9d5e08c0b5067395fd)), refs [#858](https://github.com/okkes/munnimok/issues/858)
* **web:** the rows to link an expense wear a square, several can be picked ([d77d2b3](https://github.com/okkes/munnimok/commit/d77d2b3ed391f2f1b702c22ff6896c76e8a34298)), refs [#856](https://github.com/okkes/munnimok/issues/856)
* **web:** the transaction form opens the counterparty of a savings account's own payment ([e9223a4](https://github.com/okkes/munnimok/commit/e9223a4d49f89850cf56f82489f3f568a51b57aa)), refs [#857](https://github.com/okkes/munnimok/issues/857)
* **web:** the Trends breakdown lists every category ([ebfd881](https://github.com/okkes/munnimok/commit/ebfd881f1c1c8120da6f109a427bae9d006331c0)), refs [#855](https://github.com/okkes/munnimok/issues/855)
* **web:** turning on connection sync against a server that says "later" makes no second key, and says so ([9ccb50b](https://github.com/okkes/munnimok/commit/9ccb50b97c9ad36af8694dd681fd16b4528835d4)), refs [#844](https://github.com/okkes/munnimok/issues/844)

## [5.46.0](https://github.com/okkes/munnimok/compare/v5.45.0...v5.46.0) (2026-12-27)


### ✨ Features

* **api:** a fetched receipt's row says where its order stands ([187ecc8](https://github.com/okkes/munnimok/commit/187ecc8d2223d5e81cb6dba11b6a89da9e8c90ad))
* **api:** a sync request in step with another database is refused whole ([0dbbb0b](https://github.com/okkes/munnimok/commit/0dbbb0b9879e064bc140344b175cea2f1cd685f4)), refs [#829](https://github.com/okkes/munnimok/issues/829)
* **api:** every sync answer names the restore the database stands at ([0795244](https://github.com/okkes/munnimok/commit/07952441c30d48c5bcfae1a8e9351ab00a100cd2)), refs [#829](https://github.com/okkes/munnimok/issues/829)
* **connector:** a MediaMarkt order's state travels with its receipt ([3fde8a7](https://github.com/okkes/munnimok/commit/3fde8a7f0e3c91b259a307f6e9014dff4775c542))
* **connector:** a receipt can say where its order stands ([29d45b7](https://github.com/okkes/munnimok/commit/29d45b79c7661351a574880ac83a7158ff4f232f))
* **connectors:** a run a person waited in says where its time went ([954f0d0](https://github.com/okkes/munnimok/commit/954f0d01f21e1101ff09ad6844e5399add5ae995)), refs [#833](https://github.com/okkes/munnimok/issues/833)
* **connectors:** a streamed page's notes time its input, and its pictures keep pace while text goes in ([ee954de](https://github.com/okkes/munnimok/commit/ee954de61f72a3f29733d41be251fe5a811c263b)), refs [#833](https://github.com/okkes/munnimok/issues/833)
* **infra:** a restore marks the night it puts back and says what the apps do with it ([589d123](https://github.com/okkes/munnimok/commit/589d12348c74ed544860e4c8f99308b4ff4635ac)), refs [#829](https://github.com/okkes/munnimok/issues/829)
* **infra:** a stack's verify says whether the key held here opens its last backup ([06ecb4b](https://github.com/okkes/munnimok/commit/06ecb4b34b2630365edcbe2b78635755692a5575)), refs [#581](https://github.com/okkes/munnimok/issues/581)
* **infra:** a web container names the servers its pages may reach ([8b23165](https://github.com/okkes/munnimok/commit/8b23165f306fa83b0ed8bf38daeac91cfaaa692d))
* **infra:** nightly encrypted backups on the NAS, with a restore drill ([86ae6b9](https://github.com/okkes/munnimok/commit/86ae6b9d97447ac7c29f7eb00354ddab05dc66dd)), refs [#581](https://github.com/okkes/munnimok/issues/581)
* **lab:** the tools that build a connector are off in production ([7029244](https://github.com/okkes/munnimok/commit/7029244a0f1c58edefbfd9b59d7729b74db7f15c)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** a cancelled order is never put forward for a payment ([a09fbc7](https://github.com/okkes/munnimok/commit/a09fbc7c9655f210d7f648f4c9b7c6d9b5b99736))
* **web:** a device settles its copy against a server that was put back ([23f7d16](https://github.com/okkes/munnimok/commit/23f7d16938d969f5c23e5de1a68b272691053aed)), refs [#829](https://github.com/okkes/munnimok/issues/829)
* **web:** a payday's dot says whose income it was ([cfc61d6](https://github.com/okkes/munnimok/commit/cfc61d693e7c9f78a4e758aa3362e36705d11060)), refs [#837](https://github.com/okkes/munnimok/issues/837)
* **web:** a phone app's bundle carries its own content policy ([c726c05](https://github.com/okkes/munnimok/commit/c726c05e290e076c16ed375e06701834f0974622))
* **web:** a receipt row's marks are icons ([e720458](https://github.com/okkes/munnimok/commit/e720458cdac8a1857189aca6135b6013318f8283)), refs [#836](https://github.com/okkes/munnimok/issues/836)
* **web:** a receipt says where its order stands ([3aaaa4c](https://github.com/okkes/munnimok/commit/3aaaa4c5d44203511c3d52cd59c79a46e5ea97be))
* **web:** a restore is said once, and the Sync page lists what the device keeps ([a421732](https://github.com/okkes/munnimok/commit/a421732fa34ac640b657bfaac0b2c65a1cd9390e)), refs [#829](https://github.com/okkes/munnimok/issues/829)
* **web:** a store names the rows of one kind a space holds ([3cd6472](https://github.com/okkes/munnimok/commit/3cd647200b45b191d08acb5cec6467ae1176c863)), refs [#829](https://github.com/okkes/munnimok/issues/829)
* **web:** a streamed page shows that a tap and a text went ([a043a14](https://github.com/okkes/munnimok/commit/a043a145ad35479025e2f3fbbe6f3b25b9aa4e5a)), refs [#833](https://github.com/okkes/munnimok/issues/833)
* **web:** chart words grow a little with a wide chart ([5417666](https://github.com/okkes/munnimok/commit/54176664def65c8a75ffe1e0a828556c371c7c47)), refs [#837](https://github.com/okkes/munnimok/issues/837)
* **web:** one way for a form to fill its fields ([8b179d9](https://github.com/okkes/munnimok/commit/8b179d91f8e5973028cdeb8b199d510b075d12ae)), refs [#832](https://github.com/okkes/munnimok/issues/832)
* **web:** the compare chart prints every day where they all fit ([9716ac1](https://github.com/okkes/munnimok/commit/9716ac175556e4d52adefed9c7ece3cc44711a4f)), refs [#822](https://github.com/okkes/munnimok/issues/822)


### 🐞 Bug Fixes

* **api:** the Dutch push text calls a space "space" ([9abcb2d](https://github.com/okkes/munnimok/commit/9abcb2d6559fb2dd0a406efb3067e8c64ab5fa29)), refs [#824](https://github.com/okkes/munnimok/issues/824)
* **connector:** MediaMarkt's orders of the last month are read again on a sync ([ef2a137](https://github.com/okkes/munnimok/commit/ef2a1373558a62117faffa7264889852a6fc9bce))
* **infra:** a stack verifies without its backup pair until its Bootstrap has run ([c9bb69c](https://github.com/okkes/munnimok/commit/c9bb69cbfcc1b4d076a6e0989b67b848ab31655e)), refs [#581](https://github.com/okkes/munnimok/issues/581)
* **infra:** the backup scripts keep the caller's commands ahead of the system folders ([01225f5](https://github.com/okkes/munnimok/commit/01225f57e72413f717b8dce5489c3705552d321d)), refs [#581](https://github.com/okkes/munnimok/issues/581)
* **web:** a bar's value is written clear of the dashed average line ([c96ea8a](https://github.com/okkes/munnimok/commit/c96ea8a7c24cd1b7439c37d40c2e3cdde10f02d5)), refs [#831](https://github.com/okkes/munnimok/issues/831)
* **web:** a budget's short first period is named by its days and drawn as unfinished ([93db52e](https://github.com/okkes/munnimok/commit/93db52e9a3a03927c7fd85a77ff8b3b1ad934f25)), refs [#831](https://github.com/okkes/munnimok/issues/831)
* **web:** a field lets go of what was typed once its save has arrived ([e2f4d44](https://github.com/okkes/munnimok/commit/e2f4d4430f94ccdf6c1b12b8061b3f4dac5adb29)), refs [#834](https://github.com/okkes/munnimok/issues/834)
* **web:** a form keeps what it shows while it closes ([b7bfdb4](https://github.com/okkes/munnimok/commit/b7bfdb48e2e772387f74e7016d106b53e3a6ca9e)), refs [#832](https://github.com/okkes/munnimok/issues/832)
* **web:** a fresh start waits for an open restore and counts a kept space ([8eeb79e](https://github.com/okkes/munnimok/commit/8eeb79ed2c730a34dd4d8d5ca06e352122cb1ffd)), refs [#829](https://github.com/okkes/munnimok/issues/829)
* **web:** a graph's settings save only what you changed ([ca0fec2](https://github.com/okkes/munnimok/commit/ca0fec2121f1075909998ec43c65bd1228028241)), refs [#834](https://github.com/okkes/munnimok/issues/834)
* **web:** a holding's form asks before it drops what was typed ([9103798](https://github.com/okkes/munnimok/commit/9103798ec313f0b145dc1c774a4a0c1d2105347f)), refs [#834](https://github.com/okkes/munnimok/issues/834)
* **web:** a holding's form saves only what you changed ([86324af](https://github.com/okkes/munnimok/commit/86324af43f23dfaf7d5820586e3b254ec6eca87c)), refs [#834](https://github.com/okkes/munnimok/issues/834)
* **web:** a holding's price that reads as no amount is refused, not taken away ([ddcbe22](https://github.com/okkes/munnimok/commit/ddcbe22cb1e05b132e7ca0af3775409176d0eec7)), refs [#834](https://github.com/okkes/munnimok/issues/834)
* **web:** a list of ticks in a form remembers each tick by itself ([27cd841](https://github.com/okkes/munnimok/commit/27cd841a9a2a3e70b45ae731a969af370a41fff3)), refs [#832](https://github.com/okkes/munnimok/issues/832)
* **web:** a match card's line with the date wraps beside an order's state ([8e98d1b](https://github.com/okkes/munnimok/commit/8e98d1b8a9302b4eb47230b9f2f85bc9a9625db0)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** a new split opened early takes the space's currency when it is read ([3f94671](https://github.com/okkes/munnimok/commit/3f94671a488fce80d47352518cddb4d45445c84a)), refs [#832](https://github.com/okkes/munnimok/issues/832)
* **web:** a payday word reads as its own dot's word only ([81f7b65](https://github.com/okkes/munnimok/commit/81f7b65974f586a18fe938b33db70ab641364f71)), refs [#837](https://github.com/okkes/munnimok/issues/837)
* **web:** a payday's word stands right by its own dot or not at all ([f8a3fa9](https://github.com/okkes/munnimok/commit/f8a3fa9652bdd55485434f4fae2d37ae260ff4ae)), refs [#837](https://github.com/okkes/munnimok/issues/837)
* **web:** a recurring cost and a goal's money saved early wait for the space's currency ([ef73a72](https://github.com/okkes/munnimok/commit/ef73a720788c7f637a06779ee0d3302b07d2b75b)), refs [#832](https://github.com/okkes/munnimok/issues/832)
* **web:** a recurring cost's form saves only what you changed ([27fb53b](https://github.com/okkes/munnimok/commit/27fb53bcac27842ea8a764d808978c0976554e38)), refs [#834](https://github.com/okkes/munnimok/issues/834)
* **web:** a sheet opening over another dims the one beneath in one glide ([ce64c44](https://github.com/okkes/munnimok/commit/ce64c44b3a95da75e3f5e301ac99c2e006101bfd)), refs [#821](https://github.com/okkes/munnimok/issues/821)
* **web:** a sheet that slides away keeps showing what it showed ([c145316](https://github.com/okkes/munnimok/commit/c1453161fb9e855049499cfd92668decd3976645)), refs [#832](https://github.com/okkes/munnimok/issues/832)
* **web:** a sheet under another stays opaque and dims instead of turning see-through ([7f06430](https://github.com/okkes/munnimok/commit/7f064302033f8d93ab0d9e6135662ccafd756d0e)), refs [#821](https://github.com/okkes/munnimok/issues/821)
* **web:** a switch standing at "off" is seen in both themes ([404a512](https://github.com/okkes/munnimok/commit/404a512923aeeb955254099bce69ba0286b0f99f)), refs [#835](https://github.com/okkes/munnimok/issues/835)
* **web:** a tour started on its own screen takes no second entry of that screen ([cfa7603](https://github.com/okkes/munnimok/commit/cfa760304d22ce4283412661013fea2984402533)), refs [#825](https://github.com/okkes/munnimok/issues/825)
* **web:** a transaction's page says when its transaction is gone, and keeps the way back ([5b8462c](https://github.com/okkes/munnimok/commit/5b8462c7baae0cc2ee160a5a695aba3f875fbe0d)), refs [#834](https://github.com/okkes/munnimok/issues/834)
* **web:** a typed amount that reads two ways follows the app's language ([bdd1ca5](https://github.com/okkes/munnimok/commit/bdd1ca52a3e4ba64fe98296c671b088696abf2be)), refs [#823](https://github.com/okkes/munnimok/issues/823)
* **web:** a word on an event's picture stands on a darker veil ([5979702](https://github.com/okkes/munnimok/commit/597970279ead34e11bc1fb39c77554114e9fd309)), refs [#835](https://github.com/okkes/munnimok/issues/835)
* **web:** an amount field says so when its digits make no number ([8963e09](https://github.com/okkes/munnimok/commit/8963e0966f3a090b074aca250d52e499dd2d6184)), refs [#823](https://github.com/okkes/munnimok/issues/823)
* **web:** an amount typed with its thousands mark is read as written ([19c0ad1](https://github.com/okkes/munnimok/commit/19c0ad1054213fdf8cc81d9a1ca6dece4991f7a8)), refs [#823](https://github.com/okkes/munnimok/issues/823)
* **web:** an order's state in the receipts list costs the shop's name no width ([a647896](https://github.com/okkes/munnimok/commit/a647896d6c6d24f8ed59a36bf8ec10fa98ead75a)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** back closes a friend's enlarged picture before the profile sheet ([34d49f8](https://github.com/okkes/munnimok/commit/34d49f8ac1fb8f6daba512a2aa7854230f9a6802)), refs [#825](https://github.com/okkes/munnimok/issues/825)
* **web:** back closes the debt hand-off, and its Stay button leaves no step behind ([ccf84e9](https://github.com/okkes/munnimok/commit/ccf84e9c54098db9303ebf1f05153f236f6caf6f)), refs [#825](https://github.com/okkes/munnimok/issues/825)
* **web:** back closes the language picker on the sign-in screen ([18f2b39](https://github.com/okkes/munnimok/commit/18f2b39ae55590c6e49c9ca96c0e265e0a8999fe)), refs [#825](https://github.com/okkes/munnimok/issues/825)
* **web:** back ends a running tour and keeps its screen ([10c3fe0](https://github.com/okkes/munnimok/commit/10c3fe079285e01fe41b40d3237145de2028a82b)), refs [#825](https://github.com/okkes/munnimok/issues/825)
* **web:** chart words keep clear air to the lines beside them ([f2dfe02](https://github.com/okkes/munnimok/commit/f2dfe027872f16b39e18e08d0fd96ebec8bbc32c)), refs [#837](https://github.com/okkes/munnimok/issues/837)
* **web:** chart words take the desktop size in any chart of a desktop window ([cf2b75d](https://github.com/okkes/munnimok/commit/cf2b75d91e36672ef6a788643454098346621fda)), refs [#837](https://github.com/okkes/munnimok/issues/837)
* **web:** in Dutch "Start" names the first screen only ([e28245e](https://github.com/okkes/munnimok/commit/e28245ea7f509f9a4675637cb50453016d7af31e)), refs [#830](https://github.com/okkes/munnimok/issues/830)
* **web:** leaving the notes of a payment no longer puts an older note back ([acf6def](https://github.com/okkes/munnimok/commit/acf6def1795a271f253fcdbc58109e9273b9b991)), refs [#832](https://github.com/okkes/munnimok/issues/832)
* **web:** one holding without a price is said in the singular ([1efeae1](https://github.com/okkes/munnimok/commit/1efeae11971f93aeb26f1158e76834e14ba80e19))
* **web:** one payment, one debt and one month read as one in three more places ([4fa16c6](https://github.com/okkes/munnimok/commit/4fa16c6809e8e4b188bdacf5290bb4045f963e00)), refs [#831](https://github.com/okkes/munnimok/issues/831)
* **web:** one receipt to check is counted as one on the Home banner ([b9f6550](https://github.com/okkes/munnimok/commit/b9f655090e070df0abe6eb9069e955e09c78bb2e)), refs [#831](https://github.com/okkes/munnimok/issues/831)
* **web:** payday words on the balance line stand clear of it and of each other ([99e1f5e](https://github.com/okkes/munnimok/commit/99e1f5e7f365035d4d5ee87cc7f6c51bbab32b0c)), refs [#831](https://github.com/okkes/munnimok/issues/831)
* **web:** prefilled amounts follow the app's language ([7acd8a6](https://github.com/okkes/munnimok/commit/7acd8a63fc29095312887d1ff0a1bddafa1c3409)), refs [#823](https://github.com/okkes/munnimok/issues/823)
* **web:** prefilled percentages and rates follow the app's language ([52055cb](https://github.com/okkes/munnimok/commit/52055cb417f352f9ea4e3a4e5d4ca6844adc104c)), refs [#823](https://github.com/okkes/munnimok/issues/823)
* **web:** saving the editor still confirms a transaction that waits for its review ([f6dc5be](https://github.com/okkes/munnimok/commit/f6dc5be1d1bc295b697f28336296849e686d4601)), refs [#834](https://github.com/okkes/munnimok/issues/834)
* **web:** small grey words take the secondary text colour ([e08549b](https://github.com/okkes/munnimok/commit/e08549b02262113c36a0117e97452fa2d284bbc5)), refs [#835](https://github.com/okkes/munnimok/issues/835)
* **web:** status words and the words on a filled badge read at 4.5 to 1 ([dd5ad8e](https://github.com/okkes/munnimok/commit/dd5ad8e22d0aa5644bac55580c17a6f8f5974c16)), refs [#835](https://github.com/okkes/munnimok/issues/835)
* **web:** Tab goes to a sheet's first control and stays in the sheet ([9f61706](https://github.com/okkes/munnimok/commit/9f61706057ef3b531581f26154f444311a45869d)), refs [#831](https://github.com/okkes/munnimok/issues/831)
* **web:** Tab in a sheet goes on from where it stood when its control went away ([dac072f](https://github.com/okkes/munnimok/commit/dac072f7435613510d245c6d8c93a411d02e772e)), refs [#831](https://github.com/okkes/munnimok/issues/831)
* **web:** the account editor saves only what you changed ([38f7c4a](https://github.com/okkes/munnimok/commit/38f7c4afa871ae64e59152d3f97c0d84398ae26a)), refs [#834](https://github.com/okkes/munnimok/issues/834)
* **web:** the accounts ticked for Safe to spend stay ticked when another account arrives ([23adeb3](https://github.com/okkes/munnimok/commit/23adeb36996b4f8a0ab4186a88e856a6def8f3af)), refs [#832](https://github.com/okkes/munnimok/issues/832)
* **web:** the balance chart picks its axis words and height from its measured width ([687fb51](https://github.com/okkes/munnimok/commit/687fb51a39e120970cb0ed19594f0f3c0d2ae338)), refs [#822](https://github.com/okkes/munnimok/issues/822)
* **web:** the balance in the account sheet has the typeface of its other amounts ([b204bf7](https://github.com/okkes/munnimok/commit/b204bf7437abb2460a341844c84f232fb61f4d3e)), refs [#831](https://github.com/okkes/munnimok/issues/831)
* **web:** the budget form fills at once and keeps what is typed ([8d2f1fa](https://github.com/okkes/munnimok/commit/8d2f1fabf2b77299b46cf29bbcf5dfc099e4e43b)), refs [#832](https://github.com/okkes/munnimok/issues/832)
* **web:** the date of a stated balance is written the way the language writes dates ([3248b28](https://github.com/okkes/munnimok/commit/3248b280c9fd741574ec08603b5b46d795c07510)), refs [#831](https://github.com/okkes/munnimok/issues/831)
* **web:** the debt plan's extra amounts and the typed rates follow the language too ([b369fd6](https://github.com/okkes/munnimok/commit/b369fd660f0ea57d6a7e71a43b456e7c95769d22)), refs [#823](https://github.com/okkes/munnimok/issues/823)
* **web:** the debt screens say one month and one payment in the singular ([7408f5b](https://github.com/okkes/munnimok/commit/7408f5b6137dfa1309cc775e7f8962b267c0e94e)), refs [#831](https://github.com/okkes/munnimok/issues/831)
* **web:** the Dutch texts call a space "space" ([26c6884](https://github.com/okkes/munnimok/commit/26c68844c973df537687aaa386bd3782066d5fc3)), refs [#824](https://github.com/okkes/munnimok/issues/824)
* **web:** the Dutch texts call the first screen Start everywhere ([7ff593b](https://github.com/okkes/munnimok/commit/7ff593bbd67be55c0f1868a16be1b3c7478024de)), refs [#830](https://github.com/okkes/munnimok/issues/830)
* **web:** the event form fills at once and keeps what is typed ([24ca0e7](https://github.com/okkes/munnimok/commit/24ca0e74f4137988952ca34bae3cc6e8f5c4977c)), refs [#832](https://github.com/okkes/munnimok/issues/832)
* **web:** the facts of a kept receipt keep what is typed when the receipt changes ([eb27a6f](https://github.com/okkes/munnimok/commit/eb27a6f3c317523271c58ffff9205162f3ce7720)), refs [#832](https://github.com/okkes/munnimok/issues/832)
* **web:** the goal form keeps what is typed when the space is read ([a68d494](https://github.com/okkes/munnimok/commit/a68d494d2f2547c55042c6fa112483dfcf886158)), refs [#832](https://github.com/okkes/munnimok/issues/832)
* **web:** the line charts keep their words and lines at phone size in a wide window ([9306e2d](https://github.com/okkes/munnimok/commit/9306e2daf12cf02294c0c920db194936cac7a7f1)), refs [#822](https://github.com/okkes/munnimok/issues/822)
* **web:** the net-worth line keeps its words and line at phone size in a wide window ([cebcf27](https://github.com/okkes/munnimok/commit/cebcf27e6095263d0ee7515cb715e283e825910c)), refs [#822](https://github.com/okkes/munnimok/issues/822)
* **web:** the newest dot of the net worth line is drawn whole ([7b28644](https://github.com/okkes/munnimok/commit/7b286448564af138750a904f69c829c3e9fd65e5)), refs [#831](https://github.com/okkes/munnimok/issues/831)
* **web:** the payoff chart keeps its words and lines at phone size in a wide window ([b530ec0](https://github.com/okkes/munnimok/commit/b530ec0a4c3da5aa6ed4f513b456f74444560d3c)), refs [#822](https://github.com/okkes/munnimok/issues/822)
* **web:** the payoff planner asks for no amount before it knows the space's currency ([d0b8b98](https://github.com/okkes/munnimok/commit/d0b8b982ea2dc05a943629a22cee92874fa34d7d)), refs [#832](https://github.com/okkes/munnimok/issues/832)
* **web:** the period and month charts offer every word and print those that fit ([0f8cee3](https://github.com/okkes/munnimok/commit/0f8cee3d3b401a0ad43a1570c040c33014a542ee)), refs [#822](https://github.com/okkes/munnimok/issues/822)
* **web:** the picture search keeps the words typed when the name behind it changes ([8b32ccb](https://github.com/okkes/munnimok/commit/8b32ccbc701a51ba8dcf68631732dd7eedae0f3f)), refs [#832](https://github.com/okkes/munnimok/issues/832)
* **web:** the plan's forms keep what is being changed when the plan changes elsewhere ([cfd6512](https://github.com/okkes/munnimok/commit/cfd6512edec723e2f9407279152d3c742fdf4da4)), refs [#832](https://github.com/okkes/munnimok/issues/832)
* **web:** the profile fills from this device at once and keeps what is typed ([875d58a](https://github.com/okkes/munnimok/commit/875d58a9d943e40bf4d398283cdd8bfd3df84635)), refs [#832](https://github.com/okkes/munnimok/issues/832)
* **web:** the receipt line on a review card wraps instead of cutting the order's state ([e3f9f88](https://github.com/okkes/munnimok/commit/e3f9f88a52c3bb71c922d67eb8c788a79bfcc2c9)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** the sheet of an attached account writes a name only when it was typed ([8a53bdb](https://github.com/okkes/munnimok/commit/8a53bdb4bc3fef517ae131f0eb1f2b13cd63a0d4)), refs [#834](https://github.com/okkes/munnimok/issues/834)
* **web:** the small words of the charts are readable in both themes ([c2f59f1](https://github.com/okkes/munnimok/commit/c2f59f1aa3eeb4994bae325a78acdf3940cf9b74)), refs [#831](https://github.com/okkes/munnimok/issues/831)
* **web:** the spending bars keep their words at phone size and stay bars in a wide window ([8822457](https://github.com/okkes/munnimok/commit/8822457c17e115e66fe59382f11e9a3a4fc7a82a)), refs [#822](https://github.com/okkes/munnimok/issues/822)
* **web:** the transaction editor saves only what you changed ([b53d736](https://github.com/okkes/munnimok/commit/b53d7366e2a9eea83d36fd40d2790de2d105ec71)), refs [#834](https://github.com/okkes/munnimok/issues/834)
* **web:** ticking "leave out goals" no longer slides the graph sheet away ([de810f4](https://github.com/okkes/munnimok/commit/de810f48ae33822c136e61c157bdcc24b17f8f2a)), refs [#834](https://github.com/okkes/munnimok/issues/834)

## [5.45.0](https://github.com/okkes/munnimok/compare/v5.44.0...v5.45.0) (2026-12-25)


### ✨ Features

* **api,admin:** receipts are read by Claude Opus 5.6, and a model chosen by name moves to its successor ([1855694](https://github.com/okkes/munnimok/commit/18556947f7dbea649294c2754c954f65d3efa5ee)), refs [#813](https://github.com/okkes/munnimok/issues/813)
* **api:** a change too large for the server is answered in the shape of every limit ([23c536f](https://github.com/okkes/munnimok/commit/23c536f803ca96cdb2e8f559a111284deb3cf173)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **api:** a claim card's receipt keeps its missing and worked-out figures ([e77abfb](https://github.com/okkes/munnimok/commit/e77abfb0983b2fbc07ca9789b9b5c64293f82a74)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **api:** a counter entry two spaces hold under one id becomes an entry of each ([8ad54cb](https://github.com/okkes/munnimok/commit/8ad54cb707a4a71221bcd0b7cb079f9048761ab5)), refs [#820](https://github.com/okkes/munnimok/issues/820)
* **api:** a fetched receipt without a total is kept, and says which figures are worked out ([95e2b0a](https://github.com/okkes/munnimok/commit/95e2b0a3f891a1d85460192015aa75dc56d3aa75)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **api:** a photo receipt keeps what cannot be read as missing, and an unprinted total as an estimate ([5749850](https://github.com/okkes/munnimok/commit/5749850572d3f256f700decf3fd573141fbbc662)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **api:** at the device cap the device not seen for the longest time gives way ([3a8a081](https://github.com/okkes/munnimok/commit/3a8a0819aa45551217785d59114fcc6ecce6ded8)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **api:** each person has a daily share of the sync server and a count of spaces ([009f41c](https://github.com/okkes/munnimok/commit/009f41c6bda3266198b5410ef79b62cfe9f53a72)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **api:** exchange rates get a table of their own, read per currency on or before a day ([9e20516](https://github.com/okkes/munnimok/commit/9e20516fefceefaef520adf20e295f74b82c7079)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **api:** rates are answered from the server's table, and a range of days comes in one call ([3347b59](https://github.com/okkes/munnimok/commit/3347b59a2a0d7fe1a5eaeea586d0c346ba1c002a)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **api:** stored amounts in a currency without two decimals move to its minor units, once ([9613dec](https://github.com/okkes/munnimok/commit/9613dec68d27f8a6b75cf56e5e8f7b7a9ec4a5ab)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **api:** the health answer names the newest rate day the server holds ([c0bba50](https://github.com/okkes/munnimok/commit/c0bba50fe96163d3dd3eaad6fb2a01b97d104bf5)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **api:** the server fetches the ECB's rates in the background and keeps the history ([c851875](https://github.com/okkes/munnimok/commit/c8518754760b2fd2e36976dcd50b925e24422bba)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **connector:** a bol order or line without a readable amount is kept in the two older formats ([bb718d0](https://github.com/okkes/munnimok/commit/bb718d0aacf415a0a68d7791b7c5fb2b6d0c6f80)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a bol order with a line without a price is kept, its summed total missing ([88cecde](https://github.com/okkes/munnimok/commit/88cecdebac88f4e5101b830e9354ea2fb00bb507)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a Coolblue order whose page gives no total, or a product without a price, is kept ([b1c31da](https://github.com/okkes/munnimok/commit/b1c31da5c0aa75a9fd891883280b60163abe6fff)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a host registers the stand-in providers only where its environment asks for them ([27ac540](https://github.com/okkes/munnimok/commit/27ac5407b70d08a2bf4634b3e20a9fe37a483991)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a Jumbo online order whose row states no readable total is kept ([2518404](https://github.com/okkes/munnimok/commit/25184043d8bf1513c60b22860cca73ae60e75c28)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a Jumbo order line, deposit or charge without a readable price is kept ([d44cef7](https://github.com/okkes/munnimok/commit/d44cef7c14cc26162eac8404c9b84d278c1c1bc2)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a Jumbo till receipt line or total whose printed amount cannot be read is kept without it ([7e85642](https://github.com/okkes/munnimok/commit/7e85642047e13031fde3e04bd657e4b1ed4278be)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a Jumbo till receipt without a readable total is kept ([d465ec1](https://github.com/okkes/munnimok/commit/d465ec194b75db2e5f01b99aeb90232581956f1e)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a Lidl ticket, line or printed article without a readable amount is kept ([b737d9d](https://github.com/okkes/munnimok/commit/b737d9dbe92be325fd44dba37e3e52b134a96cb0)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a MediaMarkt figure stated in no currency code is missing, and the order is kept ([d9f7bed](https://github.com/okkes/munnimok/commit/d9f7bed900dbc9fba67688ad822e5e38b69135bc)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a MediaMarkt order or product without a readable amount is kept ([f539d98](https://github.com/okkes/munnimok/commit/f539d986e19a41c6b23f362cfcb818a5072e433e)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a receipt's figures are stated, worked out or missing ([d1fccd2](https://github.com/okkes/munnimok/commit/d1fccd20e9f8fb6d74685ae47902190e306c890d)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** Albert Heijn receipts mark their bonus lines as discounts ([8300c30](https://github.com/okkes/munnimok/commit/8300c301575805c8deaf20913e26384970ab1d4a)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** Amazon receipts mark postage as a fee line ([fd440e3](https://github.com/okkes/munnimok/commit/fd440e308678be6414b6e933f46948237bb7c074)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** an Albert Heijn receipt, product or discount without a readable amount is kept ([38b7009](https://github.com/okkes/munnimok/commit/38b7009e421059b2b31679e0c6d9be0ab7a9f77e)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** an Amazon order without a readable total, or an item without a readable price, is kept ([18f1ff8](https://github.com/okkes/munnimok/commit/18f1ff85d3a43c2d1454e554369d8700b5e1cc11)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** an Amazon promotion is a discount line, and a charge row without a readable amount is kept ([0d962a4](https://github.com/okkes/munnimok/commit/0d962a4ed79cdf3d56a4dd471faff89efc1062a3)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** an amount states its currency's decimals when they are not two ([beff2a9](https://github.com/okkes/munnimok/commit/beff2a90ed5d5189f13ed3eca4063b8b18687691)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** Jumbo orders carry their order-wide discount and name deposit and fee lines ([0be3ac6](https://github.com/okkes/munnimok/commit/0be3ac6d200b7fb9a2be7712d19a6de10032af26)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** Jumbo till receipts mark the printed deposit as a deposit line ([07410eb](https://github.com/okkes/munnimok/commit/07410ebbb8544434152adcb8913e14a18dc6d23d)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** MediaMarkt receipts carry the order's delivery charge as a fee line ([41c2ffc](https://github.com/okkes/munnimok/commit/41c2ffc4a6b84929279d4e9457610bb33c100bc1)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **events:** a shared payment's receipts and paid-back amounts carry their own currency ([d1fa726](https://github.com/okkes/munnimok/commit/d1fa726d1732e7b765412b275c01259003f23237)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **events:** an event's estimate keeps the currency it was set in ([19f4385](https://github.com/okkes/munnimok/commit/19f438577a5f6f4afb0359b14202bd665455013e)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **lab:** the bench shows a receipt's missing total as a dash and a worked-out one with "≈" ([6ad6f7b](https://github.com/okkes/munnimok/commit/6ad6f7b84991e254942170577df4c8c3147664e4)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **server,web:** a build that knows the server's limits is the oldest one served (protocol 15) ([626a03a](https://github.com/okkes/munnimok/commit/626a03a4a52233128cede5988b7555fa72df6b1f))
* **server,web:** amounts are kept in the minor units of their own currency (protocol 14) ([6a67c37](https://github.com/okkes/munnimok/commit/6a67c3799f447bf387e41ebe0dcc8a20458f412e)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web,api:** protocol 16, and the app no longer syncs with a server older than itself ([aec1b94](https://github.com/okkes/munnimok/commit/aec1b9461e16456b20c4d40f3ac741d0598f2db1)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web,api:** protocol 17, for a reimbursement that holds an amount for each payment ([7855533](https://github.com/okkes/munnimok/commit/7855533e77246f52149efb65c40e582dddbf3caa)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web,api:** protocol 18, for amounts that name a currency of their own ([ec029a3](https://github.com/okkes/munnimok/commit/ec029a3c03a29fa8a91ff90f5c76fedfcdc3b5c9)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web,api:** protocol 19, for a counter entry's id ([2aaad88](https://github.com/okkes/munnimok/commit/2aaad8802d6119301bab07ce8c53c350077f3435)), refs [#820](https://github.com/okkes/munnimok/issues/820)
* **web:** a currency named for good is asked once more before it is written ([5f0b98f](https://github.com/okkes/munnimok/commit/5f0b98fbeefec1ff26ec278caf95f83c0483070e)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a delivery charge, an order discount and the rest of a total are named in the app's language ([924ded8](https://github.com/okkes/munnimok/commit/924ded8426815fe60a0892bafb21dff2e1bbe3a7))
* **web:** a device moves stored amounts in a currency without two decimals to its minor units ([85d2be4](https://github.com/okkes/munnimok/commit/85d2be4e3430575e64cb48c43390f0a6e6937582)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a holding's price fields name the holding's currency ([e6563d2](https://github.com/okkes/munnimok/commit/e6563d258e065dfab3fe0e0311302bc60bfe7374)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a merge's unfinished part on the server waits, stops when it cannot finish, and says so ([e0a1204](https://github.com/okkes/munnimok/commit/e0a12044b52f02407fe0fabb485b1e6981031131)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** a movement can name an account outside its space ([b37bd10](https://github.com/okkes/munnimok/commit/b37bd1001b134c7458393def451ec6278780b35a)), refs [#815](https://github.com/okkes/munnimok/issues/815)
* **web:** a payment onto a hand-kept account in another currency moves it in that account's currency ([ef1968d](https://github.com/okkes/munnimok/commit/ef1968dae09a13ee47a514b6c720b7a39bf7bcee)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a payment that could not be saved says so above its button ([df2cacf](https://github.com/okkes/munnimok/commit/df2cacfeabf788a0257df08c7b617ac222504de9))
* **web:** a payment whose receipts together state its amount is filed by all their lines ([d85df74](https://github.com/okkes/munnimok/commit/d85df74090574ce52f983d884265af7bf0d7275e)), refs [#806](https://github.com/okkes/munnimok/issues/806)
* **web:** a payment's page shows a card for every receipt it holds ([a693c7d](https://github.com/okkes/munnimok/commit/a693c7d29a57338bb7c3ed7dd7980ff1f33c7984)), refs [#806](https://github.com/okkes/munnimok/issues/806)
* **web:** a payment's receipts can be read all together, oldest first ([cee3bf6](https://github.com/okkes/munnimok/commit/cee3bf6001a2c6ac9892eca57822db095c693433)), refs [#806](https://github.com/okkes/munnimok/issues/806)
* **web:** a photo reading keeps a total it worked out marked, and a total typed by hand is stated ([37bf606](https://github.com/okkes/munnimok/commit/37bf6065448ca080e64a95a92845d99393eda61e)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** a pressed filter leads its row when the row does not fit ([76b8922](https://github.com/okkes/munnimok/commit/76b89221652338189135920a9f7aa99e0011aa97)), refs [#811](https://github.com/okkes/munnimok/issues/811)
* **web:** a rate book from the kept fixings and the typed pairs ([b6ed33f](https://github.com/okkes/munnimok/commit/b6ed33f5b74034af6d880ee024869f77c2852485)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a receipt in another currency is matched through the one rate book ([99165aa](https://github.com/okkes/munnimok/commit/99165aa552a9d8b2cb529c528287d146a60be6ac)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a receipt's typed total is read in the receipt's currency ([c25bde2](https://github.com/okkes/munnimok/commit/c25bde237055a64f2b96f50ef6573c45a695efff)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a receipt's worked-out figure shows ≈ and one not known a dash, and neither is matched as if stated ([dd5a5d6](https://github.com/okkes/munnimok/commit/dd5a5d62804c3c1052f13546c91a678577dc98e7)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** a recurring cost keeps the currency its payments are in ([1ac40bf](https://github.com/okkes/munnimok/commit/1ac40bf692d9fcf7184d40c0bf36e387a25d61c8)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a reimbursement link can hold an amount on each side, each in its own payment's currency ([974f029](https://github.com/okkes/munnimok/commit/974f029fe7f820837e796446505fcff81360d3b6)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a reimbursement links money paid back in another currency, with its own amount on that side ([7d7c7f4](https://github.com/okkes/munnimok/commit/7d7c7f4540064f7555d4770f9c65ba1f6e513342)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a review confirm that could not be saved says so above the buttons and keeps the card ([b5880af](https://github.com/okkes/munnimok/commit/b5880afc95334b5f8cab49c33e584b95100e6f13)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** a row whose amounts are in a currency without two decimals says so ([ee34890](https://github.com/okkes/munnimok/commit/ee348902ac32d41445647dbe274ff684d3208fe5)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a space's currency is fixed once budgets, goals, recurring costs or plans are kept in it ([32827da](https://github.com/okkes/munnimok/commit/32827daf09955c0ba3d696618c14cbf9b2a6b8ca)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a split's expected payment names the currency it is in ([7b00e29](https://github.com/okkes/munnimok/commit/7b00e29fdfea2a813723545b8d569037f53464e7)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a tracker that gives each open sheet one entry in the router's history ([29148c1](https://github.com/okkes/munnimok/commit/29148c1f0fdfb56a2c41912f87dc0d550eb31711)), refs [#817](https://github.com/okkes/munnimok/issues/817)
* **web:** account forms read and fill amounts in the account's currency ([8362d55](https://github.com/okkes/munnimok/commit/8362d55ab1e44516d71f60bf17cd9cab72666ed3)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** amounts are formatted and typed in their currency's own decimals ([87d948f](https://github.com/okkes/munnimok/commit/87d948f59c5416c58651e7f8cd926aaac03ec0fb))
* **web:** amounts in the display currency go through the rate book ([a742cd8](https://github.com/okkes/munnimok/commit/a742cd8198df22990c86ec7ee2acbabde76d2f46)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** an account that came without a currency takes one on its own page, once ([0938cb7](https://github.com/okkes/munnimok/commit/0938cb782ffce966711dd18bae13dd0af3cba685)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** an entry that could not be linked to the picked bank row says so on its card ([7ae5e39](https://github.com/okkes/munnimok/commit/7ae5e396609a749d467c84b656592dbce7442bdc)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** budgets add a payment of another currency only after converting it ([93ba3c6](https://github.com/okkes/munnimok/commit/93ba3c6ef5fe3ea863bd50baa55a431cbc7e9e1e)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** budgets, debt plans and events read amounts in the space's currency ([76177ec](https://github.com/okkes/munnimok/commit/76177eccb4f00afdbf4d767190e28b468c2c7e0b)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** categorise by receipt offers a line without its price with an empty amount to type ([2534a78](https://github.com/okkes/munnimok/commit/2534a7837bed59f616071bd4eef5f174507d24ef)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** categorise by receipt reads every receipt a payment holds in one list ([2b88505](https://github.com/okkes/munnimok/commit/2b88505dc59404e642d30b6b226b995389f0a480)), refs [#806](https://github.com/okkes/munnimok/issues/806)
* **web:** each payment of a reimbursement reads its own side, and a link to confirm says so on both ([88fc182](https://github.com/okkes/munnimok/commit/88fc182e03c16fb8a4ddcacc297a67d25c549a5a)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** events count a payment of another currency at the rate of its own day ([67fcba6](https://github.com/okkes/munnimok/commit/67fcba666166525a1314a8e369277796946ce0fa)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** goal targets and fundings are read in the space's currency ([1defeda](https://github.com/okkes/munnimok/commit/1defeda3e9e81125f50dae0d89f2629a42dd1291)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** goals count savings in another currency only after converting them ([9d32108](https://github.com/okkes/munnimok/commit/9d321087d15aba5b50422c2c4c0d0af8c37eb94b)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** holding prices are typed in the holding's currency ([7f38055](https://github.com/okkes/munnimok/commit/7f380553a360ee7e01db7c7cfb69b45e4e296969)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** Home, Overview and Safe to spend convert every amount before adding it ([1c3cbc7](https://github.com/okkes/munnimok/commit/1c3cbc73773de6342a48c97f3f20a015f14afd82)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** in the review, matching reimbursements are filed together and linked one by one ([84dfca1](https://github.com/okkes/munnimok/commit/84dfca1a7ce5a6d71ae5c3b46bbe14da606f3b6b)), refs [#814](https://github.com/okkes/munnimok/issues/814)
* **web:** leaving a merge as the others see it writes an activity line in the space ([c6f9e6b](https://github.com/okkes/munnimok/commit/c6f9e6b214dfd93ba43bc1068999c01fc40fc415)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** matching reimbursements are filed together and linked one by one ([31001b9](https://github.com/okkes/munnimok/commit/31001b964773086ba1fd173be70c760e41129c10)), refs [#814](https://github.com/okkes/munnimok/issues/814)
* **web:** one amount field that names its currency and keeps a typed amount as typed when the currency changes ([6b6cc89](https://github.com/okkes/munnimok/commit/6b6cc89e763044984c964efa56152260efc5d08f)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** one conversion service that never shows a figure without a rate ([4f3c9d6](https://github.com/okkes/munnimok/commit/4f3c9d603e96618aa2505ebf401e4c30d04a5e5b)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** payment forms read and fill amounts in the payment's currency ([00692a5](https://github.com/okkes/munnimok/commit/00692a562f6f5759934a494c7a605bfa2ca0a9a1)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** plan amounts are typed and filled in the space's currency ([1d2df2c](https://github.com/okkes/munnimok/commit/1d2df2cec205b2b275be50a85a85cf906fa0db64)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** receipts of a shop that only together make a payment are suggested together ([3fa9f3f](https://github.com/okkes/munnimok/commit/3fa9f3f335acc65d7b8cd45eb1c70fa98c91e190)), refs [#806](https://github.com/okkes/munnimok/issues/806)
* **web:** recurring costs are typed and filled in the space's currency ([d755f8b](https://github.com/okkes/munnimok/commit/d755f8b43711f8f766482fd47e0b4ed16aba7e13)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** recurring costs show in their own currency and count converted in every total ([c6b7959](https://github.com/okkes/munnimok/commit/c6b79597ec064308149d3501eb117ce15b119b46)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** split amounts are typed in the split's or the foreign amount's currency ([8030d91](https://github.com/okkes/munnimok/commit/8030d91af2a8d365848b5dc6f4046f2fe81d83b0)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** sync waits out a spent daily share and keeps aside what the server will never take ([ffd177d](https://github.com/okkes/munnimok/commit/ffd177d6ca5e88968a105b5c236097c5b449760a)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** the add-account sheet's amounts name the chosen currency and keep what was typed when another is picked ([6ec94f7](https://github.com/okkes/munnimok/commit/6ec94f710d4c08f9248add5db8b1cce82a40d796)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the amount calculator works in the currency's own decimals ([a6e7a6d](https://github.com/okkes/munnimok/commit/a6e7a6de981087c19e0c65f8d88be84be807a0cc)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** the amount to link in the reimbursement picker names the entry's currency ([bca777f](https://github.com/okkes/munnimok/commit/bca777f3235cc9f1d3effae0059ededa4bc871f4)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the attach sheet on a payment's page marks several receipts at once ([5149c8e](https://github.com/okkes/munnimok/commit/5149c8eb957c9382c616e91292759c05637e9cb0)), refs [#806](https://github.com/okkes/munnimok/issues/806)
* **web:** the attach sheet's jump to the payment's day stands beside the search ([ce5d20b](https://github.com/okkes/munnimok/commit/ce5d20b082358645b6d960717eb831c0cabf7dc2)), refs [#810](https://github.com/okkes/munnimok/issues/810)
* **web:** the background fill files a payment by every receipt it holds ([e1d55ce](https://github.com/okkes/munnimok/commit/e1d55ceef89d3d27af1b827a3df709e9008ba32a)), refs [#806](https://github.com/okkes/munnimok/issues/806)
* **web:** the bulk receipt walk gives a transaction several receipts at once ([a66ed5d](https://github.com/okkes/munnimok/commit/a66ed5dcbb8e0b4f9b191f368999e8f15df81ca4)), refs [#806](https://github.com/okkes/munnimok/issues/806)
* **web:** the category search also finds a special category by other words for it ([c2a80f9](https://github.com/okkes/munnimok/commit/c2a80f9bae766c3dc94610413c2dd94c829dbd28)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** the category search knows a few more everyday words ([cd28d10](https://github.com/okkes/munnimok/commit/cd28d10e70431aa4a78fba207571e20732b6bedb)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** the debt plan's extra amounts name the plan's currency ([de03d98](https://github.com/okkes/munnimok/commit/de03d98543456e969ea43f4f8bcd8956191cebc7)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the device keeps exchange rates per day and currency, filled by range ([fd4d9cc](https://github.com/okkes/munnimok/commit/fd4d9cc6bf36e60a1b5fea2050e03f3e1783c89b)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the edit-account sheet's amounts name the account's currency and refuse what it cannot hold ([4de6a55](https://github.com/okkes/munnimok/commit/4de6a55cc292de1c6d88bf41b300a7219493043d)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the recurring match sheet says under its button when the picked payments could not be linked ([a69db3a](https://github.com/okkes/munnimok/commit/a69db3a88df8358156f3c9f99c8fbae60c6f374a)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** the review card stages several receipts and confirms them together ([38c6846](https://github.com/okkes/munnimok/commit/38c6846a03d26105c35b4923bb68c79e7e478338)), refs [#806](https://github.com/okkes/munnimok/issues/806)
* **web:** the service worker fills new transactions in right after a push brings them ([84ac0e2](https://github.com/okkes/munnimok/commit/84ac0e29f8dda241d3c36e67767325b844454641)), refs [#802](https://github.com/okkes/munnimok/issues/802)
* **web:** the split's other-currency prefill comes from the rate book ([fdddc18](https://github.com/okkes/munnimok/commit/fdddc1862e9080180f91a692b59b92d982eefeb0)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the Sync page says why a change was kept aside and until when sending waits ([3fbf6a9](https://github.com/okkes/munnimok/commit/3fbf6a97e90bd013ec770dcd3f94aa5ec7105d98)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** the transaction form keeps a typed amount as typed when another account in another currency is picked ([ba1d74d](https://github.com/okkes/munnimok/commit/ba1d74dd968697009bc462b187ab387196253424)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the transaction page says in place when a pairing or a category could not be saved ([a7a4fff](https://github.com/okkes/munnimok/commit/a7a4ffff55810fb892722ca7778a73f4cb7a2737)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** Trends convert each row at the rate of its own day ([52de5b2](https://github.com/okkes/munnimok/commit/52de5b22780f0ab886a31f50c03f6160dcf8f5dc)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** typed exchange rates for any two currencies the device holds ([83e75a6](https://github.com/okkes/munnimok/commit/83e75a693a28fbc98e3ae5805658ecf1adf4e03c)), refs [#804](https://github.com/okkes/munnimok/issues/804)


### 🐞 Bug Fixes

* **api:** a carrier bag is cheap or dear by the receipt's own currency ([152e675](https://github.com/okkes/munnimok/commit/152e6751869c8c3d70f6e36e4577ef4e10dd159b)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **api:** a counter entry two spaces hold under one id counts on the wallet of each ([5e08b05](https://github.com/okkes/munnimok/commit/5e08b05c1473a85078f4d336e4f8ae0d3f631735)), refs [#793](https://github.com/okkes/munnimok/issues/793)
* **api:** a dropped CAMT statement reads each amount in minor units of its own currency ([3aeb4c6](https://github.com/okkes/munnimok/commit/3aeb4c6c4979281274aefecf01a6706788629f1f)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **api:** a dropped statement file names and kinds an account only when it makes it ([1060532](https://github.com/okkes/munnimok/commit/106053236a75b944eab23ea670c3cef1e8ead2e3))
* **api:** a fetched account keeps its currency when the provider states another ([f61d2d7](https://github.com/okkes/munnimok/commit/f61d2d7bdc349184ae13dd7ce8f2b4d61a665b28)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **api:** a quote names a whole currency, or it is no quote ([6efa487](https://github.com/okkes/munnimok/commit/6efa48780353b7ff6c2e81a87f807ddba7f8d07b)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **api:** a rates fetch that fails logs its exception, not only the exception's kind ([20632e2](https://github.com/okkes/munnimok/commit/20632e2d1aab01b72e1c538eddf36897c137f6a7)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **api:** a split's push notice writes its amount with the split currency's decimals ([048dff7](https://github.com/okkes/munnimok/commit/048dff78cfc0303db4c65c5c42a7c09c8bcdc79b)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **api:** a weighed receipt line on a shared event card keeps its unit ([95ce988](https://github.com/okkes/munnimok/commit/95ce988183e15d84ef1a03287b20528098844237)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **api:** an account has one currency for good, and a bank that states none cannot take it away ([59ae2a1](https://github.com/okkes/munnimok/commit/59ae2a11bcdd16a769d4b8d8165d6dd5a7cc9630)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **api:** an ECB outage is logged in one line again, without a trace each half hour ([5a800eb](https://github.com/okkes/munnimok/commit/5a800ebb987595d1272f44a71dce5228702632b7)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **api:** an event claim keeps the marker of its currency's decimals for the other spaces ([1404ba5](https://github.com/okkes/munnimok/commit/1404ba5cafabb7d2fdab748042bc66988a2e9c67)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **api:** an event claim queued before amounts moved to their own units is still taken ([162374b](https://github.com/okkes/munnimok/commit/162374b4ac894c256533e4069dc2452a4ae92cee)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **api:** an event claim's amount is checked against its key in its own currency ([b368c5b](https://github.com/okkes/munnimok/commit/b368c5b3d9495f38b6af4b7217c2a0f011ffbf78)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **api:** an older statement dropped in the watch folder no longer puts its balance over a newer one ([de36b8d](https://github.com/okkes/munnimok/commit/de36b8d7ee640c964d0f4039a5157e9b85a5c06d)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **api:** connector money lands in minor units of its own currency ([ff42a7d](https://github.com/okkes/munnimok/commit/ff42a7d3ec3f0d0e413daac94b114f755c0f6ffd)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **api:** the receipt reader is asked for money in minor units of the receipt's currency ([1d15dcc](https://github.com/okkes/munnimok/commit/1d15dcc9bde3582cb261b58b647bf2688bceca0b)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** a bank's consent return is taken only when it names this consent ([b466cf3](https://github.com/okkes/munnimok/commit/b466cf3a4e8fdb69191fdb11d77ae52f47a06ca9)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** a bol line total worked out from its unit price is missing when too large to be an amount ([7a933e8](https://github.com/okkes/munnimok/commit/7a933e8b3b185407fbbd0c590ce1e4c943402ed6)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a CAMT.053 entry stamped with a time is booked on the day its stamp names ([9274696](https://github.com/okkes/munnimok/commit/9274696eac44ef2f399c6a8d24502f546aaa2cfa)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** a CAMT.053 entry without a bank reference is marked as having a built id ([0430591](https://github.com/okkes/munnimok/commit/0430591e8932da8406e7b1b8eee1709fbf57f19b))
* **connector:** a challenge picture an agent posts is held to the screenshot size ([d3d1d07](https://github.com/okkes/munnimok/commit/d3d1d071ce580180c275dded1881f16c8d53cd55)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** a control plane whose settings name no mode starts as production ([178a1d3](https://github.com/okkes/munnimok/commit/178a1d3780b454328ea4a6050c65c8b4c89d5c37)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** a development control plane without a shared key answers only its own machine ([a2b72b5](https://github.com/okkes/munnimok/commit/a2b72b5eda3f7c04b22018a5be51181364cc5dff)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** a GoCardless answer in another shape is reported as a change at the party ([6514996](https://github.com/okkes/munnimok/commit/6514996e1c1957aa794558c9d64783c43b421b68)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** a job's progress keeps no more lines than an agent writes ([8bff61f](https://github.com/okkes/munnimok/commit/8bff61f4d6a328445fdef13050edd2c5d3edcfc0)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** a Jumbo deposit whose worked-out total is too large to be an amount keeps its name without one ([99c84d1](https://github.com/okkes/munnimok/commit/99c84d15db7380af53723cd661aaabbe1a2912c0)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a Jumbo or Coolblue fetch sends only cookies of the shop's own domain ([cbebd7e](https://github.com/okkes/munnimok/commit/cbebd7e406197448bc3af04c6ad7e320dbc4b6ff)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** a Lidl printed count and amount are read as the till writes them, without a culture ([e27e8c0](https://github.com/okkes/munnimok/commit/e27e8c0b39b8fdecb8f3f1e624dc0a923de76384)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a Lidl printed unit price is read by the till's own format, and one it cannot read is missing ([a3ac5c6](https://github.com/okkes/munnimok/commit/a3ac5c6a0b411000345f5e0b5bce6050bfb86ab1)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a MediaMarkt coupon turns negative through the shared discount rule, whichever sign it is stated with ([58abe09](https://github.com/okkes/munnimok/commit/58abe09106b370a8b9c2cafa6ed23b9d11acc935)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a MediaMarkt line total too large to be an amount is missing instead of a wrapped figure ([241fb60](https://github.com/okkes/munnimok/commit/241fb60b45636c6deb8c3e9bba830731fdcbf9d4)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a MediaMarkt order whose amount is too large for minor units is skipped like an unreadable one ([bdf993e](https://github.com/okkes/munnimok/commit/bdf993eca1366090a9953bef257a3b8de4ae633e)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a receipt's content hash moves when a line's discount, unit price or kind changes ([424da04](https://github.com/okkes/munnimok/commit/424da04439438da65f1c95ada55692cbbc757214)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** a recording for a run that keeps none is answered without being read ([9be3d0f](https://github.com/okkes/munnimok/commit/9be3d0fcd39cdb4758cf0601958703d301de0821)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** a right enrollment code is taken however many wrong ones others sent ([52b8a5e](https://github.com/okkes/munnimok/commit/52b8a5e24db463da295fdeae395220e9ccffe253)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** a shop amount too large for minor units is reported as a changed payload ([6d5a727](https://github.com/okkes/munnimok/commit/6d5a7270c45163236b3ca594eb18c94f0d2f2070)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** a ticket whose connection ended or ran out starts no further fetch ([fd3e0c9](https://github.com/okkes/munnimok/commit/fd3e0c9f1b3a959293aa20ee42cbe31f7a424764)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** an amount too large to be one is a changed payload wherever it is read ([352b350](https://github.com/okkes/munnimok/commit/352b35058f8b9c196fe23a5c5af5d3968b27944c))
* **connector:** an Enable Banking answer in another shape is reported as a change at the party ([343d386](https://github.com/okkes/munnimok/commit/343d386850ac8e8d3479735d925e92c9ed953578)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** bank amounts are read in the minor units of their own currency ([e883c01](https://github.com/okkes/munnimok/commit/e883c01ab8b02ecd74c945a0e49ac1af6dbebfdf)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** every shop reads a payment word from one table ([09da50f](https://github.com/okkes/munnimok/commit/09da50f47e5f4eef441daac4b81ef5dd1b17af6a))
* **connector:** one cookie-jar reader for the shops, matching a cookie to its own domain ([f50d460](https://github.com/okkes/munnimok/commit/f50d4609044cc4de6da734f9c9582469940d4d63)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** one person's waiting jobs leave room in the queue for everybody else ([08838dd](https://github.com/okkes/munnimok/commit/08838dd721aa6c252e835f3b4da84027bd516c0d)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** one unreadable amount on a one-line receipt no longer ends the run ([04f945f](https://github.com/okkes/munnimok/commit/04f945f87e04322d8e459b36134a3cc59f52d3ea)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **connector:** registry amounts are read in the minor units of their stated currency ([3dbaac2](https://github.com/okkes/munnimok/commit/3dbaac2ea66133d167ee1e0dd5ae1691d9dd3c43)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connectors:** a puzzle's frame is drawn whole in a streamed sign-in ([23cf824](https://github.com/okkes/munnimok/commit/23cf824a7b42ab72d7df1c2db676d38d3fa3f1c2)), refs [#812](https://github.com/okkes/munnimok/issues/812)
* **connector:** shop amounts are read in the minor units of their own currency ([902065d](https://github.com/okkes/munnimok/commit/902065dc6a7ebafc3ad13469e83579041c22787c)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** the fleet's readiness counts the machines the fleet enrolled ([68cc029](https://github.com/okkes/munnimok/commit/68cc02935f294c849f78685cf0fb9aaf6c7fd9f9)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **connector:** the live view asks again for the page's newest picture after the browser waited on answers ([6ea7645](https://github.com/okkes/munnimok/commit/6ea7645726fe46999a572e7236235ef2592126fd)), refs [#803](https://github.com/okkes/munnimok/issues/803)
* **connector:** the operator's own runs are no part of a person's queue share ([9db6117](https://github.com/okkes/munnimok/commit/9db6117cae3e27e04d58b188a921f590bf1519d5)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **currency:** an account whose bank names no currency is read as it stands ([22549d6](https://github.com/okkes/munnimok/commit/22549d6da49f51507915a6196d05b88823a8a392)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **events:** another space's payment in another currency counts in a shared event's total ([3b2923f](https://github.com/okkes/munnimok/commit/3b2923faf560c4cc3604df992a1625bf0feb85de)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **lab:** a scaffolded shop's recordings land beside its tests, where shop fixtures are embedded ([02bd09d](https://github.com/okkes/munnimok/commit/02bd09daf9cfa5721a42d55002799e283ba887c5)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **receipts:** marked receipts without a rate no longer read "total not known" ([78fbd68](https://github.com/okkes/munnimok/commit/78fbd6828159698be39128cc445fee167f25c14c)), refs [#806](https://github.com/okkes/munnimok/issues/806)
* **receipts:** the note for an answer that counts fewer pieces of a line says so ([ac67863](https://github.com/okkes/munnimok/commit/ac678630a1b2189b47b67f9d00fb853711ebf159)), refs [#808](https://github.com/okkes/munnimok/issues/808)
* **receipts:** the walk after a bulk confirm shows a payment's own receipt marked ([bfb0c6f](https://github.com/okkes/munnimok/commit/bfb0c6f73a608a5183262ed913f17d180f6bba92)), refs [#806](https://github.com/okkes/munnimok/issues/806)
* **server,web:** the move to an opening counts only rows in the account's own currency ([4db83e9](https://github.com/okkes/munnimok/commit/4db83e989bcab64f58ba9efd523ac1a33195a9b5))
* **web,api:** a file's row is taken for a new entry only when it carries that entry's text ([cf0add5](https://github.com/okkes/munnimok/commit/cf0add5173affe607d0bbe5eedcaa9adbad8e0cf))
* **web,api:** a statement file keeps every entry and knows a payment its account already holds ([6921404](https://github.com/okkes/munnimok/commit/6921404ca528932c2051b2da2343a219abe63e11))
* **web:** "Leave" on a screen's discard ask steps back through the router ([b964fdc](https://github.com/okkes/munnimok/commit/b964fdcb99c1b9f55d883e0d6bd4c92843184af2)), refs [#817](https://github.com/okkes/munnimok/issues/817)
* **web:** a "not counted" note starts where the figure above it starts ([cc78031](https://github.com/okkes/munnimok/commit/cc780317b06c568f68bb54abdc36cee46cc8f162)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** a "not counted" note under a Home card takes the card's inset ([e9a89d3](https://github.com/okkes/munnimok/commit/e9a89d34be3179136715481519f41de0a293604b)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** a CAMT.053 amount is read in minor units of the currency it states ([f7a43c5](https://github.com/okkes/munnimok/commit/f7a43c5218023d352580007424433166db4260f2)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a category spread opened after the amount or its currency changed shows what the save will keep ([7c7d97a](https://github.com/okkes/munnimok/commit/7c7d97ae8e87f936f9e13469ffce5bda3586ddeb)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a converted amount is scaled between currencies of different decimals ([1a7c2c7](https://github.com/okkes/munnimok/commit/1a7c2c7769c55480b2f89c1d03adb169a8efe76a)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a counter entry's id names the payment and the account ([8d6e1f8](https://github.com/okkes/munnimok/commit/8d6e1f843c54254154a09311ecaca29d28f9333c)), refs [#820](https://github.com/okkes/munnimok/issues/820)
* **web:** a counter leg that cannot be taken off a replaced row stops the move instead of staying behind ([de214ef](https://github.com/okkes/munnimok/commit/de214efc3803c8d27d109d9ce455db3b4874e63a)), refs [#793](https://github.com/okkes/munnimok/issues/793)
* **web:** a counter pick in the bulk queue that does not save says so and stays on its row ([c1e9d44](https://github.com/okkes/munnimok/commit/c1e9d4430c70cedc6e34a407d41d6318e1fe567c)), refs [#802](https://github.com/okkes/munnimok/issues/802)
* **web:** a counter pick that does not save is said on every counter queue ([c173d12](https://github.com/okkes/munnimok/commit/c173d127a004c07dda12d87d85453591cca49dd1))
* **web:** a counterparty's regular payment is compared with a payment in one currency ([e3d512a](https://github.com/okkes/munnimok/commit/e3d512a2c74f34188f656f030f27da2489a291ac)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a day's income marks the cashflow graph from 500 of the space's currency ([79af859](https://github.com/okkes/munnimok/commit/79af85942bdc5ffe919e127e2a8715950683515e)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a dismissed suggestion is remembered by its figure in hundredths and its currency ([0f248d4](https://github.com/okkes/munnimok/commit/0f248d48c33e9761d147c20215b6ad6902dc4415)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a hand-kept account's balance adds only rows in its own currency ([2ad4f92](https://github.com/okkes/munnimok/commit/2ad4f9263e6c49c468642916d703b5d42cb15046)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a hand-kept account's correction after a rollback counts rows by the balance's own rules ([c9fec08](https://github.com/okkes/munnimok/commit/c9fec089ff3e2dfcb6ba857bbfcffc416e277e78)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** a holding's lots, average cost and fees are shown in the holding's own currency ([080e451](https://github.com/okkes/munnimok/commit/080e4512b68e2a405aee6c73ecb3e1aa64cb8278)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a leftover counter entry ends, and a wallet's opening waits for a full copy ([4800633](https://github.com/okkes/munnimok/commit/4800633bd3ae245e57bb8606464c935754f21db0)), refs [#820](https://github.com/okkes/munnimok/issues/820)
* **web:** a link to an account a space stopped showing stays at start-up ([5d48922](https://github.com/okkes/munnimok/commit/5d48922cc5df0308dcdf2e386197e1ea8b2cbcaf)), refs [#815](https://github.com/okkes/munnimok/issues/815)
* **web:** a linking pass that fails after an import is reported and the others still run ([d072ff0](https://github.com/okkes/munnimok/commit/d072ff08f40cc39c8e0a6f261511295f89c23bcd)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a loan paid from an account in another currency is counted in the loan's currency ([e77a9e8](https://github.com/okkes/munnimok/commit/e77a9e8e274d5e463a54e2fd067619dc7b3069c1)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a loan started from a recurring cost or a suggestion starts in the currency its payment is in ([84a30b3](https://github.com/okkes/munnimok/commit/84a30b3a75ff4cc569df067c79a2c72e76b233f3)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a loan's card and its own screen show its figures in the currency the loan is kept in ([0456a50](https://github.com/okkes/munnimok/commit/0456a50e6f9426098a683f6fae83ccc2bb50fd2d)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a loan's payment in Coming up is shown in the loan's own currency ([dcf4e29](https://github.com/okkes/munnimok/commit/dcf4e29171fcb0cfa789ffb6b5de0d22af89511a)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a loan's payment match allows half a unit of the loan's own currency ([c07c96e](https://github.com/okkes/munnimok/commit/c07c96ebaa93b88e47560346fcc9b110856cdf1d)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a lot's worth is its quantity times its price on the typed digits ([e128f52](https://github.com/okkes/munnimok/commit/e128f52bae28208809828fa414508f9102e0a751)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a manual exchange rate that cannot be read keeps the rate that was saved ([6fc41e2](https://github.com/okkes/munnimok/commit/6fc41e2c87b6dfb62205d8c72a36b555b8f7f13d)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a merge refused in a space the server has not answered for yet keeps waiting ([eadda6d](https://github.com/okkes/munnimok/commit/eadda6d4a18f1ae0e9eb5058362129e7f8a2bb52)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** a new bank-account entry with a hand-kept counterparty, linked to the bank's row at save, moves that account once ([f9629c9](https://github.com/okkes/munnimok/commit/f9629c9ad0078624dd3f8c8ae4aaf4d6472aa7d6)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** a new scan is kept in the space's currency until a reading names another ([59ee8c0](https://github.com/okkes/munnimok/commit/59ee8c00367d90966e14ee946718d567b0399abe)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a new space that waits for tomorrow keeps its queue and is not pulled meanwhile ([4c128d8](https://github.com/okkes/munnimok/commit/4c128d868024938f7e60dedbe6fb30afa2c8bce4)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** a part and the existing row picked for it are paired together or not at all ([88609c5](https://github.com/okkes/munnimok/commit/88609c5a4b9aca74e740d83aedb1fe6e191a3428)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** a payback that brought more than it pays back is filed once ([f45df83](https://github.com/okkes/munnimok/commit/f45df8309b1ae3b5338f368f4c352d11617d20c9)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** a payment in a currency without two decimals can be attached to an event ([135c57d](https://github.com/okkes/munnimok/commit/135c57d130c8b315dd2ce776b29ae027a95f6a9d)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a payment is weighed against a recurring cost in the cost's own currency ([adfe506](https://github.com/okkes/munnimok/commit/adfe50671b66d1b9c75032997e9346cf00b8c60b)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a payment whose save failed stays on its form as typed, and Add saves it on the next tap ([d7e120e](https://github.com/okkes/munnimok/commit/d7e120e8d7c56fbaffa5b61a68e4791b60a9b552)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** a payment's page shows a recurring cost and a credit's parts in their own currency ([3542a78](https://github.com/okkes/munnimok/commit/3542a78f5e2feddb199c49bf0b2b3b08d1e11d4a)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a person's other device has the server finish a merge across two feeds ([ed8a6c2](https://github.com/okkes/munnimok/commit/ed8a6c253ee2c79aff5e5da15e2b9f79534771d2)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** a photo receipt states the currency of the payment its total is taken from ([a7ded8e](https://github.com/okkes/munnimok/commit/a7ded8e2a2954c8827137e7f67500f1a9b9c6042)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a photographed receipt is named in the language shown ([1ccffa6](https://github.com/okkes/munnimok/commit/1ccffa6caf21421d3ca554a065c9fc619cf136a2)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** a plan figure worked out from a converted amount carries the same mark ([6ec5892](https://github.com/okkes/munnimok/commit/6ec5892daaabe85984d2b6e10245138de4949719)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a plan sets aside a cost or loan kept in another currency in its own money ([c8727d4](https://github.com/okkes/munnimok/commit/c8727d4cf3658dc1d0af9a58f99c67e587973168)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a rates request the server refused is not repeated by every screen ([db63881](https://github.com/okkes/munnimok/commit/db6388106fa107bec01b8b0c4ef453fb64812bee)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a receipt figure that is missing is read out as "Not known" ([b4d6cdd](https://github.com/okkes/munnimok/commit/b4d6cddf12df9d63f7802bdec46abf51954f29ea)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** a receipt line without a price is marked exactly as the server marks it ([42e4e6e](https://github.com/okkes/munnimok/commit/42e4e6ec288f057db2b296985f0553da9d566b36)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** a receipt or line that arrives without its amount field reads as not known ([fea09e8](https://github.com/okkes/munnimok/commit/fea09e8f1a305947f08a0ed97dc299c7a98cd986)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** a receipt that names no currency reads the same on every screen ([c63c3f7](https://github.com/okkes/munnimok/commit/c63c3f7dd8a96e7e8de6e41fab70a2a84e969f24)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a receipt's link changes can be written in the set of the step they belong to ([40ae277](https://github.com/okkes/munnimok/commit/40ae277b44bd7ceb24501a22eef540a9b0c803a2)), refs [#802](https://github.com/okkes/munnimok/issues/802)
* **web:** a recurring cost paid into an account is weighed in the cost's own currency ([fe873d5](https://github.com/okkes/munnimok/commit/fe873d5756c6e76032c2de8fc0cae020526cef6c)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a recurring cost's new category reaches all of its payments or none of them ([a041e47](https://github.com/okkes/munnimok/commit/a041e4793d72b7df9cbdf839a0c7c19833accdc5)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** a recurring cost's price change is read only from charges in its own currency ([d1bfeeb](https://github.com/okkes/munnimok/commit/d1bfeeb41698a552148a1d515b848ff8d5c721d6)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a reimbursement is suggested by what the payment expects back ([ff62e9c](https://github.com/okkes/munnimok/commit/ff62e9cd4ada080a5fea3eddd1939eebd9e6780c)), refs [#809](https://github.com/okkes/munnimok/issues/809)
* **web:** a reimbursement no longer takes a loan payment's counterpart off the loan ([0a079dd](https://github.com/okkes/munnimok/commit/0a079dd6f88bb66068a379a648c975614e2807ff)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a reimbursement suggestion in another currency is not scored on its size ([63d67e3](https://github.com/okkes/munnimok/commit/63d67e3dd8d191ad37d95fb5b61527d0846a0dac)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a request to the API gives up after 90 seconds without an answer ([71fc0a9](https://github.com/okkes/munnimok/commit/71fc0a9d51a6ae1ba92cf24aa1305afefe4fe79b)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a reserved payment added to a shared split hands that to its booking ([9ac9d43](https://github.com/okkes/munnimok/commit/9ac9d4315489d905517b75592f956a5e97f5cb52)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a review confirm writes the card, its similar payments and their pairings together or not at all ([d7e1c12](https://github.com/okkes/munnimok/commit/d7e1c12e9929560bff8ccabab385e9a4bcbb9201)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** a save that links a payment no longer waits for a file inside its set ([7a2a0e2](https://github.com/okkes/munnimok/commit/7a2a0e26c94e15bc854b32849dbde110043cd560)), refs [#816](https://github.com/okkes/munnimok/issues/816)
* **web:** a scan kept with 0 for "no amount yet" shows its total as not known, never 0,00 ([d4ce633](https://github.com/okkes/munnimok/commit/d4ce63395e1c4d75813be33e81f5dc83687ae9e0)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** a shared event reads a reimbursement between two currencies in each payment's own ([831c496](https://github.com/okkes/munnimok/commit/831c4962ba817e7bbb8f76d1db609d91e629863d)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a slow sign-in refresh no longer stops the windows from taking turns ([61c15da](https://github.com/okkes/munnimok/commit/61c15da9b2b4831f2575dd5bc4df4edd31777b3a)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a space that does not show the account a merge folded into keeps its own records of the matched payments ([3f4d29a](https://github.com/okkes/munnimok/commit/3f4d29a591d457bfd665f4c85a219c06f504785a)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** a space that holds a payment in an event is named only once its name is read ([7113872](https://github.com/okkes/munnimok/commit/7113872cc2e246d4e8a97b81213b8d8212bc1261))
* **web:** a space the server would not create stays on the device with what was kept aside ([11bcc89](https://github.com/okkes/munnimok/commit/11bcc89c8e577f5f517757ba6ffb3ffb16019cda)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** a space's name that is still loading is said as loading to a screen reader ([b212423](https://github.com/okkes/munnimok/commit/b2124235fe1677f54ba30d9a059c813cba71482f)), refs [#805](https://github.com/okkes/munnimok/issues/805)
* **web:** a split part nothing pays back draws no empty reimbursements card ([4afde1d](https://github.com/okkes/munnimok/commit/4afde1dc07160bff9332e01bddaa5fbb1a206fa3)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** a split's push names its amount in the currency's own decimals ([3e964fc](https://github.com/okkes/munnimok/commit/3e964fcc4406334f899bea0ed385a814b34f4f4a)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a start leaves a chain of merges standing ([e5bcb9f](https://github.com/okkes/munnimok/commit/e5bcb9f50ced8f19cc6f3d44dd3b06e60def4559)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** a statement into a hand-kept account is held against the rows in the account's currency ([ea5180d](https://github.com/okkes/munnimok/commit/ea5180d22a83e297c5cd2888d32ec6c03d577aae)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a stopped sync starts no further round on a late nudge ([68a33cb](https://github.com/okkes/munnimok/commit/68a33cb2babcad465c861bba3dac39228589b45e)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** a switched-off button is clearly dimmer than a switched-on one in both themes ([88a4b8f](https://github.com/okkes/munnimok/commit/88a4b8fcd233ff4b371dffce689f4f4ffa4c8cc7)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** a Trends balance figure that adds a converted balance reads ≈ ([7d7ee86](https://github.com/okkes/munnimok/commit/7d7ee8689630d44afb4d20d095d53619e21f0ddc)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** a Trends spending figure that holds a converted amount carries the estimate mark ([410b9bb](https://github.com/okkes/munnimok/commit/410b9bb50dbb4a41c23973f0eb591dc5866651d0)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** a typed line amount that is no amount is named on Apply instead of being left out ([2f33809](https://github.com/okkes/munnimok/commit/2f33809a88435f6e10c6a9f374d44954e313bc07)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** an account filled from a statement file says it was imported, not synced ([04d11e2](https://github.com/okkes/munnimok/commit/04d11e2d227351063a86e2f70ae4144bebb1fc20)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** an account taken over by hand leaves entries in another currency out of its balance ([d9c8ada](https://github.com/okkes/munnimok/commit/d9c8adaa21c5bad6d13b7b2206669f837f11a6e3)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** an amount a rate worked out says so on the payment page ([bd04af9](https://github.com/okkes/munnimok/commit/bd04af9abcc701d045ff3aee5e304f2a4e6c352c)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** an amount finer than its currency holds is ringed red as soon as it is typed ([907469c](https://github.com/okkes/munnimok/commit/907469c1e113ef2abb26d57d979c2bf9a230ce3b)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** an amount search reads each transaction in its currency's decimals ([cd17148](https://github.com/okkes/munnimok/commit/cd17148e96e77483868578bdafaa1eed4afcbdec)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** an amount whose bank stated no currency stands without a code ([f79bee1](https://github.com/okkes/munnimok/commit/f79bee1489a65d36a1c3b963fc156754cb275698)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** an empty amount field shows the decimals of its currency ([82ecfef](https://github.com/okkes/munnimok/commit/82ecfefba6e0f8d84535f9497f4bedf8a0131a00)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** an empty amount on the link screen shows a figure, not its name ([11e276f](https://github.com/okkes/munnimok/commit/11e276ff60f0ec450c7616d9814666882c05d702)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** an entry counted on top of a bank balance must be in the account's currency ([83d05f3](https://github.com/okkes/munnimok/commit/83d05f37b2cfd0cf041c42f4145685224210718c)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** an entry taken off a payment can be made again from the payment's page ([06db16f](https://github.com/okkes/munnimok/commit/06db16fca01eb41494e84f2192fa20600feb952d)), refs [#826](https://github.com/okkes/munnimok/issues/826)
* **web:** an event claim's unit key counts hundredths of the major unit in every currency ([365cf7e](https://github.com/okkes/munnimok/commit/365cf7ebe256d7c2051e8d8bae9db517b93ac8b6)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** an event's category filter lists every payment with an entry in that category ([46b8010](https://github.com/okkes/munnimok/commit/46b80100651dac395f03bc50454574fef54953a2)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** an event's estimate in another currency is planned in the space's money ([672e5e6](https://github.com/okkes/munnimok/commit/672e5e6569c6c0457c20057d07796d38644165d5)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** an event's preview and card say when the total is an estimate or leaves a payment out ([ea6ab27](https://github.com/okkes/munnimok/commit/ea6ab275b0a416acd55d733d2351a58278f754f4)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** an imported holding is kept in the currency the broker booked its cost in ([aed5971](https://github.com/okkes/munnimok/commit/aed597137bd0e079131e25a7e8b9fae5cc534d94)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** an Unplanned row reads ≈ when what it spent holds a payment from another currency ([167074c](https://github.com/okkes/munnimok/commit/167074c5adf5e138ef04cc52cf183fbc1dfdf56f)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** another device keeps a merge the server has not taken yet, and asks the server to finish it ([a1a644c](https://github.com/okkes/munnimok/commit/a1a644cc0ebaf193fad334f74602f7381ca6c80f)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** another space's name shows a placeholder while it is read, and the event picker no longer waits for it ([7211605](https://github.com/okkes/munnimok/commit/72116056106e4d4c35ef19061587aa55fa751b80)), refs [#805](https://github.com/okkes/munnimok/issues/805)
* **web:** back closes the open sheet like its own close control ([f08ed80](https://github.com/okkes/munnimok/commit/f08ed80809468d879baf8ee19bc5f1902918e23e)), refs [#817](https://github.com/okkes/munnimok/issues/817)
* **web:** back on a sheet takes no second entry while the sheet closes ([0238303](https://github.com/okkes/munnimok/commit/0238303f7028951ebd36b9347097dacdb2e769c1)), refs [#817](https://github.com/okkes/munnimok/issues/817)
* **web:** categorise by receipt strikes lines only when one choice of them makes the payment exactly ([f25174a](https://github.com/okkes/munnimok/commit/f25174aea95d0be9665747836bd58e4d3ef436cf))
* **web:** Compare and Breakdown say "≈" only on a figure that holds a converted amount ([c78f84a](https://github.com/okkes/munnimok/commit/c78f84ac980f7409a93560cc02d9fe1141d49514)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** crash and timing reports name a join or invitation link by its route only ([8b262fb](https://github.com/okkes/munnimok/commit/8b262fb2b4b8857b022e188c4f377fb0aca99fb7)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** debts in several currencies are summed per currency and totalled at a rate ([f8e9f64](https://github.com/okkes/munnimok/commit/f8e9f6430e1a89d26eaf1a1aa5643e38d1f6cbc9)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** each holding is valued in its own currency and the portfolio total converts through the exchange rates ([2dd2f08](https://github.com/okkes/munnimok/commit/2dd2f08d48fa98f8c71be3426911f9cd3c357cef)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** entry links, reserved bookings and the history-start counts read a replaced record as the lists do ([1ae29f2](https://github.com/okkes/munnimok/commit/1ae29f2b083a2ef939d913c5aacfb965a1419d94)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** every figure on an event's page that holds a converted payment reads ≈ ([7ba0718](https://github.com/okkes/munnimok/commit/7ba0718e083eb223b03cf4ee1c9c02b193665e3e)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** every profile converts with the rates its own device already keeps ([0d31d8b](https://github.com/okkes/munnimok/commit/0d31d8b2d3b22ea392435a768aea60aab20742eb)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** focusing a checkbox or a switch no longer scrolls the page as if a keyboard came up ([e1a8156](https://github.com/okkes/munnimok/commit/e1a8156da5654f4903dcc13ed48ec61ecaf7a1b3)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** Home's Budgets block and event tile say when they left out an amount without a rate ([6d7552b](https://github.com/okkes/munnimok/commit/6d7552b4a0fa017ec36254e7e734925648e2c591)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** ING and PayPal statement amounts are read in minor units of their currency ([ceea910](https://github.com/okkes/munnimok/commit/ceea9106a5484bb45b35546193bb5fef493e1aa0)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** insights measure amounts in whole units of their own currency ([5ff5006](https://github.com/okkes/munnimok/commit/5ff50063fe16405ad66f1b82caa9413550505a19)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** investment prices and DEGIRO totals become minor units of their currency ([9c04e15](https://github.com/okkes/munnimok/commit/9c04e153a2196218976d9474f58535a09ca1b897)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** linking an entry to its bank row, and taking them apart, stand or fall whole ([a544818](https://github.com/okkes/munnimok/commit/a5448183aab8ff767d25ec79fe7e6bf487f817c0)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** many rows written as derived are each stamped behind their own row ([44001bd](https://github.com/okkes/munnimok/commit/44001bdf7faf4c60ca28adddcae2dcfba9a434cd)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** money coming in is read as a split's payment only in the split's own currency ([83faf8c](https://github.com/okkes/munnimok/commit/83faf8c26c2cbf583454d919cbf81f32f21e9416)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** money filed as a reimbursement is not linked back as a transfer ([f356eb4](https://github.com/okkes/munnimok/commit/f356eb469cfe1ca2573e3705f1b8da0b55d7e5c7)), refs [#814](https://github.com/okkes/munnimok/issues/814)
* **web:** one transaction has a sentence of its own ([c855f0b](https://github.com/okkes/munnimok/commit/c855f0b387b5f8b23f54c195e365556bd3a54691)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** only rows that keep amounts carry the mark, and a mirrored move is laid down word for word ([2ed5ed3](https://github.com/okkes/munnimok/commit/2ed5ed374a40221b83f83cc249c453d95bead247)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** payday, bill, double-charge and pay floors count whole units of the amount's currency ([33e4b08](https://github.com/okkes/munnimok/commit/33e4b08e79f18a236e8f9e855a7cb1d28ed325ed)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** picking a transfer's other row on a transaction pairs both sides or neither ([698dc70](https://github.com/okkes/munnimok/commit/698dc70164463ab62374cc6ead05c84ef38a4559)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** picking another bank row for an entry moves the link whole ([2cf2ebc](https://github.com/okkes/munnimok/commit/2cf2ebcbfc9d68f36b79b930016d4bedc80b318e)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** planning marks a target, Fund all and Not funded with ≈ when they hold a converted amount ([39b1954](https://github.com/okkes/munnimok/commit/39b19542b217c7afe24bee471f5b1edd3a47a260)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** receipts staged on a review card stand in the order the payment holds them ([d887375](https://github.com/okkes/munnimok/commit/d8873757d0527784f0e43516244c533947230c93)), refs [#806](https://github.com/okkes/munnimok/issues/806)
* **web:** safe to spend turns amber under ten a day in the space's currency ([b118d7f](https://github.com/okkes/munnimok/commit/b118d7f493fc1ec9320aac4bffd5e7c882b2314a)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** short chart amounts read the currency's own decimals ([00d7b12](https://github.com/okkes/munnimok/commit/00d7b1234a491420927fe84069ecf96a73b44eb9)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** starting a plan and starting over stand or fall whole ([507c80a](https://github.com/okkes/munnimok/commit/507c80aed2f573c99b2158534293363a47cabc63)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** taking a linked entry apart on the review card says so when it fails ([6185f7e](https://github.com/okkes/munnimok/commit/6185f7eda7493ecd0777fac676d2d6516b01c4d9)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** taking a statement import back leaves the balance that agrees with what is left ([5753cf9](https://github.com/okkes/munnimok/commit/5753cf962e19d49c5ad8dfad9b4e71993def671d)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** text on the red fill keeps its contrast in the dark theme ([eb5694a](https://github.com/okkes/munnimok/commit/eb5694ac08cc7f9e4370b2ddbff81901d79d88d6)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** the "another picture" buttons of a receipt each take a line of their own ([a60dd3b](https://github.com/okkes/munnimok/commit/a60dd3b4855b7918efffa44aef535e8f799124f0)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** the amount field's note about a switched currency is an output element ([38f8b2e](https://github.com/okkes/munnimok/commit/38f8b2e5f8b4484d2d8753c8ce8ae45d03fcfac9)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the app asks no connector address of a server that runs no connectors ([1787a74](https://github.com/okkes/munnimok/commit/1787a747d2ff43d8429a8676cb62a01749479005)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** the background budget alert converts a payment at the rate the device holds ([9b8964b](https://github.com/okkes/munnimok/commit/9b8964b504ad2aa929621ee789896c8ab3bce461)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the background flush leaves a queue the server asks to send later to the app ([7cddc7f](https://github.com/okkes/munnimok/commit/7cddc7f091ab253d079ab78921c3e7ab3640e777)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** the balance chart's words keep their size in a wide window and no longer overlap ([e0b249b](https://github.com/okkes/munnimok/commit/e0b249bacc07226ac589ec25c2cfcf9fd7b950ee)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** the broker export's figures keep the currency the file states beside each one ([a2d9ad2](https://github.com/okkes/munnimok/commit/a2d9ad2c6c847cc68f0926b4da616fe884d904f8)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the browser's own controls follow the theme ([e8519a4](https://github.com/okkes/munnimok/commit/e8519a4b06883be8b7dc0afde7ef8e97ae1eab08)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** the cash-flow forecast walks recurring costs converted, and Trends says what it left out ([6788943](https://github.com/okkes/munnimok/commit/678894313baecc260ac1c860c6c7f3f6d4192cd6)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the counter transaction line of the review card wraps instead of being cut off ([077dbf5](https://github.com/okkes/munnimok/commit/077dbf50308a118f9a3236a1f9bee213c2f05b45)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** the CSV export writes each amount with its own currency's decimals ([b838c18](https://github.com/okkes/munnimok/commit/b838c186cdbd3e0a2363432d458b432132765b84)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** the debt plan's presets and sliders are whole units of the plan's currency ([b3c0650](https://github.com/okkes/munnimok/commit/b3c0650d01975411c1431ca27bfc46f0f815f112)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the device keeps rates for the currencies its holdings and their quotes are in ([ba81f20](https://github.com/okkes/munnimok/commit/ba81f203ce0fe5bce84ad78f2fb48a650bcfb566)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the end-date search finds the smallest extra in whole units of the loan's currency ([d460694](https://github.com/okkes/munnimok/commit/d460694297e64cfdf41a0e4062028004867a5d71)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** the fill pass checks a waiting row and fills it in one set ([d4afeaf](https://github.com/okkes/munnimok/commit/d4afeafe4fb51955fba34e80759504ac18956639)), refs [#802](https://github.com/okkes/munnimok/issues/802)
* **web:** the friends page says when an accept, decline or remove did not go through ([4b63152](https://github.com/okkes/munnimok/commit/4b6315275c69482c596ef495d19e2ce86057d673)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** the least slack a payment may lie off a recurring cost, a loan plan or a receipt is counted in its own currency ([f15e644](https://github.com/okkes/munnimok/commit/f15e64437c27ac111489bbe3f4e3d338463ef85a)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the match card shows a worked-out total with ≈ as everywhere else ([28f85a5](https://github.com/okkes/munnimok/commit/28f85a5c404d771abd28f8cfc5445b986afe257d)), refs [#797](https://github.com/okkes/munnimok/issues/797)
* **web:** the older totals read the kept rates for every profile, as the rate book does ([1551a06](https://github.com/okkes/munnimok/commit/1551a0682da058717f2353d9d60c2d8d5927c7a1)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the overlapping-subscriptions insight converts each service, or leaves it out ([e9cf684](https://github.com/okkes/munnimok/commit/e9cf684a49fca2b95d319b2273f486762b9604ff)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the paid-back links picked on a review card are saved in one set with its confirm ([0172356](https://github.com/okkes/munnimok/commit/0172356da76e816bbb242ece7086ef6cf8a06f7c))
* **web:** the paid-back links picked while adding are saved in one set with the entry and its history line ([8d0b706](https://github.com/okkes/munnimok/commit/8d0b7064662011426b7f1635c4b976d4303e477f)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** the payment filter's amount bounds hold a row against the number it shows ([f6ad0c3](https://github.com/okkes/munnimok/commit/f6ad0c365b9c548940224afec90b99f7004cdc0a)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** the payoff planner writes its extra in whole units of the plan's currency ([e07170b](https://github.com/okkes/munnimok/commit/e07170bbeafa2dae7474afba1a500227fc799896)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** the per-sibling counter queue pairs each sibling with its pick or not at all ([5a14896](https://github.com/okkes/munnimok/commit/5a148964dae560e6a121d5bbc6ed973852c35b97)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** the pick door on a transaction pairs both rows or neither ([dfcaab6](https://github.com/okkes/munnimok/commit/dfcaab656de82a6fc515fa4bf127710164692094)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** the placeholder for another space's name is a status output instead of an image role ([3d37ea2](https://github.com/okkes/munnimok/commit/3d37ea226fe15a91612d3ccdf783d8a3b14b5ed0)), refs [#805](https://github.com/okkes/munnimok/issues/805)
* **web:** the plan's head marks what was spent only when a payment in it was converted ([edc690b](https://github.com/okkes/munnimok/commit/edc690bd12f236403bd98a641615ac6467be0f90)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the plan's head, pool sheet and rows mark converted figures and say what they left out ([0f51241](https://github.com/okkes/munnimok/commit/0f51241beb02223ad399c00f154228ca11c047e0)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the plan's note counts an earlier event payment that has no exchange rate ([e05cbab](https://github.com/okkes/munnimok/commit/e05cbab2f923dda09e702b9d2022973117a9aa80)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the plan's pool and spending count other currencies converted, or leave them out ([41335bc](https://github.com/okkes/munnimok/commit/41335bce778ac27d7fcaf1822d6cdced26bf7be0)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the rate fill asks nothing older than the first ECB fixing ([f43b941](https://github.com/okkes/munnimok/commit/f43b9413fcb252a4c54dad9ad59d026d9ed88238)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the receipt reader reads its prices in the receipt's currency ([ea35c49](https://github.com/okkes/munnimok/commit/ea35c49e3d6abb72b47964e51bcc7749b9586058)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** the recurring match sheet puts the picked payments under the cost together or not at all ([d4e9519](https://github.com/okkes/munnimok/commit/d4e951932a546b9bafbb079eae371765b1f35ebc)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** the recurring picker on a payment and on a review card shows each cost in its own currency ([25f055e](https://github.com/okkes/munnimok/commit/25f055e8702878c4121b4af801fd12b38ab07e36)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** the review card says what a loan still owes in the loan's own currency ([b5e55ac](https://github.com/okkes/munnimok/commit/b5e55ac49cee9736e20dde4867fa20ec4bf9ca2b)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** the review card's Confirm settles its receipt in the same set and keeps a filing by receipt lines ([b90391a](https://github.com/okkes/munnimok/commit/b90391a6934aeb0ce63a2a8295e6af5a6fea335c)), refs [#802](https://github.com/okkes/munnimok/issues/802)
* **web:** the review card's recurring picker lists each cost in the space's currency ([604040a](https://github.com/okkes/munnimok/commit/604040a39df3d916f323a69e21125f31277f8149)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** the sheets' history is followed from the first render, not from the router's making ([8ef3a95](https://github.com/okkes/munnimok/commit/8ef3a956060e8b143b956db9fb5dc88c29b35a8a)), refs [#817](https://github.com/okkes/munnimok/issues/817)
* **web:** the split editor's empty second part starts in the payment's decimals ([1cea473](https://github.com/okkes/munnimok/commit/1cea4732cd83797dc657f4e85dce41408f17141b)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** the stacked "another picture" buttons keep their full height ([dd31375](https://github.com/okkes/munnimok/commit/dd313750692ee25950218b99af4aea37d6cdbde3)), refs [#819](https://github.com/okkes/munnimok/issues/819)
* **web:** the transaction form saves an entry and its counter leg together or not at all ([2f9cd05](https://github.com/okkes/munnimok/commit/2f9cd059b3513d12fb3cb0730a4b34963f62e99d)), refs [#793](https://github.com/okkes/munnimok/issues/793)
* **web:** the transfer matcher pairs both legs together or neither ([041ead6](https://github.com/okkes/munnimok/commit/041ead60b270a80935cef37c7ebb6ef660682bcb)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** Trends' Net worth and Cash flow notes count the balances their figures left out ([bad6143](https://github.com/okkes/munnimok/commit/bad6143f9d1208bbc0f9a05083269b69c0dab1de)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** two fill passes never work one space at once, and a pass can stop between rows ([086d387](https://github.com/okkes/munnimok/commit/086d387a1d7a24cdc2e40c1903fee2dea495eb60)), refs [#802](https://github.com/okkes/munnimok/issues/802)
* **web:** two quick edits of the custom trend graphs both stay ([3edbd14](https://github.com/okkes/munnimok/commit/3edbd148ae6f6b6bc5d829aa0047fa9f5962a5ca)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** two sheets that open in one moment each get their history entry ([e922ffd](https://github.com/okkes/munnimok/commit/e922ffdf1a8506926766161f6e51d6ac610a4d20)), refs [#817](https://github.com/okkes/munnimok/issues/817)
* **web:** typing an amount digit by digit fills the currency's own decimals ([5d408be](https://github.com/okkes/munnimok/commit/5d408be2c9092c5cbd5dfe7070d199b8d8a11701)), refs [#799](https://github.com/okkes/munnimok/issues/799)
* **web:** unpairing a transaction lets both sides go together or not at all ([585f782](https://github.com/okkes/munnimok/commit/585f782668eadbc4dbfb9d1cb64c8befa5ac1311)), refs [#796](https://github.com/okkes/munnimok/issues/796)
* **web:** what a plan subject spent reads ≈ when it holds a payment from another currency ([b81df7e](https://github.com/okkes/munnimok/commit/b81df7efd82c2cfd6a51ecdd234312158bc62c0e)), refs [#804](https://github.com/okkes/munnimok/issues/804)
* **web:** with no rate known an amount counts as the same figure of the target currency ([db2c82c](https://github.com/okkes/munnimok/commit/db2c82ce31a41efa21b8ec5e1195d4fb5b7a3b64)), refs [#799](https://github.com/okkes/munnimok/issues/799)


### ⚡ Performance

* **web:** the payment page keeps one day formatter per language ([b47f577](https://github.com/okkes/munnimok/commit/b47f577c0cb135931b7ac49c7b30ae5e123f1a20)), refs [#799](https://github.com/okkes/munnimok/issues/799)


### 🛠️ Build System

* **deps:** the server tests run on xunit v3 ([48cc238](https://github.com/okkes/munnimok/commit/48cc2387a6adf00ab04b3358657ee67993c4d9d1)), refs [#818](https://github.com/okkes/munnimok/issues/818)

## [5.44.0](https://github.com/okkes/munnimok/compare/v5.43.0...v5.44.0) (2026-12-21)


### ✨ Features

* **web:** a loan's terms stand on the account's own sheet ([3c7602c](https://github.com/okkes/munnimok/commit/3c7602ce688d75eb365007cc7d70036826757a1c)), refs [#780](https://github.com/okkes/munnimok/issues/780)
* **web:** the attach-receipt sheet is reorganised and a receipt row opens its receipt ([50a9bdd](https://github.com/okkes/munnimok/commit/50a9bdd4a3de95b80c94d35de038db8343261072))


### 🐞 Bug Fixes

* **connectors:** a sync's steps scroll in their own box and say what was found ([bb8c98d](https://github.com/okkes/munnimok/commit/bb8c98d80c5060685bf8a32789360f1fa34afc87)), refs [#783](https://github.com/okkes/munnimok/issues/783)
* **web:** a device takes its events from their start once ([ec67c61](https://github.com/okkes/munnimok/commit/ec67c610f58793113d11d2787916d1d30b011d7a)), refs [#504](https://github.com/okkes/munnimok/issues/504)
* **web:** a payment put under a recurring cost by hand is reviewed ([53d3fbc](https://github.com/okkes/munnimok/commit/53d3fbc34ee53e2c54c4f6379a86e7a671ecbf22)), refs [#784](https://github.com/okkes/munnimok/issues/784)
* **web:** trends with nothing spent no longer leave a blank or a stray ring ([bb0ec5a](https://github.com/okkes/munnimok/commit/bb0ec5aa07990a4e69dd70416dcd26692c620d01)), refs [#785](https://github.com/okkes/munnimok/issues/785)

## [5.43.0](https://github.com/okkes/munnimok/compare/v5.42.0...v5.43.0) (2026-12-17)


### ✨ Features

* **auth:** an invited person chooses how to sign in at the first try ([#779](https://github.com/okkes/munnimok/issues/779)) ([a21217f](https://github.com/okkes/munnimok/commit/a21217fe2a713960f7d6f56b603661014916cef1))
* **connectors:** a running sync says what it does, with one count and one time ([#730](https://github.com/okkes/munnimok/issues/730)) ([56679ae](https://github.com/okkes/munnimok/commit/56679ae2a13c3eb9808705aa8cad4848b0ece0de))
* **connectors:** an ING loan comes with its interest, amount lent, monthly payment and payment day ([#780](https://github.com/okkes/munnimok/issues/780)) ([ad74a30](https://github.com/okkes/munnimok/commit/ad74a308acd168560beaf1e3b08a2d0599a3342e))
* **control:** the health of every environment's services, and each one's own lab ([#571](https://github.com/okkes/munnimok/issues/571)) ([047d9c1](https://github.com/okkes/munnimok/commit/047d9c1f6e659ade343efdc3f8e888c71a2eebbc))
* **native:** the shells say how the database key stands, and handle the database files ([#739](https://github.com/okkes/munnimok/issues/739)) ([543774b](https://github.com/okkes/munnimok/commit/543774b6f43788fbb462703f13135f73c3f0187a))
* **web:** a backup file for offline profiles ([#739](https://github.com/okkes/munnimok/issues/739)) ([e3983a2](https://github.com/okkes/munnimok/commit/e3983a2ee5937eae73a28956e35ee37f6a2970a7))
* **web:** a phone has one encrypted database, with a way back for every fault ([#739](https://github.com/okkes/munnimok/issues/739)) ([5c23560](https://github.com/okkes/munnimok/commit/5c235609be26c150489827a15a760fd8241b2f16))
* **web:** the connecting screen says "Downloading your data" in one plain line ([#741](https://github.com/okkes/munnimok/issues/741)) ([f35c8ee](https://github.com/okkes/munnimok/commit/f35c8eee2111747c1b36990f2d2316261c0d8ffe))


### 🐞 Bug Fixes

* **admin:** the Catalog shows the categories by the names the app uses ([#777](https://github.com/okkes/munnimok/issues/777)) ([edd9e97](https://github.com/okkes/munnimok/commit/edd9e9795ad91a7b9794d9d59d68ddda4407cd04))
* **admin:** the menu and the catalog fit a phone ([02c074e](https://github.com/okkes/munnimok/commit/02c074e539e7c33a57bd698116348730b9518ed9))
* **api:** an invoice that comes after its receipt is put on it ([#734](https://github.com/okkes/munnimok/issues/734)) ([d59dde5](https://github.com/okkes/munnimok/commit/d59dde54686bacb80d5459db344cc3e0ff8034b7))
* **api:** picture search is no longer paused on a Brave plan paid from credit ([#778](https://github.com/okkes/munnimok/issues/778)) ([abdaa43](https://github.com/okkes/munnimok/commit/abdaa43a810ce902f544868837626c094e160a0c))
* **consoles:** a browser that was disconnected works again right after signing in ([#776](https://github.com/okkes/munnimok/issues/776)) ([abfb2cf](https://github.com/okkes/munnimok/commit/abfb2cf0e98452f37890eea107f5e5db328da13b))
* **web:** a loan payment that came back in full no longer pays the loan off ([#775](https://github.com/okkes/munnimok/issues/775)) ([d66eea1](https://github.com/okkes/munnimok/commit/d66eea1ab8a6f707d68676ee9c5dc0b2779610c4))
* **web:** a sign-in that cannot start says so on the login screen ([6277921](https://github.com/okkes/munnimok/commit/62779210b150234b9b3fca946eec421ee39e22e2))
* **web:** an offline profile closed during Mina's welcome is not asked for its form again ([3d24214](https://github.com/okkes/munnimok/commit/3d24214c5b804c2a27ad469533486e8cbe5415fd))
* **web:** the side a phone keeps for its clock and battery stays free ([#771](https://github.com/okkes/munnimok/issues/771)) ([ed87e32](https://github.com/okkes/munnimok/commit/ed87e329a172d3fe483f3845879abfe4a57efdd4))
* **web:** the tail of a "g" in a screen's title is no longer cut off ([2b914a7](https://github.com/okkes/munnimok/commit/2b914a76329f840d28907b48590d5d2cc827f2e4))

## [5.42.0](https://github.com/okkes/munnimok/compare/v5.41.0...v5.42.0) (2026-12-16)


### ✨ Features

* **web:** everything that waits in the review is filled in, the remembered title included ([#767](https://github.com/okkes/munnimok/issues/767)) ([8db5b10](https://github.com/okkes/munnimok/commit/8db5b101c679f0fbfaf732132d2e2f530ed59474))
* **web:** the review card stands in groups, and its receipt files right under the categories ([#718](https://github.com/okkes/munnimok/issues/718)) ([81bf33a](https://github.com/okkes/munnimok/commit/81bf33a12ec0bbadc9aa9bcf379a8464f504d86c))


### 🐞 Bug Fixes

* **connectors:** an agent's report on an unanswered question is no longer refused ([#734](https://github.com/okkes/munnimok/issues/734)) ([0718659](https://github.com/okkes/munnimok/commit/0718659e88e1050a09d8b932a5d6b315361afcb3))
* **connectors:** the agent's browser really says it has no passkeys ([#734](https://github.com/okkes/munnimok/issues/734)) ([a71fa37](https://github.com/okkes/munnimok/commit/a71fa372eedd3e0c01fe36b37fd6773c4898ccef))
* **connectors:** the Amazon sign-in picks the password where the shop asks how to sign in ([#734](https://github.com/okkes/munnimok/issues/734)) ([9cda7c6](https://github.com/okkes/munnimok/commit/9cda7c6c4dbc0a6571f51740c4551106dcfdfb37))
* **native:** the iPhone app starts on iOS 27 again ([#770](https://github.com/okkes/munnimok/issues/770)) ([f2d8898](https://github.com/okkes/munnimok/commit/f2d8898d0be4abf07701820480f114a92f225a86))
* **web:** a narrow list row keeps its Unreviewed mark ([#767](https://github.com/okkes/munnimok/issues/767)) ([896446b](https://github.com/okkes/munnimok/commit/896446b6930c03a1e2e3176d025b695296ccc5c0))
* **web:** the categorise sheet opens with munni's suggestions on the lines ([#768](https://github.com/okkes/munnimok/issues/768)) ([52575f6](https://github.com/okkes/munnimok/commit/52575f6c746cd9e01b9b6afe5917dc918214b6f0))
* **web:** the enlarged receipt picture opens over the look it was opened from ([#769](https://github.com/okkes/munnimok/issues/769)) ([74166dc](https://github.com/okkes/munnimok/commit/74166dceb09b998c2ec42c237cd8daec4fab31ea))
* **web:** what a receipt's lines say is written into the transaction that arrives ([#767](https://github.com/okkes/munnimok/issues/767)) ([0ac85bb](https://github.com/okkes/munnimok/commit/0ac85bb173c92061adfff19cfd53fed15337c654))


### 🛠️ Build System

* **deps:** only stable versions, nginx included ([97ba3f5](https://github.com/okkes/munnimok/commit/97ba3f5778ebecb7e9abb27e65716f16b55d72f9))

## [5.41.0](https://github.com/okkes/munnimok/compare/v5.40.0...v5.41.0) (2026-12-15)


### ✨ Features

* **connectors:** a closed live view notes the pictures its person was shown ([4279809](https://github.com/okkes/munnimok/commit/42798094a8eed25e53959ebf57c6408e7266be50)), refs [#734](https://github.com/okkes/munnimok/issues/734)
* **connectors:** the wire record names request kinds and what a script asked ([e2f494e](https://github.com/okkes/munnimok/commit/e2f494e506bf4ff9d7dc301ca07e065da2c98334)), refs [#734](https://github.com/okkes/munnimok/issues/734)


### 🐞 Bug Fixes

* **connectors:** an Amazon sign-in nobody finished says how the person left the page ([598fda1](https://github.com/okkes/munnimok/commit/598fda1ff2f8a337cb2196376c91956df10b83df)), refs [#734](https://github.com/okkes/munnimok/issues/734)

## [5.40.0](https://github.com/okkes/munnimok/compare/v5.39.1...v5.40.0) (2026-12-14)


### ✨ Features

* **web:** a receipt line files its own amount, and what does not add up is settled by rule ([#718](https://github.com/okkes/munnimok/issues/718)) ([8c903ae](https://github.com/okkes/munnimok/commit/8c903ae04043caf528c2c448e0bb84d18d9b82fa))
* **web:** a streamed page's desktop dialog takes the window ([#734](https://github.com/okkes/munnimok/issues/734)) ([303494f](https://github.com/okkes/munnimok/commit/303494f1ea3a7f82c9b5800bf34be14d3aaf4d40))


### 🐞 Bug Fixes

* a disconnected device whose session ran out still erases itself ([#685](https://github.com/okkes/munnimok/issues/685)) ([a7d3909](https://github.com/okkes/munnimok/commit/a7d39094cfba7811b3ebc740f9e5aee173810b9b))
* **api:** rows that share one sign-in are disconnected together ([#685](https://github.com/okkes/munnimok/issues/685)) ([a6f5ff8](https://github.com/okkes/munnimok/commit/a6f5ff85c29f3d6f5f234a7703edd99d647a5d85))
* **sync:** the server checks the app's version, and no answer is no verdict ([#752](https://github.com/okkes/munnimok/issues/752)) ([0456686](https://github.com/okkes/munnimok/commit/04566861bef5bf301f001cbb06f3b6e30109174f))
* the streamed page takes a mouse and a keyboard ([#734](https://github.com/okkes/munnimok/issues/734)) ([9457792](https://github.com/okkes/munnimok/commit/9457792980ce575cb25b107a44747101c2d5c730))
* **web:** a phone checks that its erase took, and a failed one stops the wipe ([#685](https://github.com/okkes/munnimok/issues/685)) ([7648b1a](https://github.com/okkes/munnimok/commit/7648b1aaa2b018d040afab811d994e94203ec775))

## [5.39.1](https://github.com/okkes/munnimok/compare/v5.39.0...v5.39.1) (2026-12-14)


### 🐞 Bug Fixes

* the iPhone app keeps its encrypted store at a start after hours away ([#754](https://github.com/okkes/munnimok/issues/754)) ([601e88b](https://github.com/okkes/munnimok/commit/601e88b75f6cf3419a536ee642cd6d6f4f2bd4dd))
* **web:** a code file that failed to load once is fetched again when it is asked again ([#754](https://github.com/okkes/munnimok/issues/754)) ([6e8751d](https://github.com/okkes/munnimok/commit/6e8751d7ee799cedbd5f63a225f6faa9422fc2f8))
* **web:** a receipt handed over just after midnight counts for that day ([#755](https://github.com/okkes/munnimok/issues/755)) ([c150c47](https://github.com/okkes/munnimok/commit/c150c47aa3564ab4bfd54c5c1f939d8c0b37b7e4))
* **web:** the encrypted store's code is part of the first script ([#754](https://github.com/okkes/munnimok/issues/754)) ([65da849](https://github.com/okkes/munnimok/commit/65da8498191361e70e08429a5e90b28c9cfb23de))

## [5.39.0](https://github.com/okkes/munnimok/compare/v5.38.0...v5.39.0) (2026-12-13)


### ✨ Features

* **web:** "no fixed payment" is a rhythm called Flexible, on a loan form that reaches the top edge ([#683](https://github.com/okkes/munnimok/issues/683)) ([d764488](https://github.com/okkes/munnimok/commit/d764488a688acec06ee93aa970865380b81bd687))
* **web:** "Scanned before?" lets you look at the kept receipt ([#743](https://github.com/okkes/munnimok/issues/743)) ([838dc45](https://github.com/okkes/munnimok/commit/838dc45bdc124fbb7405a1213b199489bf49c6b5))
* **web:** a counter transaction that is plainly the other side is linked without asking ([#745](https://github.com/okkes/munnimok/issues/745)) ([465022b](https://github.com/okkes/munnimok/commit/465022bae9f52adddfd6b9702dc86c66779715c5))
* **web:** a scanned receipt's screen offers the next scan ([#748](https://github.com/okkes/munnimok/issues/748)) ([688966e](https://github.com/okkes/munnimok/commit/688966eab4fce56c4e6849420e13fe47430aabb1))
* **web:** the link screens name the payment's day ([#744](https://github.com/okkes/munnimok/issues/744)) ([36fce04](https://github.com/okkes/munnimok/commit/36fce04b7b6e9df195f44d3a7b86cf9f5b81ed0e))
* **web:** the shared sheet has a size for long forms ([#683](https://github.com/okkes/munnimok/issues/683)) ([1faf2b9](https://github.com/okkes/munnimok/commit/1faf2b9138b0355f94dfdef904348a62782fe364))


### 🐞 Bug Fixes

* **nas:** a step that never returns no longer stops every later deploy ([#751](https://github.com/okkes/munnimok/issues/751)) ([55da521](https://github.com/okkes/munnimok/commit/55da521322b3d0d42113596e0c0ebe65f1e5f6a7))
* **web:** a browser stuck on an old build frees itself ([#742](https://github.com/okkes/munnimok/issues/742)) ([56226b9](https://github.com/okkes/munnimok/commit/56226b9a5049a1dc62c31945f3f49ca0d7a178ce))
* **web:** the connecting screen warns only when its count stands still ([#741](https://github.com/okkes/munnimok/issues/741)) ([aa405c0](https://github.com/okkes/munnimok/commit/aa405c0d4ecc4a0ecfdd0af34495008b3b118671))

## [5.38.0](https://github.com/okkes/munnimok/compare/v5.37.0...v5.38.0) (2026-12-13)


### ✨ Features

* **web:** a phone on its fallback store goes back to its encrypted store by itself ([#739](https://github.com/okkes/munnimok/issues/739)) ([e6287f5](https://github.com/okkes/munnimok/commit/e6287f5d4f9adcf5fd997eca3f0b2b9785aad1c9))
* **web:** start this device afresh, from Settings → Devices ([#739](https://github.com/okkes/munnimok/issues/739)) ([2b8be9c](https://github.com/okkes/munnimok/commit/2b8be9c78c0b15ffd5d136da7cf6fafbb0e47efd))
* **web:** the phone app is the same device after it was deleted and installed again ([#685](https://github.com/okkes/munnimok/issues/685)) ([0b11df0](https://github.com/okkes/munnimok/commit/0b11df00597905bdfc3e5d27249c610175efb243))
* **web:** the plan subject's "Fill to spent" tile wears a spent icon ([#692](https://github.com/okkes/munnimok/issues/692)) ([731e51f](https://github.com/okkes/munnimok/commit/731e51f1d4d5349d433834f618a3b399de30f80a))
* **web:** the receipt's categories sheet says when you are changing and when you are applying ([#718](https://github.com/okkes/munnimok/issues/718)) ([731b869](https://github.com/okkes/munnimok/commit/731b869b60d20ad94421a1402e68a8bf887f773a))


### 🐞 Bug Fixes

* **api:** a slow spell of the database is one issue in the error log, not one per request that waited ([#738](https://github.com/okkes/munnimok/issues/738)) ([a3651b1](https://github.com/okkes/munnimok/commit/a3651b1fb449348169404fc6ca5198e99525524b))
* **api:** a statement that failed is one issue in the error log, however long each attempt took ([#738](https://github.com/okkes/munnimok/issues/738)) ([c5e85f9](https://github.com/okkes/munnimok/commit/c5e85f9f21652d4dfa1f2578fb88cf6aefd303a9))
* **api:** the first requests after a start write the grant claim's moment once ([#738](https://github.com/okkes/munnimok/issues/738)) ([fd57d7d](https://github.com/okkes/munnimok/commit/fd57d7df8dcd744a12288eb664b8d3af190f1dac))
* **connectors:** a sign-in page says what it did on the wire after a press ([#734](https://github.com/okkes/munnimok/issues/734)) ([61ae93f](https://github.com/okkes/munnimok/commit/61ae93fb424e209eb1bb202f34645b8c02afbb1c))
* **connectors:** a sign-in press that landed no longer fails while the shop takes its time to answer ([#734](https://github.com/okkes/munnimok/issues/734)) ([2de8e41](https://github.com/okkes/munnimok/commit/2de8e4164c4896539e2621e3e8390f20ed486afa))
* **connectors:** an Amazon sign-in press that does not take goes to the person, and one that was sent is never sent twice ([#734](https://github.com/okkes/munnimok/issues/734)) ([a898398](https://github.com/okkes/munnimok/commit/a898398ac2503a59d6a0085adc10ce2ee5a48fec))
* **web:** a device row keeps its connected date in one piece ([#685](https://github.com/okkes/munnimok/issues/685)) ([eb9bb13](https://github.com/okkes/munnimok/commit/eb9bb13a2254f58493b54d52abd839a75901b545))
* **web:** a device that was disconnected elsewhere is not reported as a sync fault ([#738](https://github.com/okkes/munnimok/issues/738)) ([fcbc2d9](https://github.com/okkes/munnimok/commit/fcbc2d9597082abd18d6c9a42f3ad9898f07423b))
* **web:** a measurement taken while the app was put away is not sent ([#738](https://github.com/okkes/munnimok/issues/738)) ([5d5f50e](https://github.com/okkes/munnimok/commit/5d5f50ecf7eac9504dbcedf0a3d4c867cb981cc1))
* **web:** a sync round ends again on Safari 18 and older ([#737](https://github.com/okkes/munnimok/issues/737)) ([5c2752b](https://github.com/okkes/munnimok/commit/5c2752b0aa5bbc3e471e525a68b8f7a87f9fb5de))
* **web:** a sync that fails on the device itself says so, not "munni isn't available" ([#737](https://github.com/okkes/munnimok/issues/737)) ([9e1f19f](https://github.com/okkes/munnimok/commit/9e1f19fb9ce3d18f956ebf2efac4315290dda111))
* **web:** one failed load of the encrypted store's code no longer moves a phone to the fallback store ([#737](https://github.com/okkes/munnimok/issues/737)) ([2b06b27](https://github.com/okkes/munnimok/commit/2b06b27f62184319d6da99cbe82b7630b11cc0d8))
* **web:** the kept device id never holds the phone app's start ([#685](https://github.com/okkes/munnimok/issues/685)) ([f5f0fe9](https://github.com/okkes/munnimok/commit/f5f0fe9f046360792abc8533c4c4df4e3b681ff0))

## [5.37.0](https://github.com/okkes/munnimok/compare/v5.36.0...v5.37.0) (2026-12-11)


### ✨ Features

* a merged category is followed through the reader's answer per line ([#724](https://github.com/okkes/munnimok/issues/724)) ([ac4327b](https://github.com/okkes/munnimok/commit/ac4327bab98b5d3bfeb3c2d8a351a079b800e2e4))
* **api:** a cheap carrier bag on a receipt goes with what it carried ([#731](https://github.com/okkes/munnimok/issues/731)) ([f391ec4](https://github.com/okkes/munnimok/commit/f391ec46136dfba7972f08804bf716fa808db08b))
* **api:** a fetched product somebody already had categorised is answered without a read ([#724](https://github.com/okkes/munnimok/issues/724)) ([99fb9d3](https://github.com/okkes/munnimok/commit/99fb9d3ffef01d6339ab59909fbf9fd682417d9b))
* **api:** a file's older history beside a bank connection counts until its newest row ([#238](https://github.com/okkes/munnimok/issues/238)) ([1bc003d](https://github.com/okkes/munnimok/commit/1bc003d8f293aa8cd96213f7d5e7336ec978643f))
* **api:** a person's feeds name the accounts whose source they brought ([#238](https://github.com/okkes/munnimok/issues/238)) ([b8c5950](https://github.com/okkes/munnimok/commit/b8c5950481899a26f9b16b8f38eb6d5bfc5cd138))
* **api:** an account takes its rows from one primary connection, the others stand by ([#238](https://github.com/okkes/munnimok/issues/238)) ([a93abea](https://github.com/okkes/munnimok/commit/a93abea6ad2a8da0ebfa9df69ce7cb0bc083aa35))
* **api:** an event can live in a scope of its own that its spaces reach ([#727](https://github.com/okkes/munnimok/issues/727)) ([8179cfb](https://github.com/okkes/munnimok/commit/8179cfbae201060d1425687a0812896fa9336217))
* **api:** everyone who reads an account is told when no connection fetches it any more ([#238](https://github.com/okkes/munnimok/issues/238)) ([f4cf68a](https://github.com/okkes/munnimok/commit/f4cf68ab932d9231091a0f40aa0299ad0ace28e9))
* **api:** protocol 10 — an older app updates before it meets one reader answer per receipt line ([#724](https://github.com/okkes/munnimok/issues/724)) ([1c3a885](https://github.com/okkes/munnimok/commit/1c3a88573b55fcffaee283be65e608cec094822b))
* **api:** protocol 9 — an older app updates before it meets event scopes and merged accounts ([#727](https://github.com/okkes/munnimok/issues/727), [#238](https://github.com/okkes/munnimok/issues/238)) ([7168f9e](https://github.com/okkes/munnimok/commit/7168f9e45aa1a0383d805d81e98e699340106a98))
* **api:** receipt lines are categorised from munni's own English list, the whole receipt as context ([#724](https://github.com/okkes/munnimok/issues/724)) ([92eb40b](https://github.com/okkes/munnimok/commit/92eb40b5df185d627072ea9d51b1b1fa2e40ce38))
* **api:** receipt lines are no longer categorised by name alone ([#724](https://github.com/okkes/munnimok/issues/724)) ([ec7323c](https://github.com/okkes/munnimok/commit/ec7323c5b31f37f5f046cc14d649f89513138ae2))
* **api:** the holders of an account are told when someone else connects it or shows it in another space ([#238](https://github.com/okkes/munnimok/issues/238)) ([0c9da8f](https://github.com/okkes/munnimok/commit/0c9da8fe7b7ecf2528bd17b7e09413ea0ab7eeb8))
* **api:** the members of a space an event is shared with get a notification ([#727](https://github.com/okkes/munnimok/issues/727)) ([86a5357](https://github.com/okkes/munnimok/commit/86a5357d24b028b151b2686c6aeb5284dd221181))
* **api:** the operator's reader page says what the reader used since the start ([#724](https://github.com/okkes/munnimok/issues/724)) ([b3a5f12](https://github.com/okkes/munnimok/commit/b3a5f12c696cf693286bbe6adc4a6853dc375a03))
* **api:** the other spaces of an event read a space's payment in it until it leaves ([#727](https://github.com/okkes/munnimok/issues/727)) ([4e8714f](https://github.com/okkes/munnimok/commit/4e8714fb0d271c331616135e610382157462ab8e))
* **api:** the server moves every existing event into a scope of its own, once ([#727](https://github.com/okkes/munnimok/issues/727)) ([051bbc4](https://github.com/okkes/munnimok/commit/051bbc4f690f38d0f039dceceef0941ec259210c))
* **api:** the server moves the receipts kept before to one reader answer per line ([#724](https://github.com/okkes/munnimok/issues/724)) ([44f6879](https://github.com/okkes/munnimok/commit/44f6879299da41fa81ae7fed2ffb7e6ced431daa))
* **connectors:** a Coolblue order line names its product by its product page ([#724](https://github.com/okkes/munnimok/issues/724)) ([fa76981](https://github.com/okkes/munnimok/commit/fa7698183ca50fbd788eec5a2cdf84efd3fac448))
* **connectors:** a Jumbo order line names its product's sku and a kilo line its weight ([#724](https://github.com/okkes/munnimok/issues/724)) ([59cec79](https://github.com/okkes/munnimok/commit/59cec7922d4e507f125c76b0f840fea9217f57f8))
* **connectors:** a Lidl printed receipt names each article and a weighed one's kilos ([#724](https://github.com/okkes/munnimok/issues/724)) ([c3733ec](https://github.com/okkes/munnimok/commit/c3733ecc0cbbf888cf4ed643134ed1de76941f7a))
* **connectors:** a receipt line can name its product and what its quantity counts ([#724](https://github.com/okkes/munnimok/issues/724)) ([d2995ec](https://github.com/okkes/munnimok/commit/d2995ec38171da631e00fc30178831616497b0a6))
* **connectors:** a sign-in control is pressed for what it is, and a stalled page names its controls without a value ([#734](https://github.com/okkes/munnimok/issues/734)) ([71094a2](https://github.com/okkes/munnimok/commit/71094a212d9290827c607dd2659b158a96357bfc))
* **connectors:** the mock shops name each product and weigh their bananas ([#724](https://github.com/okkes/munnimok/issues/724)) ([cc10322](https://github.com/okkes/munnimok/commit/cc10322ae2eac7e483e2ff271496ce7ddc468675))
* **web:** "Merge into…" makes two accounts that are one real account one ([#238](https://github.com/okkes/munnimok/issues/238), [#311](https://github.com/okkes/munnimok/issues/311), [#491](https://github.com/okkes/munnimok/issues/491)) ([46435dc](https://github.com/okkes/munnimok/commit/46435dc07b9c7f5094da08c9b63bb2751fcabf84))
* **web:** "Merge into…" tells accounts without an IBAN apart and warns when few payments match ([#238](https://github.com/okkes/munnimok/issues/238)) ([02b88a9](https://github.com/okkes/munnimok/commit/02b88a97bf83eeed3c91732e529567c4dc0fb09f))
* **web:** a device can hold and sync an event's own scope, after the spaces it names ([#727](https://github.com/okkes/munnimok/issues/727)) ([40f48b4](https://github.com/okkes/munnimok/commit/40f48b42b62443cc154562da11ff2d08ab289e43))
* **web:** a file for a bank-connected account asks: only the older history, or a separate account ([#238](https://github.com/okkes/munnimok/issues/238)) ([dfae48a](https://github.com/okkes/munnimok/commit/dfae48a3a363481b455cc271c6b4684ae56a6ec6))
* **web:** a line's suggestion is the reader's answer for it, never what the space filed the product under before ([#724](https://github.com/okkes/munnimok/issues/724)) ([7abb421](https://github.com/okkes/munnimok/commit/7abb421e5a1467654af6ac1796c5d2bfc2918a86))
* **web:** a merged account reads as the account it was merged into ([#238](https://github.com/okkes/munnimok/issues/238)) ([cf80d64](https://github.com/okkes/munnimok/commit/cf80d64c59ae5ba27d9bda3c8a5179a6dfdf63e6))
* **web:** a payment a space holds in a shared event carries a card of its details and its receipt pictures for the event's other spaces ([#727](https://github.com/okkes/munnimok/issues/727)) ([b836c69](https://github.com/okkes/munnimok/commit/b836c696d1a7d5eb3ea3ae3f52918f487f1e4c2d))
* **web:** a payment another space holds in a shared event split differently says so, and waits until it is split alike ([#727](https://github.com/okkes/munnimok/issues/727)) ([36d6791](https://github.com/okkes/munnimok/commit/36d67913e0a3d32433d2586592097013cd94b9c9))
* **web:** a payment two spaces of a shared event both show follows an attach or a detach in either of them ([#727](https://github.com/okkes/munnimok/issues/727)) ([418f098](https://github.com/okkes/munnimok/commit/418f098a152d20d483ce6042437384118e89d16a))
* **web:** a receipt line keeps one reader answer for every space, and knows when to be asked again ([#724](https://github.com/okkes/munnimok/issues/724)) ([ccba4b8](https://github.com/okkes/munnimok/commit/ccba4b869a38aba6ad04a6074b3a54bfeb5fd7d2))
* **web:** a receipt line shows the category the space filed it under, on the card, the receipt and its look ([#724](https://github.com/okkes/munnimok/issues/724)) ([d0b3929](https://github.com/okkes/munnimok/commit/d0b39293af033940a93b8306cf821090abfc80f8))
* **web:** a receipt line's category stands under its name, and its quantity reads as 0.75 kg, 2× or nothing ([#724](https://github.com/okkes/munnimok/issues/724)) ([e6516c1](https://github.com/okkes/munnimok/commit/e6516c1736ddc851d6633f394c6cc71528fddf5a))
* **web:** a receipt's discount comes off its products, never off deposits and fees ([#724](https://github.com/okkes/munnimok/issues/724)) ([9312263](https://github.com/okkes/munnimok/commit/9312263e51d81479fea5e402c3af6b711f09146a))
* **web:** a receipt's discount line says what it comes off ([#724](https://github.com/okkes/munnimok/issues/724)) ([fec22fb](https://github.com/okkes/munnimok/commit/fec22fb197d5d2ef68c0385caa3d6206246b4a8d))
* **web:** a receipt's lines keep one reader answer for every space, asked one receipt at a time ([#724](https://github.com/okkes/munnimok/issues/724)) ([1d46698](https://github.com/okkes/munnimok/commit/1d466989854bcde291898c9b37b8ffc400ef6bbc))
* **web:** a reimbursement picked on a review card shows its day, and the card's amount what the pick makes of it ([#717](https://github.com/okkes/munnimok/issues/717)) ([7f593cb](https://github.com/okkes/munnimok/commit/7f593cb1a259d0c9f30be4ad922687aa0e28ff75))
* **web:** a review card comes up with none of its similar payments ticked ([#732](https://github.com/okkes/munnimok/issues/732)) ([ed310d2](https://github.com/okkes/munnimok/commit/ed310d2f1b305467c8450463ae21c9ed2d194463))
* **web:** a shared event shows every space's payments in one list with one total, a payment two spaces hold counted once ([#727](https://github.com/okkes/munnimok/issues/727)) ([6a2c487](https://github.com/okkes/munnimok/commit/6a2c4871fa92d753bbcdb1fac17b04f3e5a6282a))
* **web:** an account kept apart on purpose says so and is never offered for a merge ([#238](https://github.com/okkes/munnimok/issues/238)) ([181a114](https://github.com/okkes/munnimok/commit/181a114c3050ad20a97d44443197b8279109405b))
* **web:** an account says which connection is its primary and which stand by ([#238](https://github.com/okkes/munnimok/issues/238)) ([cbcdb99](https://github.com/okkes/munnimok/commit/cbcdb997c7d7228a6a2d02c67aad2c5bdfd882f6))
* **web:** an account without an IBAN that looks like one you hold asks "Is this the same account as …?" ([#238](https://github.com/okkes/munnimok/issues/238)) ([d22fa8c](https://github.com/okkes/munnimok/commit/d22fa8c1bd7b05eba4700b79176fd85628f2b0fd))
* **web:** an event can be read, saved and moved as a row of its own scope ([#727](https://github.com/okkes/munnimok/issues/727)) ([bb98e11](https://github.com/okkes/munnimok/commit/bb98e11ba24b8df6baf5c2772fcd3d5461e4da8d))
* **web:** an event can be shared with another space and taken out of one, and a deleted space lets go of its events ([#727](https://github.com/okkes/munnimok/issues/727)) ([19d5815](https://github.com/okkes/munnimok/commit/19d5815033cf6429d7109496ef10288449084b3b))
* **web:** an event carries several splits, and a split sits on one of the events a person sees ([#727](https://github.com/okkes/munnimok/issues/727)) ([5dcfbe2](https://github.com/okkes/munnimok/commit/5dcfbe2c26299a1315003d63d00d136722c15834))
* **web:** an event payment's receipt lines read their quantity as the receipt does: 0.5 kg, 2× ([#724](https://github.com/okkes/munnimok/issues/724), [#727](https://github.com/okkes/munnimok/issues/727)) ([3099864](https://github.com/okkes/munnimok/commit/309986444866bfd1a53b4559ffa70044bef3abdb))
* **web:** another space's payment in a shared event opens read-only, with its receipt pictures and a switch to its space ([#727](https://github.com/okkes/munnimok/issues/727)) ([2f253b0](https://github.com/okkes/munnimok/commit/2f253b0ee5d42e155fb6bb10c059b9a2ee5b0e8b))
* **web:** attached to a shared event from its picker or from the payment's own page, a payment reaches the event's other spaces at once ([#727](https://github.com/okkes/munnimok/issues/727)) ([22dcbe7](https://github.com/okkes/munnimok/commit/22dcbe742a895f53fc1010b5bf343f59e82a07ec))
* **web:** deleting a joint account says whether only your own part goes, and then keeps it in its spaces ([#238](https://github.com/okkes/munnimok/issues/238)) ([27b0c26](https://github.com/okkes/munnimok/commit/27b0c26fb57919cfd41df1c333b836ba14017878))
* **web:** events, plan lines, review hints, exports and Splitser links read events from their own scopes, unchanged for a person ([#727](https://github.com/okkes/munnimok/issues/727)) ([aa97a6a](https://github.com/okkes/munnimok/commit/aa97a6adc18a79bf8041ec990675f4ad0ba3b732))
* **web:** every member sees an account nobody fetches any more, and anyone who can sign in at the bank may reconnect it ([#238](https://github.com/okkes/munnimok/issues/238)) ([76c231d](https://github.com/okkes/munnimok/commit/76c231d88578b21649ba7d9121e7c72667a8e231))
* **web:** from a shared event's payment picker, a person adds the payments of the event's other spaces they may write ([#727](https://github.com/okkes/munnimok/issues/727)) ([4a64502](https://github.com/okkes/munnimok/commit/4a64502a1dd3ad0976f5a902a76fcc73b5e88d26))
* **web:** in "Apply categories" a discount comes off the product the reader tied it to ([#724](https://github.com/okkes/munnimok/issues/724)) ([d5f7c1d](https://github.com/okkes/munnimok/commit/d5f7c1d608f20265bd9ba54e7e421db660a96b10))
* **web:** older history that waits can be fetched with the next sync, at the person's word ([#730](https://github.com/okkes/munnimok/issues/730)) ([4182880](https://github.com/okkes/munnimok/commit/4182880487b538c27bf397b56f39b4e8fe36133c))
* **web:** receipts kept before move their categories to one answer per line, on every device ([#724](https://github.com/okkes/munnimok/issues/724)) ([9a12c6b](https://github.com/okkes/munnimok/commit/9a12c6b4b302a8cfeb73c3f64e5930a78babd64b))
* **web:** the demo's receipts show a weighed line, the reader's categories and a discount on its product ([#724](https://github.com/okkes/munnimok/issues/724)) ([49fbbdf](https://github.com/okkes/munnimok/commit/49fbbdf83843970cdbc803d01d3d244369b3d8b0))
* **web:** the demo's review holds one card with money coming in ([#717](https://github.com/okkes/munnimok/issues/717)) ([2d756b6](https://github.com/okkes/munnimok/commit/2d756b68d467b7bcf6ad2de193bea214074e77c2))
* **web:** the phone tells a space's members that an event was shared with it ([#727](https://github.com/okkes/munnimok/issues/727)) ([fc04e2d](https://github.com/okkes/munnimok/commit/fc04e2da65cbd6de125a7e6c0d6aa59cc0102239))


### 🐞 Bug Fixes

* a photo read since answers are kept per line keeps the quantity it was read with ([#724](https://github.com/okkes/munnimok/issues/724)) ([a1b12fb](https://github.com/okkes/munnimok/commit/a1b12fb81afd51bf3551eeb62ba32434add0e4c4))
* **api:** a co-owner who deletes a joint account removes only their own part, and its spaces keep showing it ([#238](https://github.com/okkes/munnimok/issues/238)) ([6bda4c9](https://github.com/okkes/munnimok/commit/6bda4c9f0ea3743e4a3571c6c8112d6fa3f100d9))
* **api:** a joint account stays in a space after a co-owner leaves only while a remaining holder is in it ([#238](https://github.com/okkes/munnimok/issues/238)) ([7831600](https://github.com/okkes/munnimok/commit/7831600714c2bf09e547355693f7db640240caf9))
* **api:** a reader model without the provider's fallback is asked without the fallback field ([#724](https://github.com/okkes/munnimok/issues/724)) ([eefc625](https://github.com/okkes/munnimok/commit/eefc6254f51ce0345bea4028ad509c7d113bdf7e))
* **api:** a receipt photo removed in the sync that added it leaves no picture in the log ([9e8e46e](https://github.com/okkes/munnimok/commit/9e8e46ed40c0de1bb9a18add4dc64b722cf5de05))
* **api:** renaming or merging a file's account no longer counts as having brought the file ([#238](https://github.com/okkes/munnimok/issues/238)) ([b3199ba](https://github.com/okkes/munnimok/commit/b3199ba33293804911516ad0b934d2b815ef4f82))
* **connectors:** a bank is asked for the settlement lag once, not twice, before the last sync ([#730](https://github.com/okkes/munnimok/issues/730)) ([f2935a5](https://github.com/okkes/munnimok/commit/f2935a5d30670918552c64e924268ba81878b86a))
* **connectors:** Amazon's sign-in presses the sign-in and not the passkey button beside it, and notices in seconds when nothing moved ([#734](https://github.com/okkes/munnimok/issues/734)) ([a4f6966](https://github.com/okkes/munnimok/commit/a4f696630c7af6ba6ade861fbca5c73a759c2244))
* **web:** "Pick another" reaches two weeks on an ING credit card ([#238](https://github.com/okkes/munnimok/issues/238)) ([333a4a7](https://github.com/okkes/munnimok/commit/333a4a70947d08ec739cde862e77616488c865e5))
* **web:** a date, estimate or note cleared on an event is cleared on every device ([#727](https://github.com/okkes/munnimok/issues/727)) ([92afab3](https://github.com/okkes/munnimok/commit/92afab3d45a9aad6fbbe50f233231e4e0a5a8bf6))
* **web:** a kept shop session is tried, not ended by the lifetime its manifest estimates ([#734](https://github.com/okkes/munnimok/issues/734)) ([97a436f](https://github.com/okkes/munnimok/commit/97a436f773399a5886548c2a0a09e1cf9d8c1b63))
* **web:** a line name a phone set to Turkish kept finds its answer when its receipt moves ([#724](https://github.com/okkes/munnimok/issues/724)) ([ef02162](https://github.com/okkes/munnimok/commit/ef02162ff57bcf41d3f521fc7605d16c12cf4056))
* **web:** a payment written in any way reaches a shared event's other spaces at once, not at the next start ([#727](https://github.com/okkes/munnimok/issues/727)) ([a56ce09](https://github.com/okkes/munnimok/commit/a56ce096885c1580c78e0a5f0a05c7257e79a975))
* **web:** a receipt whose lines show nothing new reaches the screens as the row it is ([#724](https://github.com/okkes/munnimok/issues/724)) ([0e4dfd5](https://github.com/okkes/munnimok/commit/0e4dfd504641d8471998d7be1bd945adf48be1d7))
* **web:** an account a bank connection reaches for the first time still gets its whole history ([#730](https://github.com/okkes/munnimok/issues/730)) ([d9f26bb](https://github.com/okkes/munnimok/commit/d9f26bbec2909bae632388aeb7e246d2c77a0774))
* **web:** an account from a bank connected on All accounts is the person's own at once ([457d1b9](https://github.com/okkes/munnimok/commit/457d1b97824738726d4ed5919667b27e86454332))
* **web:** an account's open sheet keeps "Merge into…" when the list reads the account anew ([#238](https://github.com/okkes/munnimok/issues/238)) ([651f2a7](https://github.com/okkes/munnimok/commit/651f2a71a2992c467b5bf5defe36981bbf0bb9cd))
* **web:** an edit from a row read before its review keeps the review ([#238](https://github.com/okkes/munnimok/issues/238)) ([8b092e5](https://github.com/okkes/munnimok/commit/8b092e54582b391734627b744a1d409f303618e1))
* **web:** an event's page shows Spaces only once there is a second space to name or to pick ([#727](https://github.com/okkes/munnimok/issues/727)) ([4bb6f29](https://github.com/okkes/munnimok/commit/4bb6f292c9b7503176c54aa7fd46bdefb4d0f290))
* **web:** an odd cent that parts are equally owed goes to the earlier part ([6f56c0d](https://github.com/okkes/munnimok/commit/6f56c0d5aa843b8caa18141e4c9c8b8b39f0103e))
* **web:** an older-history fetch resumed at the next sync no longer skips that sync's new transactions ([#730](https://github.com/okkes/munnimok/issues/730)) ([feef871](https://github.com/okkes/munnimok/commit/feef871d623380dbd90b43428d87ba16cb99d249))
* **web:** asking a receipt's failed lines by hand does not wait for the retry clock ([#724](https://github.com/okkes/munnimok/issues/724)) ([88eef21](https://github.com/okkes/munnimok/commit/88eef21a8ffad1525c08d36991fac7aceb23ddc7))
* **web:** Edit tapped while an event's save is being written stays open ([#727](https://github.com/okkes/munnimok/issues/727)) ([d9b58cd](https://github.com/okkes/munnimok/commit/d9b58cd46cdf1dae7d6c6bf48e9cef5b212b5109))
* **web:** every device asks a party from the connection's last fetch, not from its whole history ([#730](https://github.com/okkes/munnimok/issues/730)) ([21bc6f5](https://github.com/okkes/munnimok/commit/21bc6f5c5bac21e2304e5eb511f14f6b69edf9c8))
* **web:** every review card starts with its searches and filters cleared ([#733](https://github.com/okkes/munnimok/issues/733)) ([74f8452](https://github.com/okkes/munnimok/commit/74f84528b0bd61dfda7a24749aa1c883e4a13b43))
* **web:** From your transactions lists a payment two of the person's spaces show once ([#727](https://github.com/okkes/munnimok/issues/727)) ([34653a3](https://github.com/okkes/munnimok/commit/34653a34732ca45b75b08374d0fcc4f7bd4e2981))
* **web:** older history a bank's one-fetch session cannot reach stops costing a run and a failure every sync ([#730](https://github.com/okkes/munnimok/issues/730)) ([91496ee](https://github.com/okkes/munnimok/commit/91496eebd212c2c65b7edf1d0dd15c9956135d76))
* **web:** older history that waits keeps waiting, and keeps the person's choice, when a sync widens it ([#730](https://github.com/okkes/munnimok/issues/730)) ([a1ecc39](https://github.com/okkes/munnimok/commit/a1ecc39572f0fe10ffbd9117889ffefaf459ebcf))
* **web:** taking over another device's newer sign-in keeps this device's last sync and the older history still to come ([#730](https://github.com/okkes/munnimok/issues/730)) ([6ba60d1](https://github.com/okkes/munnimok/commit/6ba60d111f55e2dc58e33579133853f8a6e8411c))
* **web:** the guide shows apostrophes and dashes, not their codes ([ada909b](https://github.com/okkes/munnimok/commit/ada909b408696a70bc7b9e6082ebf3b65727fed5))
* **web:** two accounts called alike are told apart on All accounts and in the merge's sentences ([#238](https://github.com/okkes/munnimok/issues/238)) ([7a8ae1e](https://github.com/okkes/munnimok/commit/7a8ae1e3b5ac6e8008c74132d29265ad4d207fd8))

## [5.36.0](https://github.com/okkes/munnimok/compare/v5.35.0...v5.36.0) (2026-12-11)


### ✨ Features

* **api:** disconnecting a device ends that device's sign-in and no other ([#668](https://github.com/okkes/munnimok/issues/668)) ([6e5c80c](https://github.com/okkes/munnimok/commit/6e5c80cbc5aea48bdaba78b184988076fcbfd457))
* **api:** protocol 8 — an older app updates before it can fetch an aggregator's banks ([#238](https://github.com/okkes/munnimok/issues/238)) ([e4f7c14](https://github.com/okkes/munnimok/commit/e4f7c149f23861932a13d64a3354cdf842989cab))
* **api:** the holders feeds already had get their sources once at start-up ([#238](https://github.com/okkes/munnimok/issues/238)) ([26babb9](https://github.com/okkes/munnimok/commit/26babb907ec61b7e9007ecac59c82372e9b08ab2))
* **api:** the relay fetches an aggregator's banks within their daily budget ([#238](https://github.com/okkes/munnimok/issues/238)) ([9b45751](https://github.com/okkes/munnimok/commit/9b457518143dbc308538170b6a06d83e8df872cd))
* **api:** the relay refuses a device's fetch of an aggregator and takes its consent over ([#238](https://github.com/okkes/munnimok/issues/238)) ([1a03160](https://github.com/okkes/munnimok/commit/1a03160aca486ed71e328f51025f60fb9ecd8b76))
* **api:** the server records which source each holder brought to a bank account ([#238](https://github.com/okkes/munnimok/issues/238)) ([20d6c94](https://github.com/okkes/munnimok/commit/20d6c9433f9556d17653e994521711a018042a88))
* **connectors:** a fetch, a job and a session say where their run ran ([#238](https://github.com/okkes/munnimok/issues/238)) ([3b9a67f](https://github.com/okkes/munnimok/commit/3b9a67f68582fbc0e5d5c46f00ad988c6623cbf2))
* **connectors:** an approval in the bank's app needs no tap — the sign-in sees it and says so ([#720](https://github.com/okkes/munnimok/issues/720)) ([f6c9850](https://github.com/okkes/munnimok/commit/f6c985059d3d860b917560c373ce535da7c6ab77))
* **infra:** a sign-in gate per address and Logto's lockout per person ([#668](https://github.com/okkes/munnimok/issues/668)) ([9f605ac](https://github.com/okkes/munnimok/commit/9f605ac659924214e0d6936f2a3c094d28b90935))
* **web:** a bank behind an aggregator is fetched every night by munni's server, never from a device ([#238](https://github.com/okkes/munnimok/issues/238)) ([c12ae78](https://github.com/okkes/munnimok/commit/c12ae788185d30e4e77b6cb85d75973623fac381))
* **web:** a long receipt is photographed in parts and read as one ([#722](https://github.com/okkes/munnimok/issues/722)) ([418bc99](https://github.com/okkes/munnimok/commit/418bc99f1a21c38f4d69cd87a7e7381ab21ca072))
* **web:** a plan subject's fill tile fills to what was spent once that is past the target ([#692](https://github.com/okkes/munnimok/issues/692)) ([895c071](https://github.com/okkes/munnimok/commit/895c0716fb19313fc3112759d187222f568d314b))
* **web:** a receipt says how many of its lines no category fits ([#724](https://github.com/okkes/munnimok/issues/724)) ([04abc50](https://github.com/okkes/munnimok/commit/04abc50a8d964aa9c1b37fff7be40fbfe6b9e5ac))
* **web:** a receipt scanned twice is kept once ([#726](https://github.com/okkes/munnimok/issues/726)) ([32be278](https://github.com/okkes/munnimok/commit/32be2783a4f721637c936fbcf46416b0b9edd8ee))
* **web:** a receipt's categories are applied during the review ([#718](https://github.com/okkes/munnimok/issues/718)) ([8165494](https://github.com/okkes/munnimok/commit/81654945ed156b9822cbca5ecec8c1dea57ad532))
* **web:** a receipt's picture can be retaken or replaced ([#721](https://github.com/okkes/munnimok/issues/721)) ([1d34d45](https://github.com/okkes/munnimok/commit/1d34d457c59260c4119dfd01dde2641106d0c93c))
* **web:** a reimbursement is linked during the review ([#717](https://github.com/okkes/munnimok/issues/717)) ([691f4b0](https://github.com/okkes/munnimok/commit/691f4b0aa6deb0855f79361e8d8a1f878676921b))
* **web:** a row another source replaced is hidden wherever a space reads its rows ([#238](https://github.com/okkes/munnimok/issues/238)) ([f940b51](https://github.com/okkes/munnimok/commit/f940b51c4268a93abac850dd606b1cb92f604620))
* **web:** a space's history and its members' bells say when rows were replaced ([#238](https://github.com/okkes/munnimok/issues/238)) ([a0f8f36](https://github.com/okkes/munnimok/commit/a0f8f3698d62301204dd8663ab53c69660f9f4c3))
* **web:** a split part shows the payment's receipt and keeps its own note ([#716](https://github.com/okkes/munnimok/issues/716)) ([de8fc1e](https://github.com/okkes/munnimok/commit/de8fc1e8c606e5b495486e27cb41f337f1a03f4d))
* **web:** a split's Regular events keep archived events behind a row ([#537](https://github.com/okkes/munnimok/issues/537)) ([a39d75e](https://github.com/okkes/munnimok/commit/a39d75eba2372155b5b28b175a1477c700ea1e3b))
* **web:** disconnected devices fold away, and a disconnected device is told why it was signed out ([#685](https://github.com/okkes/munnimok/issues/685)) ([011c0ba](https://github.com/okkes/munnimok/commit/011c0baca8bbab1b1b9a280d354991fcad96db85))
* **web:** each space carries its own work onto a replacing row, once, and takes it back when the pair is taken apart ([#238](https://github.com/okkes/munnimok/issues/238)) ([afe3ee6](https://github.com/okkes/munnimok/commit/afe3ee68063be44cb7d69fba14bc0b6cb22983bb))
* **web:** Home's Sync now lists only the connections that need the person ([#719](https://github.com/okkes/munnimok/issues/719)) ([70a2056](https://github.com/okkes/munnimok/commit/70a2056ed9d627b4661572064cf4e5228cb5868a))
* **web:** one rule tells when two rows are one payment ([#238](https://github.com/okkes/munnimok/issues/238)) ([188d715](https://github.com/okkes/munnimok/commit/188d715bc4bc4277ddb5e984a8921dff45d7444b))
* **web:** the "All expenses" card can be narrowed to accounts, and says which it reads ([#531](https://github.com/okkes/munnimok/issues/531)) ([e5aa2af](https://github.com/okkes/munnimok/commit/e5aa2af93d096cc12c2c73db8eb91053dc3c04c3))
* **web:** the merge and entries on bank accounts pair rows by the one rule ([#238](https://github.com/okkes/munnimok/issues/238)) ([5ed3e6a](https://github.com/okkes/munnimok/commit/5ed3e6accb5f0a7aa6e9e7449612543a8373a2c0))
* **web:** the review card gathers a receipt's pictures like every other door ([#722](https://github.com/okkes/munnimok/issues/722)) ([3fcbca1](https://github.com/okkes/munnimok/commit/3fcbca1aa6d8e30f6194b95168a26a298167c65d))
* **web:** the tabs at the top of Trends slide like a card's tabs ([#540](https://github.com/okkes/munnimok/issues/540)) ([f753138](https://github.com/okkes/munnimok/commit/f7531385220cb78ddc0bbaea05752f9facc9d181))
* **web:** two-step verification and passkey sign-in, offered and skippable ([#668](https://github.com/okkes/munnimok/issues/668)) ([f56522d](https://github.com/okkes/munnimok/commit/f56522dfe262aa3d6eb94837154786afee919866))


### 🐞 Bug Fixes

* a receipt line the reader gave no answer for is asked again, not kept as "none fits" ([#724](https://github.com/okkes/munnimok/issues/724)) ([fce9e9e](https://github.com/okkes/munnimok/commit/fce9e9ee940f1a0990fcc65f212e2b9f31eb5654))
* a statement import keeps the bank account a space shows ([#238](https://github.com/okkes/munnimok/issues/238)) ([5df06be](https://github.com/okkes/munnimok/commit/5df06be629dcaff85c7103a2b6ba623eb47d0ad0))
* **api:** a change's stamp must be one the app could have written now ([#668](https://github.com/okkes/munnimok/issues/668)) ([d05ff4b](https://github.com/okkes/munnimok/commit/d05ff4b4e2524b863d0b6e6d8ea5548ac9fe93a4))
* **api:** a co-owner's file import lands in the joint account ([#238](https://github.com/okkes/munnimok/issues/238)) ([744c589](https://github.com/okkes/munnimok/commit/744c5898921e2ddf60e87eb5c7bf5b3eef6d2625))
* **api:** a connection removed in the app while the server was out of reach is ended on the server too ([#238](https://github.com/okkes/munnimok/issues/238)) ([8a3d7d4](https://github.com/okkes/munnimok/commit/8a3d7d438e0a8cd6698c32c202dc7430a3d0e124))
* **api:** a contributor takes only their own account out of a space ([#668](https://github.com/okkes/munnimok/issues/668)) ([0a997e4](https://github.com/okkes/munnimok/commit/0a997e4f81316b18e3c89f8b626b1e970303d40b))
* **api:** a one-use event link admits one; an entry's amount has a ceiling ([#668](https://github.com/okkes/munnimok/issues/668)) ([f2bdc02](https://github.com/okkes/munnimok/commit/f2bdc02ac4a98ec40433bd61600f7f0600a835a1))
* **api:** a stamp derived from a derived one is kept as the app wrote it ([#238](https://github.com/okkes/munnimok/issues/238)) ([6b1eb10](https://github.com/okkes/munnimok/commit/6b1eb10eccc360ab9b7cf3fb49bdd9698c45befc))
* **api:** an invitation admits once, and only while its sender owns the space ([#668](https://github.com/okkes/munnimok/issues/668)) ([3b0fec9](https://github.com/okkes/munnimok/commit/3b0fec9ff76d46a4736a2a981d1a320a2771630b))
* **api:** each way a person reaches an account's rows is judged by itself ([#668](https://github.com/okkes/munnimok/issues/668)) ([107ad34](https://github.com/okkes/munnimok/commit/107ad342ce03957e162b27a41be215850f60e08e))
* **api:** naming an IBAN no longer opens its holder's account; only a verified source shares it ([#668](https://github.com/okkes/munnimok/issues/668)) ([920dcad](https://github.com/okkes/munnimok/commit/920dcad5ffeb6561351edb8152f527db231f1c67))
* **api:** people reach the stand-in banks and shops only where the environment offers them ([#668](https://github.com/okkes/munnimok/issues/668)) ([110280c](https://github.com/okkes/munnimok/commit/110280ce6a0545115689fbb6a26663404c04669e))
* **api:** push goes only to a browser's push service; four smaller inputs are checked ([#668](https://github.com/okkes/munnimok/issues/668)) ([78980f3](https://github.com/okkes/munnimok/commit/78980f32ad1c7ad6b2244c55e2c2da64d5cb8e44))
* **api:** rate limits are per caller, and a forwarded address is believed only from the environment's proxy ([#668](https://github.com/okkes/munnimok/issues/668)) ([d65e18b](https://github.com/okkes/munnimok/commit/d65e18b6c5d7fd5a1a9bb5c0029d514bd806b023))
* **api:** removing a connection settles its reserved transactions ([#238](https://github.com/okkes/munnimok/issues/238)) ([bab6635](https://github.com/okkes/munnimok/commit/bab6635848882a99c4eaf5839a9fc9015d83118f))
* **api:** signed in by default, no public API description, transport and content headers ([#668](https://github.com/okkes/munnimok/issues/668)) ([ac5a6be](https://github.com/okkes/munnimok/commit/ac5a6be80c5917baa3e2b47e725d2472ad311d6c))
* **api:** someone taken out of an event, or who left it, reads nothing of it ([#668](https://github.com/okkes/munnimok/issues/668)) ([4730b1f](https://github.com/okkes/munnimok/commit/4730b1f154c50a96e10e6814cebb44040bfd854e))
* **api:** the grant claim is demanded from the first token seen to carry it ([#668](https://github.com/okkes/munnimok/issues/668)) ([2060ffd](https://github.com/okkes/munnimok/commit/2060ffdd9c29276ff93008bb024a1909c3c55dbc))
* **connectors:** a bank pass reads each account's balance once ([#238](https://github.com/okkes/munnimok/issues/238)) ([9a3621a](https://github.com/okkes/munnimok/commit/9a3621a3caa7e6b7995deb6118f5b47931eea6a2))
* **connectors:** agent enrollment counts wrong codes, redeems a code once, and standing codes are long ([#668](https://github.com/okkes/munnimok/issues/668)) ([dfa13d6](https://github.com/okkes/munnimok/commit/dfa13d6156a02cccf0bb1f49e37e36481bb2c5de))
* **connectors:** each connection keeps its own clock between scheduled fetches ([#238](https://github.com/okkes/munnimok/issues/238)) ([38eb340](https://github.com/okkes/munnimok/commit/38eb3409c4b262c8c7ee882f32727686b5181ef5))
* **connectors:** what a person types rests sealed in the control plane's database ([#668](https://github.com/okkes/munnimok/issues/668)) ([0cfc64e](https://github.com/okkes/munnimok/commit/0cfc64e18054c258da816f813ca030f9970fbc82))
* **deps:** the server builds on the patched .NET 10.0.16 packages ([1b4da5f](https://github.com/okkes/munnimok/commit/1b4da5f642d4094e323594c5c0c613091192f85d))
* **infra:** a locked sign-in check opens again after 15 minutes ([#668](https://github.com/okkes/munnimok/issues/668)) ([5c3bca3](https://github.com/okkes/munnimok/commit/5c3bca3d8135b1090ee95f6ed9baa9670f240bb0))
* **infra:** every bootstrap files the standing enrollment codes in the vault ([#668](https://github.com/okkes/munnimok/issues/668)) ([9ef6bc6](https://github.com/okkes/munnimok/commit/9ef6bc64941968a47b077b19fd5931cb4884fe1c))
* **infra:** the sign-in gate carries its configuration inside the stack file ([#668](https://github.com/okkes/munnimok/issues/668)) ([31d62fa](https://github.com/okkes/munnimok/commit/31d62fadb6b579f1d832804fa56999c42bcdc5aa))
* **native:** the scan shortcut always ends at the camera ([#723](https://github.com/okkes/munnimok/issues/723)) ([016e747](https://github.com/okkes/munnimok/commit/016e747593a7da69e94bd46e47405fc282b5b941))
* removing a connection whose sign-in had ended settles it too ([#238](https://github.com/okkes/munnimok/issues/238)) ([af6f320](https://github.com/okkes/munnimok/commit/af6f320ea2a37a59802913316de341e7ef2956b5))
* **sync:** a reader gets an attached account's transactions only from the space's start date ([#668](https://github.com/okkes/munnimok/issues/668)) ([2934b03](https://github.com/okkes/munnimok/commit/2934b03ff27b06e579acbb9a9b356dcf08959a57))
* the receipt reader is offered each main as a whole and gives up only when no main fits ([#724](https://github.com/okkes/munnimok/issues/724)) ([bb72388](https://github.com/okkes/munnimok/commit/bb723882ca71b19a2bcb981c44b2dad7452e34aa))
* **web:** a "none fits" holds only for the category list it was said for ([#724](https://github.com/okkes/munnimok/issues/724)) ([02d3a84](https://github.com/okkes/munnimok/commit/02d3a84b443f59f88e3591bd38e0daece8ef5638))
* **web:** a derived stamp stays short however often a row is carried and taken apart ([#238](https://github.com/okkes/munnimok/issues/238)) ([84ebb3d](https://github.com/okkes/munnimok/commit/84ebb3d72607d0f57552c31bf7f8fb4a7838c6d6))
* **web:** a loan repaid to exactly what was borrowed is no longer "paid back too much" ([#693](https://github.com/okkes/munnimok/issues/693)) ([797d83c](https://github.com/okkes/munnimok/commit/797d83cfab6b08192b2b7b7c2ce0835a52cf56aa))
* **web:** a merge never deletes a row the bank lacks while it carries somebody's work ([#238](https://github.com/okkes/munnimok/issues/238)) ([7667844](https://github.com/okkes/munnimok/commit/76678440ab8710e9f1e1dd104750932a7028c81c))
* **web:** a picture another member wrote is drawn only when the app made it ([#668](https://github.com/okkes/munnimok/issues/668)) ([cd7ed32](https://github.com/okkes/munnimok/commit/cd7ed321e044355e0146a35e25618b726abde53a))
* **web:** a receipt line's category counts only in a space that has it ([#724](https://github.com/okkes/munnimok/issues/724)) ([19d8c9a](https://github.com/okkes/munnimok/commit/19d8c9a629de6b55ff887b656a046976f60a4099))
* **web:** a receipt's history line says what it is about ([#725](https://github.com/okkes/munnimok/issues/725)) ([cb86646](https://github.com/okkes/munnimok/commit/cb8664644cf9935f9eed0b078002c2ae52c75042))
* **web:** an open Sync now sheet outlives the last need ([#719](https://github.com/okkes/munnimok/issues/719)) ([06a8f71](https://github.com/okkes/munnimok/commit/06a8f71d79b4b41f9a0444b3f0517ae98cfdd350))
* **web:** identical payments pair instead of being dropped as a tie ([#238](https://github.com/okkes/munnimok/issues/238)) ([7880024](https://github.com/okkes/munnimok/commit/788002493447d7f64d92db74f482447b48e3552d))
* **web:** merging an imported account into its bank account sticks ([#238](https://github.com/okkes/munnimok/issues/238)) ([57992d6](https://github.com/okkes/munnimok/commit/57992d6ca9f41d446563587efbc7f14531581748))
* **web:** the attach sheet waits for a space that is still on its way to the server ([#238](https://github.com/okkes/munnimok/issues/238)) ([8177306](https://github.com/okkes/munnimok/commit/8177306c58fc6b690637c01b94169523c6ffd96d))
* **web:** the month lists are a fieldset named by its legend ([#513](https://github.com/okkes/munnimok/issues/513)) ([28e5596](https://github.com/okkes/munnimok/commit/28e55960c1473f1c7a8025570f607061c7efbd4d))
* **web:** the payoff planner's month is a month list and a year list ([#513](https://github.com/okkes/munnimok/issues/513)) ([15cf44a](https://github.com/okkes/munnimok/commit/15cf44a1087648780e86188302ca6f16fa3041a6))
* **web:** the receipt screen's doors each have a key of their own ([f83ef9d](https://github.com/okkes/munnimok/commit/f83ef9db3dcde45f7ab4494faee42201a6d1190d))

## [5.35.0](https://github.com/okkes/munnimok/compare/v5.34.1...v5.35.0) (2026-12-01)


### ✨ Features

* receipts in another currency, a tips category, and categories that say their main ([#710](https://github.com/okkes/munnimok/issues/710) [#711](https://github.com/okkes/munnimok/issues/711) [#712](https://github.com/okkes/munnimok/issues/712)) ([2b1e72e](https://github.com/okkes/munnimok/commit/2b1e72eadf636ac3c4c671c3878ff895f700d552))
* tips and service charges have a category under Eating out ([#710](https://github.com/okkes/munnimok/issues/710)) ([3b13c5e](https://github.com/okkes/munnimok/commit/3b13c5e4a44fce46931ee761ff652bb0ac88fb86))
* **web:** a category says its main, and a main's catch-all reads as the main ([#711](https://github.com/okkes/munnimok/issues/711)) ([bd4269f](https://github.com/okkes/munnimok/commit/bd4269f72db0760e0adebd1718fb846680d92637))
* **web:** a receipt in another currency is matched through the day's rate ([#712](https://github.com/okkes/munnimok/issues/712)) ([bf4a34b](https://github.com/okkes/munnimok/commit/bf4a34bc11fb1e106555fa747ed7c371e507cfb5))
* **web:** no funding plan to choose where both ways ask for the same ([#692](https://github.com/okkes/munnimok/issues/692)) ([85d4551](https://github.com/okkes/munnimok/commit/85d4551b0b1ac0d935ac6ed3356c89280dc804b8))
* **web:** the carry-over can be had on request, after Start over and for a new sandbox ([#692](https://github.com/okkes/munnimok/issues/692)) ([73035ef](https://github.com/okkes/munnimok/commit/73035efe8ae50d5208fcc9f578e7a038ee83e989))

## [5.34.1](https://github.com/okkes/munnimok/compare/v5.34.0...v5.34.1) (2026-11-30)


### 🐞 Bug Fixes

* **connectors:** a job held past any run's length is failed whatever its lease says ([#705](https://github.com/okkes/munnimok/issues/705)) ([4643370](https://github.com/okkes/munnimok/commit/4643370d59a162589c0b6077eb8242c9c82083f3))
* **connectors:** a run already told to stop opens no browser on its way out ([#705](https://github.com/okkes/munnimok/issues/705)) ([87b5086](https://github.com/okkes/munnimok/commit/87b508662d16949cddce29716b617c3d60b24988))
* **connectors:** a run whose browser never answers no longer blocks the agent ([#705](https://github.com/okkes/munnimok/issues/705)) ([5a5a31f](https://github.com/okkes/munnimok/commit/5a5a31fba39b1250d0f0c07b3beff2fd07238d55))
* **connectors:** a run whose browser never answers no longer keeps its slot and its lease ([#705](https://github.com/okkes/munnimok/issues/705)) ([7a3b679](https://github.com/okkes/munnimok/commit/7a3b679f5280671129c0c0660eaf755005ffac5a))

## [5.34.0](https://github.com/okkes/munnimok/compare/v5.33.0...v5.34.0) (2026-11-27)


### ✨ Features

* **web:** what munni works out is filled into a transaction when it lands ([#565](https://github.com/okkes/munnimok/issues/565)) ([394f01f](https://github.com/okkes/munnimok/commit/394f01f0c3a968c930cb8e8d4759e0455ef2b48d))


### 🐞 Bug Fixes

* **web:** a new device does not fill the history it receives after its first look ([#565](https://github.com/okkes/munnimok/issues/565)) ([d08f83c](https://github.com/okkes/munnimok/commit/d08f83c84fab9fba1e92cab4ad789e16df32d4f1))

## [5.33.0](https://github.com/okkes/munnimok/compare/v5.32.0...v5.33.0) (2026-11-27)


### ✨ Features

* **api:** the person's settings are kept on their account ([#700](https://github.com/okkes/munnimok/issues/700)) ([f568081](https://github.com/okkes/munnimok/commit/f56808154a377352b965c11cc1aa29bfdb593dc6))
* **web:** a loan paid back beyond what it owed says so ([#693](https://github.com/okkes/munnimok/issues/693)) ([e38701c](https://github.com/okkes/munnimok/commit/e38701cb77fe0cfd2527e4ba719aba92d280198b))
* **web:** a plan already started over this period begins with nothing after the update ([#692](https://github.com/okkes/munnimok/issues/692)) ([d9913e9](https://github.com/okkes/munnimok/commit/d9913e9afa8c7efc043067c3b4c5587950a1e192))
* **web:** a plan subject opens on its own page, a start-over starts with nothing, and every later payment has a funding plan ([#692](https://github.com/okkes/munnimok/issues/692)) ([8ded26d](https://github.com/okkes/munnimok/commit/8ded26d8934832b386bdfeeb2a3a7ec68d296d59))
* **web:** a transaction with a counterparty account draws the money movement ([#696](https://github.com/okkes/munnimok/issues/696)) ([82fec4c](https://github.com/okkes/munnimok/commit/82fec4caaa9269ee44bc4c2f9c9b90599db81735))
* **web:** language, appearance and the receipt choices follow the account to every device ([#700](https://github.com/okkes/munnimok/issues/700)) ([75566bb](https://github.com/okkes/munnimok/commit/75566bba369444cf8ef1a481e85ee00d7b816867))
* **web:** loans marked paid off fold away on Debts, and leave it when their year is over ([#697](https://github.com/okkes/munnimok/issues/697)) ([6b0e31c](https://github.com/okkes/munnimok/commit/6b0e31c2dba2d9351ef564a4ce1a01ccf00db3ad))


### 🐞 Bug Fixes

* **web:** the debt planner's chart names its amounts on a scale and its year marks no longer touch ([#698](https://github.com/okkes/munnimok/issues/698)) ([932b2c4](https://github.com/okkes/munnimok/commit/932b2c479fe1d27efb7cbc502046449d475052ce))

## [5.32.0](https://github.com/okkes/munnimok/compare/v5.31.0...v5.32.0) (2026-11-26)


### ✨ Features

* an account whose bank says what it is is attached as that type only ([#536](https://github.com/okkes/munnimok/issues/536)) ([409648a](https://github.com/okkes/munnimok/commit/409648a1fcb9571598783cdfb9537a27ad0328c3))
* **web:** a long-term cost is set aside by spreading what is left or by catching up ([#692](https://github.com/okkes/munnimok/issues/692)) ([f7a3368](https://github.com/okkes/munnimok/commit/f7a336855ce670c11d06d960bda6b4181663e55e))
* **web:** a trend card's views slide sideways, "All expenses" has no picker ([#540](https://github.com/okkes/munnimok/issues/540)) ([1338bdb](https://github.com/okkes/munnimok/commit/1338bdb0ca40f4b1e85b677d8ad8ec920b1f7128))
* **web:** the plan's bar shows what is spent, what is left and what is not funded ([#691](https://github.com/okkes/munnimok/issues/691)) ([90dc4ce](https://github.com/okkes/munnimok/commit/90dc4ce024af58c0699a3e78aad9b82f476c9919))
* **web:** Trends charts recurring costs, with graphs that leave costs out ([#690](https://github.com/okkes/munnimok/issues/690)) ([f7e6930](https://github.com/okkes/munnimok/commit/f7e6930f937254322b8b1b55d3f0ed5bc90a828f))


### 🐞 Bug Fixes

* **web:** a split's event list labels archived events and previews them ([#537](https://github.com/okkes/munnimok/issues/537)) ([8bc6e52](https://github.com/okkes/munnimok/commit/8bc6e52e428bce967e7b8a2831c7a9a586bb9bcc))
* **web:** the payoff month sits in the middle of its field on iOS ([#513](https://github.com/okkes/munnimok/issues/513)) ([3968e09](https://github.com/okkes/munnimok/commit/3968e09fa12fe4fa43fe1ee72cee48744101b5a3))

## [5.31.0](https://github.com/okkes/munnimok/compare/v5.30.0...v5.31.0) (2026-11-24)


### ✨ Features

* **api:** a deleted receipt photo leaves the log too ([#648](https://github.com/okkes/munnimok/issues/648)) ([e864481](https://github.com/okkes/munnimok/commit/e864481008c4f27c79b91a8a76d261aee1694637))
* **api:** a receipt lives in its connection's feed, and the stored copies move there once ([#648](https://github.com/okkes/munnimok/issues/648)) ([79f0049](https://github.com/okkes/munnimok/commit/79f00490956df812996b3dec59149447256ab394))
* **api:** a space can include a receipt feed, and its members read it ([#648](https://github.com/okkes/munnimok/issues/648)) ([47bdbe9](https://github.com/okkes/munnimok/commit/47bdbe9a1bdecc16834d638b72267faaa8b1e8ed))
* **api:** the line names of fetched receipts get categories ([#648](https://github.com/okkes/munnimok/issues/648)) ([b1e0268](https://github.com/okkes/munnimok/commit/b1e02681868dde3ee659c3f0ba846d3ac96fd17b))
* **native:** scan a receipt from the app icon ([#648](https://github.com/okkes/munnimok/issues/648)) ([357a335](https://github.com/okkes/munnimok/commit/357a33557b53b4951e31dbfc76bcacd786a1035d))
* **web:** a space's link names a receipt instead of copying it ([#648](https://github.com/okkes/munnimok/issues/648)) ([8ae89cd](https://github.com/okkes/munnimok/commit/8ae89cd44577304301f72f709958c5f4c9540736))

## [5.30.0](https://github.com/okkes/munnimok/compare/v5.29.0...v5.30.0) (2026-11-24)


### ✨ Features

* **web:** a loan can be paid back whenever, with no fixed payment ([#683](https://github.com/okkes/munnimok/issues/683)) ([cd09c09](https://github.com/okkes/munnimok/commit/cd09c0929ea82ffd39ede4db57ba69d555d269c8))
* **web:** a loan's Add payment picks Repaid or Borrowed from the sign ([#684](https://github.com/okkes/munnimok/issues/684)) ([4c6c140](https://github.com/okkes/munnimok/commit/4c6c14078e2f71771731db99698dab0cd61721f5))
* **web:** a payment the person verified keeps its category when a receipt lands ([#648](https://github.com/okkes/munnimok/issues/648)) ([2b7016e](https://github.com/okkes/munnimok/commit/2b7016ec1c1c9db4bec92fe77342be2e89e06ae0))
* **web:** a receipt's lines stand in its transaction, and a photo is read where it was taken ([#648](https://github.com/okkes/munnimok/issues/648)) ([84954d2](https://github.com/okkes/munnimok/commit/84954d229f9f2c90f325fa6f4e10024b701de17c))
* **web:** a slider under the Trends line charts reads any day, and a finger only reads the graph after resting on it ([#510](https://github.com/okkes/munnimok/issues/510)) ([964eb03](https://github.com/okkes/munnimok/commit/964eb033971e4075dc883f55f9e473c94d9f5eb1))
* **web:** receipts are listed by day, and the person's own receipts sit under Global settings ([#648](https://github.com/okkes/munnimok/issues/648)) ([7328228](https://github.com/okkes/munnimok/commit/7328228106bd11e515ef5bc9e949f2f3fbb8da28))
* **web:** switching the app lock or hidden figures off unlocks like opening the app ([#530](https://github.com/okkes/munnimok/issues/530)) ([8b060e3](https://github.com/okkes/munnimok/commit/8b060e3052915f5265e3d2dded1878cca4a5db57))
* **web:** the devices list refreshes on demand and several devices disconnect at once ([#685](https://github.com/okkes/munnimok/issues/685)) ([6e49be9](https://github.com/okkes/munnimok/commit/6e49be9ab8bd8878e02d31933c47dca434629c86))


### 🐞 Bug Fixes

* **api:** a secret logo key in the publishable slot is never handed to a client ([#678](https://github.com/okkes/munnimok/issues/678)) ([9489ee6](https://github.com/okkes/munnimok/commit/9489ee607028d1be2a71100e94d9ed6a9bf4755d))
* **consoles:** a sign-in that aged out ends at the sign-in door instead of a flickering page ([#681](https://github.com/okkes/munnimok/issues/681)) ([86aac14](https://github.com/okkes/munnimok/commit/86aac145a2a7be9cdef37c78822534ce0aaf37ed))
* **web:** a disconnected device signs in again as a new device ([#685](https://github.com/okkes/munnimok/issues/685)) ([b02c225](https://github.com/okkes/munnimok/commit/b02c2256ef2de3eea6cc622f214a27deb4634a01))
* **web:** a one-off charge is no price change, and a change stops being news ([#682](https://github.com/okkes/munnimok/issues/682)) ([b4a46e7](https://github.com/okkes/munnimok/commit/b4a46e75907038c38473677a448e0a8957363fd2))
* **web:** a receipt whose total is the sum of its lines no longer says they do not add up ([#642](https://github.com/okkes/munnimok/issues/642)) ([bb23cb9](https://github.com/okkes/munnimok/commit/bb23cb9a617385dd00a6c1482e37330ec1d50e88))
* **web:** an offline profile is offered no web search, and a long transaction title wraps instead of being cut short ([#506](https://github.com/okkes/munnimok/issues/506)) ([4c1086a](https://github.com/okkes/munnimok/commit/4c1086a7cce27b74de8d401a783e3c15e25ae1b8))
* **web:** the icon grid of a recurring cost runs down to the foot of its sheet ([#520](https://github.com/okkes/munnimok/issues/520)) ([463f920](https://github.com/okkes/munnimok/commit/463f920cfcfc327dec1e68edd16b1db4ce050029))
* **web:** the payoff planner's month field keeps to its card on a phone ([#513](https://github.com/okkes/munnimok/issues/513)) ([7037d5b](https://github.com/okkes/munnimok/commit/7037d5bb9d19db6c7026cb452dbb773d2bab4651))
* **web:** the Trends slider keeps the day it is left on ([#510](https://github.com/okkes/munnimok/issues/510)) ([80223ef](https://github.com/okkes/munnimok/commit/80223ef351d21173be1d5e0d3b24a05f8f5606ab))

## [5.29.0](https://github.com/okkes/munnimok/compare/v5.28.0...v5.29.0) (2026-11-21)


### ✨ Features

* **web:** a supported shop is one merchant however the statement spells it ([#674](https://github.com/okkes/munnimok/issues/674)) ([8fd0c5a](https://github.com/okkes/munnimok/commit/8fd0c5a456534f31701a1690289bf20c3168e7d2))
* **web:** in an event a paid-back expense stands for its pair ([#493](https://github.com/okkes/munnimok/issues/493)) ([0046c24](https://github.com/okkes/munnimok/commit/0046c24cfd9b5889f1bb920a8c9f4abca86c89ef))
* **web:** Portfolio reads "Coming soon" outside the demo ([#677](https://github.com/okkes/munnimok/issues/677)) ([ca353be](https://github.com/okkes/munnimok/commit/ca353be04e5b73a3c84b329bcb429ec442d49186))


### 🐞 Bug Fixes

* **connectors:** ING's offered loan is recognised by ING's own word ([#656](https://github.com/okkes/munnimok/issues/656)) ([69944c5](https://github.com/okkes/munnimok/commit/69944c5511d161d04cf59e2ac8a56e8b64ecdee9))
* **web:** a Home block is one card on desktop, without a frame inside it ([#665](https://github.com/okkes/munnimok/issues/665)) ([89429f7](https://github.com/okkes/munnimok/commit/89429f7a194a583f1230fcf5dc98c48ad5a2f23c))

## [5.28.0](https://github.com/okkes/munnimok/compare/v5.27.0...v5.28.0) (2026-11-20)


### ✨ Features

* **web:** a funded subject offers its spending as an amount ([#670](https://github.com/okkes/munnimok/issues/670)) ([17ee06b](https://github.com/okkes/munnimok/commit/17ee06b446c81e425bcf1aa6cd09dc53de9b86d2))
* **web:** a tappable chart point answers the pointer, and the chart names its values ([#500](https://github.com/okkes/munnimok/issues/500)) ([8996f59](https://github.com/okkes/munnimok/commit/8996f59c01d83312e25567d8aa3e86b1a34c18c3))
* **web:** an event's payments stand by day, a reimbursement beside its expense ([#493](https://github.com/okkes/munnimok/issues/493)) ([c32c66e](https://github.com/okkes/munnimok/commit/c32c66ef6cab731c6ff08747e0c710b16436b3dd))
* **web:** funding an unplanned row says what it holds and what it still lacks ([#494](https://github.com/okkes/munnimok/issues/494)) ([3dde2cf](https://github.com/okkes/munnimok/commit/3dde2cffe537a19c7ae5ad04add930cd50a659e2))
* **web:** the pool can cover an overspend when nothing is left to give ([#669](https://github.com/okkes/munnimok/issues/669)) ([860a825](https://github.com/okkes/munnimok/commit/860a825e29fa569a41fb87458f9180094da3b81d))


### 🐞 Bug Fixes

* **web:** a Google account is offered as "Continue with Google", not by name ([#657](https://github.com/okkes/munnimok/issues/657)) ([4b1eab4](https://github.com/okkes/munnimok/commit/4b1eab4b868a1e4a727caca8afedf18687d60351))
* **web:** the bulk rename offers only what it can change, and an order code is no part of a merchant ([#674](https://github.com/okkes/munnimok/issues/674)) ([ddbbebb](https://github.com/okkes/munnimok/commit/ddbbebb497d447d539c520dcc46f24fc3a8ce386))
* **web:** the review's Skip and Confirm stand still from card to card ([#666](https://github.com/okkes/munnimok/issues/666)) ([43da516](https://github.com/okkes/munnimok/commit/43da5163111796b168311ae185e08b1c96cdfe40))

## [5.27.0](https://github.com/okkes/munnimok/compare/v5.26.0...v5.27.0) (2026-11-20)


### ✨ Features

* **native:** the app icon follows the phone's theme ([#659](https://github.com/okkes/munnimok/issues/659)) ([4ecd711](https://github.com/okkes/munnimok/commit/4ecd7114b224ab11744d24d65801c3b527fd34a8))
* **web:** Home in two columns is a set of cards that hold their own headers ([#665](https://github.com/okkes/munnimok/issues/665)) ([67817b7](https://github.com/okkes/munnimok/commit/67817b7a081e685227b2cbe92e1148c5ce9b5d47))
* **web:** money paid into a savings account can be filed as income ([#664](https://github.com/okkes/munnimok/issues/664)) ([5c7de88](https://github.com/okkes/munnimok/commit/5c7de8890e1066cd09fc99276af235f9e78b5a65))
* **web:** this space's accounts show their balance ([#660](https://github.com/okkes/munnimok/issues/660)) ([4fd53c6](https://github.com/okkes/munnimok/commit/4fd53c624542e7587cbbea75788dc1b20d957414))


### 🐞 Bug Fixes

* **connectors:** ING's loan offer is not listed as an account ([#656](https://github.com/okkes/munnimok/issues/656)) ([d78f2ee](https://github.com/okkes/munnimok/commit/d78f2eeba15966a30313882d28f5e6482f42dde2))
* **web:** a desktop dialog comes out of the control that opened it and goes back into it ([#658](https://github.com/okkes/munnimok/issues/658)) ([1c3d211](https://github.com/okkes/munnimok/commit/1c3d2119a7ea93b3d4a8c70154cbbd24668b4dd9))
* **web:** a savings account's own rows read from its own side ([#663](https://github.com/okkes/munnimok/issues/663)) ([2cd58e8](https://github.com/okkes/munnimok/commit/2cd58e882c86aba8984686ed5606554bc538a213))
* **web:** an account without a balance reads a dash, never NaN ([#656](https://github.com/okkes/munnimok/issues/656)) ([080e1d1](https://github.com/okkes/munnimok/commit/080e1d160ba4db78f175396e043f35cacbb59b5c))

## [5.26.0](https://github.com/okkes/munnimok/compare/v5.25.0...v5.26.0) (2026-11-19)


### ✨ Features

* **web:** Groceries is a main of its own and Consumption is Eating out ([#653](https://github.com/okkes/munnimok/issues/653)) ([c339364](https://github.com/okkes/munnimok/commit/c339364cb0f4e914133a4db237702d8b375a532d))
* **web:** the categories screen is a list of cards, the subs open inside them ([#651](https://github.com/okkes/munnimok/issues/651)) ([11489fb](https://github.com/okkes/munnimok/commit/11489fb6942907100d5d32e12a4ebb7232340d4a))


### 🐞 Bug Fixes

* **connectors:** a bank's logo answers every asker with its CORS header ([#655](https://github.com/okkes/munnimok/issues/655)) ([c5e568b](https://github.com/okkes/munnimok/commit/c5e568b48fd2094ef616107efbd193cfbde955f3))
* **web:** a receipt is picked for a payment only when its amount and shop fit ([#650](https://github.com/okkes/munnimok/issues/650)) ([df82141](https://github.com/okkes/munnimok/commit/df8214169d0d49cac3c891026c1acc819a082ce3))
* **web:** a session that is gone is always said, and asks the server nothing ([#654](https://github.com/okkes/munnimok/issues/654)) ([6861b0f](https://github.com/okkes/munnimok/commit/6861b0f978e48ca1452f1a91d51216ccd143abde))
* **web:** money coming in is never a recurring cost ([#649](https://github.com/okkes/munnimok/issues/649)) ([5a0e41a](https://github.com/okkes/munnimok/commit/5a0e41ad560a1a56fcd81889bd000451233a2e67))
* **web:** the update gate's Reload hands the page to the new build ([#652](https://github.com/okkes/munnimok/issues/652)) ([844d391](https://github.com/okkes/munnimok/commit/844d39113196db4410eb2a2366c47ab6c4ef873f))

## [5.25.0](https://github.com/okkes/munnimok/compare/v5.24.0...v5.25.0) (2026-11-18)


### ✨ Features

* **connectors:** a fetch that fails is told to the person and the operator ([#640](https://github.com/okkes/munnimok/issues/640)) ([20c8c7c](https://github.com/okkes/munnimok/commit/20c8c7c19557d1bd107494139dc2c77bb8e04447))


### 🐞 Bug Fixes

* **connectors:** a job's success and its session's state are one write ([#631](https://github.com/okkes/munnimok/issues/631)) ([07ae6c9](https://github.com/okkes/munnimok/commit/07ae6c9edce10d43350c217565af6badfb23771a))
* **connectors:** a session that ended is not a failed sync in the bell ([#640](https://github.com/okkes/munnimok/issues/640)) ([283f966](https://github.com/okkes/munnimok/commit/283f966e05e9452f1bbf3321ba2f2db9ddceff9f))
* **connectors:** an answer never puts a finished job back to running ([#644](https://github.com/okkes/munnimok/issues/644)) ([db58466](https://github.com/okkes/munnimok/commit/db584661ab9680d94c4247250c43cd5fc0a509b2))
* **connectors:** bol's orders request is known by what its name contains ([#624](https://github.com/okkes/munnimok/issues/624)) ([6ff98ff](https://github.com/okkes/munnimok/commit/6ff98ff43f7a0ea56fdb230bc75bd500d613d82f))
* **infra:** a DSM session counts once DSM answers with it ([#638](https://github.com/okkes/munnimok/issues/638)) ([0367cfd](https://github.com/okkes/munnimok/commit/0367cfdda258b30450013624fb2fb6f931a38783))
* **infra:** a session DSM refused is signed out before the next one ([#639](https://github.com/okkes/munnimok/issues/639)) ([07cd816](https://github.com/okkes/munnimok/commit/07cd816a45c3744d59e2718f321ef98ae49b0720))


### 🛠️ Build System

* **native:** the iOS app is built with Xcode 27 ([#643](https://github.com/okkes/munnimok/issues/643)) ([a303ca5](https://github.com/okkes/munnimok/commit/a303ca5ae61cf80d1cba5d37bcee1bce065177d4))

## [5.24.0](https://github.com/okkes/munnimok/compare/v5.23.2...v5.24.0) (2026-11-17)


### ✨ Features

* **api:** a machine account reads the lab's runs and recordings ([#635](https://github.com/okkes/munnimok/issues/635)) ([780270a](https://github.com/okkes/munnimok/commit/780270a942c45da28d8ff3f377994b230169c7ff))
* **infra:** the bootstrap makes the lab's reader and files it in the vault ([#635](https://github.com/okkes/munnimok/issues/635)) ([21fbb4c](https://github.com/okkes/munnimok/commit/21fbb4c463d426ae31c769b4c9be52f094e242f2))

## [5.23.2](https://github.com/okkes/munnimok/compare/v5.23.1...v5.23.2) (2026-11-17)


### 🐞 Bug Fixes

* **native:** a read of the phone's store is limited by its size, not only by its rows ([#594](https://github.com/okkes/munnimok/issues/594)) ([87fa0c9](https://github.com/okkes/munnimok/commit/87fa0c9fa5702e5aed483ccf479460e72c57f31c))


### ⚡ Performance

* **receipts:** a photo or an invoice is a file of its own, read when the receipt is opened ([#630](https://github.com/okkes/munnimok/issues/630)) ([929b553](https://github.com/okkes/munnimok/commit/929b553b73374cb2a3ef9fcc35a6214a0438bf51))

## [5.23.1](https://github.com/okkes/munnimok/compare/v5.23.0...v5.23.1) (2026-11-17)


### 🐞 Bug Fixes

* **wizard:** the tiles' environment line keeps the tile's padding, and a step that has not started is no to-do list ([e079c62](https://github.com/okkes/munnimok/commit/e079c623a261ad445f394fcf6704d88aa516cc79)), closes [#625](https://github.com/okkes/munnimok/issues/625)

## [5.23.0](https://github.com/okkes/munnimok/compare/v5.22.0...v5.23.0) (2026-11-17)


### ✨ Features

* **notifications:** the bell in two parts, and the phone lets go of what was handled ([b4e837b](https://github.com/okkes/munnimok/commit/b4e837b93d9be1fa99c6809e740733faa3777881)), closes [#614](https://github.com/okkes/munnimok/issues/614)
* **sync:** a space its owner deleted is erased at once ([f9c343f](https://github.com/okkes/munnimok/commit/f9c343fa8dadc71c003abcefe0cbaea4adcbdd08)), closes [#615](https://github.com/okkes/munnimok/issues/615)
* **web:** a category copy offer can be declined per main category ([1bf356b](https://github.com/okkes/munnimok/commit/1bf356b71fd932a729d7b99a3a41237c2d0009c1)), closes [#390](https://github.com/okkes/munnimok/issues/390)
* **web:** a notification leaves the bell once it stopped being true ([236b01f](https://github.com/okkes/munnimok/commit/236b01f103aef3e9f0c026ee87474ae46b7810bf)), closes [#614](https://github.com/okkes/munnimok/issues/614)
* **web:** one tap takes a plan subject's money back to the pool ([1c639c5](https://github.com/okkes/munnimok/commit/1c639c5a3c0a3cc69cb1a2985714e0c05140376f)), closes [#613](https://github.com/okkes/munnimok/issues/613)
* **web:** safe to spend is a screen of its own ([9e679ad](https://github.com/okkes/munnimok/commit/9e679ad99d0a19f63910b2b666fb1f5d59205de2)), closes [#541](https://github.com/okkes/munnimok/issues/541)
* **web:** the history says which plan subject changed and by how much ([b6fd372](https://github.com/okkes/munnimok/commit/b6fd372b7ef19dd916014d2915f09f2c7ae43735)), closes [#618](https://github.com/okkes/munnimok/issues/618)


### 🐞 Bug Fixes

* **connectors:** a check in the browser window is not an approval in an app ([bb87bc9](https://github.com/okkes/munnimok/commit/bb87bc9c571db061a72286f3d3aaef455922159c)), closes [#623](https://github.com/okkes/munnimok/issues/623)
* **connectors:** the ingest log counts unknown accounts instead of naming one ([c9768c0](https://github.com/okkes/munnimok/commit/c9768c06b411a0f9587b20695b90d14c6a862379))
* **deps:** pdf.js 6 draws the invoices, in its build for older browsers ([84d7a85](https://github.com/okkes/munnimok/commit/84d7a859b2af94b1b781f9f04883bee0d28cbe60)), closes [#616](https://github.com/okkes/munnimok/issues/616)
* **review:** what a confirmed card taught is not lost to a waiting pass over every space ([4fa0c56](https://github.com/okkes/munnimok/commit/4fa0c561d2a4549ec93b80968ce93c80b1cbfad5))
* **web:** a balance correction can name 0 as the new balance ([17c7121](https://github.com/okkes/munnimok/commit/17c7121cd873ffe7bab43d3418defba9ff9412b9)), closes [#619](https://github.com/okkes/munnimok/issues/619)
* **web:** a deleted side of a reimbursement leaves nothing on the other ([d5eb5e6](https://github.com/okkes/munnimok/commit/d5eb5e6e47b2ac6eef00727be5d5f7b213ee0c43)), closes [#617](https://github.com/okkes/munnimok/issues/617)
* **web:** a reimbursement picked while adding waits on the form ([a273d4c](https://github.com/okkes/munnimok/commit/a273d4c239cc717f476f7a48f5645d483815f9e6)), closes [#348](https://github.com/okkes/munnimok/issues/348)
* **web:** the budget line's label is whole on iPhone ([b1e69c1](https://github.com/okkes/munnimok/commit/b1e69c1df9b99d8e7490e65178c04cf87c99f441)), closes [#375](https://github.com/okkes/munnimok/issues/375)
* **web:** the set-aside rows of safe to spend are divided like the others ([ef973a2](https://github.com/okkes/munnimok/commit/ef973a2191f94b3413472ea284f863cff8e40794)), closes [#541](https://github.com/okkes/munnimok/issues/541)
* **web:** the side panel's Settings sits under the other entries ([3342319](https://github.com/okkes/munnimok/commit/3342319e8bf7d5d2f0c3f3fb75fb3562d76ee6c0)), closes [#612](https://github.com/okkes/munnimok/issues/612)

## [5.22.0](https://github.com/okkes/munnimok/compare/v5.21.3...v5.22.0) (2026-11-16)


### ✨ Features

* **infra:** GlitchTip keeps a month of performance timings ([9e41679](https://github.com/okkes/munnimok/commit/9e416795473b3775b491d9b8bacdb1c510be303f)), closes [#603](https://github.com/okkes/munnimok/issues/603)
* **sync:** a new device takes a space's rows instead of replaying its history ([7fe6f13](https://github.com/okkes/munnimok/commit/7fe6f1353263859654d42a520c1e4b8881b5044b)), closes [#606](https://github.com/okkes/munnimok/issues/606)


### 🐞 Bug Fixes

* **android:** the app says why it ended, and reads large tables in pages ([ea5dc56](https://github.com/okkes/munnimok/commit/ea5dc565d4a6e5d09b2190f40f78982b7eb0796b)), closes [#594](https://github.com/okkes/munnimok/issues/594)
* **infra:** the vault names its version; Renovate raises the next one ([0358cea](https://github.com/okkes/munnimok/commit/0358cea3e336388db3932ec5359a9620b2d288fe)), closes [#601](https://github.com/okkes/munnimok/issues/601)
* **push:** a nightly fetch tells each space its own new rows, once ([3e1b8ac](https://github.com/okkes/munnimok/commit/3e1b8ac5cda599f279b8d2b6277be63cb7b8a085)), closes [#610](https://github.com/okkes/munnimok/issues/610)
* **web:** a decimal field takes the comma a phone keypad offers ([661e1d3](https://github.com/okkes/munnimok/commit/661e1d3163c5d21255131e7471a98107c10b6daf)), closes [#611](https://github.com/okkes/munnimok/issues/611)

## [5.21.3](https://github.com/okkes/munnimok/compare/v5.21.2...v5.21.3) (2026-11-15)


### 🐞 Bug Fixes

* **app:** the first sync says how much it has fetched ([#594](https://github.com/okkes/munnimok/issues/594)) ([e1bbe0b](https://github.com/okkes/munnimok/commit/e1bbe0b9628326aa830ee5a40b16d1805fbc0959))
* **sync:** a pulled page reaches the phone's store in a handful of native calls ([#594](https://github.com/okkes/munnimok/issues/594)) ([09fd880](https://github.com/okkes/munnimok/commit/09fd880c443ecd75e8cd816195662edb2dd230bf))

## [5.21.2](https://github.com/okkes/munnimok/compare/v5.21.1...v5.21.2) (2026-11-12)


### 🐞 Bug Fixes

* **api:** a call that times out no longer stops the server ([d8cd89b](https://github.com/okkes/munnimok/commit/d8cd89b2ddaf4d12d12b89760cc31efb18fd01da))
* **api:** a party that answers too slowly is away, not an error ([6751451](https://github.com/okkes/munnimok/commit/6751451af7d824ceb012ebfff243967f2bebd970))
* **ci:** the TestFlight probe writes one line per value ([75c7a6e](https://github.com/okkes/munnimok/commit/75c7a6e423500ede2024dc49fc244688b412c5aa))
* **connectors:** the control plane's loops survive a call that times out ([52859a2](https://github.com/okkes/munnimok/commit/52859a232f5891d949a52d6f218f9863730f81c8))
* **observability:** a database that did not answer is one issue, and waits by design are not timings ([cdf0c72](https://github.com/okkes/munnimok/commit/cdf0c72a1ccc1507d0f52ea0d1710bcfb56c76bf))


### ⚡ Performance

* **api:** the catalog is answered from memory between publishes ([f9630c0](https://github.com/okkes/munnimok/commit/f9630c0f5b353faf8d16bdc47a8a35c1080b2138))

## [5.21.1](https://github.com/okkes/munnimok/compare/v5.21.0...v5.21.1) (2026-11-12)


### 🐞 Bug Fixes

* **infra:** GlitchTip 7 runs as one container, and a service that left a stack leaves the NAS ([b970914](https://github.com/okkes/munnimok/commit/b9709144d46cf36ade4ce3d79f7380725a2c6b39))

## [5.21.0](https://github.com/okkes/munnimok/compare/v5.20.0...v5.21.0) (2026-11-12)


### ✨ Features

* **budgets:** the carry-over maximum is the most one period may hold ([961af71](https://github.com/okkes/munnimok/commit/961af71d382dcf865e3ddd034a9dd578684bcb8e)), closes [#534](https://github.com/okkes/munnimok/issues/534)
* **connectors:** an agent says which browser it runs; the agent browsers renew themselves ([bb4f4f7](https://github.com/okkes/munnimok/commit/bb4f4f74aa7673a0514ef9e1642e7e3bf834a2f2)), closes [#562](https://github.com/okkes/munnimok/issues/562)
* **goals:** cash out any time, name what the goal bought ([d9be76f](https://github.com/okkes/munnimok/commit/d9be76f744e9285fd6136c8aa798ea62030e45d1)), closes [#455](https://github.com/okkes/munnimok/issues/455)
* **pictures:** search the web for a picture wherever one is taken ([360ef8e](https://github.com/okkes/munnimok/commit/360ef8e56638a9863df16532cc5ccac1379a7930)), closes [#521](https://github.com/okkes/munnimok/issues/521)
* **planning:** leftover funding rolls over as funding; nothing to fund ahead ([d162b68](https://github.com/okkes/munnimok/commit/d162b6846d0d904ed6e94a70bc93143c47d39299)), closes [#557](https://github.com/okkes/munnimok/issues/557)
* **receipts:** a vision model reads receipt photos ([82c2ac8](https://github.com/okkes/munnimok/commit/82c2ac8370509ca2f5975a42d17266a15b8f9444)), closes [#567](https://github.com/okkes/munnimok/issues/567)
* **receipts:** categorise a payment by its receipt's lines ([5f7f5bb](https://github.com/okkes/munnimok/commit/5f7f5bb61f4b327431648116ef1b5ff27df0b606)), closes [#567](https://github.com/okkes/munnimok/issues/567)
* **receipts:** keep a receipt before its transaction exists; shop line discounts are kept ([6825d5b](https://github.com/okkes/munnimok/commit/6825d5b88b2d0e20f936ac2b4e6f7cf259ffb4ca)), closes [#567](https://github.com/okkes/munnimok/issues/567)
* **splits:** split events rebuilt — roles, invitations, shares, exact settling, events ([0b89af3](https://github.com/okkes/munnimok/commit/0b89af3d40390f38f9cadf98dd14d81acc2ba0da)), closes [#538](https://github.com/okkes/munnimok/issues/538)
* **transactions:** an entry typed on a bank account pairs with the bank's row ([4e7c19c](https://github.com/okkes/munnimok/commit/4e7c19c50ff815fb293a38d7f5e98be2310a8cb7)), closes [#547](https://github.com/okkes/munnimok/issues/547)
* **transactions:** type an entry on a bank account, see it linked, take it apart ([2d6835d](https://github.com/okkes/munnimok/commit/2d6835d9ab0dcf09139cefb3040d11c0108d3e6f)), closes [#547](https://github.com/okkes/munnimok/issues/547)


### 🐞 Bug Fixes

* **api:** a bank feed others still use keeps its history when its owner's account goes ([b508a75](https://github.com/okkes/munnimok/commit/b508a75967eae4cf77269cf91f3e6fb474898c9d)), closes [#499](https://github.com/okkes/munnimok/issues/499)
* **auth:** a first start never waits for good, and says which step it is on ([3e56593](https://github.com/okkes/munnimok/commit/3e56593152425c1b78fd55e0ee924874bc7624fe)), closes [#594](https://github.com/okkes/munnimok/issues/594)
* **auth:** going offline fetches what the server holds before the server's copy is deleted ([56f61e8](https://github.com/okkes/munnimok/commit/56f61e8d370002eef30e1e39ce8052c99a65a8ac)), closes [#499](https://github.com/okkes/munnimok/issues/499)
* **auth:** the same login signing in again never opens or wipes the store an offline profile adopted ([15c76d3](https://github.com/okkes/munnimok/commit/15c76d34070870ad7241ebaa16c5de0238ed127a)), closes [#499](https://github.com/okkes/munnimok/issues/499)
* **connectors:** a sign-in on a phone keeps its bundle when two answers cross ([842d715](https://github.com/okkes/munnimok/commit/842d715bf2a2f9e6b6b41052734adbdfbdf450f1)), closes [#430](https://github.com/okkes/munnimok/issues/430)
* **connectors:** older history is fetched without gaps on a connection with several accounts ([90e34c2](https://github.com/okkes/munnimok/commit/90e34c202935860c7dde2575ae4eb16cd85f0b12))
* **export:** several spaces in one export, each cut at its own period, ids in every CSV row ([282c006](https://github.com/okkes/munnimok/commit/282c0061910bfbc867bd380259de6c828b8ff995)), closes [#498](https://github.com/okkes/munnimok/issues/498)
* **help:** the first-run tutorial gets past "Add account" again ([76d0b50](https://github.com/okkes/munnimok/commit/76d0b50489d1ccf7b613768bc8b475199ae33e03)), closes [#527](https://github.com/okkes/munnimok/issues/527)
* **insights:** safe to spend deducts this period's bill when last period's payment booked late ([69edecd](https://github.com/okkes/munnimok/commit/69edecdc36f0c877fa43abd55866a59ff1b671c4))
* **native:** a picture chosen in the phone apps arrives as it is, transparency included ([cc6b4b6](https://github.com/okkes/munnimok/commit/cc6b4b6d831fa63405488a6a8095c02059a8e6cb)), closes [#522](https://github.com/okkes/munnimok/issues/522)
* **native:** the "update is ready" card compares the web build inside the shell ([07800cc](https://github.com/okkes/munnimok/commit/07800cc3fb0a3eca08f05cc550219381c199365e)), closes [#497](https://github.com/okkes/munnimok/issues/497)
* **notifications:** a device the server lost registers itself again ([255c80e](https://github.com/okkes/munnimok/commit/255c80eb14d5173a6eb8e8d87916a07cd61599f1))
* **permissions:** Go offline finishes or changes nothing ([85fb860](https://github.com/okkes/munnimok/commit/85fb860c78bc5b1cc6d6beaca7de32502a0baede))
* **planning:** a plan carried into a new period never overwrites what another device did ([72f521c](https://github.com/okkes/munnimok/commit/72f521ccfd9752ae846057408d6f0d9bfd9fa1e8))
* **splits:** a name that opens a balances row starts with a capital ([7785476](https://github.com/okkes/munnimok/commit/7785476f9dd55d5fe93bb6166bc8be267ecae7c7)), closes [#538](https://github.com/okkes/munnimok/issues/538)
* **splits:** an invitation link that survives the sign-in, and is only replaced when its owner says so ([bd5ea7d](https://github.com/okkes/munnimok/commit/bd5ea7dbf75e2f6eebab0b9e1d725a39bd1edad1)), closes [#538](https://github.com/okkes/munnimok/issues/538)
* **sync:** a push too large for the server is split until it fits ([8284ef2](https://github.com/okkes/munnimok/commit/8284ef2572dc03e09933fbf72c99441a0b734a29)), closes [#567](https://github.com/okkes/munnimok/issues/567)
* **sync:** the one-way boot repairs wait for the copy the server confirmed ([8efd970](https://github.com/okkes/munnimok/commit/8efd9704b21f2525a314768a75217a56d10702dc))
* **transactions:** a reserved row's story lands only on its own booking ([87fcc5d](https://github.com/okkes/munnimok/commit/87fcc5d8e9596d2c87f841f17a9ed0afb7d0aa0f))
* **ui:** picked colours read on dark surfaces; tracks and idle bars stay visible there ([5e637c2](https://github.com/okkes/munnimok/commit/5e637c2d9fe4a88b8104c72e6770aecbe881be93)), closes [#592](https://github.com/okkes/munnimok/issues/592)
* **web:** a see-through picture fits the server's limit, and a refused profile save says so ([59d03b8](https://github.com/okkes/munnimok/commit/59d03b8cc4c585ca7648ab8247e5e4bd2af0fd23))

## [5.20.0](https://github.com/okkes/munnimok/compare/v5.19.0...v5.20.0) (2026-11-08)


### ✨ Features

* **accounts:** a space's accounts are grouped in one segment per type, each row with its type icon ([#550](https://github.com/okkes/munnimok/issues/550)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **accounts:** banks are connected and managed under All accounts; "Connected services" keeps the shops and registries, and a space's Add account offers connect, import or manual ([#527](https://github.com/okkes/munnimok/issues/527)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **accounts:** new spaces start with the cash wallet only; the other default accounts are removed on every device and their transactions return to the review ([#546](https://github.com/okkes/munnimok/issues/546)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **budgets:** budgets use icons, the name comes first, and "Warn me at" says why it is off while notifications are off ([#534](https://github.com/okkes/munnimok/issues/534)) ([83697a2](https://github.com/okkes/munnimok/commit/83697a25ecb9745ab696e3de5b003e3115b3594e))
* **budgets:** the budget line on the chart is labelled and the chart says what a bar above it means ([#375](https://github.com/okkes/munnimok/issues/375)) ([83697a2](https://github.com/okkes/munnimok/commit/83697a25ecb9745ab696e3de5b003e3115b3594e))
* **categories:** copy single sub categories from other spaces, each under its main ([#390](https://github.com/okkes/munnimok/issues/390)) ([286c455](https://github.com/okkes/munnimok/commit/286c4552e10d83a6e035048d322762837459adf3))
* **categories:** lifting a sub folds the list into its drop rows, and dropping unfolds it ([#572](https://github.com/okkes/munnimok/issues/572)) ([286c455](https://github.com/okkes/munnimok/commit/286c4552e10d83a6e035048d322762837459adf3))
* **connectors:** a party that hands its history over in parts is read on by itself — older passes continue until one comes back complete ([#460](https://github.com/okkes/munnimok/issues/460)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **connectors:** banks under All accounts, older history fetched by itself, one live-view stream, accounts grouped by type and no default accounts ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **connectors:** ING keeps its login sealed on your device like the shops, so a sync only asks for the approval in the ING app ([#543](https://github.com/okkes/munnimok/issues/543)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **consoles:** the cockpit's bank consents across environments, the lab's runs that come back, a fixed lab sidebar, and the wizard's quick access ([f8f8c76](https://github.com/okkes/munnimok/commit/f8f8c760b6dd07f157a5c97f215c27e94a6dc5d2))
* **control:** a Bank consents screen lists every consent on munni's GoCardless account, grouped by environment, with the leftovers marked, and the overview says what the cockpit is for ([#571](https://github.com/okkes/munnimok/issues/571)) ([f8f8c76](https://github.com/okkes/munnimok/commit/f8f8c760b6dd07f157a5c97f215c27e94a6dc5d2))
* **debts:** pick a payoff month and munni sets the smallest extra that gets there ([#514](https://github.com/okkes/munnimok/issues/514)) ([83697a2](https://github.com/okkes/munnimok/commit/83697a25ecb9745ab696e3de5b003e3115b3594e))
* **debts:** the payoff chart ends each line where its debt is paid off, with a broken axis when the minimum runs long ([#513](https://github.com/okkes/munnimok/issues/513)) ([83697a2](https://github.com/okkes/munnimok/commit/83697a25ecb9745ab696e3de5b003e3115b3594e))
* **demo:** a PayPal account with same-day linked pairs to show linked transactions side by side ([#352](https://github.com/okkes/munnimok/issues/352)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **events:** add many transactions to an event from one screen ([#570](https://github.com/okkes/munnimok/issues/570)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **events:** one event list for every picker — active first, archived ones labelled ([#537](https://github.com/okkes/munnimok/issues/537)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **goals:** cash out a reached goal — the withdrawals that paid for it stop counting against saving and the rest returns to the pool ([#455](https://github.com/okkes/munnimok/issues/455)) ([83697a2](https://github.com/okkes/munnimok/commit/83697a25ecb9745ab696e3de5b003e3115b3594e))
* **home:** a sync button lists the connections you sync by hand, each with its last sync and its own Sync ([#548](https://github.com/okkes/munnimok/issues/548)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **home:** safe to spend rebuilt — the accounts you spend from, the costs still due this period and the money your plan holds come off ([#541](https://github.com/okkes/munnimok/issues/541)) ([83697a2](https://github.com/okkes/munnimok/commit/83697a25ecb9745ab696e3de5b003e3115b3594e))
* **home:** the Net worth block leaves Home; Trends keeps net worth ([#512](https://github.com/okkes/munnimok/issues/512)) ([83697a2](https://github.com/okkes/munnimok/commit/83697a25ecb9745ab696e3de5b003e3115b3594e))
* **icons:** every icon picker scrolls through all icons after its suggestions ([#563](https://github.com/okkes/munnimok/issues/563)) ([286c455](https://github.com/okkes/munnimok/commit/286c4552e10d83a6e035048d322762837459adf3))
* **infra:** the wizard's Quick access lists every service and endpoint of the platform with an Open button and a status dot ([#560](https://github.com/okkes/munnimok/issues/560)) ([f8f8c76](https://github.com/okkes/munnimok/commit/f8f8c760b6dd07f157a5c97f215c27e94a6dc5d2))
* **insights:** tips that give the same advice share one card, the most urgent and the costliest first ([#516](https://github.com/okkes/munnimok/issues/516)) ([83697a2](https://github.com/okkes/munnimok/commit/83697a25ecb9745ab696e3de5b003e3115b3594e))
* **live-view:** one Server-Sent Events stream for a whole streamed login and the browser's own screencast for its frames ([#429](https://github.com/okkes/munnimok/issues/429)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **navigation:** every feature in the side panel, a navigation bar per space, scroll strips with arrows, and category and icon pickers that guide you ([286c455](https://github.com/okkes/munnimok/commit/286c4552e10d83a6e035048d322762837459adf3))
* **navigation:** Settings → Navigation bar picks and orders a space's tabs ([#577](https://github.com/okkes/munnimok/issues/577)) ([286c455](https://github.com/okkes/munnimok/commit/286c4552e10d83a6e035048d322762837459adf3))
* **navigation:** the side panel on tablet and desktop lists every feature ([#523](https://github.com/okkes/munnimok/issues/523)) ([286c455](https://github.com/okkes/munnimok/commit/286c4552e10d83a6e035048d322762837459adf3))
* **notifications:** a notification about a space carries its name and opens the screen in that space ([#551](https://github.com/okkes/munnimok/issues/551)) ([ced2a38](https://github.com/okkes/munnimok/commit/ced2a38e950decf4557bb802e36ae54d81252482))
* **notifications:** Clear all empties the bell, this device's notification centre and the list on your other devices ([#580](https://github.com/okkes/munnimok/issues/580)) ([ced2a38](https://github.com/okkes/munnimok/commit/ced2a38e950decf4557bb802e36ae54d81252482))
* **notifications:** each space's Settings switches its notifications for you on all your devices ([#549](https://github.com/okkes/munnimok/issues/549)) ([ced2a38](https://github.com/okkes/munnimok/commit/ced2a38e950decf4557bb802e36ae54d81252482))
* **notifications:** notifications per space, named after the space, a Clear all, and a Continue as that signs you in the way you do ([ced2a38](https://github.com/okkes/munnimok/commit/ced2a38e950decf4557bb802e36ae54d81252482))
* **planning:** a credit card can join the money pool ([#532](https://github.com/okkes/munnimok/issues/532)) ([f8fcc59](https://github.com/okkes/munnimok/commit/f8fcc59a32c68951ff6bf379dfad6cd436fed45f))
* **planning:** an event segment, one-off funding for unplanned rows, overlaps settled where they show, status colours, and a plan that continues into the next period ([f8fcc59](https://github.com/okkes/munnimok/commit/f8fcc59a32c68951ff6bf379dfad6cd436fed45f))
* **planning:** events get their own segment — upcoming and undated ones, a target spread over the periods left, event money counted there ([#504](https://github.com/okkes/munnimok/issues/504)) ([f8fcc59](https://github.com/okkes/munnimok/commit/f8fcc59a32c68951ff6bf379dfad6cd436fed45f))
* **planning:** fund an unplanned row for this period only, without making it part of the plan ([#494](https://github.com/okkes/munnimok/issues/494)) ([f8fcc59](https://github.com/okkes/munnimok/commit/f8fcc59a32c68951ff6bf379dfad6cd436fed45f))
* **planning:** segments fold and unfold with an animation ([#518](https://github.com/okkes/munnimok/issues/518)) ([f8fcc59](https://github.com/okkes/munnimok/commit/f8fcc59a32c68951ff6bf379dfad6cd436fed45f))
* **planning:** status colours — green funded, orange short of target, red overspent, striped when spent past the target but covered ([#517](https://github.com/okkes/munnimok/issues/517)) ([f8fcc59](https://github.com/okkes/munnimok/commit/f8fcc59a32c68951ff6bf379dfad6cd436fed45f))
* **receipts:** a bulk update walks the updated transactions whose receipt needs a look ([#495](https://github.com/okkes/munnimok/issues/495)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **receipts:** preview a receipt from the review card before you attach it ([#496](https://github.com/okkes/munnimok/issues/496)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **receipts:** take or upload a receipt during the review; the sheet searches, suggests and lists all receipts ([#542](https://github.com/okkes/munnimok/issues/542)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **receipts:** zoom into a receipt's picture and its PDF to read single items ([6bd2dfe](https://github.com/okkes/munnimok/commit/6bd2dfe6eb300ecf09393c41e048cc8934539907)), closes [#568](https://github.com/okkes/munnimok/issues/568)
* **recurring:** pick an icon or a logo for a recurring cost ([#520](https://github.com/okkes/munnimok/issues/520)) ([286c455](https://github.com/okkes/munnimok/commit/286c4552e10d83a6e035048d322762837459adf3))
* **review:** a card without a category opens its Recurring cost row; linking one files its category and None takes it off again ([#525](https://github.com/okkes/munnimok/issues/525)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **review:** category, counterparty, loan, event, recurring cost and receipt are prepared in the background as a row lands ([#565](https://github.com/okkes/munnimok/issues/565)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **review:** counterparty rows show what an account is regularly paid and its last four digits, the matching one first ([#556](https://github.com/okkes/munnimok/issues/556)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **review:** search a transaction's title on the web from the review card and the detail ([#506](https://github.com/okkes/munnimok/issues/506)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **settings:** "Hide sensitive figures" masks balances and totals everywhere ([#530](https://github.com/okkes/munnimok/issues/530)) ([83697a2](https://github.com/okkes/munnimok/commit/83697a25ecb9745ab696e3de5b003e3115b3594e))
* **transactions:** adding a transaction is its own screen, for the cash wallet too, with the fields in the order you fill them ([#348](https://github.com/okkes/munnimok/issues/348)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **transactions:** the link pickers list every open row and jump to the transaction's own date ([#502](https://github.com/okkes/munnimok/issues/502)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **transactions:** the Transactions tab holds the whole history, older rows loading as you reach the end ([#492](https://github.com/okkes/munnimok/issues/492)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **transactions:** the whole history paged, reserved rows that carry over, a screen to add a transaction, events that take many at once, and a review that prepares everything up front ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **transactions:** when a reserved row disappears, its booked twin gets everything you set on it ([#533](https://github.com/okkes/munnimok/issues/533)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **trends:** "vs last period" reads any day like Cash flow does ([#510](https://github.com/okkes/munnimok/issues/510)) ([83697a2](https://github.com/okkes/munnimok/commit/83697a25ecb9745ab696e3de5b003e3115b3594e))
* **trends:** a graph adds up the accounts you pick, the cash wallet included, and Cash flow gets its own New graph ([#531](https://github.com/okkes/munnimok/issues/531)) ([83697a2](https://github.com/okkes/munnimok/commit/83697a25ecb9745ab696e3de5b003e3115b3594e))
* **trends:** a tappable line graph's selection dot travels along the line to the point you pick ([#500](https://github.com/okkes/munnimok/issues/500)) ([83697a2](https://github.com/okkes/munnimok/commit/83697a25ecb9745ab696e3de5b003e3115b3594e))
* **trends:** graphs that move with you, accounts per graph, a payoff planner that sets the extra, and figures you can hide ([83697a2](https://github.com/okkes/munnimok/commit/83697a25ecb9745ab696e3de5b003e3115b3594e))
* **trends:** the cash-flow balance turns red below zero, with a zero line where it crosses ([#501](https://github.com/okkes/munnimok/issues/501)) ([83697a2](https://github.com/okkes/munnimok/commit/83697a25ecb9745ab696e3de5b003e3115b3594e))
* **trends:** view and tab switches animate instead of jumping ([#540](https://github.com/okkes/munnimok/issues/540)) ([83697a2](https://github.com/okkes/munnimok/commit/83697a25ecb9745ab696e3de5b003e3115b3594e))
* **ui:** a scroll strip fades out toward each edge that hides more, with a round arrow button there ([#376](https://github.com/okkes/munnimok/issues/376)) ([286c455](https://github.com/okkes/munnimok/commit/286c4552e10d83a6e035048d322762837459adf3))


### 🐞 Bug Fixes

* **accounts:** an account nobody attached is not a loan anywhere; inside a space the type chosen when attaching it decides ([#536](https://github.com/okkes/munnimok/issues/536)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **accounts:** detaching or deleting an account lets go of every transaction pointing at it; old leftovers are repaired at start ([#544](https://github.com/okkes/munnimok/issues/544)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **accounts:** the cash wallet offers only Cash withdraw and deposit, and transactions filed the other way switch over ([#574](https://github.com/okkes/munnimok/issues/574)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **auth:** Continue as goes straight to Google or Apple, or fills in your username, instead of an empty sign-in form ([#559](https://github.com/okkes/munnimok/issues/559)) ([ced2a38](https://github.com/okkes/munnimok/commit/ced2a38e950decf4557bb802e36ae54d81252482))
* **budgets:** a budget's payments list shows the split parts and shares it counts ([#579](https://github.com/okkes/munnimok/issues/579)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **budgets:** a main category partly held by another budget shows the dash, never a full check ([#374](https://github.com/okkes/munnimok/issues/374)) ([286c455](https://github.com/okkes/munnimok/commit/286c4552e10d83a6e035048d322762837459adf3))
* **categories:** an icon a sibling already uses is greyed out, and a move that would clash says so before Save ([#389](https://github.com/okkes/munnimok/issues/389)) ([286c455](https://github.com/okkes/munnimok/commit/286c4552e10d83a6e035048d322762837459adf3))
* **connections:** a bank card lists only its own connection's accounts, and a shared account no longer reads "not fetched any more" ([#524](https://github.com/okkes/munnimok/issues/524)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **connections:** Reconnect shows only when a consent ended or nothing fetches the account any more, and it opens the reconnect itself ([#528](https://github.com/okkes/munnimok/issues/528)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **connectors:** a reserved row is settled after a transactions pass that became a background job too, so it no longer stays beside its booked twin ([#508](https://github.com/okkes/munnimok/issues/508)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **connectors:** ASN's "update your browser" page is passed, and the agents' Chromium moves with Playwright 1.64.1, image and package together ([#562](https://github.com/okkes/munnimok/issues/562)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **connectors:** consents ask for the bank's own maximum, and a reconnected wallet without an IBAN lands on the same account instead of a duplicate ([#491](https://github.com/okkes/munnimok/issues/491)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **connectors:** MediaMarkt invoices wait for the order page before they are requested and downloaded ([#430](https://github.com/okkes/munnimok/issues/430)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **connectors:** the DUO account reads as the loan it is — dated balance, original amount, instalment with its due day and the interest rate ([#566](https://github.com/okkes/munnimok/issues/566)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **connectors:** the mock connectors are hidden in the app; only a host that offers fixtures signs in to them, and the lab groups them apart ([#526](https://github.com/okkes/munnimok/issues/526)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **control:** inventory is offered only on parties that keep one, so it no longer fails on ASN and the others ([#561](https://github.com/okkes/munnimok/issues/561)) ([f8f8c76](https://github.com/okkes/munnimok/commit/f8f8c760b6dd07f157a5c97f215c27e94a6dc5d2))
* **debts:** a loan whose current balance equals its original amount counts every linked payment, older ones included ([#509](https://github.com/okkes/munnimok/issues/509)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **debts:** the debt cards keep their height while you drag the slider ([#539](https://github.com/okkes/munnimok/issues/539)) ([83697a2](https://github.com/okkes/munnimok/commit/83697a25ecb9745ab696e3de5b003e3115b3594e))
* **events:** event totals leave settled reimbursements out ([#493](https://github.com/okkes/munnimok/issues/493)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **infra:** the api and the connector wait for postgres at start-up, and the healthchecks name their database ([b476e51](https://github.com/okkes/munnimok/commit/b476e51d8b2a5f76823dee62f299cc9e82fe1491)), closes [#573](https://github.com/okkes/munnimok/issues/573)
* **lab:** a run left behind comes back with its live view on the bench session and the job page, and the runs-on picker only offers what the queue honours ([#576](https://github.com/okkes/munnimok/issues/576)) ([f8f8c76](https://github.com/okkes/munnimok/commit/f8f8c760b6dd07f157a5c97f215c27e94a6dc5d2))
* **lab:** the sidebar stays put with Sign out at its foot, and wide tables scroll in their card ([#575](https://github.com/okkes/munnimok/issues/575)) ([f8f8c76](https://github.com/okkes/munnimok/commit/f8f8c760b6dd07f157a5c97f215c27e94a6dc5d2))
* **native:** one build number for every Android and iOS build, and a refused Play release fails the run ([e992fba](https://github.com/okkes/munnimok/commit/e992fbadb4c02d266090453a47b6c6bf900c7434)), closes [#497](https://github.com/okkes/munnimok/issues/497)
* **overview:** period labels read "Jul–Aug" for periods from the 21st and "Jul" for periods from the 1st ([#511](https://github.com/okkes/munnimok/issues/511)) ([83697a2](https://github.com/okkes/munnimok/commit/83697a25ecb9745ab696e3de5b003e3115b3594e))
* **permissions:** a reader changes nothing in a shared space, and the app does far less work per write ([5a251f3](https://github.com/okkes/munnimok/commit/5a251f3f61af6ab7b6e75f3058bd4af390097111))
* **permissions:** a reader sees everything and changes nothing — the server refuses with a read-only answer and tells the app the role on every sync, the app's one write path refuses offline too, and the screens offer no edits ([#505](https://github.com/okkes/munnimok/issues/505)) ([5a251f3](https://github.com/okkes/munnimok/commit/5a251f3f61af6ab7b6e75f3058bd4af390097111))
* **planning:** amount chips with the same value show once ([#519](https://github.com/okkes/munnimok/issues/519)) ([f8fcc59](https://github.com/okkes/munnimok/commit/f8fcc59a32c68951ff6bf379dfad6cd436fed45f))
* **planning:** every payment counts once in "already spent", Start over returns to the start screen, a new period continues the plan, and the red subjects get a review sheet ([#557](https://github.com/okkes/munnimok/issues/557)) ([f8fcc59](https://github.com/okkes/munnimok/commit/f8fcc59a32c68951ff6bf379dfad6cd436fed45f))
* **planning:** the first subject keeps shared categories, the other one says whose they are and settles it in place ([#535](https://github.com/okkes/munnimok/issues/535)) ([f8fcc59](https://github.com/okkes/munnimok/commit/f8fcc59a32c68951ff6bf379dfad6cd436fed45f))
* **receipts:** the invoice viewer opens on desktop — pdf.js's worker ships as .js ([0b39b4a](https://github.com/okkes/munnimok/commit/0b39b4a4b226942b1be00e4e328e853c44f8adbf)), closes [#552](https://github.com/okkes/munnimok/issues/552)
* **review:** a debt payment needs its loan before it is confirmed, and a payment matching one loan's plan links it ([#555](https://github.com/okkes/munnimok/issues/555)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **review:** bulk update treats every Albert Heijn card line as the same merchant ([#578](https://github.com/okkes/munnimok/issues/578)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **review:** every category editor knows when a counterparty stands, so the picker hides what it decides ([#339](https://github.com/okkes/munnimok/issues/339)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **review:** money coming back from savings is no longer suggested as Set aside ([#564](https://github.com/okkes/munnimok/issues/564)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **sync:** one request says which spaces changed and only those are fetched; a "too many requests" answer stops the round instead of failing it ([#569](https://github.com/okkes/munnimok/issues/569)) ([cad18ab](https://github.com/okkes/munnimok/commit/cad18abe25d78943fd6640b7c9dc9e0023141a73))
* **tours:** on desktop the tutorial's step card spans only the app frame ([#558](https://github.com/okkes/munnimok/issues/558)) ([286c455](https://github.com/okkes/munnimok/commit/286c4552e10d83a6e035048d322762837459adf3))
* **transactions:** the counter transactions munni creates itself are not new transactions ([#515](https://github.com/okkes/munnimok/issues/515)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **transactions:** the detail and the review card use the name this space gave the account ([#545](https://github.com/okkes/munnimok/issues/545)) ([d9e4255](https://github.com/okkes/munnimok/commit/d9e42550effffdebcb4514bba0a939f7b93fb84d))
* **ui:** transparent pictures keep their transparency and get a backdrop only where they would vanish ([#522](https://github.com/okkes/munnimok/issues/522)) ([286c455](https://github.com/okkes/munnimok/commit/286c4552e10d83a6e035048d322762837459adf3))
* **web:** a split invite link opened in a browser loads the app instead of a blank page ([b836286](https://github.com/okkes/munnimok/commit/b8362868841c4deb6352bb7923c944126b8c974e))
* **web:** resetting the planning pool to every account and un-ticking a debt's weight now sync ([2f10d83](https://github.com/okkes/munnimok/commit/2f10d836689333f2456e3d783fd3fb3304a563d1))


### ⚡ Performance

* **web:** the phone apps' database re-runs open queries once per burst of writes instead of after every write, and the slow paths measured on prod are cut ([#554](https://github.com/okkes/munnimok/issues/554)) ([5a251f3](https://github.com/okkes/munnimok/commit/5a251f3f61af6ab7b6e75f3058bd4af390097111))

## [5.19.0](https://github.com/okkes/munnimok/compare/v5.18.0...v5.19.0) (2026-10-09)


### ✨ Features

* **admin:** a readable diagnosis, a bank-connections dashboard with disconnect, and the uncovered banner only for feeds the viewer owns ([fe047df](https://github.com/okkes/munnimok/commit/fe047dffd30500a96ac0ef72e2433ba315a817e0))
* **debts:** the planner shows its numbers, each loan on its own, a slider with Apply, and a switch that explains the rollover ([9c41588](https://github.com/okkes/munnimok/commit/9c4158860da0a7283059e4801b8b1c808251114f))
* **infra:** the config diff before Publish, shared-service links, the vault writes Vaultwarden 1.37 refuses, a weekly TestFlight renewal ([261e3cc](https://github.com/okkes/munnimok/commit/261e3ccd78822f6555a8d8c1347c36fa01deb438))
* **observability:** performance tracing from the app, the api and the connector into GlitchTip, budgets that warn in development, a perf harness ([5428105](https://github.com/okkes/munnimok/commit/542810570e09593a173cf6aad35433b4910a8fc6))
* **planning:** unplanned recurring costs, loan payments and goal contributions show as their kind, the pool never moves when a subject is added, a re-added subject starts clean, logos ([5cdc3f3](https://github.com/okkes/munnimok/commit/5cdc3f3fe58f6c33c5ad8cbf76653cdc9a2425e9))
* **receipts:** the match card shows the transaction as its own row, answers fold away, a peek sheet over the picker, matching after every sync ([efad67b](https://github.com/okkes/munnimok/commit/efad67b3e1209f5fd65f6ca0931b09efb2c32d7a))
* **review:** every transaction passes through the person's review - a guess fills the category, never ticks the row off ([277b470](https://github.com/okkes/munnimok/commit/277b47056bbd6c924667c976c0c8e04e48a7caea))


### 🐞 Bug Fixes

* **security:** the CodeQL findings fixed or triaged, the lease renewal observes its disposal, bol's page clicks get a real timeout ([3cb59d7](https://github.com/okkes/munnimok/commit/3cb59d71b86f5075021edefc1631f50da45a2c8b))


### ⚡ Performance

* **web:** a confirm no longer re-runs every live query per write - coalesced subscriptions, one burst per tap, the memory off the feed spaces ([dbf4785](https://github.com/okkes/munnimok/commit/dbf4785e9c5408ab5c2236ffe786579fdd3d2627))

## [5.18.0](https://github.com/okkes/munnimok/compare/v5.17.0...v5.18.0) (2026-10-08)


### ✨ Features

* **web:** one receipt proves several transactions ([7ec800b](https://github.com/okkes/munnimok/commit/7ec800bdb477d2169437178d339ed0c6ad84c130))
* **web:** the payoff planner plans each debt - per-debt extras and charts, a horizon that fits the plan, year ticks that never overlap ([2379311](https://github.com/okkes/munnimok/commit/2379311d70118514b5aa695a6ca6cc5f4ce2b5ab))
* **web:** the planning pool counts what the period already spent - nothing is funded by itself, a plain unplanned sheet, tappable suggestions, start over ([10a08a3](https://github.com/okkes/munnimok/commit/10a08a30a62f238de84c596a31c1a03f0cf05ec9))
* **web:** trends rebuilt on the space's periods - spending cards with custom graphs, compare and breakdown views, a balance line with a scrubber ([370103f](https://github.com/okkes/munnimok/commit/370103f988fe401abcfcbd97ade9080001fa71f2))


### 🐞 Bug Fixes

* **auth:** the phone keeps its session - no refresh-token rotation on the native app, a refresh cooldown, no self-opening sign-in prompt, Google's account chooser ([d7d7bb7](https://github.com/okkes/munnimok/commit/d7d7bb780421ada7995bdc680a5babf65359e61b))
* **connectors:** a bank's daily limit no longer ends a connection - transient failures keep the session, balances degrade, the night sync catches up, a reconnect supersedes the old session ([4f6c07a](https://github.com/okkes/munnimok/commit/4f6c07a7152860e91abd2de5a794b485fea264b2))
* **sonar:** the supersession log line checks its level first; the admin's expired-session note spaces its button explicitly ([f7a197c](https://github.com/okkes/munnimok/commit/f7a197c90229e58dd887de64e35fb5bfcba7c522))
* **sonar:** the web scan's nine notes - optional chains, .at(), two functions a notch under the complexity limit, no nested template, no group role on the chart ([5ec9c89](https://github.com/okkes/munnimok/commit/5ec9c891d4f4da9a3ca72841874c4431fa90941c))
* **web:** trends polish from the gallery - income words never print on top of each other, empty periods carry no amount ([1c6fcce](https://github.com/okkes/munnimok/commit/1c6fcce73fd4027df0373976aa3ca2c455c1d00a))

## [5.17.0](https://github.com/okkes/munnimok/compare/v5.16.0...v5.17.0) (2026-10-07)


### ✨ Features

* **admin:** an Invitations page - mint an invitation link for an e-mail, copy it, see the active ones, revoke ([9f932da](https://github.com/okkes/munnimok/commit/9f932dac534389d2a85e33e81c074059b170200e))
* **api:** invitations on Logto one-time tokens - mint, list and revoke under the admin scope with the magic link, one cached Management API session shared with account deletion, inviteOnly on /health ([8533beb](https://github.com/okkes/munnimok/commit/8533beb787d009055da47799eec5f290128673ca))
* **auth:** the invitation landing - /invite?token&email accepts a Logto one-time token on a tap, the login says when sign-up is by invitation, the path is a universal link ([5fef0a7](https://github.com/okkes/munnimok/commit/5fef0a7bc53c67096f652433ad12cfc731b0b400))
* **infra:** the api is told the web app's url (the invitation link's base) instead of guessing it from the first CORS origin ([25154dd](https://github.com/okkes/munnimok/commit/25154dd6f5b59ae7c6fa32ed52e6d15f9997b44f))
* **infra:** the invitation-only flag per environment - Bootstrap closes Logto's registration with automatic account linking, reopens it when off, and gives the API's machine app the Management API role ([8440e15](https://github.com/okkes/munnimok/commit/8440e153a22df7d4ac1fcb539e0524f9234edfe1))
* **planning:** a Needs chip funds with one tap, Fund all per segment, beyond the pool asks once a day, the Unplanned sheet sets money aside, Skip this period only where nothing is due, the add pick per segment ([1bd2762](https://github.com/okkes/munnimok/commit/1bd276223ce52f26c608bf883a49b68f836e4ff3))


### 🐞 Bug Fixes

* **connectors:** bol reads a page that carries field errors beside its orders - a partial result, noted, never a refusal ([72e672b](https://github.com/okkes/munnimok/commit/72e672be287d23a1201af24ed8a53e4c686f0820))

## [5.16.0](https://github.com/okkes/munnimok/compare/v5.15.0...v5.16.0) (2026-10-07)


### ✨ Features

* **auth:** the account step before Logto - continue as the account this device used last, or use another account with credentials asked again ([4a4f41c](https://github.com/okkes/munnimok/commit/4a4f41c226cbf29c2092cbcf9d1301ae5a8be66f))
* **connectors:** a failed sign-in keeps what was typed and always offers a retry, "Sign in again" takes a new password, and the report question honours "always" and waits under the card ([5423bf8](https://github.com/okkes/munnimok/commit/5423bf8a30388bf99bea60de10c02fd89ce7c8e7))
* **planning:** money already spent is not charged to the pool twice, a target of 0, friendlier suggestion chips, several sources at once, foldable segments ([5fc30a0](https://github.com/okkes/munnimok/commit/5fc30a09d014d8b21e636b1ddcdb4b492397d25d))
* **receipts:** the review card's receipt sheet is the transaction detail's too - suggestions, a search over every receipt with the shops' chips, the attached receipt shown and swappable ([89f0bd6](https://github.com/okkes/munnimok/commit/89f0bd620e4b907cdc25f18a6fd61dc362174877))
* **transactions:** the link screen quieter - the suggested rows drop their reason line, the category impact folds into one card per side ([0a0213f](https://github.com/okkes/munnimok/commit/0a0213f6b5ce9fd3839a6408e75877e53ff5b16a))


### 🐞 Bug Fixes

* **auth:** no "Offline" right after a sign-in, a party's 401 never spends the munni session, and an expired mark is re-probed when the device comes back ([6c75f67](https://github.com/okkes/munnimok/commit/6c75f67eeee56713012137435bf6c9ab025fd5eb))
* **connectors:** a derived ING id no longer carries the login session - the ingest reconciles such rows by their facts and a one-time repair takes the copies back out ([f67052a](https://github.com/okkes/munnimok/commit/f67052a2715366f7ad6732ba067c1b9e14ce3223))
* **connectors:** bol's fetch replays the page's own request, the cookies are read after the probe, and a refusal names what bol left ([b97553a](https://github.com/okkes/munnimok/commit/b97553a76d0173f95764364c744df8b1531aa47e))
* **connectors:** bol's language chooser behind the cookie wall is carried through - the walls go down in rounds ([639a258](https://github.com/okkes/munnimok/commit/639a258883690fb729a921c5472be84e3bfcf380))
* **sync:** the bootstrap fails closed on the round reaching its end, not on the status - a refused token leaves it idle; Sonar S6353 and S5906 ([df62da2](https://github.com/okkes/munnimok/commit/df62da259ed01d1cffc30b97f6644f8b4d0459b3))
* **transactions:** the counterparty picker offers the mirror row, takes the full height, and the detail names the counter account as the space does with its number underneath ([f711420](https://github.com/okkes/munnimok/commit/f7114206c4c6535cc232c776f47f147b78e82176))
* **ui:** the focus frame hint reads under the picture instead of over it ([8046665](https://github.com/okkes/munnimok/commit/8046665e271913d948bfa3fb3c651f2a12b0cb5d))

## [5.15.0](https://github.com/okkes/munnimok/compare/v5.14.0...v5.15.0) (2026-10-06)


### ✨ Features

* **categories:** a Gift sub-category under Income; Entertainment's Activities reads Activity ([dbbe70e](https://github.com/okkes/munnimok/commit/dbbe70ebf13d06fc1550b8b3ff14cdff06495e40))
* **categories:** the category picker at full height, its search and lenses pinned at the top ([5326943](https://github.com/okkes/munnimok/commit/5326943ec1146261c06a1ca9fb87b721efb6a5f8))
* **overview:** every period side by side - Home's This period gains See all, the Periods screen pages through the history with a chart per tile ([571acb6](https://github.com/okkes/munnimok/commit/571acb68feed04eb6fbc647b1e51c6ec271a28ba))
* **receipts:** the fetched receipts fold per shop, folded by default ([42071ec](https://github.com/okkes/munnimok/commit/42071ec2dc383bd9317023aa1ad8d3a9da56f592))
* **receipts:** the invoice viewer - full height, drawn at the width, zoomable ([8fecc90](https://github.com/okkes/munnimok/commit/8fecc90db159b0ef42389bd9ae6bce4e8deb1748))
* **recurring:** link a payment from the recurring's own screen - the charges around its due dates first, a search over every transaction ([c69383f](https://github.com/okkes/munnimok/commit/c69383f920e08879fef6b2879ee69284e5d41ab1))
* **review:** the receipt that fits is suggested on the card and attached with the confirm; the sheet reaches every receipt; the receipt screen is a detour that comes back ([d686bdc](https://github.com/okkes/munnimok/commit/d686bdc8ff0f55ba1aad9038e774dbd5a55efe96))
* **spaces:** the space picture framed and zoomed - the circle the lists keep, with a pinch and a slider ([d9a4f16](https://github.com/okkes/munnimok/commit/d9a4f16f65494a7017868c1ae950b0123bc3d5f8))
* **sync:** the changes still waiting on this device show on Home and in Settings ([75fb7df](https://github.com/okkes/munnimok/commit/75fb7df4a86161c3166b2e382e3fe120d7f17054))
* **transactions:** an amount range on the Filters sheet - a lowest and a highest amount, on the amount's size ([0f37f9d](https://github.com/okkes/munnimok/commit/0f37f9d7f0f75829dcccaab57c1d4938819a53bf))
* **transactions:** several reimbursements in one gesture, and the second link of a pair defaults to what is still open ([c8b6c87](https://github.com/okkes/munnimok/commit/c8b6c87eaad462292cc5f98591085314700758f1))


### 🐞 Bug Fixes

* **connectors:** bol's cookie wall is pressed by its own buttons, refusing first, and a press that cannot land never fails the login ([0b8b98b](https://github.com/okkes/munnimok/commit/0b8b98bf5a5143d5372b8c58acd685615cc5377d))
* **connectors:** the remove-connection confirm and the icon picker mount beside the connection sheet, not inside it ([441b144](https://github.com/okkes/munnimok/commit/441b1441d999d1e7ecb2dcacb409ba6b4a6bbed3))
* **review:** the outgoing card flies out with the next card, never before it - one flight per confirm ([70b4a0e](https://github.com/okkes/munnimok/commit/70b4a0e509d024ed1af4b7b6f491924cc4175fe5))
* **wizard:** the bootstrap that mints the Logto machine credential files it in the vault in the same run; the Access tab says what to press when the item is missing ([f47c0a4](https://github.com/okkes/munnimok/commit/f47c0a467ca77f3a680344e81d49109bc664e28b))

## [5.14.0](https://github.com/okkes/munnimok/compare/v5.13.0...v5.14.0) (2026-10-06)


### ✨ Features

* **api:** the new-service scaffold from a recording - a manifest stub, the observed options, an adapter stub, redacted fixtures, a test skeleton and a README, zipped at repo paths ([#441](https://github.com/okkes/munnimok/issues/441) L5) ([e499acc](https://github.com/okkes/munnimok/commit/e499accccc303627298188763ec81ec7f4e17131))
* **api:** the retention bench's reports - runs with their steps' verdicts, the operator's own ([#441](https://github.com/okkes/munnimok/issues/441) L4) ([8c2d1d2](https://github.com/okkes/munnimok/commit/8c2d1d2ee3d87226f8af7d6d77f79ddb7ed51d3c))
* **connectors:** the agent that ran a job is kept after its lease; the history narrows by agent; an agent's claims ride on its view ([#441](https://github.com/okkes/munnimok/issues/441) L4) ([a1ee663](https://github.com/okkes/munnimok/commit/a1ee663e5ff43451af8cf04e99ce954050d97b30))
* **lab:** the household-agent retention bench and the agent page ([#441](https://github.com/okkes/munnimok/issues/441) L4) ([addc875](https://github.com/okkes/munnimok/commit/addc875cea9d113437627da76c0592272efe51a0))
* **lab:** the scaffold card on the recording screen ([#441](https://github.com/okkes/munnimok/issues/441) L5) ([4dc7c1e](https://github.com/okkes/munnimok/commit/4dc7c1e1acc3fb83624ac077e166885f1baecbe9))


### 🐞 Bug Fixes

* **connectors:** a job is on the record as succeeded before its session goes active, so a schedule that follows the bundle sees the run it measures from ([e1c40fc](https://github.com/okkes/munnimok/commit/e1c40fc0394bfb31365c0329730283de37368fa8))
* **connectors:** the recorder waits for the answers still being read before the trace is built ([bb78805](https://github.com/okkes/munnimok/commit/bb7880553c95bb162a5de2c88e9bfc3cea32907f))

## [5.13.0](https://github.com/okkes/munnimok/compare/v5.12.0...v5.13.0) (2026-10-06)


### ✨ Features

* **api:** the lab's recordings - record on the bench, the explore door, the trace routes ([#441](https://github.com/okkes/munnimok/issues/441) L3) ([c64aece](https://github.com/okkes/munnimok/commit/c64aece0e49b66a542cc3cba380c951206d6f1a5))
* **connectors:** the recorder - traces of a lab run, the explore provider, the navigation vocabulary ([#441](https://github.com/okkes/munnimok/issues/441) L3) ([6b2b2f6](https://github.com/okkes/munnimok/commit/6b2b2f67d188adf335983b995808390309f1c096))
* **lab:** the recorder - record this run, explore a site, the recording screen ([#441](https://github.com/okkes/munnimok/issues/441) L3) ([75002b8](https://github.com/okkes/munnimok/commit/75002b84ef303e660c8cde25c961a38854c2413c))

## [5.12.0](https://github.com/okkes/munnimok/compare/v5.11.0...v5.12.0) (2026-10-06)


### ✨ Features

* **api:** the lab's test bench - lab sessions, sign-ins with their challenges and the live view, fetches without ingesting, canaries ([#441](https://github.com/okkes/munnimok/issues/441) L2) ([35f0b4e](https://github.com/okkes/munnimok/commit/35f0b4e4863aa4a48636d945f45913a962960071))
* **lab:** the test bench - connect to a party as the operator, answer what it asks, fetch and read the records, make the session a canary ([#441](https://github.com/okkes/munnimok/issues/441) L2) ([b168552](https://github.com/okkes/munnimok/commit/b168552f9019ab5e17536016fbe388ca7fb1eac5))

## [5.11.0](https://github.com/okkes/munnimok/compare/v5.10.0...v5.11.0) (2026-10-06)


### ✨ Features

* **api:** the lab's history, health and pictures; the person's share and decline; the scheduler's open question ([#441](https://github.com/okkes/munnimok/issues/441) L1) ([83c9cc7](https://github.com/okkes/munnimok/commit/83c9cc7f9c87f5996f91e7fcd6ec49d3c65dd6a0))
* **connectors:** the operator's history and health, failure reports with the person's consent, the lab trigger, canary run-now ([#441](https://github.com/okkes/munnimok/issues/441) L1) ([90881b2](https://github.com/okkes/munnimok/commit/90881b225de28462377a5667f4a51ab9ad8d98be))
* **lab:** the job history, a run in full with its picture, the party's health, canary run-now, the dashboard's failure tiles ([#441](https://github.com/okkes/munnimok/issues/441) L1) ([f4a7668](https://github.com/okkes/munnimok/commit/f4a76684a2987d31eeee423c29efa9ea9cefd675))
* **web:** a fetch closed on resumes where it left off, one sync at a time, and "report this failure?" ([#441](https://github.com/okkes/munnimok/issues/441) L1, prod 2026-10-06) ([f90a20b](https://github.com/okkes/munnimok/commit/f90a20b2845db8b92d46190e50ae64506e8a3933))


### 🐞 Bug Fixes

* **web:** the debt drill counts a linked pair once, shows it on request, and keeps the counterpart in the overview (user ss 2026-10-06) ([8174b76](https://github.com/okkes/munnimok/commit/8174b76289c7fb5c325b8a714774e9d9a4d19ec0))

## [5.10.0](https://github.com/okkes/munnimok/compare/v5.9.0...v5.10.0) (2026-10-06)


### ✨ Features

* **api:** the lab's relay at /lab with a lab subject per operator ([20c4fee](https://github.com/okkes/munnimok/commit/20c4fee7762476724cc0f1088f0840fb44b2969c))
* **infra:** the lab in every environment ([eb78104](https://github.com/okkes/munnimok/commit/eb7810433d1e6cb44aca7dfaf8552b65ca4a7079))
* **lab:** the connector lab, a fifth app for the operator ([#441](https://github.com/okkes/munnimok/issues/441), slice L0) ([11be074](https://github.com/okkes/munnimok/commit/11be07407bf9f7db584e57b0020005f50508073a))

## [5.9.0](https://github.com/okkes/munnimok/compare/v5.8.0...v5.9.0) (2026-10-05)


### ✨ Features

* **web:** a credit card's rows take the debt story and the regular cell ([069e5a2](https://github.com/okkes/munnimok/commit/069e5a299e4995499e1c30e4bd767d431baa8597))
* **web:** the overview keeps its folds and scroll offset across a category detour ([5700c14](https://github.com/okkes/munnimok/commit/5700c14048e8ddb2e1008128bda5ac4e489e284a))


### 🐞 Bug Fixes

* **connectors:** bol's sign-in makes the page say its hash; a refused fallback hash asks for a sign-in ([1893d24](https://github.com/okkes/munnimok/commit/1893d24c0f04e403a09a317470ef0c87ba449b60))
* **web:** a refused session asks for a sign-in instead of logging out ([0863b3a](https://github.com/okkes/munnimok/commit/0863b3a6f9e913eee9c1f56019e373d1b479e2e3))
* **web:** linked rows take their recurring's category back every boot; no bulk offer on the placeholder ([a43a20c](https://github.com/okkes/munnimok/commit/a43a20c5e9a4fb65ddb3c7df0b6f1e15f0b3d79d))
* **web:** the overview's total and its breakdown read the same slices ([16f2591](https://github.com/okkes/munnimok/commit/16f25912892a1adad8cb9e4c84f300082c72a549))
* **web:** the settlement category is never predicted; a standing partition names the review card ([6b11026](https://github.com/okkes/munnimok/commit/6b11026fd20539c77fe67c805753c66b7b708188))

## [5.8.0](https://github.com/okkes/munnimok/compare/v5.7.1...v5.8.0) (2026-10-05)


### ✨ Features

* an open-banking feed is never overruled, and a statement for a fed account asks first ([d847fce](https://github.com/okkes/munnimok/commit/d847fcee0d6302f7a501fb82489e954986b16e35))
* **connectors:** the control plane and its agents report to GlitchTip ([4e67358](https://github.com/okkes/munnimok/commit/4e67358239ada9377f1e79f7075323e191f6ffd5))
* **web:** receipts ask first — on the review card, under Matches to check and on Home ([b397568](https://github.com/okkes/munnimok/commit/b3975686f7c5d0b858e3fb4163b6f03b22f7203c))


### 🐞 Bug Fixes

* **agent:** typed text reaches the live view one character at a time ([82d0faf](https://github.com/okkes/munnimok/commit/82d0faf959037b359c0a3756ebe22b185b2706d8))
* **api:** the prediction overlay never outranks a device's category, and a one-off repair puts the buried ones back ([3833f11](https://github.com/okkes/munnimok/commit/3833f11eb861c73e7096119c743e6a9677308dbf))
* **connectors:** an Amazon order card without a readable date is left out, not the end of the fetch ([c68eaab](https://github.com/okkes/munnimok/commit/c68eaaba6ea382c98298eb97cd7bf4d1d752a80b))
* handled states are breadcrumbs, not GlitchTip events; an unreachable Logto is a 503 ([ccceba3](https://github.com/okkes/munnimok/commit/ccceba3b1b07703283e785b86f0e54d250198cee))
* **infra:** the connector's crash DSN placeholder renders only with the control plane ([2689ce1](https://github.com/okkes/munnimok/commit/2689ce15cb82426f02d885ff74da5141c16ceb4a))
* **infra:** the verify honours the Apple Team ID fallback the apply already used ([7eac2cc](https://github.com/okkes/munnimok/commit/7eac2ccc57358829d029a77bb19129c83e2d9d74))
* **native:** the auth session anchors on the key window of the moment ([386cde3](https://github.com/okkes/munnimok/commit/386cde3c23c2306a97720751b6bed9f19d987c0c))
* **web:** a credit settled only in part keeps its open remainder editable ([c9d4c59](https://github.com/okkes/munnimok/commit/c9d4c5963b4e0a6ae24d80d99b01406a890e0c25))
* **web:** the recurring list says how many days are left, not the day number twice ([4e36ded](https://github.com/okkes/munnimok/commit/4e36ded420bb26945189d25ae6a0dbe78357a9e2))
* **web:** the review card's counter transaction is the person's to change, and a remembered counterparty files its category ([187a934](https://github.com/okkes/munnimok/commit/187a934678e1df0226644ac450805a7801483835))
* **web:** the row face ignores the settled Reimbursed slice ([b8b170f](https://github.com/okkes/munnimok/commit/b8b170f73dcc0e97bdbd1db7875b66efcffa0802))

## [5.7.1](https://github.com/okkes/munnimok/compare/v5.7.0...v5.7.1) (2026-10-04)


### 🐞 Bug Fixes

* **connectors:** one follower per sign-in, custody that says when it cannot keep, a budget for a day's syncing ([f0fea68](https://github.com/okkes/munnimok/commit/f0fea685d6a2b37b97426a8b1af68a82511b178a))
* **review:** the counter transaction row wears the picked leg's own currency ([90c3b84](https://github.com/okkes/munnimok/commit/90c3b849a5842109cf2f4f63bf40564dd6583e2d))

## [5.7.0](https://github.com/okkes/munnimok/compare/v5.6.1...v5.7.0) (2026-10-04)


### ✨ Features

* **categories:** an Activities sub category under Entertainment ([#451](https://github.com/okkes/munnimok/issues/451)) ([7630e5a](https://github.com/okkes/munnimok/commit/7630e5a085c50d1a4639da3ebdf7513d4cd49632))
* **connectors:** an account no live connection fetches any more says so, with a Reconnect door ([#445](https://github.com/okkes/munnimok/issues/445)) ([71bf833](https://github.com/okkes/munnimok/commit/71bf8335e0fe78ca64c1b6377452c30d4b9fe727))
* **goals:** the card and the page say what is left, and the pace counts the space's periods ([#449](https://github.com/okkes/munnimok/issues/449)) ([04c616f](https://github.com/okkes/munnimok/commit/04c616fc2b529b057559e288804d07158ff39518))
* **overview:** the chosen period is forgotten on the way back Home or to another tab ([#454](https://github.com/okkes/munnimok/issues/454)) ([500daeb](https://github.com/okkes/munnimok/commit/500daeb0b1ce34dd0d16d8aebf83ca48ae587c8d))
* **transactions:** a merchant key ignores the date and the clock time of a charge ([#450](https://github.com/okkes/munnimok/issues/450)) ([3b5e9be](https://github.com/okkes/munnimok/commit/3b5e9be62b30d689d996dbd824e29ad64d51cb30))

## [5.6.1](https://github.com/okkes/munnimok/compare/v5.6.0...v5.6.1) (2026-10-04)


### 🐞 Bug Fixes

* **api:** collecting a job walks on to the resources after it ([d7c2151](https://github.com/okkes/munnimok/commit/d7c215103666892a41bb6d09a0674dd592086ea6))

## [5.6.0](https://github.com/okkes/munnimok/compare/v5.5.4...v5.6.0) (2026-10-04)


### ✨ Features

* **events:** an event holds money received, and every credit's detail offers the event row ([#448](https://github.com/okkes/munnimok/issues/448)) ([2be418e](https://github.com/okkes/munnimok/commit/2be418e26afbd94001208d9bf3846d19ca4c45de))
* **events:** an uploaded picture is dragged into frame to choose what shows ([#446](https://github.com/okkes/munnimok/issues/446)) ([ba22440](https://github.com/okkes/munnimok/commit/ba22440090a132e0d94fa774275a51b4f3c66805))
* **events:** the attach list offers money received in the range too ([#447](https://github.com/okkes/munnimok/issues/447)) ([ef415bd](https://github.com/okkes/munnimok/commit/ef415bda9889a249454720e88ebcb8270a73f189))
* **spaces:** the symbol and color pickers look asleep while a picture rules ([#444](https://github.com/okkes/munnimok/issues/444)) ([236046f](https://github.com/okkes/munnimok/commit/236046f2cac1d3fb995f97c442142bc1210e00af))
* **web:** the update gate takes the screen when the server no longer speaks this build ([77cda40](https://github.com/okkes/munnimok/commit/77cda40343ba40df8c861afa3a9a21534e6cef8d))


### 🐞 Bug Fixes

* **connectors:** the provider's interval between syncs counts scheduled jobs only ([414cfcd](https://github.com/okkes/munnimok/commit/414cfcdeee9c21ff5d84fd9c3083263b3c8d9527))

## [5.5.4](https://github.com/okkes/munnimok/compare/v5.5.3...v5.5.4) (2026-10-03)


### 🐞 Bug Fixes

* **web:** a space's accounts screen survives an account source this build no longer lists ([1335f9c](https://github.com/okkes/munnimok/commit/1335f9c4f551de69172f68e69d478e9f00353c98))

## [5.5.3](https://github.com/okkes/munnimok/compare/v5.5.2...v5.5.3) (2026-10-03)


### 🐞 Bug Fixes

* **native:** the consent sheet closes by itself when the bank returns through Safari ([2cc285b](https://github.com/okkes/munnimok/commit/2cc285b7663c0a317715463945a8e2fd564c582a))

## [5.5.2](https://github.com/okkes/munnimok/compare/v5.5.1...v5.5.2) (2026-10-02)


### 🐞 Bug Fixes

* **connectors:** the open-banking return comes back into the phone app ([a84bd88](https://github.com/okkes/munnimok/commit/a84bd8822ec4b37f07a83813215541fd2f090772))

## [5.5.1](https://github.com/okkes/munnimok/compare/v5.5.0...v5.5.1) (2026-10-02)


### 🐞 Bug Fixes

* **connectors:** a bank picked from the party list stays picked on Safari ([3c5bb45](https://github.com/okkes/munnimok/commit/3c5bb457deeca3aaed0d8738bef50f47606e959b))

## [5.5.0](https://github.com/okkes/munnimok/compare/v5.4.0...v5.5.0) (2026-10-02)


### ✨ Features

* **connectors:** global connections, the whole history with a counter, full-screen receipts, MediaMarkt invoices ([c33c933](https://github.com/okkes/munnimok/commit/c33c9334ad6017804f5a67c34d883ed25e32b05d))
* **planning:** the unplanned segment, the periods ahead in the pager, every weekly occurrence ([e073dc9](https://github.com/okkes/munnimok/commit/e073dc9ef575088a5a0ca9b9a6fc0a6f728038f0))


### 🐞 Bug Fixes

* **connectors:** bol's hash reader goes through JsonAccess (the JSON read rule) ([a9df6f4](https://github.com/okkes/munnimok/commit/a9df6f42ed5271c8c4df81b6728bedeb30e1a91d))
* **connectors:** the streamed login lands its taps, survives a closed sheet and ends by itself ([1f11954](https://github.com/okkes/munnimok/commit/1f11954fe1362b100bcf5976f7d6a579f07eeb86))

## [5.4.0](https://github.com/okkes/munnimok/compare/v5.3.0...v5.4.0) (2026-10-01)


### ✨ Features

* **planning:** money gets a job — the plan replaces allocation ([#128](https://github.com/okkes/munnimok/issues/128)) ([53d40d9](https://github.com/okkes/munnimok/commit/53d40d903daf7563a24a4f50bdbde8f02fb9f74e))

## [5.3.0](https://github.com/okkes/munnimok/compare/v5.2.0...v5.3.0) (2026-10-01)


### ✨ Features

* **connectors:** the streamed login at full size, the real waiting state, and taps that survive the keyboard ([aef97e2](https://github.com/okkes/munnimok/commit/aef97e24a6a7fae4170bb91f24c0cf4d6cc0944e))

## [5.2.0](https://github.com/okkes/munnimok/compare/v5.1.0...v5.2.0) (2026-10-01)


### ✨ Features

* **connectors:** hosted private agents — a browser on munni's hardware for one person, asked for and handed out ([de68581](https://github.com/okkes/munnimok/commit/de6858184ef28be898a2b0a4bb2d1546b4acd70c))
* **infra:** pooled browser agents per environment, sized by the wizard from the host's memory ([6a06e1e](https://github.com/okkes/munnimok/commit/6a06e1e5baeee9db9cbd9490874601467614def9))


### 🐞 Bug Fixes

* **connectors:** judge an agent by the digest of the parties it can serve, not the whole catalogue ([82ff04d](https://github.com/okkes/munnimok/commit/82ff04dbee201791f65f992ebd9eda25b7d76302))
* **wizard:** no console windows from the helper's children, one NAS bootstrap at a time, the applied record only after a green apply ([ec6caf4](https://github.com/okkes/munnimok/commit/ec6caf4dc9f3069459805a16b332c9c389ff5d02))

## [5.1.0](https://github.com/okkes/munnimok/compare/v5.0.0...v5.1.0) (2026-10-01)


### ✨ Features

* **infra:** the platform config is a GitHub variable the wizard publishes, and each stack's runs check out its own branch ([d7fdd1a](https://github.com/okkes/munnimok/commit/d7fdd1a34810dc1ad6c373d50e16b0bf4f0c0f8b))
* **web:** the payoff planner — avalanche, snowball and tsunami, what a little extra buys, when each debt ends ([60b5001](https://github.com/okkes/munnimok/commit/60b50011b7251949aacd70319ecf4bd2e43c8109))


### 🐞 Bug Fixes

* **api:** the relay's machine token asks for the operator scope ([71b311b](https://github.com/okkes/munnimok/commit/71b311bf908112327c285f7fd9feb153ce3a6121))

## [5.0.0](https://github.com/okkes/munnimok/compare/v4.1.0...v5.0.0) (2026-10-01)


### ⚠ BREAKING CHANGES

* **connectors:** consumer calls on session, job, ticket and agent routes need X-Connector-Subject; GET /v1/agents reads the subject from the header instead of a query parameter; production configuration drops the client certificate settings and gains RequiredScope and AdminScope.

### ✨ Features

* **admin,control:** the connectors screens ([7f937aa](https://github.com/okkes/munnimok/commit/7f937aae8ca086bc373efe0da70dfb2f2996e554)), closes [#367](https://github.com/okkes/munnimok/issues/367)
* **admin,control:** the parties' budget and inventory replace the bank connections and quota screens ([a6a4317](https://github.com/okkes/munnimok/commit/a6a43175cd64e822b23923fc0f235d7678ad67b5)), closes [#414](https://github.com/okkes/munnimok/issues/414)
* **api:** connection sync replaces store sync; the store proxy goes ([10ef2e1](https://github.com/okkes/munnimok/commit/10ef2e11351502c16561e8d926e4e30091312402)), closes [#367](https://github.com/okkes/munnimok/issues/367)
* **api:** scheduled syncs for household-agent custody ([b26ca9d](https://github.com/okkes/munnimok/commit/b26ca9dac1f99fcc1fcd1002b0148f2339690d54)), closes [#367](https://github.com/okkes/munnimok/issues/367)
* **api:** the connector relay - subjects, bindings, the catalogue, login, sync and ingest ([4531aee](https://github.com/okkes/munnimok/commit/4531aee62a10d80b0c1c6df4c948a260dc9bd4fe)), closes [#367](https://github.com/okkes/munnimok/issues/367)
* **api:** the relay carries the open-banking parties ([2d03ca2](https://github.com/okkes/munnimok/commit/2d03ca2ea5938bfc8aaef9718c05e6e62ee4bf8a)), closes [#414](https://github.com/okkes/munnimok/issues/414)
* **api:** the relay waits for its machine credential instead of refusing to start ([ee9dc88](https://github.com/okkes/munnimok/commit/ee9dc886ddfbe90f3f76214fbd206eee13e9c446)), closes [#367](https://github.com/okkes/munnimok/issues/367)
* **connectors:** a standing fleet enrollment code, an in-network discovery address, the Kerberos library ([d7e6c5e](https://github.com/okkes/munnimok/commit/d7e6c5ee20df178069f9bb0bb2f7bc76afb16aa3)), closes [#367](https://github.com/okkes/munnimok/issues/367)
* **connectors:** port the connector platform into the monorepo ([#367](https://github.com/okkes/munnimok/issues/367)) ([7d2fd98](https://github.com/okkes/munnimok/commit/7d2fd985195d6db1478ba29109cb7d9e9bf7fb37))
* **connectors:** subject binding, token-only production auth with an admin scope, sync intervals for schedules, the adapter catalogue digest ([840f9a6](https://github.com/okkes/munnimok/commit/840f9a65355f1daab958e283809322354fe5a262)), closes [#367](https://github.com/okkes/munnimok/issues/367)
* **connectors:** the open-banking parties - GoCardless and Enable Banking on the http runtime ([2515535](https://github.com/okkes/munnimok/commit/2515535e834eadbcdc6b6d8eb5a29fecc087e652)), closes [#414](https://github.com/okkes/munnimok/issues/414)
* **infra:** a bank party needs the control plane ([ca46222](https://github.com/okkes/munnimok/commit/ca46222044888e8b428802dcb32964c3acdb180d)), closes [#414](https://github.com/okkes/munnimok/issues/414)
* **infra:** the aggregator keys reach the control plane ([5269695](https://github.com/okkes/munnimok/commit/5269695e515e9688ec433b6c3c75b98836ec3963)), closes [#414](https://github.com/okkes/munnimok/issues/414)
* **infra:** the connector control plane and the pooled browser agent, rendered per platform ([2e91c46](https://github.com/okkes/munnimok/commit/2e91c46477a7afb036edf19ceba48bd62f1bfbc6)), closes [#367](https://github.com/okkes/munnimok/issues/367)
* **web:** banks in the Connections hub ([16e4b4a](https://github.com/okkes/munnimok/commit/16e4b4a34482d9f04acd1cb46de9ca8cd423e233)), closes [#367](https://github.com/okkes/munnimok/issues/367)
* **web:** open banking through the Connections hub ([00bceb7](https://github.com/okkes/munnimok/commit/00bceb7a5fe473c71d1a8ed94f73b927a1ef6950)), closes [#414](https://github.com/okkes/munnimok/issues/414)
* **web:** registries and your own computer in the hub ([094bed4](https://github.com/okkes/munnimok/commit/094bed4969fb6cbc9c7172474fa7ca3e2001fc42)), closes [#367](https://github.com/okkes/munnimok/issues/367)
* **web:** the Connections hub replaces Shopping connections ([cba66f2](https://github.com/okkes/munnimok/commit/cba66f295181aea3893012fbcdd2c88a2b1fa487)), closes [#367](https://github.com/okkes/munnimok/issues/367)
* **wizard:** the fingerprint's current place in Play Console; the Digital Asset Links snippet pastes whole ([33450c8](https://github.com/okkes/munnimok/commit/33450c838486c190ec6b0749632ff6cad9d36eed))
* **wizard:** what applies a change - the strip, the checklist item, the tile's environments ([0d7283f](https://github.com/okkes/munnimok/commit/0d7283f9354415298ba993365977deb30db36dee))


### 🐞 Bug Fixes

* **ci:** the union coverage gate keys lines by absolute path ([6a4c7f7](https://github.com/okkes/munnimok/commit/6a4c7f720d406b6c7c71ab1e7f988a6c7e583727))
* **connectors:** the inline runner flushes its progress before it reports the outcome ([11047e9](https://github.com/okkes/munnimok/commit/11047e917ec3375d456e7dada7840f6029a7dfb0)), closes [#367](https://github.com/okkes/munnimok/issues/367)
* **infra:** the machine credential is the Logto module's own application secret ([2798528](https://github.com/okkes/munnimok/commit/279852841f6b62172f10547ee309bdfa4a65e00c))
* **wizard:** a long status wraps under its row instead of running into the next column ([30da025](https://github.com/okkes/munnimok/commit/30da025d92945cd96825c666312a440044c0d605))
* **wizard:** the control plane check borrows the platform's domain like the host probe does ([22fee0e](https://github.com/okkes/munnimok/commit/22fee0ec08e50d568d5bfd3a27fa6bb80478db09))
* **wizard:** the page says when its helper runs stale code and restarts it on a click ([88c5f7a](https://github.com/okkes/munnimok/commit/88c5f7a9a5fe5d47f5de449962375ced7f514863))

## [4.1.0](https://github.com/okkes/munnimok/compare/v4.0.1...v4.1.0) (2026-09-29)


### ✨ Features

* **admin,control:** the denied note carries its own Sign out — the fix it names is one tap away ([7b74bf0](https://github.com/okkes/munnimok/commit/7b74bf0ab103debe73f2474ee8af0af2d9513fb6))
* **goals:** goals draw from a savings pool — the ticked savings accounts, funding never beyond what is unallocated, short-term plans pointed at allocation ([efe7ad5](https://github.com/okkes/munnimok/commit/efe7ad55ec9d665da2422d7b1edb31630e64227e)), closes [#368](https://github.com/okkes/munnimok/issues/368)
* **native,web:** sign-in on the phone runs in the platform auth session — the scheme callback comes straight back, no "open in munni?" question ([e883808](https://github.com/okkes/munnimok/commit/e883808343e4623cca74246340f9650d980b9e68))
* **review:** Confirm stays tappable and names what is missing, split parts gate their rows like the card, one select-all row for every transaction list ([cdbb85c](https://github.com/okkes/munnimok/commit/cdbb85cb75d47fe83afe5aed5072711d192b8c3f))
* **spaces,events:** invitations are switched on the members page, an event with payments offers a quiet find-more, a linked pair's second leg keeps its edge ([7414100](https://github.com/okkes/munnimok/commit/7414100a9567152b80dae38a399ea65b739cdeed))
* **ui:** horizontal strips say they scroll, and the desktop shell is one centred frame ([576cdc7](https://github.com/okkes/munnimok/commit/576cdc7fcae16e42045f28f84b04628668b6fb6e))
* **web,infra,wizard:** app links per environment — the container renders its own /.well-known files, the wizard holds the one manual value ([bcf72a4](https://github.com/okkes/munnimok/commit/bcf72a468221c8c4ecba1b7a072dd64dbf3ba962))
* **web:** budget cycles start on their start date — monthly ones reset on a chosen day, weekly ones on the space's first weekday, or with the space period ([ca57c8c](https://github.com/okkes/munnimok/commit/ca57c8c3a227bc1bd1bf55603b0dbb28c7eb71a0))
* **web:** categories belong to the space they were made in, Other closes the list, siblings never share an icon, copies come per space ([1124b5c](https://github.com/okkes/munnimok/commit/1124b5ca189271482eb302d4d408d208da5cdb6b))
* **wizard,admin,api,web:** phone login on the platform scheme, console admin membership, provider-aware bank connections, the leftovers folded in, a push card and a test notification ([0ecda8d](https://github.com/okkes/munnimok/commit/0ecda8dc50863685826c3eee6eb31a5e6b862f8f))


### 🐞 Bug Fixes

* **auth:** the identity wipe closes the live store first, verifies the delete and clears the cached rows and Logto state ([94ac5b4](https://github.com/okkes/munnimok/commit/94ac5b4d5160ae04f0517df61663800b9d1e06f7)), closes [#363](https://github.com/okkes/munnimok/issues/363)
* **ci:** iOS builds follow the config on every push; a missing App Store Connect record is a notice, not an EXPORT FAILED ([a6ccd22](https://github.com/okkes/munnimok/commit/a6ccd2258be3537cfe52190a18e7307f57ef7106))
* **deps:** the lockfile keeps every platform's optional binaries ([a2aeb78](https://github.com/okkes/munnimok/commit/a2aeb7877482144235e5daef7884d74309db2bdd))
* **deps:** update android minor & patch ([195f1b3](https://github.com/okkes/munnimok/commit/195f1b3907a7a16cd387a890cd8c48f6fb6ba3e7))
* **home:** every home hook renders its last rows on a tab return — the remount cache covers categories, markers, budgets, events, goals, allocations, insights and the open split ([488d882](https://github.com/okkes/munnimok/commit/488d882144c95e37be0edd87df47a07db6d1a7f7)), closes [#361](https://github.com/okkes/munnimok/issues/361)
* **home:** the onboarding flag never seeds from the remount cache — a stale true bounced a returning Home to onboarding ([8082100](https://github.com/okkes/munnimok/commit/8082100a54f3f43d6d7b5935f61e143bafc57d53)), closes [#361](https://github.com/okkes/munnimok/issues/361)
* **ios,wizard,consoles:** the archive signs for distribution; a saved sign-in tile enables Verify; admin access says whose account and where ([077f356](https://github.com/okkes/munnimok/commit/077f35631d7f67589552300f1a01ebf52ff8a06a))
* **ios,wizard:** a team without an enabled device is named, never archived against; the helper test follows the ISO timestamp ([9f62280](https://github.com/okkes/munnimok/commit/9f62280836ef18de3cfc4764dd1dcb726074ae09))
* **logto:** the console admin joins every tenant organization, not the first one listed ([22a37f6](https://github.com/okkes/munnimok/commit/22a37f610a419dc1484a515eb96814880cff1010))
* **nas:** the poller drops a stale registry login before pulling, and a deploy the NAS never applied fails the run ([a31b6ca](https://github.com/okkes/munnimok/commit/a31b6cac3a6a403b5169bd82b580f5af9605a0e8))
* **recurring:** exact-amount tiers under one provider are separate plans, a skipped or drifting charge keeps its rhythm, the due day follows the cadence ([acd58fa](https://github.com/okkes/munnimok/commit/acd58fa67582a9ec1add0854fc342a08648ee041))
* **ui:** a drag from a text field still closes the sheet, and Discard no longer freezes the app ([ca06ae7](https://github.com/okkes/munnimok/commit/ca06ae7784ab107f1fa33ec862911cf3927d94e4))
* **vault:** a folder's items are filed one by one — the import endpoint left them unfiled on every run after the first ([da906e4](https://github.com/okkes/munnimok/commit/da906e4a9994845f23474afef890d0d2ce9b52e7))
* **web:** a built-in main's Other closes its list too — a new custom sub landed below Consumption's Other ([425ce4d](https://github.com/okkes/munnimok/commit/425ce4df0d5d3c81cec29020ef9f5d980231223b)), closes [#388](https://github.com/okkes/munnimok/issues/388)
* **wizard:** a registration block says which sign-in tile to save instead of listing missing secret names ([2951fcb](https://github.com/okkes/munnimok/commit/2951fcbf03425e994bd66c1a0a607d843e7c390f))
* **wizard:** a tick on one platform never reaches the other ([22b621b](https://github.com/okkes/munnimok/commit/22b621be72a6851f4115a31b7e1813ac8d98c1be))
* **wizard:** platforms share nothing, and a tick never starts anything ([bbbf365](https://github.com/okkes/munnimok/commit/bbbf365a4008ef458834aa3ce5c267ffd2ec1c70))
* **wizard:** registrations verify themselves and survive reloads; a provider without an API takes a done tick; the Access tab of a NAS environment finds its domain ([65d5142](https://github.com/okkes/munnimok/commit/65d5142a9f5702ab15a6811d6313ec0601975187))
* **wizard:** the App Store Connect key asks for Admin; Sign in with Apple waits for its App ID and then names every value Apple asks for ([cb8d200](https://github.com/okkes/munnimok/commit/cb8d2005f479ec5de361bd50cf97d19ea4800cbe))
* **wizard:** the Bootstrap loads again after the store rename; push asks for nothing and checks the roles; the secrets reveal stays in its card ([fbaa0de](https://github.com/okkes/munnimok/commit/fbaa0de08f93987b4fe97fc6ef4d418df4127e5c))
* **wizard:** the phone build sends no empty variable; an environment added after the shared stack takes its platform values from the vault ([70a3d03](https://github.com/okkes/munnimok/commit/70a3d03c4e2c8290160366994df7ba51b1d26983))

## [4.0.1](https://github.com/okkes/munnimok/compare/v4.0.0...v4.0.1) (2026-09-17)


### 🐞 Bug Fixes

* **ci:** pushes and image builds skip stacks whose GitHub environment does not exist; a deploy of an unbootstrapped environment ends with a notice ([ff22bea](https://github.com/okkes/munnimok/commit/ff22bea88e54d914c31fe09d6430a2b21f4a66e2))

## [4.0.0](https://github.com/okkes/munnimok/compare/v3.0.0...v4.0.0) (2026-09-17)


### ⚠ BREAKING CHANGES

* **api:** the Admin__Subs setting is no longer read and the admin_grants table no longer exists; operator access requires the `admin` scope on the API access token (a Logto API-resource scope granted through a role). GET/POST/DELETE /admin/admins and POST /admin/logto/lowercase-usernames are removed; /admin/users no longer reports isAdmin/bootstrap.
* **infra:** the iac twins, the legacy environments and every NAS_/IAC_ secret name are gone; stacks are munni-<platform>-<env|shared>, hosts munni-<env>-<platform>, GitHub environments <platform>-<env|shared>.
* **web:** an on-device database created by an earlier build is not upgraded — the product redeploys from scratch with no existing devices, users or databases, so no upgrade path is carried.

### ✨ Features

* **api:** admin access is the token's admin scope ([d50de01](https://github.com/okkes/munnimok/commit/d50de010a253112297d007be2c8d0915558d6486))
* **api:** every link the server writes carries its gate and account type ([22c21d2](https://github.com/okkes/munnimok/commit/22c21d264afadbf2ff126d19ea37a9890e7b488f))
* **api:** regenerate the schema as a single Initial migration ([1cb6ab9](https://github.com/okkes/munnimok/commit/1cb6ab91091dcc701a88d215424cbe2bc0138141))
* **infra:** platforms and environments as committed config — one shared stack plus N environments per platform (lcl, nas), generated names and ports, scope-aware secrets, per-environment Logto with the admin role, CI matrices from the config ([93aa91f](https://github.com/okkes/munnimok/commit/93aa91f31812db5d19a79eb64aa69588bded10d3))
* **infra:** the cleanup check counts the trusted roots of earlier https families; the Leftovers card says how to remove them ([bbd25f0](https://github.com/okkes/munnimok/commit/bbd25f0b072debd88c260cd30cc276081877f009))
* **infra:** the helper drives platforms and environments — config as code, wizard store, lcl seeding on minted credentials, the Access endpoints, config commit; images build stack-agnostic ([d6275b3](https://github.com/okkes/munnimok/commit/d6275b31b9cdf3fed778aec16edfac58a92ed8cd))
* **web:** follow the server contract — device header, typed links, named provider ([184811f](https://github.com/okkes/munnimok/commit/184811f39f2a21374928cd8316eb5a37cd8e6fb5))
* **wizard:** platforms, shared services and environment workspaces over the new helper ([c98c302](https://github.com/okkes/munnimok/commit/c98c3020c04b7ff8452f5c63ec54f0458a0dedee))
* **wizard:** the Access endpoints use the injected fetch; runs carry their stack in the run name; the checklist describes the clean-slate platform model ([8f3008f](https://github.com/okkes/munnimok/commit/8f3008fd5acfbe2f91107ce91d20bc2837b30401))


### 🐞 Bug Fixes

* **infra:** the workflow matrices load nas stacks without the domain secret; bundle names are the stack name; a stack-scoped value never leaks from the shared store ([3d606f3](https://github.com/okkes/munnimok/commit/3d606f3f29d62d07437605ef9d3dd7892305648f))
* **infra:** validate.mjs imported the removed localEnvRegistry — the local validators resolve the lcl platform's stacks ([35c4909](https://github.com/okkes/munnimok/commit/35c4909c7f28ce52ce14cfbac903449ee0c3f470))
* **web:** the boot chain keeps only the live passes after the two branches met ([60e1a9b](https://github.com/okkes/munnimok/commit/60e1a9b9bd6e9831f999d6c87edfa153dabddfdb))
* **web:** the two positive tests assert; the progress bar exposes a native progress element ([99cc479](https://github.com/okkes/munnimok/commit/99cc47939cf22c02201d008f31192ccf43e59567))


### ♻️ Refactoring

* **web:** one Dexie schema version, no store-to-store migrations ([8b96ec4](https://github.com/okkes/munnimok/commit/8b96ec45b8d42b84eefb1510f46c9478e9497748))

## [3.0.0](https://github.com/okkes/munnimok/compare/v2.27.0...v3.0.0) (2026-09-17)


### ⚠ BREAKING CHANGES

* **tx:** accounts stamp their rows, transfers mint the counter leg (arc B)

### ✨ Features

* **accounts:** a space may call an account by its own name (refs [#239](https://github.com/okkes/munnimok/issues/239)) ([635d500](https://github.com/okkes/munnimok/commit/635d50020a4a248aa1ff70fc309ef298b0deeab9))
* **accounts:** account type is a SPACE decision; funding accounts arrive (refs [#152](https://github.com/okkes/munnimok/issues/152), [#133](https://github.com/okkes/munnimok/issues/133)) ([64b7e18](https://github.com/okkes/munnimok/commit/64b7e18f16299e845662c5c222b613b8ba269e9c))
* **accounts:** collapsible space cards, quick attach, pruned done screen, faced filters, loan prefill (refs [#314](https://github.com/okkes/munnimok/issues/314) [#317](https://github.com/okkes/munnimok/issues/317) [#318](https://github.com/okkes/munnimok/issues/318) [#319](https://github.com/okkes/munnimok/issues/319) [#320](https://github.com/okkes/munnimok/issues/320) [#326](https://github.com/okkes/munnimok/issues/326)) ([9214a12](https://github.com/okkes/munnimok/commit/9214a12a0341fac7bab9d6ced9183c24894a2cea))
* **accounts:** connecting the same account IS owning it — co-owners, the orphan janitor, visible fetch outcomes (refs [#240](https://github.com/okkes/munnimok/issues/240)) ([9aa044a](https://github.com/okkes/munnimok/commit/9aa044a5e25339553500ae6a95af852b1330f7c0))
* **accounts:** default accounts are born with the space (refs [#221](https://github.com/okkes/munnimok/issues/221)) ([95789e9](https://github.com/okkes/munnimok/commit/95789e9c454689c3890726daf9cd3dbd4d60566a))
* **accounts:** imports and bank links stay separate accounts until an explicit merge (refs [#311](https://github.com/okkes/munnimok/issues/311)) ([ffd7a31](https://github.com/okkes/munnimok/commit/ffd7a31b6f1691e231f8e3455b45a9b3aa55fd83))
* **accounts:** quieter overview, direct edits, staged deletes — accounts board batch (refs [#206](https://github.com/okkes/munnimok/issues/206) [#207](https://github.com/okkes/munnimok/issues/207) [#208](https://github.com/okkes/munnimok/issues/208) [#227](https://github.com/okkes/munnimok/issues/227) [#205](https://github.com/okkes/munnimok/issues/205) [#185](https://github.com/okkes/munnimok/issues/185) [#179](https://github.com/okkes/munnimok/issues/179)) ([92c062e](https://github.com/okkes/munnimok/commit/92c062eaf06e642d9d39b06d0e6dba1a05fd3bbe))
* **accounts:** reconcile asks first, narrates its run, and uses the desktop width (refs [#311](https://github.com/okkes/munnimok/issues/311)) ([2411636](https://github.com/okkes/munnimok/commit/24116365b7d283f851565d09ac878613caa7c1ee))
* **accounts:** reconcile shows labeled pairs, folds matches, surfaces failures, carries the review verdict (refs [#311](https://github.com/okkes/munnimok/issues/311)) ([55aec55](https://github.com/okkes/munnimok/commit/55aec559c21a15b20ee3f696918669e01b202336))
* **accounts:** shared-space warning moves to attach; the attach door lands on the final step; pessimistic ETA start (refs [#308](https://github.com/okkes/munnimok/issues/308) [#310](https://github.com/okkes/munnimok/issues/310) [#300](https://github.com/okkes/munnimok/issues/300)) ([2f87b71](https://github.com/okkes/munnimok/commit/2f87b71552a3e47f779ffd1a89af5cfbeea40573))
* **accounts:** the auto-attach offer dies; unattached wears a badge (refs [#248](https://github.com/okkes/munnimok/issues/248) [#182](https://github.com/okkes/munnimok/issues/182)) ([76ae562](https://github.com/okkes/munnimok/commit/76ae5624266f914178af966091f44025a5a1b337))
* **accounts:** the TYPE is a space-level fact (refs [#212](https://github.com/okkes/munnimok/issues/212)) ([9fc0678](https://github.com/okkes/munnimok/commit/9fc0678c5605b8ee1822d71fdb7ee6c22ba0f83d))
* **accounts:** the type shows everywhere and changes behind a hard confirm (refs [#212](https://github.com/okkes/munnimok/issues/212)) ([bb2ba59](https://github.com/okkes/munnimok/commit/bb2ba595bd857a0156c2a11742f9b428b88a030e))
* **admin:** split the operator consoles into two apps (refs LS5 LS6) ([d860246](https://github.com/okkes/munnimok/commit/d860246d9577efc486dbea668ffc5e8f47844b90))
* **app:** accounts, spaces & import land their rounds (refs [#227](https://github.com/okkes/munnimok/issues/227) [#269](https://github.com/okkes/munnimok/issues/269) [#277](https://github.com/okkes/munnimok/issues/277) [#278](https://github.com/okkes/munnimok/issues/278) [#279](https://github.com/okkes/munnimok/issues/279) [#284](https://github.com/okkes/munnimok/issues/284) [#226](https://github.com/okkes/munnimok/issues/226) [#281](https://github.com/okkes/munnimok/issues/281)) ([b7cd310](https://github.com/okkes/munnimok/commit/b7cd310fe960d67211698fe02cbce4f0af8c157b))
* **app:** batch-10 wave 1 — feedback rounds land (refs [#262](https://github.com/okkes/munnimok/issues/262) [#231](https://github.com/okkes/munnimok/issues/231) [#255](https://github.com/okkes/munnimok/issues/255) [#151](https://github.com/okkes/munnimok/issues/151) [#194](https://github.com/okkes/munnimok/issues/194) [#267](https://github.com/okkes/munnimok/issues/267) [#273](https://github.com/okkes/munnimok/issues/273)) ([883bc7d](https://github.com/okkes/munnimok/commit/883bc7d112decec50bdfd610d5d8aaccaf244ba6))
* **app:** batch-10 wave 2 — the transaction, review & session set (refs [#148](https://github.com/okkes/munnimok/issues/148) [#243](https://github.com/okkes/munnimok/issues/243) [#268](https://github.com/okkes/munnimok/issues/268) [#233](https://github.com/okkes/munnimok/issues/233) [#270](https://github.com/okkes/munnimok/issues/270) [#195](https://github.com/okkes/munnimok/issues/195) [#265](https://github.com/okkes/munnimok/issues/265) [#266](https://github.com/okkes/munnimok/issues/266) [#267](https://github.com/okkes/munnimok/issues/267) [#201](https://github.com/okkes/munnimok/issues/201) [#260](https://github.com/okkes/munnimok/issues/260) [#263](https://github.com/okkes/munnimok/issues/263) [#269](https://github.com/okkes/munnimok/issues/269) [#272](https://github.com/okkes/munnimok/issues/272) [#275](https://github.com/okkes/munnimok/issues/275) [#282](https://github.com/okkes/munnimok/issues/282) [#136](https://github.com/okkes/munnimok/issues/136) [#146](https://github.com/okkes/munnimok/issues/146) [#262](https://github.com/okkes/munnimok/issues/262)) ([a19648f](https://github.com/okkes/munnimok/commit/a19648fd93a2a91e45f15fd6912cfe8b98bc261e))
* **app:** batch-11 — twelve feedback rounds and nine fresh items land (refs [#136](https://github.com/okkes/munnimok/issues/136) [#168](https://github.com/okkes/munnimok/issues/168) [#198](https://github.com/okkes/munnimok/issues/198) [#227](https://github.com/okkes/munnimok/issues/227) [#233](https://github.com/okkes/munnimok/issues/233) [#255](https://github.com/okkes/munnimok/issues/255) [#267](https://github.com/okkes/munnimok/issues/267) [#270](https://github.com/okkes/munnimok/issues/270) [#273](https://github.com/okkes/munnimok/issues/273) [#277](https://github.com/okkes/munnimok/issues/277) [#285](https://github.com/okkes/munnimok/issues/285) [#286](https://github.com/okkes/munnimok/issues/286) [#288](https://github.com/okkes/munnimok/issues/288) [#289](https://github.com/okkes/munnimok/issues/289) [#290](https://github.com/okkes/munnimok/issues/290) [#291](https://github.com/okkes/munnimok/issues/291) [#292](https://github.com/okkes/munnimok/issues/292) [#293](https://github.com/okkes/munnimok/issues/293) [#295](https://github.com/okkes/munnimok/issues/295) [#160](https://github.com/okkes/munnimok/issues/160) [#148](https://github.com/okkes/munnimok/issues/148)) ([2f2d0bb](https://github.com/okkes/munnimok/commit/2f2d0bb3a32a13cc2e5d0bcafe0550814175e43f))
* **app:** batch-12 — the peek popup, both-ways counter travel, and the round-5 polish set (refs [#168](https://github.com/okkes/munnimok/issues/168) [#198](https://github.com/okkes/munnimok/issues/198) [#233](https://github.com/okkes/munnimok/issues/233) [#255](https://github.com/okkes/munnimok/issues/255) [#273](https://github.com/okkes/munnimok/issues/273) [#290](https://github.com/okkes/munnimok/issues/290)) ([1f54474](https://github.com/okkes/munnimok/commit/1f544740b7194fa1a92d6e6d3a4e38f938ae0217))
* **app:** batch-13 — twelve rounds land (refs [#168](https://github.com/okkes/munnimok/issues/168) [#198](https://github.com/okkes/munnimok/issues/198) [#286](https://github.com/okkes/munnimok/issues/286) [#291](https://github.com/okkes/munnimok/issues/291) [#298](https://github.com/okkes/munnimok/issues/298) [#299](https://github.com/okkes/munnimok/issues/299) [#300](https://github.com/okkes/munnimok/issues/300) [#301](https://github.com/okkes/munnimok/issues/301) [#302](https://github.com/okkes/munnimok/issues/302) [#303](https://github.com/okkes/munnimok/issues/303) [#304](https://github.com/okkes/munnimok/issues/304) [#305](https://github.com/okkes/munnimok/issues/305)) ([5cfec0c](https://github.com/okkes/munnimok/commit/5cfec0c8427111840e4ad508fc67198f9498c2f1))
* **app:** cash wallet, recurring counterparty create + faces, steady logo sheet ([#348](https://github.com/okkes/munnimok/issues/348) [#341](https://github.com/okkes/munnimok/issues/341) [#343](https://github.com/okkes/munnimok/issues/343) [#344](https://github.com/okkes/munnimok/issues/344)) ([eec0ac3](https://github.com/okkes/munnimok/commit/eec0ac3eeafe55028c08438c0e8dc6203dbf4397))
* **app:** filter caption, upcoming see-all honesty + one sign, footer faces, shadow rings (refs [#320](https://github.com/okkes/munnimok/issues/320) [#334](https://github.com/okkes/munnimok/issues/334) [#286](https://github.com/okkes/munnimok/issues/286) [#327](https://github.com/okkes/munnimok/issues/327)) ([e534fbb](https://github.com/okkes/munnimok/commit/e534fbb9458a544654069e9179588cca478a17c4))
* **app:** home quick-add FAB, kicked-out takeover, guarded drafts (refs [#180](https://github.com/okkes/munnimok/issues/180) [#173](https://github.com/okkes/munnimok/issues/173) [#179](https://github.com/okkes/munnimok/issues/179) [#164](https://github.com/okkes/munnimok/issues/164) [#195](https://github.com/okkes/munnimok/issues/195)) ([309b299](https://github.com/okkes/munnimok/commit/309b29959194c9a46de04528f408d02368557f37))
* **app:** local builds carry a trust-certificate button on the login screen ([09d62b7](https://github.com/okkes/munnimok/commit/09d62b79073dc9720396ce55e1a8adc56202eee8))
* **app:** polish + recurring rounds — one focus style, growing sheets, real dividers, the year chart, recurring counterparty (refs [#276](https://github.com/okkes/munnimok/issues/276) [#271](https://github.com/okkes/munnimok/issues/271) [#156](https://github.com/okkes/munnimok/issues/156) [#198](https://github.com/okkes/munnimok/issues/198) [#283](https://github.com/okkes/munnimok/issues/283) [#160](https://github.com/okkes/munnimok/issues/160) [#168](https://github.com/okkes/munnimok/issues/168) [#274](https://github.com/okkes/munnimok/issues/274) [#264](https://github.com/okkes/munnimok/issues/264)) ([1becd87](https://github.com/okkes/munnimok/commit/1becd87143abe44db2770b40f5a3777ecb7dfa0f))
* **app:** runtime-config overlay lets one public image serve every stack ([ee43c84](https://github.com/okkes/munnimok/commit/ee43c84a4cc7f3a037be4d3606b2055f783aaa3c))
* **app:** sparse desktop home centers wider; accounts overview becomes two honest segments (refs [#313](https://github.com/okkes/munnimok/issues/313) [#314](https://github.com/okkes/munnimok/issues/314) [#286](https://github.com/okkes/munnimok/issues/286)) ([e499e98](https://github.com/okkes/munnimok/commit/e499e98d403001bff86ef713255565cbbe2c6ec3))
* **banking:** the user picks the open-banking provider; EB rows say EB (refs [#175](https://github.com/okkes/munnimok/issues/175) [#176](https://github.com/okkes/munnimok/issues/176)) ([0d540ec](https://github.com/okkes/munnimok/commit/0d540ecd78b8c95fbaaf5f9b05f099d345ffcf19))
* **camera:** take pictures everywhere — Android chooser, desktop webcam (refs [#166](https://github.com/okkes/munnimok/issues/166) [#160](https://github.com/okkes/munnimok/issues/160)) ([d53060e](https://github.com/okkes/munnimok/commit/d53060e27443c2a601762f9b720b7e7a70d7852e))
* **cats,recurring:** parent-name search, locked Adjustment, typed form picker, year chart, occurrence review (refs [#214](https://github.com/okkes/munnimok/issues/214) [#187](https://github.com/okkes/munnimok/issues/187) [#261](https://github.com/okkes/munnimok/issues/261) [#256](https://github.com/okkes/munnimok/issues/256) [#167](https://github.com/okkes/munnimok/issues/167) [#168](https://github.com/okkes/munnimok/issues/168) [#257](https://github.com/okkes/munnimok/issues/257)) ([05f8b81](https://github.com/okkes/munnimok/commit/05f8b8168382724f3f627647609b5422c92d4841))
* **cats:** direction and type leave the form — a category follows its parent's nature (refs [#244](https://github.com/okkes/munnimok/issues/244)) ([b1b7ce9](https://github.com/okkes/munnimok/commit/b1b7ce98d2a65ee2dec09689842982043f0ca254))
* **cats:** special-family subs + the not-a-random-category mark (arc A) ([116291a](https://github.com/okkes/munnimok/commit/116291aba872486e4e8ba07552a7e2a3d1d8e0e8))
* **cats:** the Transfer family is a diamond pick — the ask answers it (refs [#133](https://github.com/okkes/munnimok/issues/133)) ([e03d849](https://github.com/okkes/munnimok/commit/e03d849600e71d37213955df2ef94b152bbd55b8))
* **debts:** loan detection lives on the debts screen (refs [#192](https://github.com/okkes/munnimok/issues/192)) ([8c09c69](https://github.com/okkes/munnimok/commit/8c09c69cccc31a66700e01650a5b3804db678219))
* **debts:** loan match sheet r3 - pinned footer math, deduct switches, bulk controls (refs [#286](https://github.com/okkes/munnimok/issues/286)) ([4ec6bd2](https://github.com/okkes/munnimok/commit/4ec6bd26f9beb0eea7ddb937614ab66dfb3fecba))
* **debts:** loan patterns detect like recurring — DUO leads the lender list (refs [#192](https://github.com/okkes/munnimok/issues/192)) ([d21bd3a](https://github.com/okkes/munnimok/commit/d21bd3a62b023be8923281c7ad8cc547c839f7b4))
* **debts:** the payment plan gets its due day, and 'Current value' says what it means (refs [#190](https://github.com/okkes/munnimok/issues/190) [#191](https://github.com/okkes/munnimok/issues/191)) ([aa68134](https://github.com/okkes/munnimok/commit/aa681349f1a33f712599b633dfdf811886a2bbd7))
* **deploy:** after a Deploy of the prod twin, wait for the poller, and once Logto answers with the seeded credential run the bootstrap once more ([7d16f52](https://github.com/okkes/munnimok/commit/7d16f529d5ea1faeba0d0d19943f9e883e0459e2))
* **deploy:** iac bundle channels reach the NAS poller (IAC4 complete) ([677391b](https://github.com/okkes/munnimok/commit/677391b1d33f332f07bdf7faf0e63c8c683851bc))
* **deploy:** the live pipeline ensures its own NAS poller through the DSM API on every deploy ([6b4b53d](https://github.com/okkes/munnimok/commit/6b4b53dd9e3bba0c40ec1a186df38defc2a371c8))
* **diag:** memory-leak detection — heap watch + CI leak spec (refs [#135](https://github.com/okkes/munnimok/issues/135)) ([ff667b3](https://github.com/okkes/munnimok/commit/ff667b38586dfad9b221b1c10d2e7072e281575e))
* **events:** attaching transactions is a full screen (refs [#144](https://github.com/okkes/munnimok/issues/144)) ([aa6c06b](https://github.com/okkes/munnimok/commit/aa6c06b786bdfd32ee421b45832f35eb5a628b6f))
* **forms:** buttons stay tappable — an invalid tap names the blocker (refs [#195](https://github.com/okkes/munnimok/issues/195)) ([afcee63](https://github.com/okkes/munnimok/commit/afcee63ae20bc449735335affaaea889a0291beb))
* **gocardless:** connecting never attaches — the account is born global (refs [#204](https://github.com/okkes/munnimok/issues/204)) ([10ee323](https://github.com/okkes/munnimok/commit/10ee3233e324af632f0921581f37fe58d2e15c97))
* **home,tx:** sparse homes keep one column; one affordance rule; the checklist (refs [#155](https://github.com/okkes/munnimok/issues/155) [#229](https://github.com/okkes/munnimok/issues/229) [#194](https://github.com/okkes/munnimok/issues/194)) ([ef570e8](https://github.com/okkes/munnimok/commit/ef570e8625c8a177e7c0211c5895f8c137f7fa97))
* **home:** Explore is a first-class block (refs [#121](https://github.com/okkes/munnimok/issues/121)) ([8668de2](https://github.com/okkes/munnimok/commit/8668de256d1d685612a4b54d34c8f4b7d52ecd02))
* **home:** the premade band modes are premade (refs [#142](https://github.com/okkes/munnimok/issues/142)) ([58e254d](https://github.com/okkes/munnimok/commit/58e254d806c67a015795a17409ed54ab82dd6145))
* **home:** unused features gather in ONE Explore block (refs [#121](https://github.com/okkes/munnimok/issues/121)) ([45ea37a](https://github.com/okkes/munnimok/commit/45ea37a1c902c866a16252699aa1b1d6ad36c40f))
* **import:** importing never attaches by itself — joining a space is the user's move (refs [#204](https://github.com/okkes/munnimok/issues/204)) ([466fdf5](https://github.com/okkes/munnimok/commit/466fdf54486b22f89ac1d32d9b114327aac373f2))
* **import:** searchable bank chooser + live row-count progress (refs [#226](https://github.com/okkes/munnimok/issues/226) [#184](https://github.com/okkes/munnimok/issues/184)) ([f9e61c3](https://github.com/okkes/munnimok/commit/f9e61c3a101c49ee503a31b934e6b3ab3ba71280))
* **infra:** a successful Save closes the Manage popup by itself ([ebc53f1](https://github.com/okkes/munnimok/commit/ebc53f1f3d030b40319c99ff63b774f6db2d8596))
* **infra:** Apple App ID as code — capabilities registered, legacy APNs dialog demystified ([5f9fa6c](https://github.com/okkes/munnimok/commit/5f9fa6cc7607ced635b45530bb813474276b5345))
* **infra:** bootstrap and verify print the poller's own log — what the NAS did with the bundles, without SSH ([e2c04d2](https://github.com/okkes/munnimok/commit/e2c04d2bf7772740bb33c6b83100647437a55922))
* **infra:** bootstrap claims Logto's console admin and the app's first user, and keeps every minted credential in the pair's vault ([e0d76c1](https://github.com/okkes/munnimok/commit/e0d76c1cdb7d572a96d049639089a3bd20b24aa3))
* **infra:** bootstrap ensures the wildcard certificate and the poller task on the NAS through the DSM API ([e46ae52](https://github.com/okkes/munnimok/commit/e46ae526099da303a17edc3f5b5d9ab3fe83a020))
* **infra:** both vantage points ask DSM the same question — is this session an administrator's? ([5e2a12e](https://github.com/okkes/munnimok/commit/5e2a12e050d1be48e05b313f22e56b628f66c1e4))
* **infra:** burned store packages roll to a fresh generation — same environment, new identity ([dba92a2](https://github.com/okkes/munnimok/commit/dba92a2e3fe0bf27656a2b06c660ae03c0ba62f8))
* **infra:** cleanup as code — one confirmed click takes a twin (or the pair) off the NAS and GitHub ([c76a347](https://github.com/okkes/munnimok/commit/c76a347c7c443099cf9a417f38fd36eeef88acc2))
* **infra:** console shows LOGIN after auto-claim; the vault sets itself up ([02a9ab2](https://github.com/okkes/munnimok/commit/02a9ab2efee961a366b4279143d6e7b851034f58))
* **infra:** credential checks in the wizard, mirroring real provider auth ([88ddea0](https://github.com/okkes/munnimok/commit/88ddea07dc6a89626fdadfc07e53d5cdb9a0a7f9))
* **infra:** delete verifies its own cleanup; stores can be retired; iOS names the missing app record ([ea52fd1](https://github.com/okkes/munnimok/commit/ea52fd19844cde08b3a64a6b69c48596101af542))
* **infra:** environments become dynamic; the vault gets real https; the wizard gets its visual pass ([26c3bec](https://github.com/okkes/munnimok/commit/26c3becdb1b2a09896a061d565b344dff3e395e7))
* **infra:** every environment gets its OWN postgres; pgAdmin joins the shared stack ([3ff88bc](https://github.com/okkes/munnimok/commit/3ff88bcea4470685d7718ef774eab5763fd2d4f0))
* **infra:** every jump on the wizard scrolls, then pulses the exact spot ([90eeeed](https://github.com/okkes/munnimok/commit/90eeeed2354518910da1ff481fc5b9e4af5406df))
* **infra:** features and their accounts are one grid of tiles, managed in place ([76dd7ae](https://github.com/okkes/munnimok/commit/76dd7aeb6aa2f68f22839b21523405eedc2a2214))
* **infra:** Firebase push as code - no separate project, no separate credential ([df98baa](https://github.com/okkes/munnimok/commit/df98baa14bc5f48b7d117825c0d53cbb0f809c01))
* **infra:** first-boot latch on every push workflow; delete clears the local env variables; publish credentials ride into the target repo ([a15ed93](https://github.com/okkes/munnimok/commit/a15ed939995a34ad5c332cd8a4951ad4a8c0695f))
* **infra:** GlitchTip as code on the NAS — admin and API token minted, created inside the container by the poller, DSNs written back without a registration ([8136604](https://github.com/okkes/munnimok/commit/8136604f32459f6bf732fda04f304f141ff0ce46))
* **infra:** guided setup wizard — infra/setup/index.html ([f750cd8](https://github.com/okkes/munnimok/commit/f750cd8c4f2b5510f4684ead667b53eba3219860))
* **infra:** iOS names its own bundle id; the GitHub token persists; cloud-signing failures name their fix ([61a7792](https://github.com/okkes/munnimok/commit/61a779217deca56662cc8103f91fe9e7aa255f8c))
* **infra:** keystore self-mint for fresh repos; SERVICE_DISABLED 403s name the Cloud-side switch ([db2998a](https://github.com/okkes/munnimok/commit/db2998a47349508128d3e4ddf4f62dbc87376a7b))
* **infra:** local family serves real https (sslip.io) + per-env store channels, vault folders, delete cascade ([b48876b](https://github.com/okkes/munnimok/commit/b48876b0db56315d01d314b0d946f8d9690240bf))
* **infra:** local helper — the wizard runs the local setup itself ([f50e39e](https://github.com/okkes/munnimok/commit/f50e39e666c54b883b4d28374d35ac5c60a666ee))
* **infra:** local three-stack family drives the wizard end to end (refs LS1 LS2 LS3 LS4) ([2d42898](https://github.com/okkes/munnimok/commit/2d4289834aed628e245403b000151ae12fd71e96))
* **infra:** local twin stack, GlitchTip-as-code, render-only mode ([c89b56d](https://github.com/okkes/munnimok/commit/c89b56da618afeb45993005f5cca564dca6718d6))
* **infra:** Logto machine credentials are minted by bootstrap and seeded into Logto on the NAS — no console visit for the first credential ([9c58a07](https://github.com/okkes/munnimok/commit/9c58a070b62796ff19cf559540c867df45180da3))
* **infra:** Manage is a popup, trust and registry are detected, Connect stores the token ([8616d97](https://github.com/okkes/munnimok/commit/8616d97686abf4b5290932ea894df94f7303ffa6))
* **infra:** NAS readiness probed from outside, Bootstrap runs itself once DSM accepts the deploy account ([176a494](https://github.com/okkes/munnimok/commit/176a494d3dba0fbe8e511071c4caabf87a78b780))
* **infra:** native apps ship from CI into the local family (LAN mode) ([eccf2d8](https://github.com/okkes/munnimok/commit/eccf2d8c93d786a509339c9f2ee4df4e75ca1b88))
* **infra:** one token — a wizard copy follows upstream's pipeline, the registry tile appears only for private images ([38abe9f](https://github.com/okkes/munnimok/commit/38abe9f1e2d34ce9f2eacba5230e3f84b0421a1d))
* **infra:** own Play publisher replaces the deprecated action; store probes never race an upload ([454229c](https://github.com/okkes/munnimok/commit/454229c9997cc482dc103b003d8843909b86f600))
* **infra:** paste the .p8 as-is — the wizard converts it ([ed589a5](https://github.com/okkes/munnimok/commit/ed589a50b087a933abc0eaee917bc30d2a881efc))
* **infra:** social sign-in setup goes as far as Google and Apple allow - deep links, callbacks, verified redirects ([f2fec8a](https://github.com/okkes/munnimok/commit/f2fec8a043e3574c34adb09ed4dad57f357b1ef1))
* **infra:** store-card Check buttons, store-truth publish decisions, secrets migration workflow ([c08ac2a](https://github.com/okkes/munnimok/commit/c08ac2af3ab841ad42a44efba47ed215fd166ec3))
* **infra:** store-readiness polling, full delete forgets prod, state-aware master card, template-copy repos, in-setup CA trust ([4dbc257](https://github.com/okkes/munnimok/commit/4dbc257c7deecf86b0a980ec3e5a7a735abf9dbd))
* **infra:** the local app carries the family CA — no phone install for the app ([b3e463b](https://github.com/okkes/munnimok/commit/b3e463b241c0c87b5aa9c33cd295b1bf84d42b8f))
* **infra:** the local track keeps itself current, owns its Apple signing certificate, gains Sign in with Apple ([0d8eec5](https://github.com/okkes/munnimok/commit/0d8eec51e7fe12b246aa543ffeed6c2548661f37))
* **infra:** the machine owns the upload keystore; master buttons lock as one row ([3a9fa4e](https://github.com/okkes/munnimok/commit/3a9fa4ed9aff0491db1c0f1d2db3c55e3911a222))
* **infra:** the operator names the store package; provider hiccups stop wearing config hints ([741cef3](https://github.com/okkes/munnimok/commit/741cef32b21045557fa6ccc6a2297b6222b10571))
* **infra:** the pair vault ships (SA1) + secret read-back; sign-in redirect fix ([28b8db7](https://github.com/okkes/munnimok/commit/28b8db744217770d753371a456bd8a0bf44fe37b))
* **infra:** the prod twin owns the NAS end to end — certificate bindings, live dir, chained staging + deploy; review fixes ([619435b](https://github.com/okkes/munnimok/commit/619435bf5e2831da89f3a01f58dd617bb688b0ab))
* **infra:** the readiness card shows how old GitHub's Synology secrets are — the run signs in with those, not with what is typed ([d166621](https://github.com/okkes/munnimok/commit/d166621385bb6a4a18bf609013f2d819a499b88c))
* **infra:** the session facts cover every init-data flag and every 2FA-related API DSM lists ([c2cab0e](https://github.com/okkes/munnimok/commit/c2cab0e86555f4d3bc9180b9ba6a56225afedaed))
* **infra:** the setup wizard becomes one guided page ([671bd84](https://github.com/okkes/munnimok/commit/671bd84a36a791afe567a3d278959bf1d9e08b3f))
* **infra:** the wizard picks features and manages integrations as tiles ([24ebd1a](https://github.com/okkes/munnimok/commit/24ebd1a5ca08910cd6799140e7b6edf46ee7996f))
* **infra:** the wizard splits into the family and its environments ([c6a1c56](https://github.com/okkes/munnimok/commit/c6a1c5627e276a8e07a7f0a44ed8b76e8bc233b1))
* **infra:** verify prints how DSM shapes a reverse-proxy rule (field names only) — the binding matched one of seven ([dc96cde](https://github.com/okkes/munnimok/commit/dc96cdec444f878eabca401adeef18093ba8986d))
* **infra:** verify reads what DSM says about a refused session — 2FA enforcement, admin flag, API versions ([fb42d78](https://github.com/okkes/munnimok/commit/fb42d78de41e25fc21be1a484b087d64fee42a98))
* **infra:** wizard step 6 is a status card of the automated sign-in setup, a Vault tile joins the accounts; runbook, README and checklist follow ([2f84fc2](https://github.com/okkes/munnimok/commit/2f84fc2ba2fb67b337564d9e78b43e19b05ee8e8))
* **lists:** every list remembers where you were (refs [#131](https://github.com/okkes/munnimok/issues/131)) ([6f68592](https://github.com/okkes/munnimok/commit/6f6859230cd3f9e8d10994f2eca3105c18de2c3e))
* **lock:** a refresh honors the configured auto-lock delay (refs [#315](https://github.com/okkes/munnimok/issues/315)) ([7479cb4](https://github.com/okkes/munnimok/commit/7479cb4ce53e383e02183251698d9544345269e7))
* **native:** the LAN build is a real store channel (app.munni.local) ([3e05378](https://github.com/okkes/munnimok/commit/3e053782398e0b7a970a2fd70ef69d8f9153db8e))
* **overview:** a tapped transaction stays in the overview ([#351](https://github.com/okkes/munnimok/issues/351)) ([e19a979](https://github.com/okkes/munnimok/commit/e19a9798f5a3454d8f17dfb914e8a7d995e9f3c1))
* **push:** a new-transactions tap opens that space's review (refs [#132](https://github.com/okkes/munnimok/issues/132)) ([e6e8e4f](https://github.com/okkes/munnimok/commit/e6e8e4fd2a5e188076a343b4aad3d7d568539c1a))
* **pwa:** the munni leaf becomes the browser-tab favicon (refs [#230](https://github.com/okkes/munnimok/issues/230)) ([c9f1696](https://github.com/okkes/munnimok/commit/c9f1696135d2a15a8f5912cc0987be4a61626f39))
* **recurring:** a cost lives only in ranges it occurs in — five tabs, start-date floor (refs [#188](https://github.com/okkes/munnimok/issues/188) [#189](https://github.com/okkes/munnimok/issues/189)) ([6504bee](https://github.com/okkes/munnimok/commit/6504bee61012b5fed1c7dc7c7155b8b99e7b0ff7))
* **recurring:** fixed costs shed the luxury flag; see-all lands on the combined Upcoming page (refs [#332](https://github.com/okkes/munnimok/issues/332) [#334](https://github.com/okkes/munnimok/issues/334)) ([d3b7ce4](https://github.com/okkes/munnimok/commit/d3b7ce493c8c11f04d354eb663fb02fce6fe6468))
* **recurring:** per-account detection, amount-tier patterns, echo dedup, named source ([#345](https://github.com/okkes/munnimok/issues/345) [#346](https://github.com/okkes/munnimok/issues/346)) ([6567c32](https://github.com/okkes/munnimok/commit/6567c32ef69607a8a201fe2e706c3babcc78a10f))
* **review:** card redesign - wrapping titles, gated rows, split first, pick-by-counter ([#339](https://github.com/okkes/munnimok/issues/339)) ([ebbf88d](https://github.com/okkes/munnimok/commit/ebbf88dd1519079e2445c7047847019f9ecbd2b1))
* **review:** categories carry the whole decision — the kind row dies (refs [#133](https://github.com/okkes/munnimok/issues/133)) ([993b753](https://github.com/okkes/munnimok/commit/993b753ac27c1e2c6ac551693d07ec10f217f365))
* **review:** decisions carry weight — the memory learns habits, spreads and events, own space first (refs [#161](https://github.com/okkes/munnimok/issues/161)) ([50244d5](https://github.com/okkes/munnimok/commit/50244d5a628f7fa1e2a28c2820f7724086295eb5))
* **review:** deck holds through the counter queue; movement confirms require their counterparty (refs [#268](https://github.com/okkes/munnimok/issues/268) [#309](https://github.com/okkes/munnimok/issues/309)) ([4a73377](https://github.com/okkes/munnimok/commit/4a733778c1459ef8c91b74a26fbeb92b9fa3b490))
* **review:** notes on the card, honest bulk line, the recurring face, late split reset, inset ring (refs [#316](https://github.com/okkes/munnimok/issues/316) [#324](https://github.com/okkes/munnimok/issues/324) [#325](https://github.com/okkes/munnimok/issues/325) [#330](https://github.com/okkes/munnimok/issues/330) [#331](https://github.com/okkes/munnimok/issues/331) [#333](https://github.com/okkes/munnimok/issues/333)) ([7cd7429](https://github.com/okkes/munnimok/commit/7cd74299c6d3f7192386b7388b81285d093bcf53))
* **review:** split parts carry the quick-create doors (refs [#251](https://github.com/okkes/munnimok/issues/251)) ([ed27477](https://github.com/okkes/munnimok/commit/ed27477195809a37e560e7cb4308850019150b93))
* **review:** the counter transaction is a card fact — suggestions sheet, fork retired (refs [#237](https://github.com/okkes/munnimok/issues/237)) ([5898519](https://github.com/okkes/munnimok/commit/589851952c707e4f2b877f5912bd470266026556))
* **review:** the deck owns the stories — r3 refinements (refs [#126](https://github.com/okkes/munnimok/issues/126)) ([e70727b](https://github.com/okkes/munnimok/commit/e70727bbd2fc748b9d9dfdd08c8193cea5126358))
* **review:** the split door moves last; desktop cards anchor to the top (refs [#249](https://github.com/okkes/munnimok/issues/249) [#151](https://github.com/okkes/munnimok/issues/151)) ([4ecd32f](https://github.com/okkes/munnimok/commit/4ecd32f7df7bc0441a82b7b0b1684101039ac862))
* **review:** the split stands in the open — stacked part cards (refs [#126](https://github.com/okkes/munnimok/issues/126)) ([7314848](https://github.com/okkes/munnimok/commit/73148482ec113fb21b9e74c84b6f55b813f73c57))
* **review:** the split warning reads the visible story; field-styled notes; bulk chevrons; honest counter copy (refs [#330](https://github.com/okkes/munnimok/issues/330) [#324](https://github.com/okkes/munnimok/issues/324) [#328](https://github.com/okkes/munnimok/issues/328) [#321](https://github.com/okkes/munnimok/issues/321)) ([642f8da](https://github.com/okkes/munnimok/commit/642f8dacaf45ec234c1b081eb37e28ca92929ac8))
* **review:** the wallet deck — parts as toggling cards (refs [#126](https://github.com/okkes/munnimok/issues/126)) ([84c86ee](https://github.com/okkes/munnimok/commit/84c86eef96897149fd1b65dda17d51511dc6a4af))
* **search:** one SearchField everywhere, a special lens, live logos (refs [#234](https://github.com/okkes/munnimok/issues/234) [#245](https://github.com/okkes/munnimok/issues/245) [#246](https://github.com/okkes/munnimok/issues/246) [#258](https://github.com/okkes/munnimok/issues/258)) ([5937fd1](https://github.com/okkes/munnimok/commit/5937fd1e1d04d630fa12b0fdc258752eb1b9590b))
* **server:** consents record their environment (LS4 redirect origin) ([2878a45](https://github.com/okkes/munnimok/commit/2878a45452533e5e20928f0fb5904ea8124d486d))
* **settings,spaces:** the settings cluster (refs [#147](https://github.com/okkes/munnimok/issues/147) [#146](https://github.com/okkes/munnimok/issues/146) [#178](https://github.com/okkes/munnimok/issues/178) [#137](https://github.com/okkes/munnimok/issues/137) [#157](https://github.com/okkes/munnimok/issues/157) [#150](https://github.com/okkes/munnimok/issues/150) [#159](https://github.com/okkes/munnimok/issues/159) [#158](https://github.com/okkes/munnimok/issues/158)) ([4f4f52f](https://github.com/okkes/munnimok/commit/4f4f52f412ebf5f97c818fb45ff934f23c3c89fc))
* **settings:** account deletion narrates its progress (refs [#307](https://github.com/okkes/munnimok/issues/307)) ([fefa211](https://github.com/okkes/munnimok/commit/fefa21111e309ff24dee6d8feabe20db6fb1c5f2))
* **sheets:** in-flight work answers the click-away; unexpected answers leave traces (refs [#203](https://github.com/okkes/munnimok/issues/203) [#186](https://github.com/okkes/munnimok/issues/186)) ([22562af](https://github.com/okkes/munnimok/commit/22562afa2aa1cdfc858f78c9d50e1b3c02afd7e2))
* **social:** profile sheets, one-shot space invites, live members, kick pushes — social board batch (refs [#162](https://github.com/okkes/munnimok/issues/162) [#165](https://github.com/okkes/munnimok/issues/165) [#169](https://github.com/okkes/munnimok/issues/169) [#170](https://github.com/okkes/munnimok/issues/170) [#171](https://github.com/okkes/munnimok/issues/171) [#172](https://github.com/okkes/munnimok/issues/172) [#173](https://github.com/okkes/munnimok/issues/173) [#164](https://github.com/okkes/munnimok/issues/164)) ([9f82e96](https://github.com/okkes/munnimok/commit/9f82e9650a6eddb002233cc9084390160f3f3bce))
* **spaces:** the info sheet shows the global name and doors to it (refs [#239](https://github.com/okkes/munnimok/issues/239)) ([5d1f914](https://github.com/okkes/munnimok/commit/5d1f914055a04cbdd16efadbbe7cdc3ff7bdcf0e))
* **split:** filters see through splits; the card really travels (refs [#126](https://github.com/okkes/munnimok/issues/126)) ([93cba6e](https://github.com/okkes/munnimok/commit/93cba6e74c8aa58caeb83d3327eb6d2544157f9b))
* **split:** honest repeats, part spreads, branching list (refs [#126](https://github.com/okkes/munnimok/issues/126)) ([6e7eaf5](https://github.com/okkes/munnimok/commit/6e7eaf551687852cd86c688ea47b56f0cd83df60))
* **split:** parts answer filters and search (arc E1) ([bacd105](https://github.com/okkes/munnimok/commit/bacd10509b5d62fa5a44f54189732eb85baf4d76))
* **split:** parts are full transactions — notes, reimbursements, the card deck (refs [#126](https://github.com/okkes/munnimok/issues/126)) ([4011a44](https://github.com/okkes/munnimok/commit/4011a44b2b0185328637fb716de8cbb3cdf2b6c2))
* **split:** parts are sub-transactions — detail flow, drafts, one kind each (refs [#126](https://github.com/okkes/munnimok/issues/126)) ([ee631a9](https://github.com/okkes/munnimok/commit/ee631a9de2a866d8780c96634efcf7e0ab9e0eb3))
* **split:** parts are whole transactions, unrestricted (refs [#126](https://github.com/okkes/munnimok/issues/126)) ([64e497d](https://github.com/okkes/munnimok/commit/64e497dc2906929a6d4a8e17a09f21425092d6a3))
* **split:** plain multi-category back + per-part spreads + register entry (v2.1) ([92109fc](https://github.com/okkes/munnimok/commit/92109fc910ee7f06c9c191096bb28edf78c91fa7))
* **split:** the connected-parts visual language (arc D) ([66f4cd9](https://github.com/okkes/munnimok/commit/66f4cd97804df46b3db1a78bfbdd5e567abc0107))
* **split:** the flat-loan question + polish (arcs E2+F) ([656bc6f](https://github.com/okkes/munnimok/commit/656bc6fa18025951f6b556fcdea25bb362615e7b))
* **split:** the part page carries the parent's Details card (refs [#199](https://github.com/okkes/munnimok/issues/199)) ([1a13081](https://github.com/okkes/munnimok/commit/1a13081b62440c53f3e7d33933fb87c49cda01b1))
* **split:** the two editors explain themselves (refs [#209](https://github.com/okkes/munnimok/issues/209) [#210](https://github.com/okkes/munnimok/issues/210) [#242](https://github.com/okkes/munnimok/issues/242)) ([990d6d1](https://github.com/okkes/munnimok/commit/990d6d13b80b1fbb043c6737839e02d24338f69e))
* **split:** typed parts of one payment — the core (arc C) ([79ba1e2](https://github.com/okkes/munnimok/commit/79ba1e2fb66f2858ce5fa54c7a2a1b35869a13e1))
* **sync:** the 24h NEW clock is ONE clock across devices; the camera header stops forbidding the webcam (refs [#148](https://github.com/okkes/munnimok/issues/148) [#160](https://github.com/okkes/munnimok/issues/160)) ([9d54f32](https://github.com/okkes/munnimok/commit/9d54f32f55035f45e9b5b8356f899a4c2c333fc0))
* **tx:** accounts stamp their rows, transfers mint the counter leg (arc B) ([61e7742](https://github.com/okkes/munnimok/commit/61e77425cde9b9fde6a56a786185b0802b86d6aa))
* **tx:** category, counterparty and sign become one fact — the movement bijection (refs [#133](https://github.com/okkes/munnimok/issues/133)) ([fae23c5](https://github.com/okkes/munnimok/commit/fae23c5567c89c27bdb6aa2fd0a3f431f03cdaa3))
* **tx:** counterparty is a category-level fact — board batch (refs [#138](https://github.com/okkes/munnimok/issues/138) [#153](https://github.com/okkes/munnimok/issues/153) [#197](https://github.com/okkes/munnimok/issues/197) [#217](https://github.com/okkes/munnimok/issues/217) [#218](https://github.com/okkes/munnimok/issues/218) [#219](https://github.com/okkes/munnimok/issues/219) [#220](https://github.com/okkes/munnimok/issues/220)) ([0b569e0](https://github.com/okkes/munnimok/commit/0b569e0957a12b2764394bb6e542abfff5adedd5))
* **tx:** every category entry answers its own counterparty, at pick time (refs [#133](https://github.com/okkes/munnimok/issues/133)) ([b3c9569](https://github.com/okkes/munnimok/commit/b3c9569b59fefe2fd2c097338ce0e0c4bfdb77f7))
* **tx:** honest unmatched wording, in-picker counter removal, chevron sweep, inset focus rings, firm filtered scroll (refs [#321](https://github.com/okkes/munnimok/issues/321) [#322](https://github.com/okkes/munnimok/issues/322) [#323](https://github.com/okkes/munnimok/issues/323) [#327](https://github.com/okkes/munnimok/issues/327) [#328](https://github.com/okkes/munnimok/issues/328) [#329](https://github.com/okkes/munnimok/issues/329)) ([cae63b3](https://github.com/okkes/munnimok/commit/cae63b3c5bad055b5121c0a4c3c58f16b4712c5c))
* **tx:** linking asks first — the match sheet, same-sign wallet pairs, unlink questions (refs [#237](https://github.com/okkes/munnimok/issues/237)) ([4f44c9f](https://github.com/okkes/munnimok/commit/4f44c9fe09de2ecaa399ed1dd358beec0a5047ef))
* **tx:** one counterparty per (split) transaction — the category redesign (refs [#228](https://github.com/okkes/munnimok/issues/228)) ([096e7e8](https://github.com/okkes/munnimok/commit/096e7e8ac469ab0071f94b18e0549b2c1766caf7))
* **tx:** quieter list, honest selection, a counter lens (refs [#250](https://github.com/okkes/munnimok/issues/250) [#198](https://github.com/okkes/munnimok/issues/198) [#156](https://github.com/okkes/munnimok/issues/156) [#243](https://github.com/okkes/munnimok/issues/243)) ([cc4b0c5](https://github.com/okkes/munnimok/commit/cc4b0c58353286c5109f7439389e7458ff12eb4b))
* **tx:** retained filters, honest reimbursements, richer detail actions — tx board batch (refs [#140](https://github.com/okkes/munnimok/issues/140) [#148](https://github.com/okkes/munnimok/issues/148) [#181](https://github.com/okkes/munnimok/issues/181) [#201](https://github.com/okkes/munnimok/issues/201) [#213](https://github.com/okkes/munnimok/issues/213) [#216](https://github.com/okkes/munnimok/issues/216) [#232](https://github.com/okkes/munnimok/issues/232) [#233](https://github.com/okkes/munnimok/issues/233) [#231](https://github.com/okkes/munnimok/issues/231) [#255](https://github.com/okkes/munnimok/issues/255) [#260](https://github.com/okkes/munnimok/issues/260)) ([aa48aa8](https://github.com/okkes/munnimok/commit/aa48aa88a9cfde4d0f4b1d6cbc6fccb2c4bfb06d))
* **tx:** same-day linked legs render as one visual unit ([#352](https://github.com/okkes/munnimok/issues/352)) ([1fccae3](https://github.com/okkes/munnimok/commit/1fccae38d8e14334f3cc81cf9ad5da4115e75581))
* **tx:** split categories get their own field — row.cats joins the model (refs [#211](https://github.com/okkes/munnimok/issues/211)) ([c9806a2](https://github.com/okkes/munnimok/commit/c9806a27d3cc45285997b798c21f7b50b6a8babc))
* **tx:** the counterparty question — Default row, bank badge, pick-existing fork (refs [#133](https://github.com/okkes/munnimok/issues/133)) ([1c82854](https://github.com/okkes/munnimok/commit/1c82854272de8bd140c8a88bd46781a377abd49f))
* **tx:** the detail loses its kind surfaces — the counterparty ask takes over (refs [#133](https://github.com/okkes/munnimok/issues/133)) ([b2ecbcc](https://github.com/okkes/munnimok/commit/b2ecbccd0692983c2fd7651e8d9567a1e0106a42))
* **tx:** the funding pick asks WHICH pot; the bank's counterparty stays visible (refs [#152](https://github.com/okkes/munnimok/issues/152)) ([8e9eeaf](https://github.com/okkes/munnimok/commit/8e9eeaff6181aee1721023f090d336f746280aa6))
* **tx:** the mandatory transfer ask reaches parts (refs [#133](https://github.com/okkes/munnimok/issues/133)) ([f8e14f7](https://github.com/okkes/munnimok/commit/f8e14f7b3d1fab0a417c5df6f4a2723281492792))
* **tx:** the manual form drops the kind grid — counterparty row + Adjustment toggle (refs [#133](https://github.com/okkes/munnimok/issues/133)) ([63fae79](https://github.com/okkes/munnimok/commit/63fae79b69a9515a542287db84fb888798220bcc))
* **tx:** the stored transaction type is dead — the view derives everything (refs [#133](https://github.com/okkes/munnimok/issues/133)) ([ea7edfc](https://github.com/okkes/munnimok/commit/ea7edfc056d002e7787ad4172c4996bb18a777eb))
* **tx:** two features, two editors — split categories leaves the split-transaction sheet (refs [#211](https://github.com/okkes/munnimok/issues/211)) ([2e0fbaa](https://github.com/okkes/munnimok/commit/2e0fbaa9599af08a9f2eae50878bfcc32e4ce9e2))
* **tx:** txType retirement step A — derive, defaults, migration (refs [#133](https://github.com/okkes/munnimok/issues/133)) ([eb48fd1](https://github.com/okkes/munnimok/commit/eb48fd191859c8900b51b25acbf8f96307ab27ae))
* **ui:** expanded sheets pin the 92 percent fraction of the live viewport (refs [#312](https://github.com/okkes/munnimok/issues/312)) ([e1b6032](https://github.com/okkes/munnimok/commit/e1b6032b00ce05fd0e38fdaffb69d1a10cb70ad4))
* **ui:** sheet growth paced by the gesture; content-wrapped partials; wide desktop shape (refs [#312](https://github.com/okkes/munnimok/issues/312) [#311](https://github.com/okkes/munnimok/issues/311) [#335](https://github.com/okkes/munnimok/issues/335)) ([92b68fb](https://github.com/okkes/munnimok/commit/92b68fb7595ab24bfaabb34bd1441f47766e9f73))
* **ui:** sheets open partial and expand on intent - never shrinking on their own (refs [#312](https://github.com/okkes/munnimok/issues/312)) ([9abae3a](https://github.com/okkes/munnimok/commit/9abae3ac0b7433d71f8cd9a0f7e876e3797f1416))
* **ux:** dismiss the mobile keyboard on scroll and on Enter ([710e1ba](https://github.com/okkes/munnimok/commit/710e1ba6d3d0ac6f99c51fb852b870d8c216ae4a))
* **wizard:** claimed accounts, sign-ins view, stack cleanup, calmer tooling ([c3e27f9](https://github.com/okkes/munnimok/commit/c3e27f9928121ed57cd03bf3e68bca42c3a7a7d5))
* **wizard:** one-button local setup; quiet saves; honest sign-in state ([659ff72](https://github.com/okkes/munnimok/commit/659ff7285e7dbabd35e1b499e3548bfa363b6233))
* **wizard:** zero-input GlitchTip, kept inputs, honest EB local story ([86a97df](https://github.com/okkes/munnimok/commit/86a97df6907dc76f5bed7170a4d44f58ad0f5055))
* **wizard:** zero-input Logto, repo forking, auto branches, GitHub-optional local ([e60d349](https://github.com/okkes/munnimok/commit/e60d349036be60285d77b379854a822d7750deaa))


### 🐞 Bug Fixes

* **admin:** bank connections are scoped to THIS environment ([c08df6d](https://github.com/okkes/munnimok/commit/c08df6dbbcbdb66ef9048a001eba9d61f6a77c5d))
* **api:** sync push retries the concurrent-insert PK race; EB complete idempotent on a burnt code (refs [#281](https://github.com/okkes/munnimok/issues/281)) ([cbaaa8a](https://github.com/okkes/munnimok/commit/cbaaa8a49070d4e052b9b6f708718c8ce23353ee))
* **app:** archived-only shares STAY with their pill — only a dead mirror is a ghost (refs [#288](https://github.com/okkes/munnimok/issues/288)) ([42f351f](https://github.com/okkes/munnimok/commit/42f351f6cc2f24f98886cd80252801957b4bc9d6))
* **app:** checkboxes stop hiding the tab bar; live specs walk the new social UI (refs [#162](https://github.com/okkes/munnimok/issues/162) [#165](https://github.com/okkes/munnimok/issues/165) [#169](https://github.com/okkes/munnimok/issues/169) [#170](https://github.com/okkes/munnimok/issues/170) [#172](https://github.com/okkes/munnimok/issues/172)) ([72190dd](https://github.com/okkes/munnimok/commit/72190dd9967a9a9558007c88d5d9956fb023585a))
* **app:** end segments own their frame corners; upcoming wears the loan account face (refs [#327](https://github.com/okkes/munnimok/issues/327) [#336](https://github.com/okkes/munnimok/issues/336)) ([a50796e](https://github.com/okkes/munnimok/commit/a50796e2be0e1d63e0f25f4c5a8873402f382729))
* **app:** native user login crashed on the forgotten txSeen entity (refs [#296](https://github.com/okkes/munnimok/issues/296)) ([e42ac4c](https://github.com/okkes/munnimok/commit/e42ac4cd3e4f987a6f011e5cf4c338b464ab1721))
* **app:** overview period memory, home new-lens rows, funding form, chart width ([#355](https://github.com/okkes/munnimok/issues/355) [#358](https://github.com/okkes/munnimok/issues/358) [#342](https://github.com/okkes/munnimok/issues/342) [#354](https://github.com/okkes/munnimok/issues/354)) ([b75f649](https://github.com/okkes/munnimok/commit/b75f6497c86fe0cd421f49ab55f5a3a5e1362f60))
* **app:** review reset, recurring adoption + door, upcoming days, funding insights ([#340](https://github.com/okkes/munnimok/issues/340) [#360](https://github.com/okkes/munnimok/issues/360) [#357](https://github.com/okkes/munnimok/issues/357) [#347](https://github.com/okkes/munnimok/issues/347) [#356](https://github.com/okkes/munnimok/issues/356)) ([8f90613](https://github.com/okkes/munnimok/commit/8f90613f524bd354d57cd74dfe35acb2a15cc735))
* **app:** scroll-dismissed keyboards wait for the finger to lift (refs [#312](https://github.com/okkes/munnimok/issues/312)) ([210661d](https://github.com/okkes/munnimok/commit/210661d5174d4c75e62caf56deb9fe849c15f413))
* **app:** sign-in failures speak on the login screen; iOS certificate steps corrected everywhere ([f51b730](https://github.com/okkes/munnimok/commit/f51b73019f6b9d2d32b7dc4903408c63fd98e07e))
* **app:** the keyboard's goodbye no longer jumps the screen mid-scroll ([#312](https://github.com/okkes/munnimok/issues/312)) ([1f93428](https://github.com/okkes/munnimok/commit/1f93428463882f8d175986e3f0484f2674cde863))
* **auth:** a dead refresh grant names itself and heals (refs [#222](https://github.com/okkes/munnimok/issues/222)) ([32eaa6a](https://github.com/okkes/munnimok/commit/32eaa6a8597d430329fdbe68a4600d62fba9e562))
* **categories:** uncategorized is gray by design, at the source ([#353](https://github.com/okkes/munnimok/issues/353)) ([5d9c35b](https://github.com/okkes/munnimok/commit/5d9c35bb871df53883946cf2b680255ad42db668))
* **cats:** the five-story investment family and the loan-only value picks (refs [#252](https://github.com/okkes/munnimok/issues/252)) ([d243d35](https://github.com/okkes/munnimok/commit/d243d35715fc19b3b7599ff625dd55b1049f7bf9))
* **ci:** one Apple signing certificate per team, checked before every iOS build ([f8128c4](https://github.com/okkes/munnimok/commit/f8128c403a1007c902e3c1141f768ce492a49d97))
* **debts:** the match footer speaks one type voice (refs [#286](https://github.com/okkes/munnimok/issues/286)) ([7e51e3d](https://github.com/okkes/munnimok/commit/7e51e3d7c913a7554773709414dac116ea1c56b2))
* **deploy:** every deploy is new to the poller — the stamp is &lt;sha&gt;.&lt;run number&gt; ([83d1b30](https://github.com/okkes/munnimok/commit/83d1b30d39d176bb4d8b56f19937869c0b03d062))
* **deploy:** http deployments admit their API origin in img-src ([3a71f2d](https://github.com/okkes/munnimok/commit/3a71f2d020081be6e4beb01d34b9c56c2718021d))
* **deploy:** the 17→18 migration reads the old volume's PG_VERSION — the IaC twins keep 18 data in a volume named pgdata ([49133ef](https://github.com/okkes/munnimok/commit/49133efdad21fca3ab74d4b360563559e86c7753))
* **events:** the attach screen seeds its picks in the same commit as its rows (refs [#144](https://github.com/okkes/munnimok/issues/144)) ([abe5a90](https://github.com/okkes/munnimok/commit/abe5a900f4394b2ef5dac905573c59f879cdeeed))
* **gc:** an empty backfill keeps asking — the stamp no longer buries PayPal (refs [#240](https://github.com/okkes/munnimok/issues/240)) ([7177715](https://github.com/okkes/munnimok/commit/7177715f52aecaba610cfd86f4cf3aa25d173181))
* **gc:** EB rows without identity survive; wallet feeds follow the newest consent (refs [#240](https://github.com/okkes/munnimok/issues/240)) ([5cc1c5e](https://github.com/okkes/munnimok/commit/5cc1c5e974770c9bf2849008e7d6ad7a98dd92fe))
* **gc:** staging offers both providers; the admin provider toggle retires (refs [#175](https://github.com/okkes/munnimok/issues/175)) ([abbbfdf](https://github.com/okkes/munnimok/commit/abbbfdf30698f6ce929323317252a5c864d0e73a))
* **home:** safe-to-spend converts like every other band mode ([#349](https://github.com/okkes/munnimok/issues/349)) ([987e400](https://github.com/okkes/munnimok/commit/987e400a81bf15dcdc6c5cbdb7d07b3f803cc2ed))
* **home:** tab returns render instantly - remount cache + one-shot fade ([#361](https://github.com/okkes/munnimok/issues/361)) ([3f6005c](https://github.com/okkes/munnimok/commit/3f6005c8c00f01d203faaff48df5745e052defb1))
* **home:** the debts block drops its see-all ([#337](https://github.com/okkes/munnimok/issues/337)) ([725f92a](https://github.com/okkes/munnimok/commit/725f92ab6bdbb217c25fba6e730ca3f8a070bda4))
* **import:** say the history story out loud (refs [#177](https://github.com/okkes/munnimok/issues/177)) ([8b6f36f](https://github.com/okkes/munnimok/commit/8b6f36f9afbea4354535c42b54b610f48b162202))
* **infra:** a cleanup puts the current poller script on the NAS before its "remove" stamp, and the poller handles "remove" before its nothing-new shortcut ([9307d04](https://github.com/okkes/munnimok/commit/9307d046d795f02955ae31c72a9a76d3f7cb0dbb))
* **infra:** a Let's Encrypt request is waited out, every host decides the certificate, and Bootstrap runs only once its secrets exist ([ac35200](https://github.com/okkes/munnimok/commit/ac35200f07e3bff0b009ae2b16720f8cce31dc4f))
* **infra:** a missing file in the live dir is DSM's HTML error page, not content ([3d2975a](https://github.com/okkes/munnimok/commit/3d2975a3f1e4ca0bbc2fba112d798bfa8eef6b69))
* **infra:** a reverse-proxy rule's id is UUID on DSM 7.3 — every rule collapsed onto one map key, so one of seven got bound ([c5a1b3d](https://github.com/okkes/munnimok/commit/c5a1b3d422709ae9ec72174453b3b9358a4516b0))
* **infra:** a root poller task is deleted through its owner API, and a cleanup copes with a live dir or environment that is already gone ([137bd50](https://github.com/okkes/munnimok/commit/137bd50ed393e4f082c8d02a11b0e9370885b53a))
* **infra:** a Task Scheduler entry is deleted with tasks=[{id, real_owner}] on SYNO.Core.TaskScheduler v4 — DSM 7.3's own words ([4962a75](https://github.com/okkes/munnimok/commit/4962a755ae0eb3fab3f91360e916684852646507))
* **infra:** Actions-pipeline reset fallback in the copy wait; pre-created store records are the whole manual step ([08a6b6d](https://github.com/okkes/munnimok/commit/08a6b6d93c2acedf742ae27907b4381458aed7fd))
* **infra:** an App ID pasted as the Apple client id is named as such; Apple's own message rides along ([b6a33a8](https://github.com/okkes/munnimok/commit/b6a33a81289bb304afe2d78267ce65fc4a51475f))
* **infra:** bootstrap adopts a hand-made poller only for its own live dir — one for another dir is another pipeline's and stays untouched ([f50466a](https://github.com/okkes/munnimok/commit/f50466a9ca24ec3ffbef75be333b23bb6935148c))
* **infra:** control origin passes api CORS; automatic network mode; vault notes; stale-token 401 message ([ab8f2e0](https://github.com/okkes/munnimok/commit/ab8f2e002b61c37a4c3460576fd8651392b260b1))
* **infra:** copies sync their whole infra tree per branch; verify names a certificate that misses a host ([05b4cae](https://github.com/okkes/munnimok/commit/05b4caeccabec6697d41f89d1d55ba0c0b7497d2))
* **infra:** copy flow never pauses Actions; migrate container folded away; delete tolerates a dead repo; re-trust after full delete ([19e5f2a](https://github.com/okkes/munnimok/commit/19e5f2a802ac2cdf312810fc4486f4da26bb2853))
* **infra:** credential checks work with zero environments; helper errors name themselves ([0129317](https://github.com/okkes/munnimok/commit/012931737495f15e994059f923cde906823cead4))
* **infra:** Deploy to NAS names every secret it passes — no toJSON(secrets), the pattern GitHub held every deploy for since 2026-09-08 ([7c6730c](https://github.com/okkes/munnimok/commit/7c6730cb5ceef46ebbb12160339eb73c9a9789dd))
* **infra:** double-started helper points at the running one instead of crashing ([2b54fc3](https://github.com/okkes/munnimok/commit/2b54fc3ebf700497970fda2ef7e552930bbdc2ad))
* **infra:** env create/delete under LAN refreshes the family Caddyfile + restarts the https proxy ([0a67619](https://github.com/okkes/munnimok/commit/0a676196a378b75048c6b0e4065b5400a51fbd13))
* **infra:** Firebase push names the real gap - Service Usage Admin, not Firebase Admin ([e260ef3](https://github.com/okkes/munnimok/commit/e260ef33b1494df121bda11004de01597491d41f))
* **infra:** fresh-family setup works from an empty registry ([06342b0](https://github.com/okkes/munnimok/commit/06342b04b053fb9030beea3327e3e987eb37dc46))
* **infra:** GlitchTip admin email leaves .local; desktop CA trust; env delete purges the GlitchTip org ([fb82f2a](https://github.com/okkes/munnimok/commit/fb82f2a1814d414f61a6c583ed647cd3caf32657))
* **infra:** helper auto-claim reads the m-admin secret bare; valid app-admin username ([d60b832](https://github.com/okkes/munnimok/commit/d60b832c2251c8915d9c1e7202efbc3a50b6df16))
* **infra:** iOS build flow speaks on its card and opts the repo in ([e86a4a1](https://github.com/okkes/munnimok/commit/e86a4a1fbefd12850b3b11bdeb6222b04a02be34))
* **infra:** LAN flip renders shared first so DSNs pick the new address ([873cfb8](https://github.com/okkes/munnimok/commit/873cfb8b5ddfd18d97275bebfba4336e8dc6036d))
* **infra:** live app-id labels per selected env; 403 store checks name the real problem ([5badc9e](https://github.com/okkes/munnimok/commit/5badc9efd978134f11a52ee18e2d307555413f9a))
* **infra:** local builds version by seconds-since-2026 — commit counts collide at Play ([38a193a](https://github.com/okkes/munnimok/commit/38a193a5599a382c4b235497be2a412a13d31a33))
* **infra:** never cache repo sealing keys — recreated repos mint new ones ([c513011](https://github.com/okkes/munnimok/commit/c513011201f489dcb0c505e25c00c81d177f255b))
* **infra:** pin postgres:18.6-alpine everywhere a stack renders it ([849f817](https://github.com/okkes/munnimok/commit/849f8178b07affa1e3f8c2d2312cc1aa7f45979f))
* **infra:** reality-first wiring gates; GitHub connect joins step 3; vault stays on localhost ([e27c112](https://github.com/okkes/munnimok/commit/e27c112dc3b4fa939c333a83e479a212faf32d0d))
* **infra:** repo-scope secret path, blocked-fetch diagnosis, Play guide reality, copy-wave damping ([17c92b5](https://github.com/okkes/munnimok/commit/17c92b58616ebdc01788fff188a22f2e155ad9d1))
* **infra:** sign-in logo survives Logto CSP on http stacks (data URIs) ([84d4af5](https://github.com/okkes/munnimok/commit/84d4af5277d7f823e1dbb557cb27f308d782b0d2))
* **infra:** social connectors keep their fixed ids; Sign in with Apple is registered as the primary App ID ([fc098a1](https://github.com/okkes/munnimok/commit/fc098a1a2e91d0f02d318bae35d08bbb40e4d021))
* **infra:** step-3 Save works with zero environments - stack fallbacks stop naming a phantom prod ([28d5acc](https://github.com/okkes/munnimok/commit/28d5acc44a7fca97b27c63e0a5dc5ea022a93c8c))
* **infra:** the DSM login names no session — "Core" is refused with 402 for every account on DSM 7.3.2 ([43bdc3b](https://github.com/okkes/munnimok/commit/43bdc3b6fe04ebbc62f42f5781f176c44ef68a25))
* **infra:** the DSM login takes DSM 7's path (entry.cgi), and verify compares sessions made both ways ([9f54349](https://github.com/okkes/munnimok/commit/9f54349fd8d0bb68a2fe32fd402f0496aea0d538))
* **infra:** the File Station upload carries the session's SynoToken — DSM answered 119 to the poller script on the first real run ([ecf676d](https://github.com/okkes/munnimok/commit/ecf676d733d9f116db47f12d79e0e86ec34eb21f))
* **infra:** the GlitchTip block's environment name survived the Logto rewrite — infraEnv is defined again ([8962620](https://github.com/okkes/munnimok/commit/896262045ae77358b925b58db93326ff69d7c07a))
* **infra:** the live deploy job skips green in a repository without the live channel's secrets ([11bfd82](https://github.com/okkes/munnimok/commit/11bfd82e86319ea876036f6c50e65764dfafcdfd))
* **infra:** the login asks for the SynoToken in the URL too, and verify names whether DSM issued one and which call shapes it reads ([46653ec](https://github.com/okkes/munnimok/commit/46653ec1bf417070af8397b95833fbaf2639c5e4))
* **infra:** the poller task's delete sweeps the versions of both task APIs — DSM 7.3 answers 103 to the two forms tried so far ([2f8df28](https://github.com/okkes/munnimok/commit/2f8df2857e34d58736101ec95a1dab3ab89033f4))
* **infra:** the push story moves next to the apps it depends on ([e496f00](https://github.com/okkes/munnimok/commit/e496f003732f5a54bdf7e56a02db70284d4661ba))
* **infra:** the runbook artifact is uploaded before the chain step, never lost to a failed dispatch ([508f9df](https://github.com/okkes/munnimok/commit/508f9df79c1b20f003c8764791166a30a7568f84))
* **infra:** the sid and the SynoToken ride the query string and the X-SYNO-TOKEN header — DSM 7.3 answers 119 to a body-only sid ([d41f81a](https://github.com/okkes/munnimok/commit/d41f81a986ee8972730347dea1941471b7614c7a))
* **infra:** the stored push sender reaches the api; Firebase apps carry the track in their names ([807247c](https://github.com/okkes/munnimok/commit/807247c1531cc66abc8efd72469fc59671df151d))
* **infra:** the task delete sweeps SYNO.Core.TaskScheduler downwards with DSM's tasks=[{id, real_owner}] shape — v4 has no delete ([7083b74](https://github.com/okkes/munnimok/commit/7083b74b79ad48980054c66a99a4ded1125ad9b6))
* **infra:** verify names the login shapes DSM accepts when the bootstrap login is refused ([c155183](https://github.com/okkes/munnimok/commit/c1551830a98c58b2355ad86a7d50b7d681c2e678))
* **input:** defer the focus-empty one frame — the iOS caret stall (refs [#134](https://github.com/okkes/munnimok/issues/134)) ([9568c72](https://github.com/okkes/munnimok/commit/9568c7265b92d98a362b070f74d5cd511695f6b7))
* **input:** iOS keeps native tap-to-focus in sheets — the caret stall (refs [#134](https://github.com/okkes/munnimok/issues/134)) ([e28b3ba](https://github.com/okkes/munnimok/commit/e28b3bafb29b7024afaab3166ae526034208869f))
* **ios:** fields the keyboard swallowed scroll back into view (refs [#129](https://github.com/okkes/munnimok/issues/129)) ([5c7dab0](https://github.com/okkes/munnimok/commit/5c7dab07f89baa6497f9b89779b8e9ad6a3f244a))
* **lock:** one passkey prompt per lock cycle, and the PIN dismisses it (refs [#202](https://github.com/okkes/munnimok/issues/202)) ([7461583](https://github.com/okkes/munnimok/commit/7461583bc2426a86ff33be2374b5ed95a3e10fea))
* **login:** dark-mode top scrim over the light hero art (refs [#122](https://github.com/okkes/munnimok/issues/122)) ([d202af9](https://github.com/okkes/munnimok/commit/d202af9cdb3372b20f068eaa0621c0eaf3d49c3a))
* **mina,cats:** the glow respects the sheet stack; no stale error flash (refs [#136](https://github.com/okkes/munnimok/issues/136) [#247](https://github.com/okkes/munnimok/issues/247)) ([6ca5286](https://github.com/okkes/munnimok/commit/6ca52862ee6d7d24070748238cd799ee12314a34))
* **money:** a currency-less balance drops the literal XXX (refs [#254](https://github.com/okkes/munnimok/issues/254)) ([da4e992](https://github.com/okkes/munnimok/commit/da4e9928d6eac28a4ee7bf2714dec88e8a685155))
* **reimb:** a split expense links per PART — the root is never a target (refs [#197](https://github.com/okkes/munnimok/issues/197)) ([fdf5309](https://github.com/okkes/munnimok/commit/fdf5309797edf6100f252665722444d9d03b6382))
* **reimb:** container links settle the expecting part first (refs [#235](https://github.com/okkes/munnimok/issues/235)) ([fc252f1](https://github.com/okkes/munnimok/commit/fc252f11a26b738eaf4cb67b91c7becc3f2f6e3f))
* **review:** the debt row retires — the counterparty row already names it (refs [#236](https://github.com/okkes/munnimok/issues/236)) ([c212909](https://github.com/okkes/munnimok/commit/c212909232110efb200d8fcaed86be2d00d63226))
* **sheets:** stacked sheets become siblings — children painted BELOW their parent (refs [#241](https://github.com/okkes/munnimok/issues/241)) ([b2b4ad9](https://github.com/okkes/munnimok/commit/b2b4ad998dd61bd4af7b335c502d677c7e5232ea))
* **spaces:** the start date governs on every device (refs [#259](https://github.com/okkes/munnimok/issues/259)) ([6341554](https://github.com/okkes/munnimok/commit/634155469b596dac45093c345dbb0cd8025b5fc5))
* **split:** exact-euros splits bulk-reach only same-amount siblings (refs [#141](https://github.com/okkes/munnimok/issues/141)) ([cd0f4aa](https://github.com/okkes/munnimok/commit/cd0f4aaaad2a69ee791092947279e29348a5aca2))
* **split:** left-to-assign fills the row being worked on (refs [#130](https://github.com/okkes/munnimok/issues/130)) ([048f3b1](https://github.com/okkes/munnimok/commit/048f3b1d9c1a142a6ebb103c7f78f92c4ec8c4ac))
* **split:** own card in lists, slimmer container page, part rename (refs [#126](https://github.com/okkes/munnimok/issues/126)) ([d8477a0](https://github.com/okkes/munnimok/commit/d8477a025e0db119f6b6f3cbfcd9ef60df52e316))
* **split:** part rows carry the date where plain rows do (refs [#143](https://github.com/okkes/munnimok/issues/143)) ([1dd4174](https://github.com/okkes/munnimok/commit/1dd4174e98ffcd1e0d09b7e8d920a733b5d7d7d2))
* **split:** parts are the unit everywhere — branch, select, bulk-copy (refs [#139](https://github.com/okkes/munnimok/issues/139), [#141](https://github.com/okkes/munnimok/issues/141), [#143](https://github.com/okkes/munnimok/issues/143), [#149](https://github.com/okkes/munnimok/issues/149)) ([683d807](https://github.com/okkes/munnimok/commit/683d807a8689b3fadb1dc1f1106b748947977834))
* **split:** the container's parts section goes plain — no spine, no Edit, rows open their part (refs [#200](https://github.com/okkes/munnimok/issues/200)) ([4ea43cf](https://github.com/okkes/munnimok/commit/4ea43cfc4941c284c3910341cd038f4dc5c917e4))
* **split:** the pill fills the field it was tapped from (refs [#130](https://github.com/okkes/munnimok/issues/130)) ([60a41ba](https://github.com/okkes/munnimok/commit/60a41ba92c4c29aedd9c7bd552c6a001535ae5af))
* **sync:** push-403 is not eviction - readers park writes; evictions tombstone once (refs [#306](https://github.com/okkes/munnimok/issues/306)) ([8086851](https://github.com/okkes/munnimok/commit/80868511b64d65d10243a56e492dcc8070b59ab6))
* **sync:** the pull PAGES until drained — the head cursor was eating every op past 1000 (refs [#305](https://github.com/okkes/munnimok/issues/305)) ([7e0438e](https://github.com/okkes/munnimok/commit/7e0438ec0510ea013d9aab849d254e099269cbb4))
* **tx:** a predicted transfer names a real account or stands down (refs [#228](https://github.com/okkes/munnimok/issues/228)) ([2ad10f0](https://github.com/okkes/munnimok/commit/2ad10f0f265d6499ae6e1b01619c8437f4761634))
* **tx:** Done closes the split-categories editor (refs [#211](https://github.com/okkes/munnimok/issues/211)) ([033a15b](https://github.com/okkes/munnimok/commit/033a15b3c81088cf9caf69dc6da91b4cb3846960))
* **tx:** idle rows carry no radius - the divide-y hairline stays straight (refs [#198](https://github.com/okkes/munnimok/issues/198)) ([8fa185d](https://github.com/okkes/munnimok/commit/8fa185d2ee55dcd977593bae3f7d5c3f54662a98))
* **tx:** pairs land two-way — the overlay reciprocal, spoken-for rows, counterpart records, review picks first (refs [#237](https://github.com/okkes/munnimok/issues/237)) ([c8a63bb](https://github.com/okkes/munnimok/commit/c8a63bb3f68672b6c09ed110c911af4e4ac5fd70))
* **tx:** reimbursement stays on the split, and the card owns the counterparty (refs [#228](https://github.com/okkes/munnimok/issues/228)) ([26646c2](https://github.com/okkes/munnimok/commit/26646c2c9fbb3d307e73c704345e2bf9e6350a25))
* **tx:** the single real account still picks itself beside the cash wallet ([#348](https://github.com/okkes/munnimok/issues/348)) ([da44279](https://github.com/okkes/munnimok/commit/da4427988f9842681914c13451b21cd0f2365246))
* **ui:** a dirty sheet's drag completes — hide, ask, and come back on cancel (refs [#253](https://github.com/okkes/munnimok/issues/253)) ([8d75c12](https://github.com/okkes/munnimok/commit/8d75c1291de11eaae513c5dfc5e1619af9e3d428))


### ⏪ Reverts

* **ui:** the sheet experience returns to its pre-[#312](https://github.com/okkes/munnimok/issues/312) state; scroll-dismissal scopes to search (refs [#312](https://github.com/okkes/munnimok/issues/312)) ([525dce8](https://github.com/okkes/munnimok/commit/525dce843aa6acb8de20058920307cd9ce2f775d))

## [2.27.0](https://github.com/okkes/munnimok/compare/v2.26.0...v2.27.0) (2026-08-02)


### ✨ Features

* **accounts:** device-batch 2 — counterparty create door, space-accounts redesign, Mina wrap fix ([ea32e23](https://github.com/okkes/munnimok/commit/ea32e2396aa055d6b1cb6169ee82415138bf1961))
* **accounts:** edit manual accounts in place, choose the balance sign, account picker field ([fbc05a1](https://github.com/okkes/munnimok/commit/fbc05a1264d436ec1d68d279faa96b8cd4a2b9ed))
* **accounts:** name the two account screens by scope (arc 9) ([1960d73](https://github.com/okkes/munnimok/commit/1960d739c7b795a0dcb49492f36acbf1af4be24f))
* **auth:** multiple offline profiles + Mina's second-world ask (arc 8) ([356ab62](https://github.com/okkes/munnimok/commit/356ab62cff8ddc96f0aa01f9c6838a4a855dca87))
* **cats:** locked transfer-family doors with sign-picked subs (arc 2 core) ([e0627cd](https://github.com/okkes/munnimok/commit/e0627cd6ef331b3d0a9d794e8dda4f79bf83c2da))
* **cats:** the "no counter account" exit + family-sub back-fill (arc 2 finish) ([cd48536](https://github.com/okkes/munnimok/commit/cd4853624157299c5184a055a657ed44b60e9236))
* **debts:** loans v2 — the liability account IS the debt ([ef42f0b](https://github.com/okkes/munnimok/commit/ef42f0b71a1f18027e558f1ca8215360cea4bf80))
* **debts:** merged Loan form, payment cadence + estimates, unassigned bucket (arc 3) ([659fcdf](https://github.com/okkes/munnimok/commit/659fcdfa1039bf6fa1df3fef9bac78324879725f))
* **loans:** balance coupling + payment matching; band modes; tutorial and desktop fixes ([9073194](https://github.com/okkes/munnimok/commit/9073194e0a34049c8b454df6a7f8aa03e5079a56))
* **notifs:** in-app notifications center + bell badge (arc 6) ([9bea9f4](https://github.com/okkes/munnimok/commit/9bea9f41382e9c8b64f6b16fd85a1391cbb331b9))
* **recurring:** detection reads past the start date; 2-year bank history; GlitchTip triage ([cf7e5e3](https://github.com/okkes/munnimok/commit/cf7e5e32a29bfbcce97d7aad52f4d21445e585e3))
* **spaces:** full create form + private invite lock (arc 4) ([54c7605](https://github.com/okkes/munnimok/commit/54c7605d47a384097846e741c45cdea696df39f8))
* **spaces:** per-space attention pills + avatar dot (arc 7) ([50d3897](https://github.com/okkes/munnimok/commit/50d3897501ba65afc76e6091f2b05d201931229a))
* **spaces:** start-date mechanics — gate, counted moves, refusal (arc 5) ([9b5e416](https://github.com/okkes/munnimok/commit/9b5e416e5220302b2987cc9bd8e1c2737c212ffd))
* **tx:** the FUNDING type - money to/from another space's pot ([a57d947](https://github.com/okkes/munnimok/commit/a57d947a261c3bf639540129a4c952f4f7ddd6cc))
* **tx:** the pair is ONE row - collapse, mirror write, peer row, unpair (arc 1) ([ecef9a7](https://github.com/okkes/munnimok/commit/ecef9a7d40dd66c7e848be8606ed5b38ab62006c))
* **tx:** transfer legs pair up - the matcher spans spaces (arc 1 slice 1) ([5382c00](https://github.com/okkes/munnimok/commit/5382c00c973201fcd401df9c9026e73553939327))
* **ux:** device-batch 2026-07-29 - debt surfaces, handoff ask, tour hardening ([87b647b](https://github.com/okkes/munnimok/commit/87b647ba3c20b3339b6a5068fd1833d574ee3e18))


### 🐞 Bug Fixes

* **app:** device-batch 3 — sign-safe predictions, wheel gesture, dirty guard, Mina locks ([1bdbf5d](https://github.com/okkes/munnimok/commit/1bdbf5d92cee3dfcfe1d8b63d3a627ab88e7fbcc))
* **auth:** never wipe fresh Logto keys after login; self-heal tokenless 401s ([5fec77c](https://github.com/okkes/munnimok/commit/5fec77c6a0f7e20400f6da3a5dde3e5af5157d3a))
* **core:** device-batch 1 — start-date gate on imports, funding as transfer member, debt catalog, sheet gestures ([0d92a8e](https://github.com/okkes/munnimok/commit/0d92a8e090fce23297c3da7f89e676bef3e6420b))
* **mina:** pick-step double-advance, sheet-closed self-heal, glow travel; weekly nudge throttle ([ce43291](https://github.com/okkes/munnimok/commit/ce43291f584d14d64197f0ecafd31bed12831571))
* **tx:** release the transfer peer from the store, not the live snapshot ([6c19add](https://github.com/okkes/munnimok/commit/6c19adde8a79b36fd743773167ca8e07d4c3f9e5))
* **ux:** list sheets drag via header only; iOS keyboard slack; search reveal tuning ([fcbc269](https://github.com/okkes/munnimok/commit/fcbc269b5ca01714f919f58174254aa3ee9495c6))

## [2.26.0](https://github.com/okkes/munnimok/compare/v2.25.0...v2.26.0) (2026-07-28)


### ✨ Features

* **accounts:** mirror server-side space links the client never saw ([d249a6f](https://github.com/okkes/munnimok/commit/d249a6f294d8b8f48fb43556406d82145a4ca778))
* **accounts:** the global overview says where every account lives ([3b114a1](https://github.com/okkes/munnimok/commit/3b114a1ba46e151e1373856d6525ebff6bae2954))
* **debts:** a debt is always backed by a loan account ([8e2d158](https://github.com/okkes/munnimok/commit/8e2d158377c5d6ca550dc056126e6eaff95b36a1))
* **debts:** payments derive from the backing account; weekly rate nudge ([ada7176](https://github.com/okkes/munnimok/commit/ada71766c6ebedd9c2e2c0730e568131ee0f6207))
* **debts:** the recurring form's Debt kind hands off into debt creation ([339fe96](https://github.com/okkes/munnimok/commit/339fe964579899976e391f94ba148b8837cd8bf1))
* **recurring:** recurring costs own a category and re-file their transactions ([a970dc4](https://github.com/okkes/munnimok/commit/a970dc4d191e3e00b75ee335ae03a8f0f1ce2470))
* **recurring:** the category lock reaches review, detail and linking ([e5abce6](https://github.com/okkes/munnimok/commit/e5abce6a7fb1227b5a2f6fe603be96789e8f6062))
* **tx:** full account setup door in the transfer counterparty picker ([2910aa0](https://github.com/okkes/munnimok/commit/2910aa044038495716f9e4b7b3743c2cd1d7135d))


### 🐞 Bug Fixes

* **accounts:** import preview matches manual accounts again + e2e follows the space door ([3e66b7a](https://github.com/okkes/munnimok/commit/3e66b7a64d94b30b52f2a96c28c04530e57ea7f7))
* **mina:** onboarding-kill dormancy, cleanup rework, rounded instant shade ([172aff0](https://github.com/okkes/munnimok/commit/172aff029af7c389c6637d5322e1f9019c7db175))
* **sonar:** unnest diagnose template literals, cover the probe path ([115c8ab](https://github.com/okkes/munnimok/commit/115c8aba7930f9f7b8360b5af7c574efa6c284f9))

## [2.25.0](https://github.com/okkes/munnimok/compare/v2.24.0...v2.25.0) (2026-07-28)


### ⚠ BREAKING CHANGES

* **ui:** replace vaul with react-modal-sheet as the sheet engine

### ✨ Features

* **mina:** design pass from the first device run -- glow, travel, no overlap ([142901d](https://github.com/okkes/munnimok/commit/142901d5cd7f7011775407457fd6ba64e9060b74))
* **mina:** retire the welcome tour, help-index replay, Mina test suite ([523d6a0](https://github.com/okkes/munnimok/commit/523d6a036d07e5f5a883abba14833a9769c0d7cd))
* **mina:** tutorial engine + no-space first-run (M1-M4 core) ([e48abbe](https://github.com/okkes/munnimok/commit/e48abbe9929a319db5918774b4da61d1ac1c9755))
* **tx,review,ui:** device-run batch 3 -- reimb link screen, iOS fixes, invariants ([2665019](https://github.com/okkes/munnimok/commit/2665019f6dac779a4d942fcd5b235055c75eb971))
* **tx:** simplified kinds -- standard / transfer / adjustment ([bb405d9](https://github.com/okkes/munnimok/commit/bb405d9414edd9937bbf5536c2e6a4f2d3b7569b))


### 🐞 Bug Fixes

* **deps:** update android minor & patch ([#104](https://github.com/okkes/munnimok/issues/104)) ([e5a53d3](https://github.com/okkes/munnimok/commit/e5a53d35f7061cc552369f06aeafa6a8e9fd294c))
* **mina,review,ui:** quick batch 4 + v2.25.0 what's new ([88a7dfc](https://github.com/okkes/munnimok/commit/88a7dfc0e4d6afd3ca0df0eb567017e7cc27c205))
* **mina,tx,ui:** second device-run batch -- resume, act race, reimburse rules ([85ea92f](https://github.com/okkes/munnimok/commit/85ea92fbb67574dd72a6c100e363aee1f63bb573))
* **mina:** publish the space-name suggestion synchronously ([29c5d50](https://github.com/okkes/munnimok/commit/29c5d509fe145c4285fd03a7b3185f0270b9fea6))
* **mina:** re-entrant bootstrap ambush + e2e passage through the tutorial ([eb3aaf1](https://github.com/okkes/munnimok/commit/eb3aaf15c3d2fe3966cc92beba797464c6a8475f))
* **mina:** teach space switching from Home, not the manage screen ([0200f5c](https://github.com/okkes/munnimok/commit/0200f5c1854bebd0168d61ccbeca5d52c3819ae5))
* **sync,ui:** import purge race (DATA LOSS) + sheet/dialog structural fixes ([cd1ea66](https://github.com/okkes/munnimok/commit/cd1ea665ac0a400c7a316c673784fa5819cd5e0f))
* **ui:** open sheets to their full height on iOS (WebKit flex basis) ([e195ad3](https://github.com/okkes/munnimok/commit/e195ad3ae22f0c4749a4d2a611c99e95ba500cbd))
* **ui:** open sheets to their full height on iOS (WebKit flex collapse) ([0637e43](https://github.com/okkes/munnimok/commit/0637e43b7a02013f8d81fd3523f08234ffad6839))


### 🧹 Chores

* pin the next release to 2.25.0 ([e45a8ca](https://github.com/okkes/munnimok/commit/e45a8ca5e9dbbe44ea136518e1bfa8efe37fb341))


### ♻️ Refactoring

* **ui:** replace vaul with react-modal-sheet as the sheet engine ([c74ddfb](https://github.com/okkes/munnimok/commit/c74ddfb503ae71bed82fe834877dba2d401d118e))

## [2.24.0](https://github.com/okkes/munnimok/compare/v2.23.0...v2.24.0) (2026-07-25)


### ✨ Features

* **accounts:** import batches with uploader attribution + per-batch rollback; master plan ledger ([7fc627d](https://github.com/okkes/munnimok/commit/7fc627d537b05f2fa8956f29616ded403298b60c))
* **accounts:** imported-vs-linked reconciliation -- the connection is the truth ([c71d52a](https://github.com/okkes/munnimok/commit/c71d52ac57ef6c1b87846a6dcf2d49b096f0a618))
* **accounts:** say where imported data ENDS, not just when it arrived ([025ea77](https://github.com/okkes/munnimok/commit/025ea7729df3886927a65ecd2d371e8bc7537752))
* **activity:** complete the space history — every user mutation logs ([2b8cf13](https://github.com/okkes/munnimok/commit/2b8cf1363e159f4ec5614c9117f3d609a14268d7))
* **cats:** locked reimbursement tree -- step 1 of the reimbursement redesign ([e34fbf3](https://github.com/okkes/munnimok/commit/e34fbf36525aff22623fcd24fa6a23b04e6f6a96))
* **cats:** restore the pre-replacement drag-to-move design ([83573a7](https://github.com/okkes/munnimok/commit/83573a7f6ad0d431fef83b97a0b1720b22bd7fac))
* **devices:** logged-in devices -- see, rename, remotely disconnect (wipe) ([f42e361](https://github.com/okkes/munnimok/commit/f42e361b632b2f7782b33ab35229b4e65f17883a))
* **help:** guided welcome walkthrough -- real screens, real writes, act-steps ([0c6082b](https://github.com/okkes/munnimok/commit/0c6082bfa9148883eed93c9512b631b00d4a51c8))
* **reimburse:** keep the locked tree out of budget/trends pickers; guide mentions the redesign ([31c0c85](https://github.com/okkes/munnimok/commit/31c0c85e05c93db189a9edf510aed502962e1189))
* **reimburse:** settled value becomes an explicit `reimbursed` slice -- redesign steps 2-5 ([cae1e64](https://github.com/okkes/munnimok/commit/cae1e642d9b932638ecdd0b103831a0e163d6803))
* **sheets:** gesture plan phases A+B + desktop grow-from-source dialog ([2ee94a8](https://github.com/okkes/munnimok/commit/2ee94a8469ebd58d4b195db8f1161e516ed3f588))
* **statements:** PayPal activity-export importer + speak-up apply cycles ([fe7f697](https://github.com/okkes/munnimok/commit/fe7f697c61e4c9b56f0289eb9f49ac75243f745b))
* **sync:** client-server version handshake -- refuse to sync across a contract mismatch ([6730d88](https://github.com/okkes/munnimok/commit/6730d8860da708e41d7dcc51d1d5904bee1aa1dd))
* **ui:** edge-swipe back, drag-linked sheet zoom, sticky sheet drags, animated overview bar ([d5229a1](https://github.com/okkes/munnimok/commit/d5229a13cf0ce256449fb79304c98df8a8ff8bd4))


### 🐞 Bug Fixes

* **api,accounts:** attach raced its check-then-insert; import button now guards double-taps ([2762eb4](https://github.com/okkes/munnimok/commit/2762eb42e4333d2efb0127c4054f5cf73bffbb77))
* **api,app:** import failures root-caused + feedback batch ([db43afb](https://github.com/okkes/munnimok/commit/db43afbcdd80f8cc37d71f724c8e9f40f1922e75))
* **api:** explicit ordinal already-lowercase check (CA1862) ([ae41131](https://github.com/okkes/munnimok/commit/ae411317a7c1cde497f40f57ed09a4fb2e7c2a91))
* **app:** hoist the device-revoked wipe handler (S2004 nesting) ([8a4fbaa](https://github.com/okkes/munnimok/commit/8a4fbaa55fe9e10dbefd6460d5b3afac4568694a))
* **deploy,sheets:** staging stamp used master SHA; restore the touch guard our keyboard fix disabled ([ad4e5df](https://github.com/okkes/munnimok/commit/ad4e5dfe7a6d9dfb346eb6ba8ac0d8693ca681ee))
* **deploy:** stamp NAS bundles with the image-building commit, not the default-branch tip ([#100](https://github.com/okkes/munnimok/issues/100)) ([66d997c](https://github.com/okkes/munnimok/commit/66d997cf1ade9051a08a80ace306dedbb9e6cfab))
* **tests:** valid AccountSource in batch-rollback seed ([b7cc306](https://github.com/okkes/munnimok/commit/b7cc30616f0742f92cb81ec050a8cb973a1446bb))

## [2.23.0](https://github.com/okkes/munnimok/compare/v2.22.0...v2.23.0) (2026-07-24)


### ✨ Features

* **recurring:** the amount is the user's — drift becomes a one-tap recommendation ([508f32c](https://github.com/okkes/munnimok/commit/508f32ce609b2c73e4d0a70c1db2256396398d07))
* **tx:** quick-add prefill + reliable auto-link; multi-file imports; patient e2e onboarding wait ([18008b1](https://github.com/okkes/munnimok/commit/18008b1958389a9cd8bae449204c600df9efd6c0))


### 🐞 Bug Fixes

* **e2e:** 240s budgets for every multi-user spec — cold-stack double onboarding outlives 120s ([345437c](https://github.com/okkes/munnimok/commit/345437c01df75f775d83c6a724625823eed1a0d9))
* **e2e:** deterministic onboarding wait in the shared base() helper ([4cebab8](https://github.com/okkes/munnimok/commit/4cebab82e740310d88b2c31b29ec44a3e4cd63e0))
* **e2e:** fill-until-armed onboarding passage — a fill racing first hydration under CPU starvation left the field empty and the click waiting forever ([7856876](https://github.com/okkes/munnimok/commit/7856876e33409a7436fb75d90dc109695a2c0a2f))
* **e2e:** race onboarding vs home in base() — cold-start first paint outlived the 3s guess ([4ecb2d7](https://github.com/okkes/munnimok/commit/4ecb2d77b73946ecc088c4a46c7cb26bcf8c563f))
* **e2e:** the onboarding race keyed on the WRONG signal — tab bar lives outside DataProvider ([5f1d223](https://github.com/okkes/munnimok/commit/5f1d223050657a639e22c28af92670ab3423cfa2))
* **perf:** one shared display-currency lens (per-row hooks melted sync-time perf); iOS uploads always run, daily cap degrades to a warning ([92dfe03](https://github.com/okkes/munnimok/commit/92dfe037ba835cd5d29a2f331b4c9d09c42338c2))

## [2.22.0](https://github.com/okkes/munnimok/compare/v2.21.0...v2.22.0) (2026-07-24)


### ✨ Features

* **accounts:** AE1+AE3 — the one intent-routed Add-account chooser everywhere ([cc31645](https://github.com/okkes/munnimok/commit/cc3164568ba2039d292d13c026d0b61032e065d6))
* **accounts:** three account tiers — manual tx only on manual accounts, space-scoped creation, provenance labels ([41ae1da](https://github.com/okkes/munnimok/commit/41ae1daed57d76f7a0f30f0a85fa3cc88feafe15))
* activity history prunes 200 rows or 90 days; onboarding country defaults from IP for signed-in users ([81e8cc0](https://github.com/okkes/munnimok/commit/81e8cc00bc99769125366d406fa8726ff63c913a))
* **activity:** per-space action history — last 200 who-did-what rows in the bell ([b272309](https://github.com/okkes/munnimok/commit/b2723096b76ba9484e48e19782ed06472906da92))
* **auth:** go-offline always deletes server data (login survives), remote-wipe for other devices; danger zone moves to profile ([5200588](https://github.com/okkes/munnimok/commit/52005886c3cf3b0bd46f1b19ebf51889f320c13d))
* **auth:** offline profile can be deleted — data, lock config and registry, danger-confirmed ([08673c5](https://github.com/okkes/munnimok/commit/08673c57d2355950034d0002819662e19d03b4f3))
* **auth:** online → offline conversion — identity rebind, consent screen, manual-tier flip (OO1-OO4) ([9031409](https://github.com/okkes/munnimok/commit/903140923c6fd743ebdc1ded2c4a718478661fc1))
* **cats:** drag-to-move restored — custom subs drag onto another main with ghost + target highlight ([f94d4eb](https://github.com/okkes/munnimok/commit/f94d4eb385fb2562b17b5fa8e43f00e2584dbdd3))
* **currency:** CD4 — lens across all money surfaces + band quick toggle; AE2 attach offer; AE4 vocabulary ([2551bf5](https://github.com/okkes/munnimok/commit/2551bf526cdb572f671cf09014d6238a814831db))
* **currency:** display-currency lens — ECB rates, user-level preference, ≈ everywhere it converts ([eaaf1f1](https://github.com/okkes/munnimok/commit/eaaf1f1a53ab7a13dc818889cc1238073cc644b7))
* **encryption:** E3a cipher proof + verify probe, E3b encrypted-by-default for fresh native installs ([0db689b](https://github.com/okkes/munnimok/commit/0db689b5945249c05fb1e957ef191ee8eeb17f3c))
* **encryption:** E4 — SQLCipher always-on for native, Dexie copy-migration; Sonar hotspots resolved; green see-all ([59099b1](https://github.com/okkes/munnimok/commit/59099b1ae86e0509c59d26921f0509902ccd30a6))
* **help:** space-accounts tutorial — three account tiers, slides + live walkthrough ([06c0bc8](https://github.com/okkes/munnimok/commit/06c0bc8c2bf8711e37a09fd3c9154191ab740c87))
* **import:** ING exports fully supported — bilingual, all five shapes, balance files, format picker ([44b8046](https://github.com/okkes/munnimok/commit/44b80460b444c7609e26ac16c1c77c2c0b2b121a))
* **infra:** domain as secret, Logto social connectors as code, baby-steps README, secrets-access plan ([7ed091d](https://github.com/okkes/munnimok/commit/7ed091d6945565f164f9e34a451e45f9f7f9ef7b))
* **infra:** DSM v7 auth with SynoToken; cert automation settles on acme.sh synology_dsm hook ([d501761](https://github.com/okkes/munnimok/commit/d5017615eb76d8f5f5ff8538024b03d50f587be8))
* **infra:** IaC runs in GitHub Actions + DSM reverse proxy as code ([e4152d0](https://github.com/okkes/munnimok/commit/e4152d04537cc9ad34bbf4f1495f33fe98ebb66c))
* **infra:** Logto sign-in screen branded as code — munni logo + brand color ([afdbce1](https://github.com/okkes/munnimok/commit/afdbce13ca5d86adc24ce721e56e9bb0be74333e))
* offline two-step screens + single profile, activity actor names, detach-loss warning, account currency pick ([b88ab09](https://github.com/okkes/munnimok/commit/b88ab09ead9c870767aeea3f736775603db13bc8))
* **onboarding:** one first-run setup for online AND offline — profile, language, country of use, avatar, lock ([126cfcd](https://github.com/okkes/munnimok/commit/126cfcd05a436a849dcfb4c77f2fb430d6ab4cf6))
* **settings:** restructure settings — space card header, profile to global, period/currency/history as own settings ([986f185](https://github.com/okkes/munnimok/commit/986f1854031396ebe8da233b1cbba7327aebbabc))
* **tx:** manual add uses the SAME unified category editor as review ([f06cc66](https://github.com/okkes/munnimok/commit/f06cc662b5e26ab76e0634e96e4615c31229cb45))
* **ui:** offline country-flag icons for language and country fields ([a1029e3](https://github.com/okkes/munnimok/commit/a1029e3513f76d277e3547d02e3a8624cdec8b6c))
* **ui:** stacked sheets step down in height, recede releases instantly, category Save is sticky ([7c3e374](https://github.com/okkes/munnimok/commit/7c3e37404e55ebb2af32559d2ee8418d419a6aa8))


### 🐞 Bug Fixes

* **ci:** commit the workspace lockfile for flag-icons ([9ce2126](https://github.com/okkes/munnimok/commit/9ce21264e773b36802435dc2717121c638024e46))
* **ci:** iOS uploads only from master/dispatch (Apple daily cap); self-heal the NAS apply lock ([a3be74e](https://github.com/okkes/munnimok/commit/a3be74eeccfcbf94ebd0e0b30baadcfee084a4a3))
* **db:** serialize SQL transactions — SQLCipher choked on concurrent Repo writes ([2555ff4](https://github.com/okkes/munnimok/commit/2555ff4ddc272b064d2a88b5f24b408443ab4cf5))
* **e2e:** align gallery specs with danger sheets, rich demo and onboarding lock; feat(auth): offline intro is a full screen ([dae10da](https://github.com/okkes/munnimok/commit/dae10da4360cf2fa3133e0c478d8dfd1abfdfb1d))
* **e2e:** base() completes the non-skippable onboarding for fresh users ([3d9f53c](https://github.com/okkes/munnimok/commit/3d9f53c2795763d0df95165e80889ece6710ebca))
* **platform:** universal-link handling drops the hardcoded host pin ([2313bbd](https://github.com/okkes/munnimok/commit/2313bbd37473dc888b3793a02c72a7bab9ae8700))
* **platform:** universal-link hosts derive from publicOrigin — foreign hosts still refused ([5cdde04](https://github.com/okkes/munnimok/commit/5cdde04483d885c1078aec148b36c26c9d5feff3))
* **review:** split editor seeds the draft category, rows removable in review, bulk skips skipped, main+sub shown; feat(cats): soft-drinks sub + Other-income rename ([6f70318](https://github.com/okkes/munnimok/commit/6f70318380912ad23d8ba12e2fb060ac23a7011b))
* **sync:** quarantine 400-rejected ops instead of wedging the space ([8fe004a](https://github.com/okkes/munnimok/commit/8fe004af19f78e51197d39ee1e75a588364e9630))
* **tests:** CategoryPicker suite follows the unified editor; add-form picker filters by direction only ([7da1351](https://github.com/okkes/munnimok/commit/7da1351915d665f3fddbf38c13ef206bc8fde333))
* **ui:** sheets show stack depth and stop Safari paint glitches on grown content ([0a2f938](https://github.com/okkes/munnimok/commit/0a2f938c30c5c6209323b21ce69049856835b9fe))

## [2.21.0](https://github.com/okkes/munnimok/compare/v2.20.1...v2.21.0) (2026-07-22)


### ✨ Features

* **accounts:** delete connected accounts with a revoke-mine-only cascade ([12b7666](https://github.com/okkes/munnimok/commit/12b7666e8cfbbe35892df71fd6473054fb36ec1a))
* **accounts:** per-space attach/detach with start date, last-sync + reconnect hint ([a3fb35c](https://github.com/okkes/munnimok/commit/a3fb35c7f1a098ba839e49f541d2bab7a3178435))
* **demo:** six months of coherent history + a bulk-review pile ([1e99f19](https://github.com/okkes/munnimok/commit/1e99f19f9f86774b98c6a310a1da0bbbe85ea97a))
* **icons:** local icon segment leads and survives online results ([a5a98c3](https://github.com/okkes/munnimok/commit/a5a98c30cc1594946a01185464066b0f8e564de4))
* **receipts:** R9 — admin-curated store merchant patterns feed the matcher ([dc64dce](https://github.com/okkes/munnimok/commit/dc64dcec89d6d3b9c3d220016d9d409c6ecf8345))
* **receipts:** v3 foundation — instance connections, global store feed, snapshot links ([a919b71](https://github.com/okkes/munnimok/commit/a919b71b59dad7d179e6f2f084a52aa2543a8793))
* **receipts:** v3 migration + receipts screen filters + one attach flow ([5f5e77b](https://github.com/okkes/munnimok/commit/5f5e77b75efd6afbd3a14367343bdbd26aba4847))
* **review:** counterparty and type join the category editor ([8cab5e7](https://github.com/okkes/munnimok/commit/8cab5e7d48feb6edb862a4cb74a42aee372db45c))
* **settings:** three-state appearance control; counterparty label ([8d8cca4](https://github.com/okkes/munnimok/commit/8d8cca419b1cc0ff2039abe1ac5a518a4280b705))
* **tx:** live manual balances, guarded split editor, no-account flow, Bank-linked label ([35b33a6](https://github.com/okkes/munnimok/commit/35b33a6fe2d9903c5b23bdccd710231c60b3ce61))
* **ux:** budget period bars + filters + days-left, drag-reorder customize sheets, store-sync explainer ([3f3259c](https://github.com/okkes/munnimok/commit/3f3259c27598465b08e81642635a17fd73efb169))
* **ux:** direct counter/type pickers on detail, aligned danger sheets, tour and label fixes ([7ea266e](https://github.com/okkes/munnimok/commit/7ea266e0a1ed0c6b0a2f8aae3d885d7be1352018))
* **ux:** drag v2 with ghost + slide animation (arrows retired); days-to-reset on Home and budgets list ([3061daf](https://github.com/okkes/munnimok/commit/3061dafdaaa7caa3a76d7f4a67ebd1ea429ec95f))


### 🐞 Bug Fixes

* **accounts:** icon picks show live in AttachSheet; bank sync no longer clobbers renames ([1ccca00](https://github.com/okkes/munnimok/commit/1ccca000023bd21d379a79347a6b5f1587228e67))
* **demo:** pin the MEI money cluster out of the current month ([fa13c3b](https://github.com/okkes/munnimok/commit/fa13c3b0835820a1b8734aa8d49fe96838fd967c))
* **deploy:** munni dev Play signing key in assetlinks; stale apply locks self-heal ([d237357](https://github.com/okkes/munnimok/commit/d237357e9d40b3958a0ec04ae590ebc49d4eb7be))
* **native:** hosted /native-auth bounce follows the channel scheme; review card sheds duplicate rows ([3171020](https://github.com/okkes/munnimok/commit/3171020b0cccffe0d093afa63756bc058e9441be))
* **native:** one universal-link domain per channel — dev logins stop opening prod ([e2ee3c0](https://github.com/okkes/munnimok/commit/e2ee3c0e72f08f95a89dfbc4bbbc53f84512bbb1))
* **ui:** release stuck press state after long-press context menu ([b9488aa](https://github.com/okkes/munnimok/commit/b9488aa481b78b34a5f420f8849fa9570361ebf6))
* **ux:** encrypted-store re-enable, lang popover dismiss, unique private names, onboarding lock step ([0245944](https://github.com/okkes/munnimok/commit/02459443fe53ddbe62987d77f1ff4a0d331f3e2d))

## [2.20.1](https://github.com/okkes/munnimok/compare/v2.20.0...v2.20.1) (2026-07-19)


### 🐞 Bug Fixes

* **sync:** unclog poisoned outboxes — accept topics + composite ids, chunk pushes, isolate space failures ([ac1e59c](https://github.com/okkes/munnimok/commit/ac1e59cd579ac94a07a73a3393e1ee74af1f2167))

## [2.20.0](https://github.com/okkes/munnimok/compare/v2.19.1...v2.20.0) (2026-07-19)


### ✨ Features

* **app:** recurring set-asides + allocation topics, admin facelift, PSD2 architecture dossier ([5aa16d4](https://github.com/okkes/munnimok/commit/5aa16d4d6e5bafaa1c8b7cecabe086a933fa00d0))

## [2.19.1](https://github.com/okkes/munnimok/compare/v2.19.0...v2.19.1) (2026-07-19)


### 🐞 Bug Fixes

* **auth:** stay signed in across app updates ([1768c75](https://github.com/okkes/munnimok/commit/1768c75971c8d10430c0280b26284e3604d21369))

## [2.19.0](https://github.com/okkes/munnimok/compare/v2.18.1...v2.19.0) (2026-07-19)


### ✨ Features

* **app:** split editor says Done, removing a member asks first ([94337ab](https://github.com/okkes/munnimok/commit/94337abe1fbe33e213bb1f5ec34c19c82460813b))

## [2.18.1](https://github.com/okkes/munnimok/compare/v2.18.0...v2.18.1) (2026-07-19)


### 🐞 Bug Fixes

* **app:** family-account consent safety, staging keeps the shared identity, FCM errors name themselves ([55457cb](https://github.com/okkes/munnimok/commit/55457cbb087e9a041945eae11658556adcca7b35))

## [2.18.0](https://github.com/okkes/munnimok/compare/v2.17.0...v2.18.0) (2026-07-19)


### ✨ Features

* **app:** left-space cleanup, duplicate-consent convergence, diagnosis names the bound consent ([6ba5c7a](https://github.com/okkes/munnimok/commit/6ba5c7a80cd0eff2f4f42765ff67b7cc539c6010))

## [2.17.0](https://github.com/okkes/munnimok/compare/v2.16.0...v2.17.0) (2026-07-18)


### ✨ Features

* **app:** revive the service worker, visible native pushes, steadier sheets and review ([8a5505a](https://github.com/okkes/munnimok/commit/8a5505ab76714d1e79384450bce2d3179fc05125))

## [2.16.0](https://github.com/okkes/munnimok/compare/v2.15.0...v2.16.0) (2026-07-18)


### ✨ Features

* **app:** quota-proof bank linking with consent healer, token single-flight, goal covers ([29da0fb](https://github.com/okkes/munnimok/commit/29da0fb0e20740d16fb5e601f51c804e7bd045f7))

## [2.15.0](https://github.com/okkes/munnimok/compare/v2.14.0...v2.15.0) (2026-07-18)


### ✨ Features

* **app:** goal pictures, admin sync-chain diagnosis, event date-input fix, TestFlight update link ([e8cbfb0](https://github.com/okkes/munnimok/commit/e8cbfb077a59a86af6c188b899375d698155873e))

## [2.14.0](https://github.com/okkes/munnimok/compare/v2.13.1...v2.14.0) (2026-07-18)


### ✨ Features

* **review:** the review workbench — every decision editable on a compact card, with create-and-return flow ([95dd4bf](https://github.com/okkes/munnimok/commit/95dd4bf0cc3b4cd9d658160c75bb5e6573aaa89f))

## [2.13.1](https://github.com/okkes/munnimok/compare/v2.13.0...v2.13.1) (2026-07-18)


### 🐞 Bug Fixes

* **banking:** relay Enable Banking's own error text; rename sheet stays on screen under the iOS keyboard ([6198af9](https://github.com/okkes/munnimok/commit/6198af9f3cd7d4da98314a695b6150ce7d79eb9a))

## [2.13.0](https://github.com/okkes/munnimok/compare/v2.12.2...v2.13.0) (2026-07-18)


### ✨ Features

* **app:** universal links + detail/categories polish ([b857dbe](https://github.com/okkes/munnimok/commit/b857dbe0759cb4b200783275201038fa812108bc))

## [2.12.2](https://github.com/okkes/munnimok/compare/v2.12.1...v2.12.2) (2026-07-18)


### 🐞 Bug Fixes

* **banking:** EnableBanking signing key survives its transient client; profile avatar survives reinstall ([64e98d9](https://github.com/okkes/munnimok/commit/64e98d9242e92b1142fa9409232afd78e2164997))

## [2.12.1](https://github.com/okkes/munnimok/compare/v2.12.0...v2.12.1) (2026-07-18)


### 🐞 Bug Fixes

* **auth:** self-heal the password-change sign-in loop ([a1f2114](https://github.com/okkes/munnimok/commit/a1f2114f8a91dca4f113965d6f1ba9cb2b5b2a60))
* **observability:** institutions failures self-diagnose; sync stops reporting identity states ([e0b49f9](https://github.com/okkes/munnimok/commit/e0b49f96cfa88fa9ab09c188a22a02b2ab76dfb0))

## [2.12.0](https://github.com/okkes/munnimok/compare/v2.11.0...v2.12.0) (2026-07-18)


### ✨ Features

* **app:** observability + transaction-detail batch — GC complete idempotency, API Sentry, title renames with memory ([7172b4c](https://github.com/okkes/munnimok/commit/7172b4c5ffa63f2d933d74f2379af1f0825d362f))

## [2.11.0](https://github.com/okkes/munnimok/compare/v2.10.0...v2.11.0) (2026-07-18)


### ✨ Features

* **app:** motion + control batch — animated folds and panes, uncategorized gate, vendored bank logos ([d8d1d50](https://github.com/okkes/munnimok/commit/d8d1d5089cb2a151d1a3fb7e74b9b850e14bffa7))

## [2.10.0](https://github.com/okkes/munnimok/compare/v2.9.0...v2.10.0) (2026-07-18)


### ✨ Features

* **app:** reported-bugs batch, part 2 — review deck + detail control ([63a7b9b](https://github.com/okkes/munnimok/commit/63a7b9b8b91c7250844ec82c96471c31ae3d58d4))


### 🐞 Bug Fixes

* **app:** the reported-bugs batch, part 1 ([a6e540a](https://github.com/okkes/munnimok/commit/a6e540a2d6db1ba467442b669abc35c1017b1143))

## [2.9.0](https://github.com/okkes/munnimok/compare/v2.8.0...v2.9.0) (2026-07-17)


### ✨ Features

* **shopsync:** E2EE store-connection sync — SC1-SC3 complete ([eb3cdc7](https://github.com/okkes/munnimok/commit/eb3cdc7a811897a29833143b3f35f3e2cd424c5b))


### 🐞 Bug Fixes

* **native:** flows return to the app — GC consent, sign-out, encrypted-store safety ([4790a03](https://github.com/okkes/munnimok/commit/4790a03549bfbda2152a3e5243cdeb778dd267ac))

## [2.8.0](https://github.com/okkes/munnimok/compare/v2.7.0...v2.8.0) (2026-07-17)


### ✨ Features

* **paypal:** PP1 — funding debits become transfers, purchases count once ([c22cbb2](https://github.com/okkes/munnimok/commit/c22cbb2e208ef6cd7eeac82155da399e1eaf0b20))

## [2.7.0](https://github.com/okkes/munnimok/compare/v2.6.0...v2.7.0) (2026-07-17)


### ✨ Features

* **admin:** AC2 — the catalog editor ([2a82e91](https://github.com/okkes/munnimok/commit/2a82e912e718e701c744341b951c97ccfdf1dda5))
* **catalog:** AC3 — tombstone detach on devices + baked offline baseline ([147e554](https://github.com/okkes/munnimok/commit/147e554df526a16f0803981d6c237c2fa641b81a))

## [2.6.0](https://github.com/okkes/munnimok/compare/v2.5.0...v2.6.0) (2026-07-17)


### ✨ Features

* **ux:** calm categories, honest desktop, visible demo — the review batch ([9207d90](https://github.com/okkes/munnimok/commit/9207d902ea6e218dc5cd344e61364684ad9a7269))


### 🐞 Bug Fixes

* **deploy:** always capture logto logs in the status dump ([a065355](https://github.com/okkes/munnimok/commit/a065355caade9dfb05ec18fc815ab30288a832d8))
* **deploy:** restore against the REAL postgres 18, verify before the marker ([77a133b](https://github.com/okkes/munnimok/commit/77a133b0ae054f20a1a9012df6485206d8fb84f3))
* **deploy:** restore postgres 18 BEFORE dependents boot; redo raced migrations ([1f1a692](https://github.com/okkes/munnimok/commit/1f1a6924b54157d86c92b8fe4c0b20f1a5016e96))
* **deploy:** run logto alterations BEFORE the seed (restored 1.24 schema) ([9c8cc9a](https://github.com/okkes/munnimok/commit/9c8cc9aa219131d7c2278deb8158329921200991))

## [2.5.0](https://github.com/okkes/munnimok/compare/v2.4.0...v2.5.0) (2026-07-17)


### ✨ Features

* **catalog:** AC1 — operator-published catalog document, end to end ([7c59406](https://github.com/okkes/munnimok/commit/7c59406764dc8f636167df4f879c56efb7ca1f60))


### 🐞 Bug Fixes

* **catalog:** published keyword rules merge in front of the bundled set ([eabeb97](https://github.com/okkes/munnimok/commit/eabeb97302c3f452be34548c68e1ea28fb3fb656))

## [2.4.0](https://github.com/okkes/munnimok/compare/v2.3.0...v2.4.0) (2026-07-17)


### ✨ Features

* **deploy:** logto 1.41 + postgres 18 with a self-migrating update path ([5a340f8](https://github.com/okkes/munnimok/commit/5a340f88b358248e0ccb972c3a1e790bc300c1c7))
* **tx+acct:** manual-transaction upgrades, account identity controls, clean native sign-out ([ed8d495](https://github.com/okkes/munnimok/commit/ed8d4950fa62bc4a969e404d6c5803fcfe43749d))

## [2.3.0](https://github.com/okkes/munnimok/compare/v2.2.0...v2.3.0) (2026-07-17)


### ✨ Features

* **db:** E2 — SQLCipher store live behind the native dev flag ([dcd8e1f](https://github.com/okkes/munnimok/commit/dcd8e1f280ac55c05e42f54cbbe2d75d359adb9a))


### 🐞 Bug Fixes

* **deploy:** pin logto's self-fetch to the host gateway (admin console 403) ([b86ad72](https://github.com/okkes/munnimok/commit/b86ad72a28ead8459311b8c1b2ce643bbcf51541))
* **push:** guard the webview's phantom serviceWorker; drop pure network noise from telemetry ([7bea6eb](https://github.com/okkes/munnimok/commit/7bea6eb76d21338148f38dfc9c5e1d55d33d7235))

## [2.2.0](https://github.com/okkes/munnimok/compare/v2.1.0...v2.2.0) (2026-07-17)


### ✨ Features

* **db:** E2 groundwork — SQL storage backend with backend-parity suite ([837de4f](https://github.com/okkes/munnimok/commit/837de4f2cdaa3e392832e5f5a64eb56ea81d41cf))


### 🐞 Bug Fixes

* **deps:** commit the workspace lockfile for the sql.js/dexie-react-hooks swap ([0a9f9d7](https://github.com/okkes/munnimok/commit/0a9f9d72476bc04b3b3229ac9c41ff1c96b90a63))
* **review:** reset the fresh-card state during render, not in a late effect ([a2dbf0e](https://github.com/okkes/munnimok/commit/a2dbf0e9de429dcffb0e1ae97b89a4fe83d85764))

## [2.1.0](https://github.com/okkes/munnimok/compare/v2.0.0...v2.1.0) (2026-07-17)


### ✨ Features

* **review+tx:** the recovered redesign batch — type-first card, one editor, richer bulk, detail bulk-apply ([e73d057](https://github.com/okkes/munnimok/commit/e73d0570a9150ea3f4f6be20bda5125680185b17))

## [2.0.0](https://github.com/okkes/munnimok/compare/v1.24.0...v2.0.0) (2026-07-17)


### ⚠ BREAKING CHANGES

* **deps:** Capacitor 8 across the shells + valkey 9

### ✨ Features

* **review:** one category editor + transactions-style bulk sheet (user redesign) ([0caeba7](https://github.com/okkes/munnimok/commit/0caeba7c40b737fee6c6896b85c7f1b7e0a55196))
* **tx+cats:** remarks batch 2 — editable counterparty + retro-linking, category naming rules, fixes ([f453d43](https://github.com/okkes/munnimok/commit/f453d435ec3a51176ed8106ba769708a6310672e))


### 🐞 Bug Fixes

* **native:** minSdk 24 — Capacitor 8's camera library floor (Android 7) ([52eebdb](https://github.com/okkes/munnimok/commit/52eebdb279d9577ed94e5fda0b789e32a0b42950))


### 🧹 Chores

* **deps:** Capacitor 8 across the shells + valkey 9 ([1c80083](https://github.com/okkes/munnimok/commit/1c80083e58b398c4339c89591a3ddfc431afeb1f))

## [1.24.0](https://github.com/okkes/munnimok/compare/v1.23.0...v1.24.0) (2026-07-16)


### ✨ Features

* **native:** §5 niceties — haptics, share-sheet exports, launcher shortcuts, push-tap routing ([0e9e026](https://github.com/okkes/munnimok/commit/0e9e026b2aa013aca00b1a8ddb3ca12995fa7435))


### 🐞 Bug Fixes

* **ci:** BSD base64 reads stdin only ([b39ac89](https://github.com/okkes/munnimok/commit/b39ac892c68e98a058b6df6c1c1a246861fae7d2))
* **ci:** clear existing Development certs before minting the persistent one ([691854b](https://github.com/okkes/munnimok/commit/691854b02e47a9bc1d1466d6be78f87045ad8188))
* **ci:** legacy PBE for the minted p12 — Apple's security tool can't read OpenSSL 3 defaults ([bd52009](https://github.com/okkes/munnimok/commit/bd52009f2dc9450474d67fe87dff06ceafe8efac))
* **ci:** mint the p12 on macOS and import-verify it in the same run ([a97bf41](https://github.com/okkes/munnimok/commit/a97bf41b587c8d648488cb461d9afa7c03960b7a))

## [1.23.0](https://github.com/okkes/munnimok/compare/v1.22.0...v1.23.0) (2026-07-16)


### ✨ Features

* **ui+review:** remarks batch — headers, splits placement, Home block, own-transfer detection ([550c9d0](https://github.com/okkes/munnimok/commit/550c9d0bf09582a21fb21d0e61760f011f4cabb6))

## [1.22.0](https://github.com/okkes/munnimok/compare/v1.21.0...v1.22.0) (2026-07-16)


### ✨ Features

* **native:** §1 biometrics — the OS Face ID / fingerprint prompt unlocks the app lock ([304a308](https://github.com/okkes/munnimok/commit/304a308f14c5e9e4ce1a2babd306f14911bb34c2))


### 🐞 Bug Fixes

* **build:** tolerate a missing patch-package in scoped installs ([073a99d](https://github.com/okkes/munnimok/commit/073a99d1e943a3b2ed43f8c0e1cfb34b30fe9016))
* **native:** patch the biometric plugin's gradle for AGP 9 ([10151ae](https://github.com/okkes/munnimok/commit/10151ae19ee53b9a9407a9bb1649359524891b68))

## [1.21.0](https://github.com/okkes/munnimok/compare/v1.20.0...v1.21.0) (2026-07-16)


### ✨ Features

* **splits:** SP5 — event link, auto-attach, event summary, settlement review chip ([1eda4dd](https://github.com/okkes/munnimok/commit/1eda4ddf127a13a6370eb8d6ff31b6f47b2e4797))

## [1.20.0](https://github.com/okkes/munnimok/compare/v1.19.0...v1.20.0) (2026-07-16)


### ✨ Features

* **splits:** SP4 — settle in one tap + owner-only close ([c45e34d](https://github.com/okkes/munnimok/commit/c45e34de8299ff53d4299e841c341f9b55ee1fb5))

## [1.19.0](https://github.com/okkes/munnimok/compare/v1.18.0...v1.19.0) (2026-07-16)


### ✨ Features

* **native:** real Firebase iOS config for app.munni.dev (staging push) ([6e297ec](https://github.com/okkes/munnimok/commit/6e297eccb8342fdfd2e120f299e82d2d0c3839a2))
* **splits:** SP3 — share-link invites, join screen, guest hardening + tour ([81a439e](https://github.com/okkes/munnimok/commit/81a439eb022060fc7e5235624d91b1f0fa01b156))

## [1.18.0](https://github.com/okkes/munnimok/compare/v1.17.0...v1.18.0) (2026-07-16)


### ✨ Features

* **native:** real Firebase iOS config for app.munni (push delivery) ([99fc1f2](https://github.com/okkes/munnimok/commit/99fc1f239cdddfeb1c7cdf31bf8c7d3e9d13b9cc))
* **splits:** SP1 — split sessions with membership-scoped ledger ([cd35ce7](https://github.com/okkes/munnimok/commit/cd35ce7632ff9c354d2a281f8943f52528970c5f))
* **splits:** SP2 — add expenses from your own transactions + share editor ([43ba5c5](https://github.com/okkes/munnimok/commit/43ba5c50030ec597b7900d514398d8229e402f54))


### 🐞 Bug Fixes

* **app:** local-first startup — never block a returning device on the network ([d5b0c35](https://github.com/okkes/munnimok/commit/d5b0c35c9662a0c9552926294e2352c58a18d16f))
* **native:** iOS push registration + staging icon + persistent signing cert ([cbc2794](https://github.com/okkes/munnimok/commit/cbc279466ace140a3bf57f5243ed36aada46559b))
* **ui:** snap the shell back when iOS keyboard focus-scroll displaces it ([a4062c1](https://github.com/okkes/munnimok/commit/a4062c150d3fd6ef51fbd8fc88288420193606b0))

## [1.17.0](https://github.com/okkes/munnimok/compare/v1.16.0...v1.17.0) (2026-07-16)


### ✨ Features

* **account:** full account deletion (design delivered) ([df1bd4e](https://github.com/okkes/munnimok/commit/df1bd4e54ca34d714cc3763e66c3e892bfbfd3e5))

## [1.16.0](https://github.com/okkes/munnimok/compare/v1.15.0...v1.16.0) (2026-07-16)


### ✨ Features

* **admin:** desktop console redesign - grants, quota, overview (AD1-3) ([fc99c33](https://github.com/okkes/munnimok/commit/fc99c3394151e052593aa30cddbf937d51f1e355))

## [1.15.0](https://github.com/okkes/munnimok/compare/v1.14.0...v1.15.0) (2026-07-16)


### ✨ Features

* **native:** update card, follow-device pickers, camera receipts, tx type row ([0ce591d](https://github.com/okkes/munnimok/commit/0ce591de027abdad705754714d0d89ad7e466e84))

## [1.14.0](https://github.com/okkes/munnimok/compare/v1.13.0...v1.14.0) (2026-07-16)


### ✨ Features

* **ux:** native post-logout deep link; bank-details block; What's New catch-up; splits + admin redesign docs ([4b6a8be](https://github.com/okkes/munnimok/commit/4b6a8befeacc01c1cb21ce6b381eb3e4a250450b))

## [1.13.0](https://github.com/okkes/munnimok/compare/v1.12.0...v1.13.0) (2026-07-15)


### ✨ Features

* **native:** SDK 36; i18n review fixes NL+TR; account-deletion plan ([6730028](https://github.com/okkes/munnimok/commit/6730028db3f1f096c95420a7113fd859ef5ac4ee))


### 🐞 Bug Fixes

* **ci:** prune iOS dev certs by keep-newest-3, not derived age ([c197c62](https://github.com/okkes/munnimok/commit/c197c627039086d4be2324d390750038b022d51c))
* **deploy:** allow native webview origins in the api CORS lists ([795e14b](https://github.com/okkes/munnimok/commit/795e14b40fd328e3b6f19b95a56db9698ab80a23))

## [1.12.0](https://github.com/okkes/munnimok/compare/v1.11.0...v1.12.0) (2026-07-15)


### ✨ Features

* **tx:** reimbursements physically rewrite category attribution; device language on first run ([d40513d](https://github.com/okkes/munnimok/commit/d40513d2ecddfa3d9de67547b5e0b6a26bd79150))

## [1.11.0](https://github.com/okkes/munnimok/compare/v1.10.0...v1.11.0) (2026-07-15)


### ✨ Features

* **native+ui:** staging Android unblocked; themed status bar; dev icon; split-aware rows; richer forecasts; review bulk sheet ([f2e34a3](https://github.com/okkes/munnimok/commit/f2e34a36dc01cb10f811f53e5681ab179644dc95))

## [1.10.0](https://github.com/okkes/munnimok/compare/v1.9.0...v1.10.0) (2026-07-15)


### ✨ Features

* **ui:** brand logos fill their tiles; auth callback failures show the error ([302b272](https://github.com/okkes/munnimok/commit/302b2723c40e32aad53afbafea7c1c167e80c403))

## [1.9.0](https://github.com/okkes/munnimok/compare/v1.8.1...v1.9.0) (2026-07-15)


### ✨ Features

* **ci:** NAS diag folder listing mode ([b19070d](https://github.com/okkes/munnimok/commit/b19070d8b278f55587900c84d3e6ac47ba3adfe6))
* **deploy:** NAS diagnostics without SSH (FileStation download + status dumps) ([b1c84cd](https://github.com/okkes/munnimok/commit/b1c84cd562da852aa1c7a7585d1bb4b6cc7afec9))


### 🐞 Bug Fixes

* **ci:** NAS diag paths derive from SYNOLOGY_PATH; detect HTML error pages ([2b70d14](https://github.com/okkes/munnimok/commit/2b70d14e96343d3883e4485090a8e68967d6f877))
* **deploy:** create the import-watch mount dir before compose up ([1d65508](https://github.com/okkes/munnimok/commit/1d655088d80b9d794bb007415ec7fef7aa72920a))
* **deploy:** failed updates retry next cycle (marker records success only) ([cb72a65](https://github.com/okkes/munnimok/commit/cb72a65e489bb92037d914b48ad19872c2743824))
* **deploy:** glitchtip migrate via manage.py; status dump survives up failure ([168fc26](https://github.com/okkes/munnimok/commit/168fc26efffcaafd969a3b9ef2b96badbf8013c3))

## [1.8.1](https://github.com/okkes/munnimok/compare/v1.8.0...v1.8.1) (2026-07-15)


### 🐞 Bug Fixes

* **deploy:** Synology upload _sid in query string; de-flake review expand assert ([90510b0](https://github.com/okkes/munnimok/commit/90510b0dc183684cbcb2e659bf8e8fd6f3c49778))
* **native:** revert test-patched google-services.json ([2db81f7](https://github.com/okkes/munnimok/commit/2db81f799aedf4640ad25061b7ccff87ab715e4e))

## [1.8.0](https://github.com/okkes/munnimok/compare/v1.7.0...v1.8.0) (2026-07-15)


### ✨ Features

* **native:** dedicated staging apps + templated NAS env + self-updating deploy scripts ([e4d46e0](https://github.com/okkes/munnimok/commit/e4d46e0033a1ec44a8ef1d011fd1412f33e70e4a))


### 🐞 Bug Fixes

* **ci:** patch iOS bundle id in pbxproj, not via xcodebuild arg ([4d9204c](https://github.com/okkes/munnimok/commit/4d9204c30798eb056088179eff15443cc5a9fa11))
* **ci:** pin iOS archive to the cloud-managed Apple Distribution cert ([17b0b30](https://github.com/okkes/munnimok/commit/17b0b30e194ac529ea9d6a31fd9661019e9aad1a))
* **ci:** prune CI-minted Apple Development certs before iOS archive ([2405418](https://github.com/okkes/munnimok/commit/240541877331f7e2f1e0be797ae05239b7b4f369))
* **deploy:** keep .env on the NAS only; staging channel; stop sourcing env file ([404a6a3](https://github.com/okkes/munnimok/commit/404a6a3dc5d1ecb32e3534fe63badf94f77a3fc6))

## [1.7.0](https://github.com/okkes/munnimok/compare/v1.6.0...v1.7.0) (2026-07-15)


### ✨ Features

* **demo:** rich date-relative profile for every feature ([83ddc0c](https://github.com/okkes/munnimok/commit/83ddc0c80994d548b4f50e818227de24e3cdfc79))
* **deploy:** GitHub → Synology auto-deploy over FileStation API (no SSH) ([ebdfa76](https://github.com/okkes/munnimok/commit/ebdfa7618999ac4b8cb4d70cf97b48c8196cfbc3))


### 🐞 Bug Fixes

* **native:** login redirect, no SW toast, FCM health flag, iOS archive dest ([2cc2587](https://github.com/okkes/munnimok/commit/2cc2587acf895c47d42e5d50d38e50759befa601))

## [1.6.0](https://github.com/okkes/munnimok/compare/v1.5.0...v1.6.0) (2026-07-15)


### ✨ Features

* **export:** CSV / JSON export of transactions (csv-export design) ([39cf224](https://github.com/okkes/munnimok/commit/39cf224d1df78d08a0e7e915fe839d6560ef22da))
* **help:** 1.6.0 notes; trends gallery + guide section; retire shipped designs ([83b2ddb](https://github.com/okkes/munnimok/commit/83b2ddb872482e9e1b55532378a82c4f8baf05a2))
* **home:** cash-flow forecast — safe to spend until payday (F1+F2) ([5ef35bf](https://github.com/okkes/munnimok/commit/5ef35bf2f45a9475467b7d9e6226f33bf8f9ec8d))
* **native:** R8 minification + Play mapping upload; TestFlight lane ([ea62a1c](https://github.com/okkes/munnimok/commit/ea62a1c829d984ecb317802d788ffea6eb9105b3))
* **recurring:** subscription intelligence — yearly truth, price changes, review hint ([c27d526](https://github.com/okkes/munnimok/commit/c27d526811b6efb0ee5b357e9b3685cac1fbd078))
* **trends:** category bars, cash flow and net worth over time (T1-T3) ([17f9fd3](https://github.com/okkes/munnimok/commit/17f9fd36f293b515a52145c79cff9a1c79bde61f))

## [1.5.0](https://github.com/okkes/munnimok/compare/v1.4.0...v1.5.0) (2026-07-14)


### ✨ Features

* **accounts:** show when each financial account last synced ([4e4ea65](https://github.com/okkes/munnimok/commit/4e4ea65243210e1cc6bb0421d1ea1685cff7e5d6))
* **desktop:** redesign D1-D5 — density, focus review, home columns, keys ([25f3763](https://github.com/okkes/munnimok/commit/25f376354f53fd715ef75f1174425bee4d240b8d))
* **help:** extend 1.5.0 notes (desktop overhaul, leave space, sync times); refresh gallery + guide ([e90567f](https://github.com/okkes/munnimok/commit/e90567f3351860aa0aeb2cab6ad89f72733add56))
* **help:** reimbursements line in the 1.5.0 notes ([3ed44fb](https://github.com/okkes/munnimok/commit/3ed44fb6bf712043e697d370ec34d3ab6704cde5))
* **native:** master-only app builds; no PWA install nudge in the shell ([5e3f0fe](https://github.com/okkes/munnimok/commit/5e3f0fe66173e5b549b1ef1f1750688e9725c6cc))
* **native:** signed release pipeline — keystore, versioned bundle, Play internal upload ([d8c2da4](https://github.com/okkes/munnimok/commit/d8c2da447226df55539fdc31d4c59b8ecb3ccf39))
* **spaces:** leave a shared space from space settings ([25d1e46](https://github.com/okkes/munnimok/commit/25d1e4612673f8b4271af53bce0bcfea37746de9))
* **tx:** reimbursements work from the income side; credits net out; settled self-files ([0a41cec](https://github.com/okkes/munnimok/commit/0a41cecdc7d9b5cd6c3c58c7dd99bd683052c0e1))


### 🐞 Bug Fixes

* **ci:** gradlew executable bit + chmod guard in the android workflow ([d817853](https://github.com/okkes/munnimok/commit/d8178531025e2708d4d27a9a64141c9865215fe3))
* **desktop:** center the review deck; level the Home column tops ([43cd8b7](https://github.com/okkes/munnimok/commit/43cd8b742088d5c68635a003b9f551f760b04f92))
* **native:** capacitor config as JSON — the CLI's TS parser dies under TypeScript 7 ([35bc040](https://github.com/okkes/munnimok/commit/35bc0400575d3a6d9aa15179cbb48c426d723df9))

## [1.4.0](https://github.com/okkes/munnimok/compare/v1.3.1...v1.4.0) (2026-07-14)


### ✨ Features

* alcohol/tobacco split, reachable expected-reimbursement, category-create door ([474083e](https://github.com/okkes/munnimok/commit/474083e3f22ec81ab3e9c3585de58e5950148cb2))
* counterparty account number surfaces and joins to own accounts ([0796b11](https://github.com/okkes/munnimok/commit/0796b117543d760c20fe5c2b111e5f46a3737922))
* Jumbo receipts connection; AH shows which recipe answered ([e843fe8](https://github.com/okkes/munnimok/commit/e843fe8b7e3a3eaac127d62eca64888ee0cf67db))
* pluggable bank-data providers with an admin picker; Enable Banking integrated ([161ed00](https://github.com/okkes/munnimok/commit/161ed00e77229d61da5ab7dbe78b536e93d53af3))
* reserved (pending) bank charges + budget-aware GoCardless cadence ([e357c76](https://github.com/okkes/munnimok/commit/e357c766ec5c60926ee24d24a9432741de532279))
* **server:** /logos/health canary diagnoses the logo.dev configuration ([293289e](https://github.com/okkes/munnimok/commit/293289e0151bc918d440c7c0c7fb91b0f99acc81))
* **server:** watch-folder importer for manual CAMT exports ([b1b17fa](https://github.com/okkes/munnimok/commit/b1b17fab250b00a4d177a3047c53c9738dcf9c7d))
* **web:** calmer review interactions ([0af61c6](https://github.com/okkes/munnimok/commit/0af61c6a4b3b4408754c4097f10eaa6b602720e9))
* **web:** drop redundant members/accounts doors from space settings ([b2a903a](https://github.com/okkes/munnimok/commit/b2a903a21e7c31165fddc05b6c2bd7432adf350b))
* **web:** event category breakdown drills into subs and filters payments ([207a766](https://github.com/okkes/munnimok/commit/207a7660c242b5a983daefa6c8b1ca35cb73d17b))
* **web:** global settings behind a single door; drop viewport diagnostics ([11eee7a](https://github.com/okkes/munnimok/commit/11eee7abc2b731f2c4057528355a05419863f946))
* **web:** illustrated user guide shipped with the app at /guide/ ([e8cd94f](https://github.com/okkes/munnimok/commit/e8cd94fbc2f640a667d40ad354d7225880d7a5e4))
* **web:** in-app release notes ('What's new') ([7b8349d](https://github.com/okkes/munnimok/commit/7b8349dbd8bb68d79436d2e02e1fa29c3e9a4aa1))
* **web:** new Home default order; portfolio becomes its own tab ([aea3229](https://github.com/okkes/munnimok/commit/aea322939c64acce20a08342716905e6f0d63926))
* **web:** one switch hides every tip ([d72cb68](https://github.com/okkes/munnimok/commit/d72cb68e068ca506b4b604c62ab189ccd7980f03))
* **web:** receipts v2 — shared store connections, a real receipts home, matching ladder ([b6d88b4](https://github.com/okkes/munnimok/commit/b6d88b41294954aed5d621c3260ed79aacbb96da))
* **web:** review works on a staged draft — one write on Confirm ([2212b98](https://github.com/okkes/munnimok/commit/2212b986fd562945ada0a0d5084708d32df6f388))
* **web:** smarter cross-space category prediction ([740b8a5](https://github.com/okkes/munnimok/commit/740b8a55b592073b1fc376f74dd6260dfe8d6830))
* **web:** transaction search matches amounts by digit substring ([ac28eed](https://github.com/okkes/munnimok/commit/ac28eed87b2fc564541a638af3281b35956b2990))


### 🐞 Bug Fixes

* bank-consent return works from a plain browser tab (PWA journeys) ([0eb91a2](https://github.com/okkes/munnimok/commit/0eb91a27a8a0c699e46ced4d6bcfa12c75fd444b))
* **server:** one-time 90-day feed backfill for pre-migration bank accounts ([151ca78](https://github.com/okkes/munnimok/commit/151ca78a01905edcbd768cacb089b1b11fa8156b))
* **server:** PayPal-style accounts without an IBAN connect properly ([19f6d14](https://github.com/okkes/munnimok/commit/19f6d14d2d478334a1b7568cf96e9c21aca6273b))
* **web:** attach-sheet checkboxes update live; history start applies at attach ([7e25352](https://github.com/okkes/munnimok/commit/7e2535277f2e9e82332dda33bc3ffa3d399d1733))

## [1.3.1](https://github.com/okkes/munnimok/compare/v1.3.0...v1.3.1) (2026-07-10)


### 🐞 Bug Fixes

* bulk-confirm list scrolls inside its card ([cfb4ff2](https://github.com/okkes/munnimok/commit/cfb4ff269e2a0fa5535ccf903c0e425e83cb5bb0))
* **web:** the bulk-confirm list scrolls inside its card ([212efb4](https://github.com/okkes/munnimok/commit/212efb478aa51171202756e8841eaf692c622a06))

## [1.3.0](https://github.com/okkes/munnimok/compare/v1.2.0...v1.3.0) (2026-07-10)


### ✨ Features

* **web:** U4 master-detail panes — the list stays beside its detail at lg ([484804b](https://github.com/okkes/munnimok/commit/484804b4d3ebd4fccff60b72c221f7a8f14bab72))

## [1.2.0](https://github.com/okkes/munnimok/compare/v1.1.0...v1.2.0) (2026-07-10)


### ✨ Features

* **api,deploy:** GoCardless idle-requisition cleanup + container docs ([6e5648b](https://github.com/okkes/munnimok/commit/6e5648b02014d5e4fa67b727b1873dcc5342240e))
* **api:** fetch bank data once nightly at 03:00 bank-local time ([98d04e6](https://github.com/okkes/munnimok/commit/98d04e628aeb5a50f9cdfd67352068bc62de0b42))
* **deploy:** pgadmin console; run glitchtip migrations before boot ([7a57c09](https://github.com/okkes/munnimok/commit/7a57c09ad7a299b01ed86f52985aee0740c23390))
* **web,api:** allocation — zero-based budgeting per the approved design ([5a7f530](https://github.com/okkes/munnimok/commit/5a7f530104a79bb2f0d174ce4266aaa5584ec5ad))
* **web,api:** budgets — cadenced limits, carry-over, exclusivity, home block ([15382a2](https://github.com/okkes/munnimok/commit/15382a23ccd49d8105954f7c9ab75a716ce82aa2))
* **web,api:** events, goals and debts — entities, sync whitelist, domain math ([fc41f76](https://github.com/okkes/munnimok/commit/fc41f76f7e47aad5ccdeda20902e8e722c8fc62f))
* **web,api:** insights — detector engine, six findings, weekly digest ([f0fd421](https://github.com/okkes/munnimok/commit/f0fd42134935bef2f658fe717bdaa2c96b3c7713))
* **web,api:** portfolio — holdings, lots, delayed quotes, DEGIRO import ([8085030](https://github.com/okkes/munnimok/commit/808503030c0084f80340e588bcdd47a7708c612a))
* **web,api:** real bank logos on account rows; logo.dev key guard ([8e30643](https://github.com/okkes/munnimok/commit/8e30643eb9884dd3b6ee72c959201f70b593791a))
* **web,api:** receipts S1 — photo proof on transactions ([d57bb00](https://github.com/okkes/munnimok/commit/d57bb00175e2cb3f18e02b55786ee630c3b486ca))
* **web,api:** receipts S2 — Albert Heijn adapter, matcher, proxy, OCR ([0d35866](https://github.com/okkes/munnimok/commit/0d358669e02b46a99f2cd87dc7ffa03faf3a7734))
* **web:** customizable landing zone; settings grouped by scope ([1563a84](https://github.com/okkes/munnimok/commit/1563a84bd713c7712361a686c474c9d2d3c75e99))
* **web:** events, goals and debts screens with home blocks and settings entry ([e11b534](https://github.com/okkes/munnimok/commit/e11b534ff81fe8f7fb03e493464c73205d5b801c))
* **web:** highlight search matches; logo search leads with logo.dev ([6fad0ef](https://github.com/okkes/munnimok/commit/6fad0ef1aaa8ac544efab0f4edc9f7fac898fff6))
* **web:** home intelligence — new-transactions block and feature doors ([258d717](https://github.com/okkes/munnimok/commit/258d71797d6c281db849988c8f1109b4ec6a06af))
* **web:** home refresh — review card, dated rows, notification bell ([333ac10](https://github.com/okkes/munnimok/commit/333ac10879c1d301ff07f8a7e364b8fa92fcc965))
* **web:** home space switcher, offline pill, notification deep-links ([6030ed3](https://github.com/okkes/munnimok/commit/6030ed37b2f418b9209d7601791dc47fa5f1fcea))
* **web:** in-context category drill replaces the transactions forward ([ca2d6a2](https://github.com/okkes/munnimok/commit/ca2d6a211913413e0c0a1f296fb8e6d8a1cdcbef))
* **web:** low-budget alerts fire with the app closed (budgets P4) ([c70921c](https://github.com/okkes/munnimok/commit/c70921c91045799950c7ae4901c88b8db33015fa))
* **web:** offline-aware login, friend-delete confirm, spaces screen polish ([cdd400e](https://github.com/okkes/munnimok/commit/cdd400ee62d0a4aa29a7238518603976636e1ad8))
* **web:** PWA install hint + platform install tour ([4afc09d](https://github.com/okkes/munnimok/commit/4afc09d79df6b32d35a49af4f25d41c9d6a8bc2c))
* **web:** receipts browser + loud AH connection state ([549638f](https://github.com/okkes/munnimok/commit/549638f6bdc71a0ad4ad240fa845ba976a382d28))
* **web:** recurring custom cadence - every N weeks/months/years ([3a735bd](https://github.com/okkes/munnimok/commit/3a735bd6ce3d4a7da58bbda575bd111ba530fb06))
* **web:** recurring detail screen + detection inbox ([d088570](https://github.com/okkes/munnimok/commit/d08857001dd0383e9a3182a4583e59ae17996f3d))
* **web:** recurring polish, press feedback, chart motion ([5ed3905](https://github.com/okkes/munnimok/commit/5ed390546ef489c2b2d059b95403a2217d2f0b14))
* **web:** reimbursements tell both sides; drills show the slice ([d79eec7](https://github.com/okkes/munnimok/commit/d79eec7304eca49aacaea73973ae23db41f2dc40))
* **web:** remarks batch 1 — events with pictures, clearer review, tokens ([1152ed3](https://github.com/okkes/munnimok/commit/1152ed3da689cd44eb0f5567b4d62a2c34ef2ce4))
* **web:** review redesign — account-first type, valid categories, % splits ([c576235](https://github.com/okkes/munnimok/commit/c57623521ed2726326fd8d792868d8c2e328fc53))
* **web:** space accounts and members get their own screens + settings rows ([d50989c](https://github.com/okkes/munnimok/commit/d50989cd14bbcf1dadaed4dd35af2e6eb053e122))
* **web:** staging PWA wears the white leaf on brand green ([debbbe8](https://github.com/okkes/munnimok/commit/debbbe8b4ce81632987d2e865a3563ea8ef4f43a))
* **web:** tours for every feature ([3b86306](https://github.com/okkes/munnimok/commit/3b86306ec8ec48ef65a85b6637c48d388d60f81e))
* **web:** tutorial content for events, goals, debts and allocation ([53e4940](https://github.com/okkes/munnimok/commit/53e4940e988ad302fbe9c2265c7ee497a82732c8))
* **web:** tutorials — intro cards, slide tours, spotlight walkthroughs ([831aecc](https://github.com/okkes/munnimok/commit/831aecc93762e3ad29843aa14cdbca7001a6ce71))
* **web:** U4 desktop slice + U5 polish ([8e632a5](https://github.com/okkes/munnimok/commit/8e632a5d66e0658902a7742cd508026fa0c5981a))


### 🐞 Bug Fixes

* **api:** honor the gocardless daily rate budget ([bffc975](https://github.com/okkes/munnimok/commit/bffc9753dce3adcda6b7fcd6f6ea7f658e80ae9e))
* **deploy:** pgadmin refuses .local emails — default to admin@munni.dev ([f877805](https://github.com/okkes/munnimok/commit/f877805ec403ad75d41606541ff1d86c129e17bb))
* **web,api:** 'Betaalautomaat' is a card payment, not a cash withdrawal ([67082c2](https://github.com/okkes/munnimok/commit/67082c29ab1bc3ac5f755da5cc547716ddad700d))
* **web,api:** sonar findings across the three new arcs + coverage tests ([b9c0715](https://github.com/okkes/munnimok/commit/b9c0715686b4fc2dfaee59b1ae5c50f5178bb210))
* **web,api:** sonar findings in the S2 arc ([68feb9a](https://github.com/okkes/munnimok/commit/68feb9a3255e82357044c0a145e24fa33e34f519))
* **web:** AH receipts speak GraphQL, legacy REST as fallback ([1482737](https://github.com/okkes/munnimok/commit/14827379cba1e525867dd5b7cb126cdf0ea61a2f))
* **web:** device-feedback round — keyboard space, footer, wheel drag, sync row ([272af89](https://github.com/okkes/munnimok/commit/272af89130ad1c11b03b49c74447b23aa8872d16))
* **web:** footer status-bar mode + the small-remarks round ([e25bb62](https://github.com/okkes/munnimok/commit/e25bb62b1dcf91ec8b47fe4e18d449d5c85ff651))
* **web:** ios/android input bugs — sheets, drag, color input, footer ([93baa55](https://github.com/okkes/munnimok/commit/93baa558169fd6d6add969ef0d239a5a0036c4c7))
* **web:** last negated condition in the holding form ([067b8c3](https://github.com/okkes/munnimok/commit/067b8c35a3ca59b057ce1a27f1b361b890fa3854))
* **web:** narrow the event date via a local before formatting ([41e71c9](https://github.com/okkes/munnimok/commit/41e71c91da64e1c9d73b2937eb0fe915bf84154e))
* **web:** sonar findings — negated ternary, missing test assertion ([a692bd7](https://github.com/okkes/munnimok/commit/a692bd7f49463d0ce3d6f568449a435b0e19899f))
* **web:** standalone root reclaims the status-bar band (footer gap) ([2fcec8e](https://github.com/okkes/munnimok/commit/2fcec8e27abdc9b9266665257bed4b083496adc3))

## [1.1.0](https://github.com/okkes/munnimok/compare/v1.0.0...v1.1.0) (2026-07-09)


### ✨ Features

* **admin:** standalone operator console in its own container ([ac7b4b6](https://github.com/okkes/munnimok/commit/ac7b4b620eb069012abe0616f8647e19987f7823))
* **api:** FluentValidation on every request body ([50be331](https://github.com/okkes/munnimok/commit/50be3313643ee628a18dcdf202a43f0cb98c49e5))
* **api:** GoCardless ingest writes the feed shape ([be46998](https://github.com/okkes/munnimok/commit/be46998eba4044dfac3d792bb627be16eef87e3c))
* **api:** push notifications for friend requests and space invites ([d87c1f6](https://github.com/okkes/munnimok/commit/d87c1f6d707b030c20571f9471bbcf34f1a0ffe2))
* **api:** rate limiting, param-shape validation, nginx security headers ([a348447](https://github.com/okkes/munnimok/commit/a34844744520a897d993d49198bd62823eb500aa))
* **api:** Scalar API reference at /scalar ([6168dff](https://github.com/okkes/munnimok/commit/6168dfffe2ac74ac0a757b48c6a0340141bfe6fa))
* **api:** shared-accounts P2 — feed registration, attachments, derived access ([4ad6ea7](https://github.com/okkes/munnimok/commit/4ad6ea7cbb37a51eefacd7e3e59a81605623e4b7))
* automated versioning via release-please ([cc51313](https://github.com/okkes/munnimok/commit/cc5131324921390f832d6f39b10f311210c57ffe))
* custom profile photos and space images, synced everywhere ([6667e7b](https://github.com/okkes/munnimok/commit/6667e7b7be4391d06acdb37b48b774a79b64a8af))
* **deploy:** per-environment env files + channel in version footer ([7b6ba78](https://github.com/okkes/munnimok/commit/7b6ba7837e733f36b487a7522c0486d0cff2a295))
* profile screen — avatar, display name, user id + email ([99a4ebc](https://github.com/okkes/munnimok/commit/99a4ebc4d9c0cd897e52813e848e85810f02e6cd))
* shared-accounts P5 — full two-user feed lifecycle proven end to end ([727d7b0](https://github.com/okkes/munnimok/commit/727d7b0735ec91a90a33cef6307c80764dd1cde4))
* spaces v2 — roles, settings, ownership transfer, leave ([d374af1](https://github.com/okkes/munnimok/commit/d374af13c4db76c3c2f9bec9be1f20ddfadc263c))
* **sync:** near-real-time sync + fail-closed bootstrap ([1681811](https://github.com/okkes/munnimok/commit/16818119b4d27ef3e2bd0b2ae1faa2e7e2c694f2))
* web push notifications + biometric app lock ([3d5a250](https://github.com/okkes/munnimok/commit/3d5a250c5c67756552fa3f3cfb22c94656d026b8))
* **web,api:** brand logos for recurring costs — logo.dev search + vendored fallback ([aeb3fbe](https://github.com/okkes/munnimok/commit/aeb3fbe78c4cf1129f8e109925d30b1631ab5951))
* **web,api:** recurring costs — tab, detection, reconciliation, reminders ([6c3294f](https://github.com/okkes/munnimok/commit/6c3294f4d2b1c1a6be0de1c9f3d88dd96e7a1578))
* **web:** adopt user-scoped categories when a space becomes shared ([11d7e1e](https://github.com/okkes/munnimok/commit/11d7e1e9575ede42da95adbcca3289f409548c85))
* **web:** background sync — push-triggered pull + Android outbox flush ([db9ce03](https://github.com/okkes/munnimok/commit/db9ce0379832b7295cf73b4fa546d527922808b6))
* **web:** custom colors, move-to picker, drag-to-move subs, iOS viewport fix ([ee08d64](https://github.com/okkes/munnimok/commit/ee08d648d979ea847657cb99c6729b418065228d))
* **web:** dated account balances — newest information wins ([7db8321](https://github.com/okkes/munnimok/commit/7db832101f4f7901930415d3fb4c6f216fd8d71b))
* **web:** design polish batch — login, lock screen, PWA icon, empty states ([9584847](https://github.com/okkes/munnimok/commit/958484736a98988af596841e1f9cf10f70948d98))
* **web:** EN/NL/TR strings for overview and onboarding bank step ([f9cd605](https://github.com/okkes/munnimok/commit/f9cd60597a245dccc0cbb05f36756c13356fbcaf))
* **web:** full category system — mains with types, sub directions, scopes ([6ab3056](https://github.com/okkes/munnimok/commit/6ab30567d43450e1e99fd45097835555b549cd10))
* **web:** history-first category prediction ([7f7e88c](https://github.com/okkes/munnimok/commit/7f7e88c14bf607838d373306241ed1c698015e1d))
* **web:** home becomes a landing zone of compact blocks ([a87cf69](https://github.com/okkes/munnimok/commit/a87cf69f708bda2d83ec3c5386453c2bf88f3977))
* **web:** identity-scoped app lock, dvh frame, desktop login, inline add-friend ([f416200](https://github.com/okkes/munnimok/commit/f416200c321bd8cdcdd7cd0db03314d4c79e0111))
* **web:** ING CSV imports — one statement pipeline for every format ([e400871](https://github.com/okkes/munnimok/commit/e400871c18a39e6b8b63f6480e12ce61badfb683))
* **web:** onboarding offers the bank connection as step 2 ([38b8fb9](https://github.com/okkes/munnimok/commit/38b8fb9df61941120d069fd0145a959253a286b6))
* **web:** period overview with category drill-down ([9776e6a](https://github.com/okkes/munnimok/commit/9776e6a23dbeca0591229fbb109823d76d3c6d50))
* **web:** period start weekday, overview drill-down, lock + layout polish ([bbb0171](https://github.com/okkes/munnimok/commit/bbb0171d75f97d90d336b65936197ba4e4c8d0ae))
* **web:** review rebuilt — reasons, bulk confirm, splits/type, recurring link, skip pile ([a1e4c0c](https://github.com/okkes/munnimok/commit/a1e4c0c8db7e04a318b4155baf9ab04cfc0d269a))
* **web:** shared-accounts P1 — feed/overlay schema + join layer ([60c75a3](https://github.com/okkes/munnimok/commit/60c75a3daafc5968c446982873323867a4be3634))
* **web:** shared-accounts P3 — feed-native imports + R1 application layer ([e656729](https://github.com/okkes/munnimok/commit/e656729834023ebd76aadb7fc28bf9808887e188))
* **web:** shared-accounts P4 — global accounts overview + attach management ([01ca799](https://github.com/okkes/munnimok/commit/01ca799bfa694f32f561a2548741c1fe25232675))
* **web:** space settings become a dedicated screen ([a684bfd](https://github.com/okkes/munnimok/commit/a684bfdbdda7baa1e91280e69f10c79b8d98866a))
* **web:** space settings rework + offline hardening ([682be34](https://github.com/okkes/munnimok/commit/682be34e80d87749593137b4563ebc36055562fc))
* **web:** transactions filter sheet — accounts, types, categories, dates ([8a632ee](https://github.com/okkes/munnimok/commit/8a632ee9931a487b0eacc2ccf5823bcd19ec65b5))


### 🐞 Bug Fixes

* **deploy:** force LF line endings for files that run on Linux ([ef79b93](https://github.com/okkes/munnimok/commit/ef79b93b05c0ee90c32b6f05352376ed88769c2e))
* import STOCK_AVATARS in Settings.jsx (notifications crash on friend invite) ([dfd174b](https://github.com/okkes/munnimok/commit/dfd174ba4c24a3f80f81838c8882cc651645bb8b))
* show correct Transaction Review count for inactive shared profiles in switcher ([5158018](https://github.com/okkes/munnimok/commit/5158018ef5213cdad59e73cb0f6fe663448a2940))
* **web,api:** sonar findings + races the coverage run exposed ([7a91eaa](https://github.com/okkes/munnimok/commit/7a91eaa68b0f006e8d86287f79822778f9080fd0))
* **web:** cap footer safe-area inset; ci: Pages now hosts the legacy UI ([a5f1377](https://github.com/okkes/munnimok/commit/a5f13778b9c0fc6a3e04d0fc217ae7702b123195))
* **web:** import ASN bank CAMT.053 exports correctly ([6b49fa2](https://github.com/okkes/munnimok/commit/6b49fa2bc38970f29696250ee079b9d1211ab921))
* **web:** iOS standalone viewport re-measure + sonar cleanups ([a71f8ca](https://github.com/okkes/munnimok/commit/a71f8ca6623397e8c87d8e4c85b719b1381a0b09))
* **web:** name the failure when the server is unreachable at sign-in ([345fa4e](https://github.com/okkes/munnimok/commit/345fa4e31523f894e6acd9a103acfbe5bd82354d))
* **web:** overview saving test starved its own waitFor — suite hung ([cf01e8c](https://github.com/okkes/munnimok/commit/cf01e8cba93e147391726651970d597a02d536fa))
* **web:** security-extended findings — SW message origin check + SVG-only vendoring ([66b3492](https://github.com/okkes/munnimok/commit/66b34925656d2b5d38fd19dd2f6974fd4b1f864f))
* **web:** tab bar hidden behind Android system navigation ([8bf73a1](https://github.com/okkes/munnimok/commit/8bf73a1ff73adb7655fe83e483eee934068bbd29))


### 🛠️ Build System

* **deploy:** local-only SonarQube analysis stack ([17b8dc1](https://github.com/okkes/munnimok/commit/17b8dc1b1b9aee8a2b56e990142cd4489dfec218))
