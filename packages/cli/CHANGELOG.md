# Changelog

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
