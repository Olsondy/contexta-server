# Third-party notices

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
