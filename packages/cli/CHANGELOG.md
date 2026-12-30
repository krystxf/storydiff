# Changelog

## [0.9.0](https://github.com/krystxf/storydiff/compare/storydiff-cli-v0.8.0...storydiff-cli-v0.9.0) (2026-12-30)


### ⚠ BREAKING CHANGES

* **action:** `krystxf/storydiff` captures iOS, Android and React Native stories too, with `platform`. `krystxf/storydiff/ios`, `/android` and `/react-native` of `@v2` have no successor of their own: take the workflow of the README, require the status `storydiff`, and approve in the report. The Swift package and the Kotlin libraries keep their addresses; in Xcode, the dependency rule of the Swift package must allow 3.x, which "Up to Next Major Version" from 2.5.0 does not.
* **action:** the web action has one input for its options, `args`, with the options of the CLI. `build-command`, `static-dir`, `themes`, `min-diff-pixels`, `ignore-story-names` and `pixelmatch-threshold` (now `--threshold`) are written there, such as `--build-command "pnpm build-storybook"`. The threshold is 0.03 by default, not 0.1. Files that an earlier step generated or changed are not in the build of the base any more: make them in `--build-command`, or for the base in `--base-install`, which the base also needs to show what an upgraded dependency changes.
* **action:** the web action has no `attachment-token` input any more. Remove it from the workflow.
* **cli:** `--json` has a list of `devices` in place of `device`, and the keys of stories on a device hold its name, so their saved approvals are asked for once more.
* **cli:** `--build-command` and `--static-dir` end a React Native run with an error, where they were ignored: leave them out for React Native stories, also in a git hook.
* **action:** only in the web action on `main`, which comes as v3. `krystxf/storydiff@v2` is as it was: leave its workflow alone. The action on `main` no longer reads `approve changes` comments. In a workflow that uses it, replace `approve change` with `storydiff-review:`, keep `contents: read`, and push to open pull requests. Where CODEOWNERS names users for a story's file, only they can approve it. An unreviewed change is now `pending`, not `failure`.
* **cli:** the CLI is written with Effect now, which asks for a newer Node and takes more space:
    * It needs Node 22.19 or newer (was 22.12): upgrade Node before you upgrade storydiff. So do the actions on `main`; those of `@v2` are as they were.
    * An install of `storydiff-cli` takes about 146 MB (was 53 MB): a CI job that caches it needs that room.
    * An error is printed without a stack trace, and a failed command as `Command failed (exit code N): …`: change a script that searches the log for the old text.

### Features

