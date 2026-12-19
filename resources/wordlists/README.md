# 词表来源

学习优先级的“建议”（词表参考等级）只读取本目录的两份词表，规则与用途见 [ADR 0096](../../docs/decisions/0096-deliver-related-vocabulary-and-scope-learning-priority-by-purpose-and-theme.md)。两份文件均为官方下载的原始字节，未做任何改动，只改了文件名。

| 文件 | 词表 | 内容 | 官方下载地址 | SHA-256 |
| --- | --- | --- | --- | --- |
| `ngsl-1.2-stats.csv` | New General Service List 1.2 | 2,809 个词头及 SFI 名次、SFI、每百万词调整频次 (U) | `https://www.newgeneralservicelist.com/s/NGSL_12_stats.csv` | `2098bab8955a120a9766c6282a51d7d578c6cb0a7d946600d2ffb73ba25a0b44` |
| `nawl-1.2-alphabetized.txt` | New Academic Word List 1.2 | 957 个词头（按字母排序，无名次）及开头的语料说明 | `https://www.newgeneralservicelist.com/s/NAWL_12_alphabetized_description.txt` | `88a99099e10010ea40992cca4a5119102d05a0f2888ee5d43d4c8b4afd597fef` |

下载与许可核对日期：2026-11-17，来源为官方站点 `newgeneralservicelist.com` 的 [NGSL](https://www.newgeneralservicelist.com/new-general-service-list) 与 [NAWL](https://www.newgeneralservicelist.com/new-academic-word-list) 词表页。不使用 `newgeneralservicelist.org`。NAWL 官方只提供网页版名次，没有可下载的名次文件，因此规则只使用“是否收录”。

## 许可与署名

两份词表的词表页均声明以 [Creative Commons Attribution-ShareAlike 4.0 International](https://creativecommons.org/licenses/by-sa/4.0/) 许可发布。

- New General Service List by Browne, C., Culligan, B., and Phillips, J., licensed under CC BY-SA 4.0.
- New Academic Word List by Browne, C., Culligan, B., and Phillips, J., licensed under CC BY-SA 4.0.

Client 只接收运营人员确认后的高、中、低三档学习优先级，不接收词表、名次或频次。小程序“关于”页面的署名在 contexta-client 仓库跟踪。
