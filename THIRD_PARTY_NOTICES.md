# Third-party notices

## Scope

- The source code in this repository is licensed under the [MIT License](LICENSE), except the
  third-party code listed below, which keeps its own license.
- The following assets are included so the application runs as deployed. They are **not** covered
  by the MIT License and are not licensed for reuse in other products:
  - the Contexta and Edition Loom names, marks and logos (`public/brand/`, `src/components/brand-mark.tsx`);
  - buddy artwork (`public/buddy-assets/`, `resources/buddies/`);
  - badge artwork (`public/badge-assets/`, `resources/badges/`);
  - wordbook cover artwork (`public/wordbook-covers/`, `resources/wordbook-covers/`);
  - preset learner avatars (`public/avatars/`);
  - reference voices (`services/tts-provider/voices/`).
- Fonts are not distributed with this repository ([ADR 0119](docs/decisions/0119-deliver-fonts-from-public-assets-and-host-mount.md)).
  Satoshi (Indian Type Foundry, Fontshare) and Tsanger YuYang (北京仓耳文字技术有限公司) are used
  under their own licenses in the deployed Contexta services only; obtain your own copies from
  [Fontshare](https://www.fontshare.com/fonts/satoshi) and [tsanger.cn](https://www.tsanger.cn/) to
  use them elsewhere. The synthetic test fonts in `test/fixtures/fonts/` are project-authored and MIT.
- The word lists in `resources/wordlists/` are licensed under CC BY-SA 4.0, not MIT (see below).
- Provider logos in `public/provider-icons/` are trademarks of their respective owners (see Lobe Icons below).

## @_mehrad/lamejs

The server-side WAV-to-MP3 encoder uses `@_mehrad/lamejs@2.0.0`, a TypeScript/ESM
port of LAME via jump3r and [zhuker/lamejs](https://github.com/zhuker/lamejs).
Upstream author: Alex Zhukov. Fork maintainer: Mehrad Meraji (`_mehrad`).
License declared by the package and upstream README: **LGPL-3.0**.

Maintenance and license checked on **2026-11-22** against the npm package metadata,
published source, upstream README and LICENSE:

- [Source repository](https://github.com/mehrad-meraji/lamejs) is not archived.
- Pinned release `2.0.0` was published on **2026-10-02**, from commit
  [`f3dc873e83a0c4e6bff6c6239dd81b6e08c86d47`](https://github.com/mehrad-meraji/lamejs/tree/f3dc873e83a0c4e6bff6c6239dd81b6e08c86d47).
  That release replaces the older CommonJS implementation with typed ESM and
  records byte-identical output tests against lamejs 1.2.1.
- The package has no runtime dependencies, native addons, WASM, system binaries
  or Python requirement. Encoding uses JavaScript typed arrays.
- [Upstream LICENSE](https://github.com/mehrad-meraji/lamejs/blob/f3dc873e83a0c4e6bff6c6239dd81b6e08c86d47/LICENSE)
  and [README](https://github.com/mehrad-meraji/lamejs/blob/f3dc873e83a0c4e6bff6c6239dd81b6e08c86d47/README.md)
  accompany the installed package. LAME project: <https://lame.sourceforge.io/>.
  License text: [GNU LGPL v3](https://www.gnu.org/licenses/lgpl-3.0.html).
- Local modification, distributed under the same LGPL-3.0 terms:
  [`patches/@_mehrad__lamejs@2.0.0.patch`](patches/@_mehrad__lamejs@2.0.0.patch)
  fixes `dist/Lame.js` to use the input sample rate as the output sample rate
  instead of automatically downsampling at low bitrates. The application accepts
  only the six MPEG sample rates specified by ADR 0099 before constructing an encoder.
- Next.js, Worker and Operations builds keep this library as an external package,
  so its JavaScript and upstream notices remain separate and replaceable in
  `node_modules`. The patch is reproducible through `pnpm install --frozen-lockfile`.

Upstream LICENSE permits commercial use under the LGPL, asks users to link LAME
as a separate library, acknowledge LAME and its project website, and release
modifications under the LGPL. The installed package retains that upstream notice.

## mpg123-decoder

The migration export worker decodes MP3 with `mpg123-decoder@1.0.3` before encoding
high-bitrate clips. The npm package declares the **MIT License** (Ethan Halsall).
It embeds libmpg123 as WebAssembly in a separate Node dependency and requires no
system decoder, native addon or Python.

- This version was published on **2025-10-20**. The upstream repository was
  checked on **2026-12-30** and was active and unarchived, with its most recent
  push on **2026-11-23**. [Published wrapper source and build inputs](https://github.com/eshaz/wasm-audio-decoders/tree/8f2428c1cd96b54dab74836c8471ff75fe35cbee).
- libmpg123 is copyright © 1995–2020 Michael Hipp and others, distributed under
  **GNU LGPL v2.1**. The wrapper release pins libmpg123 to
  [08247b3](https://github.com/madebr/mpg123/tree/08247b317163175e62035893af3ff9e71a5dfefd);
  the distribution terms are in [COPYING](https://github.com/madebr/mpg123/blob/08247b317163175e62035893af3ff9e71a5dfefd/COPYING).
  mpg123 project: <https://www.mpg123.de/>.

## AICSS

The Agent workbench components selectively adapt interaction and visual ideas from AICSS at commit `4556a918fd8c9358d42d2b24a3866301b8ea10a2`.

MIT License

Copyright (c) 2026 AICSS

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## next-shadcn-dashboard-starter

`src/components/ui/calendar.tsx` adapts the [Calendar](https://github.com/Kiranism/next-shadcn-dashboard-starter/blob/06e83c0b0e937f98184b343b92756ae0cadd7c92/src/components/ui/calendar.tsx), and `src/components/ui/chart.tsx` adapts the [Chart](https://github.com/Kiranism/next-shadcn-dashboard-starter/blob/06e83c0b0e937f98184b343b92756ae0cadd7c92/src/components/ui/chart.tsx), from next-shadcn-dashboard-starter, pinned to commit `06e83c0b0e937f98184b343b92756ae0cadd7c92` (v2.0.0).

MIT License

Copyright (c) 2023 Kiranism

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## bloub

The content assistant's SVG avatar adapts [jeremy-prt/bloub](https://github.com/jeremy-prt/bloub)
at commit `b4bb3c1b5f93c7b87a2e8d620f667c4093d97749`. The isolated engine lives in
`src/components/agent/avatar/bloub/`; its license is reproduced below and retained beside the source.
The React renderer is adapted from that commit's `BloubBot.vue`; the original Vue application,
customizer and export dependencies are not included in the production application.

Local engine changes are Biome formatting, documented upstream non-null index invariants,
and lazy initialization of the custom-shape eye correction table: the default circular avatar
uses null radii and needs no custom-shape table. Geometry and timing remain from the pinned engine.
Theme tinting, public-turn state projection, visibility and reduced-motion playback live outside
the upstream engine. The prototype copy is archived in the private [resources repository](https://github.com/Olsondy/contexta-resources/tree/main/assets/server/prototypes/) as accepted design evidence and is not distributed here.

Upstream states that its MIT license covers the code, not the x.ai design it recreates.
No affiliation with or endorsement by x.ai is claimed.

MIT License

Copyright (c) 2026 Jérémy Perret

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## shadcn/ui

The shared components in `src/components/ui/` derive from [shadcn/ui](https://github.com/shadcn-ui/ui)
(base-nova style), vendored through next-shadcn-dashboard-starter v2.0.0 (see above) and adapted to
the Contexta design tokens. They are not installed or updated through the shadcn CLI.

MIT License

Copyright (c) 2023 shadcn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Lobe Icons

The provider logos in `public/provider-icons/` are SVG files from [Lobe Icons](https://github.com/lobehub/lobe-icons)
by LobeHub, licensed under the MIT License. The full license is kept beside the files in
[`public/provider-icons/LICENSE-lobe-icons.txt`](public/provider-icons/LICENSE-lobe-icons.txt).

The logos are trademarks of their respective owners and are shown only to identify the speech and
model services an operator can configure. No affiliation with or endorsement by those companies is
claimed.

## New General Service List and New Academic Word List

`resources/wordlists/ngsl-1.2-stats.csv` and `resources/wordlists/nawl-1.2-alphabetized.txt` are the
unmodified official downloads (only renamed); sources and checksums are recorded in
[`resources/wordlists/README.md`](resources/wordlists/README.md). They are licensed under
[Creative Commons Attribution-ShareAlike 4.0 International](https://creativecommons.org/licenses/by-sa/4.0/),
not under the MIT License of this repository.

- New General Service List 1.2 by Browne, C., Culligan, B., and Phillips, J., licensed under CC BY-SA 4.0.
- New Academic Word List 1.2 by Browne, C., Culligan, B., and Phillips, J., licensed under CC BY-SA 4.0.