* **action:** capture Android stories on Android 15 ([#415](https://github.com/krystxf/storydiff/issues/415)) ([81e091d](https://github.com/krystxf/storydiff/commit/81e091da4a4e1be607a82276ad7c02b2ea9147a0))
* **action:** capture iOS, Android and React Native stories too ([#408](https://github.com/krystxf/storydiff/issues/408)) ([fde05ac](https://github.com/krystxf/storydiff/commit/fde05acc93db71f63f8308c7725e03f806060afa))
* **action:** decide by the reviews of the report ([#211](https://github.com/krystxf/storydiff/issues/211)) ([3cdc838](https://github.com/krystxf/storydiff/commit/3cdc838cdb5672093b110c875750edfc5cfe68d0))
* **action:** delete the actions of single platforms ([#417](https://github.com/krystxf/storydiff/issues/417)) ([c5b581f](https://github.com/krystxf/storydiff/commit/c5b581f29e68e0c4ff840fb49c6b5c47e1e3f3f9))
* **action:** let every writer approve the stories of an iOS or an Android app ([#393](https://github.com/krystxf/storydiff/issues/393)) ([35394ea](https://github.com/krystxf/storydiff/commit/35394eaa8d915995cd3ac1463210e39cce2ade3f))
* **action:** make no HTML report when nothing changed ([#316](https://github.com/krystxf/storydiff/issues/316)) ([bd07187](https://github.com/krystxf/storydiff/commit/bd07187d4e32b5a80bed6b4b10ec3db7aabc9ccf))
* **action:** make the comment short enough to read at a glance ([#283](https://github.com/krystxf/storydiff/issues/283)) ([9daf89a](https://github.com/krystxf/storydiff/commit/9daf89a81f4a1b7f4beab872e4baf8b41f9f7635))
* **action:** name the newest report in the comment ([#207](https://github.com/krystxf/storydiff/issues/207)) ([7a1a0b6](https://github.com/krystxf/storydiff/commit/7a1a0b6af9767bb1befd69e483be9ce9ef24ab1a))
* **action:** put a new review into the HTML report ([#214](https://github.com/krystxf/storydiff/issues/214)) ([a9becef](https://github.com/krystxf/storydiff/commit/a9becefa1502a9e288a23644e40a3b48e14dedba))
* **action:** take the web screenshots with the CLI ([81153d3](https://github.com/krystxf/storydiff/commit/81153d33a288c50ccd25ac9421e76fb55e5ce405))
* **action:** upload no screenshots to the pull request ([a031960](https://github.com/krystxf/storydiff/commit/a03196091041df7c1ac00bf6867868ebd8eb84de))
* **cli:** capture android stories on a phone ([#231](https://github.com/krystxf/storydiff/issues/231)) ([19d2748](https://github.com/krystxf/storydiff/commit/19d2748ec040bc4fec629b1b72b1271ec9f5a225))
* **cli:** capture stories at a fixed time, 1 January 2030, and with a repeatable random: a story that shows either is approved once more ([#258](https://github.com/krystxf/storydiff/issues/258)) ([ae813b3](https://github.com/krystxf/storydiff/commit/ae813b32b84a6c18f2a314e49d3ce83fe2f4f34c))
* **cli:** capture stories on several devices in one run ([17bc748](https://github.com/krystxf/storydiff/commit/17bc7483a564300a0852f7af3eac1bf61d873f43))
* **cli:** compare the stories of ios and android projects ([#222](https://github.com/krystxf/storydiff/issues/222)) ([0a543c9](https://github.com/krystxf/storydiff/commit/0a543c9a7e9be5f82961238395f048502c1917d2))
* **cli:** leave out the HTML report with --no-html ([#394](https://github.com/krystxf/storydiff/issues/394)) ([1569ed0](https://github.com/krystxf/storydiff/commit/1569ed0f9d568b2e2c57c6288cc65c805f0cc150))
* **cli:** let several jobs of a workflow share one report ([#413](https://github.com/krystxf/storydiff/issues/413)) ([0c2a8da](https://github.com/krystxf/storydiff/commit/0c2a8da3934afc7925754a2a5e1199b6ef4eeb85))
* **cli:** show the stories of a new app folder as added on devices too ([#395](https://github.com/krystxf/storydiff/issues/395)) ([7fce276](https://github.com/krystxf/storydiff/commit/7fce2765d8498dcf765ce34e389c2a25a7defc83))
* **cli:** show warnings and the reason of a failure on the page of the run ([#436](https://github.com/krystxf/storydiff/issues/436)) ([759b568](https://github.com/krystxf/storydiff/commit/759b56888ca36c124fff6dacd587418c33019add))
* **native:** capture a React Native story that scrolls as one long screenshot ([#272](https://github.com/krystxf/storydiff/issues/272)) ([c832ec7](https://github.com/krystxf/storydiff/commit/c832ec75b57cf5356c6c0b5d7fc597dc714a8557))
* **native:** cut a React Native screenshot to the story, which changes every one of them once when the app has storydiff's decorator ([#271](https://github.com/krystxf/storydiff/issues/271)) ([917bd26](https://github.com/krystxf/storydiff/commit/917bd26027c28f7ea41bc924f9eb371773661718))
* **report:** go to the newest report of the pull request ([#206](https://github.com/krystxf/storydiff/issues/206)) ([d8bf83b](https://github.com/krystxf/storydiff/commit/d8bf83b72ceee3f6e9ce0411cbd37fcee3319bf1))
* **report:** review a pull request in its report ([#202](https://github.com/krystxf/storydiff/issues/202)) ([e68cd2f](https://github.com/krystxf/storydiff/commit/e68cd2f64076673d0db71b7aaa410910e57596f6))
* **report:** say something about a story in a review of a pull request ([#204](https://github.com/krystxf/storydiff/issues/204)) ([8fcf45d](https://github.com/krystxf/storydiff/commit/8fcf45d1077e2876854c3596d29759b45ab0a9a0))
* **report:** show a story's comments in the sidebar ([#317](https://github.com/krystxf/storydiff/issues/317)) ([61b9771](https://github.com/krystxf/storydiff/commit/61b9771f630ae94788ce80eec311ce44f5f420e8))
* **report:** show the review of the pull request in its report ([#205](https://github.com/krystxf/storydiff/issues/205)) ([c5b6e04](https://github.com/krystxf/storydiff/commit/c5b6e04a9e8b0cb143f775763e3f6d3cd79fe867))
* **review:** warn that changes from upgraded packages do not show ([#430](https://github.com/krystxf/storydiff/issues/430)) ([f8ab59d](https://github.com/krystxf/storydiff/commit/f8ab59d762f4f065ae8a828782b74dc39441b709))


### Bug Fixes

* **action:** compare with the base that GitHub merged the pull request into ([#225](https://github.com/krystxf/storydiff/issues/225)) ([6345bfd](https://github.com/krystxf/storydiff/commit/6345bfdc159cc2e737f463bbd402f02f1445bccb))
* **action:** cut a long message in the comment without half an emoji ([#263](https://github.com/krystxf/storydiff/issues/263)) ([61346c5](https://github.com/krystxf/storydiff/commit/61346c53965c3dff9fe9b779acd0b89e2e5ad04d))
* **action:** evaluate when the access of a commenter is unknown ([#259](https://github.com/krystxf/storydiff/issues/259)) ([9b2fd2f](https://github.com/krystxf/storydiff/commit/9b2fd2f49c91e59a933d0b87b175e83bc3f90bc9))
* **action:** fail when the pull request has no stories ([#308](https://github.com/krystxf/storydiff/issues/308)) ([0ffb932](https://github.com/krystxf/storydiff/commit/0ffb93205a01bca9ace18da77a5e1f675e932a15))
* **action:** keep a rejection when its author edits an older approval ([#331](https://github.com/krystxf/storydiff/issues/331)) ([5f7054e](https://github.com/krystxf/storydiff/commit/5f7054ec98c0d4db8c8f006a1eb30e6fdba363c8))
* **action:** keep a story that throws unchanged when nothing changed ([#220](https://github.com/krystxf/storydiff/issues/220)) ([45faeda](https://github.com/krystxf/storydiff/commit/45faeda1f199b853e407fb8e255495e9d580b0ae))
* **action:** keep the order of reviews when a comment is hidden ([#221](https://github.com/krystxf/storydiff/issues/221)) ([618ff7b](https://github.com/krystxf/storydiff/commit/618ff7b2f82ef8d53989557f60efb22442bf844c))
* **action:** name the request and the reason of a failed connection ([#266](https://github.com/krystxf/storydiff/issues/266)) ([c5340e1](https://github.com/krystxf/storydiff/commit/c5340e12c3430255be09a78237bc39604ffd5950))
* **action:** quote the name of an image that has no address ([#326](https://github.com/krystxf/storydiff/issues/326)) ([eb95bc2](https://github.com/krystxf/storydiff/commit/eb95bc24c6e4901a74ce5e3b0640eb731c6bd2ee))
* **action:** read the comments once, so that a deleted one hides no rejection ([#298](https://github.com/krystxf/storydiff/issues/298)) ([344fe71](https://github.com/krystxf/storydiff/commit/344fe71d5de0a22371e75de7eb98858a6cebb2c3))
* **action:** set an error status when GitHub does not answer ([#256](https://github.com/krystxf/storydiff/issues/256)) ([94af585](https://github.com/krystxf/storydiff/commit/94af58573273700bd50c96ac45df6cac1cf40d67))
* **action:** stop when GitHub does not say whether there are more comments ([#284](https://github.com/krystxf/storydiff/issues/284)) ([6acc558](https://github.com/krystxf/storydiff/commit/6acc558975c6d2678ea224e125fd045b38eccef9))
* **action:** stop when the commit of the status is not given ([#375](https://github.com/krystxf/storydiff/issues/375)) ([0fa10b1](https://github.com/krystxf/storydiff/commit/0fa10b1f47d20edfe109c2c6485c17ede7979311))
* **action:** use one look for the HTML report and the approval check ([#200](https://github.com/krystxf/storydiff/issues/200)) ([395d97e](https://github.com/krystxf/storydiff/commit/395d97e9ed7911bfea1e09a9dd95dbe2cda6d96c))
* **capture:** keep the size of a canvas that has a border or padding ([#437](https://github.com/krystxf/storydiff/issues/437)) ([061e4f4](https://github.com/krystxf/storydiff/commit/061e4f4d78d4380d18deab24e9a02d660fccc43e))
* **capture:** keep the whole border when one side of it is set apart ([#435](https://github.com/krystxf/storydiff/issues/435)) ([706f15b](https://github.com/krystxf/storydiff/commit/706f15b2970cc9fcbd320efc16db3820aff59f93))
* **capture:** stop SVG animations before the screenshot ([#350](https://github.com/krystxf/storydiff/issues/350)) ([3463379](https://github.com/krystxf/storydiff/commit/34633791caee472f8269afbe65a9e91dd0a60393))
* **cli:** build the base with its own package of the repository root ([#287](https://github.com/krystxf/storydiff/issues/287)) ([4c6b3fa](https://github.com/krystxf/storydiff/commit/4c6b3faf1f3b742250e89f5a572220784bbd6bfa))
* **cli:** build the base with your ignored .env files ([#230](https://github.com/krystxf/storydiff/issues/230)) ([d920821](https://github.com/krystxf/storydiff/commit/d920821ba0568678cacd252b2b79cd7667c0fa15))
* **cli:** build the base without letting pnpm install into your node_modules ([#406](https://github.com/krystxf/storydiff/issues/406)) ([dd97d5f](https://github.com/krystxf/storydiff/commit/dd97d5f790b6717aecefc218d1159eae1474e688))
* **cli:** end a story, a device command or a download that hangs, instead of waiting without a limit ([35baec2](https://github.com/krystxf/storydiff/commit/35baec25fc75d1142ebfa5a5bb1415c8bea62c3e))
* **cli:** fetch a nested submodule from its server ([#382](https://github.com/krystxf/storydiff/issues/382)) ([bdaff5c](https://github.com/krystxf/storydiff/commit/bdaff5c829949028b8c09d85f8756fae66a0a5a9))
* **cli:** give captures that run at the same time different ports ([#235](https://github.com/krystxf/storydiff/issues/235)) ([b63a81a](https://github.com/krystxf/storydiff/commit/b63a81a52ef83763b3b6ce93ea6e5be722e721b2))
* **cli:** give the base the node_modules of a deep folder ([#296](https://github.com/krystxf/storydiff/issues/296)) ([b0a1eb9](https://github.com/krystxf/storydiff/commit/b0a1eb948b34f762f1447a8b0a4561f816eb33a3))
* **cli:** keep git's records of other worktrees ([#224](https://github.com/krystxf/storydiff/issues/224)) ([0790965](https://github.com/krystxf/storydiff/commit/079096554941cebbac30b45e343bb42399f608b0))
* **cli:** keep the links in a cached build on another volume ([#383](https://github.com/krystxf/storydiff/issues/383)) ([55b6dc3](https://github.com/krystxf/storydiff/commit/55b6dc37ac705a128bbca37ec3b77df38ecb847b))
* **cli:** let a pull request that repairs a throwing story be approved ([#404](https://github.com/krystxf/storydiff/issues/404)) ([4d8346e](https://github.com/krystxf/storydiff/commit/4d8346e404d62381c04e1edef0c04150397bb251))
* **cli:** let React Native runs in one folder wait for each other ([#229](https://github.com/krystxf/storydiff/issues/229)) ([0197789](https://github.com/krystxf/storydiff/commit/01977891b4a8bc04f9b875cd3c033048b389ef7c))
* **cli:** name a cached device base by its full commit ([#385](https://github.com/krystxf/storydiff/issues/385)) ([6642e21](https://github.com/krystxf/storydiff/commit/6642e214b49485e4cc247a5d8800592416e2bbf9))
* **cli:** put the settings of a simulator or emulator back, also after a second Ctrl+C ([35baec2](https://github.com/krystxf/storydiff/commit/35baec25fc75d1142ebfa5a5bb1415c8bea62c3e))
* **cli:** remove the folder of a killed run with the same pid ([#384](https://github.com/krystxf/storydiff/issues/384)) ([44b6ed7](https://github.com/krystxf/storydiff/commit/44b6ed7d94ee27d1546593380518be40ebe2d47f))
* **cli:** repair a half-installed Chromium ([#379](https://github.com/krystxf/storydiff/issues/379)) ([8733426](https://github.com/krystxf/storydiff/commit/87334264996930d30b9f24d8369eb3a846f74dec))
* **cli:** report the result of this run, not of one that ends at the same time ([#306](https://github.com/krystxf/storydiff/issues/306)) ([6304a9d](https://github.com/krystxf/storydiff/commit/6304a9d9c2c964c4f74839981569c7aac8950bf1))
* **cli:** reserve the port of a capture until it ends ([#244](https://github.com/krystxf/storydiff/issues/244)) ([73d234f](https://github.com/krystxf/storydiff/commit/73d234f160be989db512ddb6361dfc8a3bca18ed))
* **cli:** say what to do next when something is missing ([#431](https://github.com/krystxf/storydiff/issues/431)) ([6ce8241](https://github.com/krystxf/storydiff/commit/6ce82416bb4a252937dfc6bb6f6977490655533f))
* **cli:** say why git does not take the folder for a repository ([#265](https://github.com/krystxf/storydiff/issues/265)) ([078fcb6](https://github.com/krystxf/storydiff/commit/078fcb649bcbac904becf21a362e8ea787a388af))
* **cli:** serve WebAssembly with its type in a capture ([#381](https://github.com/krystxf/storydiff/issues/381)) ([bef9dd3](https://github.com/krystxf/storydiff/commit/bef9dd391d9d200a508ed7e8ae430723ae16d47d))
* **cli:** show adb's own error when pinning the status bar fails ([#347](https://github.com/krystxf/storydiff/issues/347)) ([7eefade](https://github.com/krystxf/storydiff/commit/7eefade7405df79cc81cfa44d62cb0f7d168a41b))
* **cli:** stop everything that a failed build left running, and end the capture when the browser dies ([35baec2](https://github.com/krystxf/storydiff/commit/35baec25fc75d1142ebfa5a5bb1415c8bea62c3e))
* **cli:** stop taking screenshots when storydiff was killed ([#227](https://github.com/krystxf/storydiff/issues/227)) ([43cb7b6](https://github.com/krystxf/storydiff/commit/43cb7b618d9c0c798e96d9ebc8f893aeff958f81))
* **cli:** stop when git cannot read the base, instead of calling it empty ([#289](https://github.com/krystxf/storydiff/issues/289)) ([13fe565](https://github.com/krystxf/storydiff/commit/13fe56586d621c3a9c1dd208506b11a573bf9db3))
* **cli:** suggest an install command that works at the base ([#386](https://github.com/krystxf/storydiff/issues/386)) ([2417eee](https://github.com/krystxf/storydiff/commit/2417eee6f106dac9b584959ae8ded644efbb0fd0))
* **cli:** take the screenshots in UTC ([#380](https://github.com/krystxf/storydiff/issues/380)) ([b1180de](https://github.com/krystxf/storydiff/commit/b1180de87cf6fe6884fc3fb80a8639d4bfb51b65))
* **cli:** warn about a story captured before it finished rendering ([#262](https://github.com/krystxf/storydiff/issues/262)) ([e8f972b](https://github.com/krystxf/storydiff/commit/e8f972b47754cbab2f063f9d498a2011b738b79a))
* do not skip "Small Variants" along with "All Variants" ([#432](https://github.com/krystxf/storydiff/issues/432)) ([941528a](https://github.com/krystxf/storydiff/commit/941528a6e150f6303274ef845e2d100145a8b97f))
* **ios:** do not take the stories of a cloned Swift package for the app's ([#334](https://github.com/krystxf/storydiff/issues/334)) ([db5f549](https://github.com/krystxf/storydiff/commit/db5f549c4a0b308ae43698fd08af8efbec7fba8e))
* **native-a11y:** accept thin text that is blended in linear light ([#374](https://github.com/krystxf/storydiff/issues/374)) ([bc1291c](https://github.com/krystxf/storydiff/commit/bc1291c1a077efad4c90428cc7686c0f59630e46))
* **native-a11y:** check nested text at the size and weight it is drawn with ([#364](https://github.com/krystxf/storydiff/issues/364)) ([091275d](https://github.com/krystxf/storydiff/commit/091275d9730619fa8055376317fe3ed8cffc25b6))
* **native-a11y:** have a status without checks give its reason ([#372](https://github.com/krystxf/storydiff/issues/372)) ([752950b](https://github.com/krystxf/storydiff/commit/752950b162d9ae91aedb7a4a5bbce031a1211071))
* **native-a11y:** read a color written as a number as React Native does ([#348](https://github.com/krystxf/storydiff/issues/348)) ([fef73e9](https://github.com/krystxf/storydiff/commit/fef73e93d369099dda498a452f25a01d238ef8b3))
* **native-a11y:** read hsl() colors ([#349](https://github.com/krystxf/storydiff/issues/349)) ([9b3891a](https://github.com/krystxf/storydiff/commit/9b3891a8dc50aa1b99e41bbecd6db28d71eb315f))
* **native:** choose no simulator that the selected Xcode cannot build an app for ([#396](https://github.com/krystxf/storydiff/issues/396)) ([22d2855](https://github.com/krystxf/storydiff/commit/22d28559c668cefcd3e83d1342ac946d65a9496a))
* **native:** do not count a hidden comment as an approval ([#228](https://github.com/krystxf/storydiff/issues/228)) ([ac29300](https://github.com/krystxf/storydiff/commit/ac2930043edda28a0cf522cb3140b0e89f8d0702))
* **native:** do not count an approval that a fence shows as code ([#255](https://github.com/krystxf/storydiff/issues/255)) ([0f93c4c](https://github.com/krystxf/storydiff/commit/0f93c4c344fcdca3043ce88de21a18a90b6ba07f))
* **native:** do not report covered text as a contrast violation ([#315](https://github.com/krystxf/storydiff/issues/315)) ([bb3fddc](https://github.com/krystxf/storydiff/commit/bb3fddc9ac87170c8cd6e60a71a7ca402372de75))
* **native:** download expo go again when the connection breaks off ([#425](https://github.com/krystxf/storydiff/issues/425)) ([e68afa8](https://github.com/krystxf/storydiff/commit/e68afa8fc648ffee0570bc7f4beca1f022e61c45))
* **native:** download Expo Go for the simulator in one run at a time ([#301](https://github.com/krystxf/storydiff/issues/301)) ([87bcce7](https://github.com/krystxf/storydiff/commit/87bcce776c1c45683f4e589cd903f4fcc97be52b))
* **native:** give an android phone two minutes for its status bar ([#420](https://github.com/krystxf/storydiff/issues/420)) ([506506c](https://github.com/krystxf/storydiff/commit/506506c4cdab1318a900a67d7fabbb745793c69c))
* **native:** give the simulator helpers their version comparison back ([#407](https://github.com/krystxf/storydiff/issues/407)) ([63a9ad8](https://github.com/krystxf/storydiff/commit/63a9ad85062fa9ac1b6bdf0b60f292d52a76f439))
* **native:** give up on a simulator that does not boot ([#304](https://github.com/krystxf/storydiff/issues/304)) ([cbf9df6](https://github.com/krystxf/storydiff/commit/cbf9df6c159a8c6313b6f041da9f538e39deb022))
* **native:** hide the gesture bar of an Android emulator ([#416](https://github.com/krystxf/storydiff/issues/416)) ([ced449d](https://github.com/krystxf/storydiff/commit/ced449d820f9ee148eb211055636a8955fe4c95a))
* **native:** keep a base of its own for each name and model of iPhone ([#297](https://github.com/krystxf/storydiff/issues/297)) ([3c48f5d](https://github.com/krystxf/storydiff/commit/3c48f5de139e6d939c9d8c71c358b1f862ff17f1))
* **native:** keep the mobile signal out of the screenshots of a whole Android screen ([#412](https://github.com/krystxf/storydiff/issues/412)) ([938dbef](https://github.com/krystxf/storydiff/commit/938dbef261fb22ac1f0a5265a4237d9fc06947dc))
* **native:** let Ctrl+C stop the read of an Android device's settings ([#309](https://github.com/krystxf/storydiff/issues/309)) ([588a78c](https://github.com/krystxf/storydiff/commit/588a78c0fbed3b5abd16792d76fdc562a90fc394))
* **native:** pin the status bar of an Android 15 or 16 emulator that has just booted ([#411](https://github.com/krystxf/storydiff/issues/411)) ([a50a606](https://github.com/krystxf/storydiff/commit/a50a606d5b8780872361285b6c34b769de9831be))
* **native:** round a touch area before it is compared with the minimum ([#322](https://github.com/krystxf/storydiff/issues/322)) ([4090128](https://github.com/krystxf/storydiff/commit/4090128f50f2f3a24475870a16454a8a6c6d7bf5))
* **native:** shut down a simulator that stopped after it was listed ([#398](https://github.com/krystxf/storydiff/issues/398)) ([caf700f](https://github.com/krystxf/storydiff/commit/caf700fb1bb0cae406ec46740d8b797748f320c8))
* **native:** skip the contrast of text that is off screen ([#324](https://github.com/krystxf/storydiff/issues/324)) ([aa1bfef](https://github.com/krystxf/storydiff/commit/aa1bfef71ccce4b106cac2012ec7f52140939867))
* **native:** take the base again when Expo Go on the iPhone was updated ([#377](https://github.com/krystxf/storydiff/issues/377)) ([baa895a](https://github.com/krystxf/storydiff/commit/baa895a210b4adb88a8ca749a2a45b6897b0edda))
* **native:** warn that the base has no stories, also from the cache ([#288](https://github.com/krystxf/storydiff/issues/288)) ([cdeca25](https://github.com/krystxf/storydiff/commit/cdeca252764894524ac0d81d07eab450fd62c08d))
* **native:** warn when the base is built without the changes of earlier steps ([#376](https://github.com/krystxf/storydiff/issues/376)) ([cd92165](https://github.com/krystxf/storydiff/commit/cd921656fe9491bc0b36ddba2b56569e35133697))
* **react-native:** find expo in the root of a workspace ([#226](https://github.com/krystxf/storydiff/issues/226)) ([b63390b](https://github.com/krystxf/storydiff/commit/b63390b35ad235ed003f06a8f87a42851726d519))
* **react-native:** let links open Expo Go on the simulator without asking ([#278](https://github.com/krystxf/storydiff/issues/278)) ([7887131](https://github.com/krystxf/storydiff/commit/78871315c6b2cd6022b26457207e64121105f803))
* **react-native:** start again when the start command quits on a slow simulator ([#277](https://github.com/krystxf/storydiff/issues/277)) ([d21e5e5](https://github.com/krystxf/storydiff/commit/d21e5e5830dfb9a9e8abab9808a9e0aacc087ad6))
* **report:** compare every element of an accessibility rule ([#307](https://github.com/krystxf/storydiff/issues/307)) ([61e264d](https://github.com/krystxf/storydiff/commit/61e264dbd1e9d8ee38872e25598da1f6c6e6f844))
* **report:** count stories, not captures, when there is nothing to open ([#314](https://github.com/krystxf/storydiff/issues/314)) ([0b93568](https://github.com/krystxf/storydiff/commit/0b9356896b1ffab17a842faed5d6e453625bb680))
* **report:** draw a story where its screenshot has it ([#392](https://github.com/krystxf/storydiff/issues/392)) ([cee8dee](https://github.com/krystxf/storydiff/commit/cee8deea9ec13c24f7155b2d105d0c2a6cf507b4))
* **report:** draw the wordmark instead of loading its font ([#410](https://github.com/krystxf/storydiff/issues/410)) ([90af074](https://github.com/krystxf/storydiff/commit/90af07496b88c0398f98d18741b85de450802341))
* **report:** go to the newer report while the reader waits on the page ([#280](https://github.com/krystxf/storydiff/issues/280)) ([9b305b4](https://github.com/krystxf/storydiff/commit/9b305b46aac2218de4579e639463493e86441e29))
* **report:** keep the focus on Next and Previous at the ends of the list ([#310](https://github.com/krystxf/storydiff/issues/310)) ([9168dfe](https://github.com/krystxf/storydiff/commit/9168dfe58a69cdba882a65a7d94bb66b3fe5db7e))
* **report:** keep the story list open on a phone while the reader is in it ([#299](https://github.com/krystxf/storydiff/issues/299)) ([5c2ed5e](https://github.com/krystxf/storydiff/commit/5c2ed5e5e87936bd610ebbe73e8a3245d17c6e53))
* **report:** leave the browser's Back shortcut alone on the swipe divider ([#361](https://github.com/krystxf/storydiff/issues/361)) ([c58d435](https://github.com/krystxf/storydiff/commit/c58d435cd3cb2c8c3dab9f6cac68420f41d2ba89))
* **report:** leave Up and Down to the control that has the focus ([#303](https://github.com/krystxf/storydiff/issues/303)) ([63312e3](https://github.com/krystxf/storydiff/commit/63312e3a4900aacd13cc9e9d03ff20e3655727b8))
* **report:** let a held K repeat after the command menu was opened ([#360](https://github.com/krystxf/storydiff/issues/360)) ([bb7e86f](https://github.com/krystxf/storydiff/commit/bb7e86f9382ef60123bdae2a6f26a19598d14d7f))
* **report:** move on after a saved decision when an earlier one fails ([#356](https://github.com/krystxf/storydiff/issues/356)) ([bd7c770](https://github.com/krystxf/storydiff/commit/bd7c770b30699af3e9b241cb03e2529d550a7c07))
* **report:** move on to the story list when a pressed button goes away ([#362](https://github.com/krystxf/storydiff/issues/362)) ([cc7f0fb](https://github.com/krystxf/storydiff/commit/cc7f0fb95be664332256ed872ac9eab5da4be9df))
* **report:** refuse a page that is no report in the dev script ([#358](https://github.com/krystxf/storydiff/issues/358)) ([ff93145](https://github.com/krystxf/storydiff/commit/ff93145a69496e7df9ef0be93b2f009fa4e48b7a))
* **report:** show the error of a story that throws ([#368](https://github.com/krystxf/storydiff/issues/368)) ([a133e56](https://github.com/krystxf/storydiff/commit/a133e56fedaad97ae993f7c78dd143abee98ea64))
* **review:** do not drop a changed story without a look ([#388](https://github.com/krystxf/storydiff/issues/388)) ([e8150a7](https://github.com/krystxf/storydiff/commit/e8150a7c23621f48e12efa568e95d4a40826641b))
* **review:** do not look for approvals in the shared temp folder ([#285](https://github.com/krystxf/storydiff/issues/285)) ([64daab4](https://github.com/krystxf/storydiff/commit/64daab4b60d98bae0917053450de3ea1b871d89d))
* **review:** keep the review open when one request fails after the events stop ([#295](https://github.com/krystxf/storydiff/issues/295)) ([0696fc5](https://github.com/krystxf/storydiff/commit/0696fc57e93b24c130aaf5d98ea7629b0b270e84))
* **review:** let --port 80 open its own review ([#355](https://github.com/krystxf/storydiff/issues/355)) ([10ea330](https://github.com/krystxf/storydiff/commit/10ea33096cc62cb578fed0224fba98f857c1fac3))
* **review:** name the device in the printed result of a review ([#354](https://github.com/krystxf/storydiff/issues/354)) ([7878e0d](https://github.com/krystxf/storydiff/commit/7878e0dc06e0b6e6c5462aa5deeeb14f1546385c))
* **review:** read an email owner as github does ([#428](https://github.com/krystxf/storydiff/issues/428)) ([dc849be](https://github.com/krystxf/storydiff/commit/dc849bef8ae72d2d17624073819f23d6fde7543b))
* **review:** refuse a decision whose body comes after the end ([#264](https://github.com/krystxf/storydiff/issues/264)) ([f6573e2](https://github.com/krystxf/storydiff/commit/f6573e290aedb94167f80ae2ef023e30fb31b3c3))
* **review:** say how many verdicts of a reviewer do not count ([#434](https://github.com/krystxf/storydiff/issues/434)) ([7c9d409](https://github.com/krystxf/storydiff/commit/7c9d40965e20ca830b36e460bc01432063ba2e6c))
* **review:** say what a reviewer can do ([#429](https://github.com/krystxf/storydiff/issues/429)) ([b3a77ef](https://github.com/krystxf/storydiff/commit/b3a77ef5c9b9b88bf210617293311835cff168a1))


### Performance Improvements

* **native-a11y:** compare each color of a text once ([#351](https://github.com/krystxf/storydiff/issues/351)) ([ac22594](https://github.com/krystxf/storydiff/commit/ac22594ba31526ef809b5ceb74644c282265cb34))


### Code Refactoring

* **cli:** convert the codebase to effect ([#175](https://github.com/krystxf/storydiff/issues/175)) ([35baec2](https://github.com/krystxf/storydiff/commit/35baec25fc75d1142ebfa5a5bb1415c8bea62c3e))

## [0.8.0](https://github.com/krystxf/storydiff/compare/storydiff-cli-v0.7.0...storydiff-cli-v0.8.0) (2026-12-23)


### ⚠ BREAKING CHANGES

* **cli:** the cache of base screenshots has moved:
    * It is `.storydiff/cache` in the root of the main checkout, also in a monorepo and with `--out`. Caches in `apps/web/.storydiff/cache` or in the `cache/` of an `--out` folder are not read any more: delete them, and have a CI job that saves the cache save the new path.
    * Every base is captured again once, also in a repository with one package. Cache folders of 0.7.0 and older are not used, do not count for `--cache-limit`, and are not removed by it or by `--clear-cache`: delete them by hand.
    * storydiff stops when `.storydiff` or `.storydiff/cache` is a symbolic link, or when `--out` names a folder in the cache: replace the link with a folder, or name another folder.
* **review:** `storydiff --review` passes less than before, and its report has moved:
    * A review with a story that could not be captured, in your working tree or on the base, exits 1 and names the story. It exited 0 when everything else was approved or nothing else had changed. `review.result` in the `--json` result is then `errors`, a new value, instead of `approved`.
    * `--review` with `--fail-on-changes` stops with an error: leave `--fail-on-changes` out.
    * The report and the pictures of a review are in `.storydiff/reviews/<start>-<pid>/`, not in `.storydiff/out`: read the path from `report` in the `--json` result.
    * `V` on an approved story no longer takes the approval back: use Withdraw next to it. The review's local API refuses a decision on only some of a story's themes.
* **action:** the web action now fails when `build-command` writes no new `index.json` to `static-dir`: with Turborepo or Nx, name that folder in the `outputs` of the Storybook task; if your built Storybook is committed and `build-command` does nothing, set `build-command` to `git checkout -- <static-dir>`.
* **cli:** the images of a run outside a pull request are now WebP, not PNG: their paths in `--json` and `report.json` usually end in `.webp`. A script must take each path as it is, and not expect `.png`. An image stays PNG when `sharp` is not installed, or when WebP would be larger or cannot hold its size.
* **deps:** the CLI and the actions measure color differences in a new way, so the same screenshots and threshold can give another result. At `0.1`, `#ef4444` to `#dc2626` no longer counts as changed, and `#1d4ed8` to `#1e40af` now does. If you set a threshold yourself, check it again.
* **cli:** the CLI now needs Node 22.12 or newer (was 20.11); upgrade Node before you upgrade storydiff-cli.
* **cli:** the CLI and the web action give new results and refuse some input they accepted before:
    * CLI: `--threshold` now defaults to `0.03` for web stories (was `0.1`), so more stories can show as changed; pass `--threshold 0.1` for the old default (the web action keeps `0.1`).
    * CLI: `--fail-on-changes` also exits 1 when stories were only added or removed, or could not be captured; a script that allows some of these must read `totals` and `errors` from `--json` instead.
    * CLI: for web stories, a base that lacks your folder or has no Storybook is no longer an error: every story shows as added, with a warning, and the run exits 0; pass `--fail-on-changes` to get exit 1.
    * CLI: `--no-open=false`, and the same for other flags, now turns the flag off (it turned it on before); remove `=false` where you meant the flag to be on.
    * CLI: a story that throws is listed in `errors` of the JSON, not in `changes`; scripts must read both.
    * CLI and web action: screenshots now include what a story draws outside its root; approve those stories again.
    * CLI and web action: a story still loading after 30 seconds is captured with a warning instead of failing; check the log for warnings if a job relied on that failure.
    * CLI, web action and React Native: story ids of more than 200 characters, or with characters other than `A-Z`, `a-z`, `0-9`, `.`, `_` and `-` (accents or Japanese, for example), get new file names and keys; approve those stories again, in open pull requests and in `--review`.
    * CLI: a Storybook without stories is now an error; fix the `stories` globs or `--ignore-story-names`.
    * CLI: a build that writes no new `index.json` is now an error; name the folder it writes to with `--static-dir`, and if you relied on a Storybook built earlier, copy or build it in `--build-command`.
    * CLI: an `--out` whose `head/` or `out/` holds files of yours is now refused; choose another folder.
    * CLI: two different refs, an empty value, or an option where a value belongs are now errors; correct the command (write `--out=--odd` for a value that starts with dashes).
    * CLI: `--timeout`, `--no-focus` and `--port` without `--review`, a `--timeout` over 35,791 minutes, and options that storydiff does not know are now errors; leave them out.
    * CLI: a theme name can have only letters, digits, `-` and `_`; rename a theme like `high contrast` in `--themes` and in the `theme` global of `.storybook/preview`.
    * CLI: in a monorepo, the base is now built with the base commit's own packages, not with those of your working tree. If your packages are built and their output is not committed, pass `--base-install` with a command that installs and builds them.
* **cli:** builds and installs that the CLI starts get no keyboard input any more. A question they ask gets no answer, and `npx`, the default build command, installs a missing package without asking. Answer such a question in the command itself, for example with `--yes`.

### Features

* **cli:** capture react native stories on an android emulator ([#126](https://github.com/krystxf/storydiff/issues/126)) ([6858a3f](https://github.com/krystxf/storydiff/commit/6858a3f4e93507f841508c4ae40d6381f2b4af56))
* **cli:** decide a pull request from review blocks ([#103](https://github.com/krystxf/storydiff/issues/103)) ([dbfff05](https://github.com/krystxf/storydiff/commit/dbfff05c4b049c9f19c33d8c8064181ae8592ed3))
* **cli:** save the images of a local run as webp ([#159](https://github.com/krystxf/storydiff/issues/159)) ([eb1249c](https://github.com/krystxf/storydiff/commit/eb1249c885f70458442f76001d87421d16b68f2a))
* **cli:** share one cache between git worktrees, in the main checkout and never in --out ([#106](https://github.com/krystxf/storydiff/issues/106)) ([9b281fd](https://github.com/krystxf/storydiff/commit/9b281fd68ea076a673a228943f122e888b78bab4))
* **cli:** show unchanged React Native stories in the report ([#109](https://github.com/krystxf/storydiff/issues/109)) ([3a82bdf](https://github.com/krystxf/storydiff/commit/3a82bdf87b174381d6fd1eb3658c4892264ff000))
* **report:** carry the review of the pull request ([#104](https://github.com/krystxf/storydiff/issues/104)) ([2b016bb](https://github.com/krystxf/storydiff/commit/2b016bba3c1a3e43df57ddda0ed1d71dfc2741dc))
* **report:** record the file each story comes from ([#128](https://github.com/krystxf/storydiff/issues/128)) ([7a68570](https://github.com/krystxf/storydiff/commit/7a68570b2699153f103a987e715100198f1f179d))
* **ui:** add avatar, badge and textarea ([#130](https://github.com/krystxf/storydiff/issues/130)) ([a0612ec](https://github.com/krystxf/storydiff/commit/a0612ec141f3e8798024f07cf0c5c00dda6bb2ff))
* **ui:** share the primitives and add a Storybook app ([#73](https://github.com/krystxf/storydiff/issues/73)) ([5d5b8e0](https://github.com/krystxf/storydiff/commit/5d5b8e0aea4c53b3c239fac8fbcab136002917cc))
* **ui:** show the website's components in the Storybook ([#83](https://github.com/krystxf/storydiff/issues/83)) ([98d4bc7](https://github.com/krystxf/storydiff/commit/98d4bc7162aa2e499f2bfe43e229b743cef002c9))


### Bug Fixes

* **action:** call the API that GITHUB_API_URL names ([be54b68](https://github.com/krystxf/storydiff/commit/be54b68a5e99895b8e267485c7e55ac55f5c9d25))
* **action:** do not delete an artifact named artifact ([#120](https://github.com/krystxf/storydiff/issues/120)) ([8b56099](https://github.com/krystxf/storydiff/commit/8b56099239f19db357650a34dde20d2fb9e70760))
* **action:** do not hang on a hostile comment ([#134](https://github.com/krystxf/storydiff/issues/134)) ([7963977](https://github.com/krystxf/storydiff/commit/79639779279cabe8e4d8215c2ff5c72453ece7c6))
* **action:** download the native captures straight into their folder ([#141](https://github.com/krystxf/storydiff/issues/141)) ([92a5b54](https://github.com/krystxf/storydiff/commit/92a5b54878a77fc2b325bece148f38da0927a86f))
* **action:** fail closed on a report the approval check cannot read ([#99](https://github.com/krystxf/storydiff/issues/99)) ([a7ffd23](https://github.com/krystxf/storydiff/commit/a7ffd2356db42e21b3c591a88337c20908e599eb))
* **action:** fail when a build leaves no new Storybook ([#138](https://github.com/krystxf/storydiff/issues/138)) ([567f330](https://github.com/krystxf/storydiff/commit/567f3307e54ce48effbd1f43059b6012b066c61a))
* **action:** force and restore the base checkout ([#77](https://github.com/krystxf/storydiff/issues/77)) ([494cdf4](https://github.com/krystxf/storydiff/commit/494cdf4280ed9f3f9bc2e3fdcb033e6ecfe8e7a9))
* **action:** keep the approvals when writing a long report fails ([#153](https://github.com/krystxf/storydiff/issues/153)) ([a611dbf](https://github.com/krystxf/storydiff/commit/a611dbf4c3011bf098d7887b830d97bc5c87fb18))
* **action:** keep the token out of a failed request's error ([#124](https://github.com/krystxf/storydiff/issues/124)) ([2334079](https://github.com/krystxf/storydiff/commit/2334079c39ec2e144a21abc431b5de00d9b65e13))
* **action:** link only to addresses the action makes ([#144](https://github.com/krystxf/storydiff/issues/144)) ([a55065c](https://github.com/krystxf/storydiff/commit/a55065cef3e358c712109c7c9c0d697d5ee77a64))
* **action:** read a pull request of exactly 10,000 comments ([#155](https://github.com/krystxf/storydiff/issues/155)) ([26a73d9](https://github.com/krystxf/storydiff/commit/26a73d97a3a8440f4e00e6d4e90cb6f83643993d))
* **action:** read an empty themes input as light,dark, and refuse an option without its value ([#127](https://github.com/krystxf/storydiff/issues/127)) ([5c20c3e](https://github.com/krystxf/storydiff/commit/5c20c3e987b60c5ef8b15d63c610869a861dac39))
* **action:** set an error when an approver's access cannot be read ([#148](https://github.com/krystxf/storydiff/issues/148)) ([e553346](https://github.com/krystxf/storydiff/commit/e55334685139937871f8630d586224a34772744e))
* **action:** show GitHub's answer when an upload comment cannot be read ([#113](https://github.com/krystxf/storydiff/issues/113)) ([81bc004](https://github.com/krystxf/storydiff/commit/81bc004c9769fc65cee6a6b460be2c5cc47a66d1))
* **approvals:** bind approvals to what was approved and to who may approve ([#64](https://github.com/krystxf/storydiff/issues/64)) ([5d36252](https://github.com/krystxf/storydiff/commit/5d36252f41f19168983f63aca1b7d7efae207d08))
* **approvals:** escape the report in the comment and read approvals as GitHub shows them ([5455ef2](https://github.com/krystxf/storydiff/commit/5455ef23bd7b49eda1df3946cdc1910b190b4bfc))
* **approvals:** ignore a note after an approval line ([9c24d97](https://github.com/krystxf/storydiff/commit/9c24d979cfab9bf59fd825aa32d36834aa3ee1ec))
* **approvals:** keep every report comment under GitHub's limit and read all comments ([bad824f](https://github.com/krystxf/storydiff/commit/bad824fdbc5736dabfd1859fedb8e05850826cda))
* **approvals:** leave a report comment that has not changed as it is ([5346618](https://github.com/krystxf/storydiff/commit/5346618ea7229aca66f16395b07505d8008bec31))
* **approvals:** let an approval cover only the look it was written for ([a0f55c7](https://github.com/krystxf/storydiff/commit/a0f55c75e252b1c2d4b726409366fa708a222fb0))
* **approvals:** let only people with write access approve ([a6d8461](https://github.com/krystxf/storydiff/commit/a6d84612fd3c4b3032945247b41674e848a3c6cc))
* **approvals:** re-evaluate only a report that this workflow made for the PR head ([456dbf7](https://github.com/krystxf/storydiff/commit/456dbf7259981e2d799728d5af4660d5ef6f7c1b))
* **approvals:** update only report comments that the token itself wrote ([387057a](https://github.com/krystxf/storydiff/commit/387057a4d1cc2912607ba9173c5faa2804d409f6))
* **capture:** capture what a story portals to the body, after Storybook says it rendered ([c20c413](https://github.com/krystxf/storydiff/commit/c20c41376bc2147680a0f443746827ebc27c6347))
* **capture:** give each story a browser profile of its own ([#149](https://github.com/krystxf/storydiff/issues/149)) ([ec2d323](https://github.com/krystxf/storydiff/commit/ec2d3233003a1c44487501bc209c6c4db29262ec))
* **capture:** give story ids that are not filename-safe a key of their own ([8cc8399](https://github.com/krystxf/storydiff/commit/8cc8399274cff31ffb852bfc78098fd781d50c2f))
* **capture:** keep the static server inside the build folder ([778a6be](https://github.com/krystxf/storydiff/commit/778a6bef83a7a57009c7356aed2c6f22e5d4d79f))
* **capture:** open a new page after a story that failed ([#146](https://github.com/krystxf/storydiff/issues/146)) ([1a5c4ae](https://github.com/krystxf/storydiff/commit/1a5c4ae4f6efb236e7da406beda19c3e17f200c4))
* **capture:** stop waiting for a file that never comes ([#145](https://github.com/krystxf/storydiff/issues/145)) ([23125c6](https://github.com/krystxf/storydiff/commit/23125c620d2f5d3099fcfd6808f9a3add850ec39))
* **cli:** build the base with the base commit's workspace packages ([ad53d31](https://github.com/krystxf/storydiff/commit/ad53d31b79f8207f8f821477c698a842fe33fdd9))
* **cli:** check the port early and stop the whole build on a signal ([#76](https://github.com/krystxf/storydiff/issues/76)) ([505f524](https://github.com/krystxf/storydiff/commit/505f5249a84cb911197e72bdc2c7211c24f1c757))
* **cli:** close the false-unchanged cases found in review ([#63](https://github.com/krystxf/storydiff/issues/63)) ([2ef3e14](https://github.com/krystxf/storydiff/commit/2ef3e14612b10c7a77e31c17b502b6b5bf35ba5d))
* **cli:** correct what the messages say about approvals and failed captures ([#90](https://github.com/krystxf/storydiff/issues/90)) ([17bb592](https://github.com/krystxf/storydiff/commit/17bb592f965c01fd567fb4b5caa1b9471a295418))
* **cli:** fix the bugs found by exploratory testing ([#81](https://github.com/krystxf/storydiff/issues/81)) ([3764836](https://github.com/krystxf/storydiff/commit/37648368c69185af8abf7eb845ff0c40c7605198))
* **cli:** go on when a folder of an earlier run is in the way ([#196](https://github.com/krystxf/storydiff/issues/196)) ([b428e0c](https://github.com/krystxf/storydiff/commit/b428e0cb562299a7651ed708946e7a26717f29f0))
* **cli:** keep the caught error as the cause of the one thrown ([082878a](https://github.com/krystxf/storydiff/commit/082878a5b12bafcec2e13e52c2dfe5e999c56721))
* **cli:** print all of a long result to a pipe ([#195](https://github.com/krystxf/storydiff/issues/195)) ([b9352bf](https://github.com/krystxf/storydiff/commit/b9352bf3f2b12e21eb591c1f055eea9f839154da))
* **cli:** reject theme names with characters other than letters, digits, - and _ ([86790fa](https://github.com/krystxf/storydiff/commit/86790fa83bb942e80f85b25e9f24c5cf2f661fc2))
* **cli:** reject unknown options instead of taking the next argument ([7434c91](https://github.com/krystxf/storydiff/commit/7434c914f5a80818ba3f93aaebcc909c76560c5e))
* **cli:** remove the base checkout when stopped by a signal ([3aab92f](https://github.com/krystxf/storydiff/commit/3aab92fb539d8e53acf0587ccc788c278e83adca))
* **cli:** reuse cached base screenshots only when they were made the same way ([c180126](https://github.com/krystxf/storydiff/commit/c180126f211962cc2ea36d070dd3d79125568e5b))
* **cli:** take a free port where no outgoing connection can take it first ([#168](https://github.com/krystxf/storydiff/issues/168)) ([bcb7752](https://github.com/krystxf/storydiff/commit/bcb7752028db3b6c8375c36f9c7f862973511ed3))
* **cli:** take the React Native base again when a setting that changes it did ([#89](https://github.com/krystxf/storydiff/issues/89)) ([3203b6d](https://github.com/krystxf/storydiff/commit/3203b6d179c7d82136b0205387ca1b3f1dfcf578))
* **diff:** count a story as changed only when some pixel differs ([e1bfc36](https://github.com/krystxf/storydiff/commit/e1bfc362e3339a0e60985fa4802bcbc9c28392bc))
* **diff:** report stories that could not be captured as errors ([16b5866](https://github.com/krystxf/storydiff/commit/16b58666705c846253dd8d9b27edf2c64b44453d))
* **diff:** stop for a min-diff-pixels or threshold that is not a number ([6f2450e](https://github.com/krystxf/storydiff/commit/6f2450ed27ae5451e1c7da9e98c6029cb9de726d))
* fix the findings of the follow-up review ([#85](https://github.com/krystxf/storydiff/issues/85)) ([c151c7e](https://github.com/krystxf/storydiff/commit/c151c7ee04e180bc7d6738aad706945d5c0dedbf))
* **native-a11y:** stop the false positives found in review ([#67](https://github.com/krystxf/storydiff/issues/67)) ([c03ec45](https://github.com/krystxf/storydiff/commit/c03ec45072d2f77fd758cb828ded2c7f2d59dde7))
* **native:** check the capture manifests again in the report job ([8627df0](https://github.com/krystxf/storydiff/commit/8627df047776f20c753ecc1df8f7f827c365b9ed))
* **native:** keep story file names apart ([#75](https://github.com/krystxf/storydiff/issues/75)) ([7363dbb](https://github.com/krystxf/storydiff/commit/7363dbb096b2ab2ce8f56c803832c076d65a1ed5))
* **native:** validate the diff thresholds ([57689da](https://github.com/krystxf/storydiff/commit/57689dad813fb69c6c0e6718a9f5d010a127a19f))
* **react-native:** count every element of an accessibility rule ([#88](https://github.com/krystxf/storydiff/issues/88)) ([9f5f675](https://github.com/krystxf/storydiff/commit/9f5f67500cf9a0d5126cbe6df40841dd3b29cf88))
* **react-native:** fail clearly when the app stops rendering stories ([#66](https://github.com/krystxf/storydiff/issues/66)) ([2578615](https://github.com/krystxf/storydiff/commit/257861515385e86eb20bd03f79785181ade045ee))
* read an upload comment again when GitHub does not have it yet ([#94](https://github.com/krystxf/storydiff/issues/94)) ([01bc069](https://github.com/krystxf/storydiff/commit/01bc069f403274cd2fbbc82f4f747fc61b4355b3))
* **report:** keep the results when the report is too large ([#154](https://github.com/krystxf/storydiff/issues/154)) ([721ad5a](https://github.com/krystxf/storydiff/commit/721ad5a2314ffbb2e7a2144220bb707d13f9404c))
* **review:** answer 413 to an oversized request body ([8c72bbb](https://github.com/krystxf/storydiff/commit/8c72bbb3a242145b6812139a3dc0980db75128dc))
* **review:** answer HEAD requests on the review server ([5478c07](https://github.com/krystxf/storydiff/commit/5478c079b9bfdd487d586be414a0a18e00b75153))
* **review:** fail a review with a failed capture, and fix the bugs found by exploratory testing ([#74](https://github.com/krystxf/storydiff/issues/74)) ([034400f](https://github.com/krystxf/storydiff/commit/034400fe484d997e85993b63eedd7ad1c23b8c9c))
* **review:** forbid framing the review page ([a2aa891](https://github.com/krystxf/storydiff/commit/a2aa8918ff525e05dee6544e09e2a31ce4ef5dcc))
* **review:** harden the local review server ([#62](https://github.com/krystxf/storydiff/issues/62)) ([0403c70](https://github.com/krystxf/storydiff/commit/0403c706c30ef27f1347f2c9e4279aa317055939))
* **review:** keep an approvals file that cannot be read ([#152](https://github.com/krystxf/storydiff/issues/152)) ([8d6b71f](https://github.com/krystxf/storydiff/commit/8d6b71fe3dd40314e54e301302a3978ef19ef986))
* **review:** keep approvals in a private folder of the user's own ([d9160f8](https://github.com/krystxf/storydiff/commit/d9160f857e15b42d1861e5c8dbbac87f7b76d98e))
* **review:** keep the review token out of the report on disk ([3b09c5b](https://github.com/krystxf/storydiff/commit/3b09c5bb85f471c64c7904ff35f0a45843d52f9f))
* **review:** merge the decisions of two reviews of one repository ([8702de7](https://github.com/krystxf/storydiff/commit/8702de786349e88a0945329fd1df93a5505133da))
* **review:** print story names and reasons without control characters ([a1532a0](https://github.com/krystxf/storydiff/commit/a1532a07626c06b259483dc08053f005aec45366))
* **review:** print the result once when signals come while the review stops ([67a87bc](https://github.com/krystxf/storydiff/commit/67a87bc15d97759f5e8514bd930bdb4f3ac5efd8))
* **review:** read only well-formed entries of the approvals file ([6f46635](https://github.com/krystxf/storydiff/commit/6f46635d9c4e57b4d1b4849fb09f0978745cc902))
* **review:** save a decision before taking it ([7a7a044](https://github.com/krystxf/storydiff/commit/7a7a044adfb2972475afb8490cc72f5921f54888))
* **review:** say when the --port asked for is taken, and add a check for it ([12b1f62](https://github.com/krystxf/storydiff/commit/12b1f629386066c42d89fc250afc8ef9b8500539))
* **review:** serve no file outside the build by a link ([7edfaf5](https://github.com/krystxf/storydiff/commit/7edfaf5f42a8aa7f66ab98f041e941572d57fbbd))
* **viewer:** fix the findings of the viewer review ([#65](https://github.com/krystxf/storydiff/issues/65)) ([2971dac](https://github.com/krystxf/storydiff/commit/2971dac4561a07eb1ced57f70f71d5430c588f7a))
* **viewer:** keep the report open in Safari while J is held ([#131](https://github.com/krystxf/storydiff/issues/131)) ([ed33a59](https://github.com/krystxf/storydiff/commit/ed33a593888fd13b526264e63d5204d7476e2a38))
* **viewer:** show the dev server's page errors instead of hanging ([4499f2f](https://github.com/krystxf/storydiff/commit/4499f2f5c61a543c42259468fda2c6169d4334d3))


### Performance Improvements

* **action:** check access only for lines that name a changed story ([#156](https://github.com/krystxf/storydiff/issues/156)) ([1243c95](https://github.com/krystxf/storydiff/commit/1243c95965c092d33e0bf5cbf38363af5be7d355))
* **action:** look up the approvals of a story by name ([#157](https://github.com/krystxf/storydiff/issues/157)) ([17ecb93](https://github.com/krystxf/storydiff/commit/17ecb93deb54fa76b4753b028733d3239182a1bb))
* **diff:** skip screenshots with the same bytes ([#150](https://github.com/krystxf/storydiff/issues/150)) ([87fa82e](https://github.com/krystxf/storydiff/commit/87fa82ee06a8efe423361e1d58c0ef24915d5522))


### Code Refactoring

* **cli:** need node 22.12 and serve the built storybooks with hono ([#105](https://github.com/krystxf/storydiff/issues/105)) ([8c7ef99](https://github.com/krystxf/storydiff/commit/8c7ef9955f90d4d1999589836a72c7b012eb1c97))


### Build System

* **deps:** compare colors with pixelmatch 8 ([#118](https://github.com/krystxf/storydiff/issues/118)) ([02c9e64](https://github.com/krystxf/storydiff/commit/02c9e64f442b438a896d186c79a46091eb3d6507))
