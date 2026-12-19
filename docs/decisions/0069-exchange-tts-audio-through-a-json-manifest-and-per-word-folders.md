# ADR 0069：TTS 交换包改用 JSON 清单与按词条分目录的音频

- 状态：已接受
- 日期：2026-10-14

## 背景

[ADR 0040](0040-separate-direct-and-bulk-tts-exports.md) 的交换包是一个签名 ZIP：`manifest.csv` 每行一个音频位置，音频统一放在 `audio/<随机 ID>.mp3`。外部生成由独立的 Python 项目完成，现有格式对它不友好：

- 清单是带 BOM、固定 CRLF 并做了表格公式转义的 CSV，为人工用表格软件打开而设计，程序解析需要还原这些处理。
- 清单没有口音字段，只能从位置类型反推。
- 音频文件名是随机 ID，目录是平的，生成后无法按词条目视检查或抽查。

本地 GPU Provider 已能在局域网内直接为管理端生成音频，交换包因此退为兜底通道：GPU 主机不在局域网内，或目标环境（staging、production）无法访问它时，仍需“导出文本 → 系统外生成 → 导入”。

## 决策

### 清单

- `manifest.csv` 改为 `manifest.json`，UTF-8、无 BOM，`schemaVersion` 为 `tts-export-package.v2`。
- 清单按词条分组，每个词条条目对应一个内容版本：

  ```json
  {
    "schemaVersion": "tts-export-package.v2",
    "entries": [
      {
        "revisionId": "…",
        "word": "plan",
        "revisionNumber": 3,
        "directory": "audio/plan/v3",
        "items": [
          {
            "slotInstanceKey": "word.pronunciation.us",
            "contentType": "word.pronunciation.us",
            "language": "en",
            "accent": "american",
            "contentRef": null,
            "sourceTextHash": "…",
            "text": "plan",
            "audioFile": "audio/plan/v3/pron/us.mp3"
          }
        ]
      }
    ]
  }
  ```

- 每个音频位置新增 `language` 与 `accent`，取自内容版本冻结的音频要求；外部工具不再从位置类型推断口音。
- 签名方式不变：`manifest.sig` 是对 `manifest.json` 原始字节的 HMAC，外部工具只添加清单声明的音频文件，不修改清单或签名。

### 音频目录

每个词条一个目录，其下按内容版本号分目录，再按音频位置的类型分层：

```text
audio/plan/v3/
  pron/us.mp3
  pron/uk.mp3
  reading/reading-1.mp3
  questions/question-1.mp3
  questions/question-2.mp3
```

- 版本号是内容版本在该词条下的序号（管理端显示的 `v3`），同一词条内唯一。同一个单词在一个包里有多个内容版本时（例如不同学习用途），它们落在各自的版本目录下。版本目录放在词条之下、类型之上，因为一个内容版本的发音、阅读和题目语境是一起生成和导入的。
- `pron/` 只出现内容版本实际要求的口音；按 [ADR 0062](0062-ship-american-english-audio-only-for-mvp.md)，当前只有 `us.mp3`。
- `reading/` 当前每个内容版本只有一段词卡阅读，固定为 `reading-1.mp3`；序号为日后出现多段阅读保留。
- `questions/` 的序号是题目在内容版本中的顺序，从 1 开始。序号只用于文件命名，题目的身份仍是清单里的 `contentRef`（`questionKey`）。
- 词条目录名由单词转成小写、只含字母数字和连字符的安全形式。不同单词转换后相同时追加 `-2`、`-3`。
- 外部工具不自行推导路径，一律写入清单里的 `audioFile`。目录名的转换与去重规则只在服务端实现一次。

### 对象存储的路径不跟随这个目录

导入后的音频继续写入内容寻址的对象键 `tts/import/<音频 SHA-256>.mp3`，不使用 `plan/v3/pron/us.mp3` 这样的路径。原因：

- 音频对象不可变。已激活的 Release 和进行中的训练会话引用的是冻结的音频资产；同一个内容版本的音频可以被替换（读错后重新生成），路径里带上内容版本号也区分不了替换前后的两段音频，按路径写入会覆盖旧对象并破坏这些引用。
- 内容寻址让重复导入同一段音频不产生重复对象。

按词条分目录只是交换包的布局，用于系统外生成和人工检查；它与存储路径之间由清单里的 `sourceTextHash` 和导入时的校验关联。

### 导出范围

导出只包含仍需要音频的位置：没有音频，或现有音频对应的源文本已经变化。当前音频有效的位置不进入清单，增量导出不会要求重复生成；所选内容没有任何需要音频的位置时，导出直接报错，不生成空包。

### 导入

- 音频格式只接受 MP3，与本地 Provider 的输出一致。
- 校验内容不变：签名、内容版本、音频位置、内容引用与源文本哈希；源文本已变化的位置逐项拒绝，其余照常导入；允许只导入清单中的一部分音频。
- ZIP 的安全检查（路径、符号链接、重复路径、展开大小）保留，允许的路径改为清单声明的 `audioFile` 集合。压缩工具为音频所在目录生成的目录条目可以存在。
- 单包上限不变：最多 500 个音频、压缩后 64 MB。导入时 Worker 把整个包读入内存，更大的增量拆成多个包。

### 系统外生成工具

`services/tts-provider/` 提供 `contexta-tts-fill-package`：读取导出包，向正在运行的本地 Provider 逐个位置请求 MP3，写入清单指定的路径，并原样保留清单与签名。它是 Provider 的客户端，不改变 [ADR 0059](0059-co-locate-stateless-local-tts-provider.md) 中 HTTP 服务不持久化业务数据的边界；包文件由运营人员在 GPU 主机上自行保管和删除。用法见 [TTS Provider 运行手册](../../services/tts-provider/README.md#为导出包生成音频)。

## 对既有决策的影响

- 修正 ADR 0040 的包格式：清单由 CSV 改为 JSON，音频由平铺改为按词条分目录。“导出已选”与“批量导出筛选结果”的区分、两者生成相同的包、导入不依赖导出任务记录等结论不变。
- `tts-export-package.v1` 的包不再能导入。交换包是临时产物，尚未导回的 v1 包需要重新导出。
- 修正 ADR 0040“导出包含全部已配置槽位”的范围，见上文“导出范围”。
- 批量导出任务表随之调整：`tts_bulk_export_items` 新增 `revision_number` 与 `accent` 两列，音频路径约束改为新的目录形状；`tts_bulk_export_jobs.schema_version` 改为 `tts-export-package.v2`。系统尚未上线，按 [ADR 0045](0045-fold-prelaunch-migrations-into-domain-baseline.md) 直接并入 `0005_tts.sql`，不保留增量脚本。

## 考虑过的替代方案

- **对象存储也按词条分目录。** 路径直观，但与音频资产不可变、多版本并存的规则冲突，见上文。
- **保留 CSV 并只增加口音列。** 改动最小，但仍需外部工具还原 BOM、CRLF 与公式转义，也无法表达按词条分组。
- **由外部工具自行决定目录。** 导入时需要另一套匹配规则，目录名转换和去重会在两个项目里各实现一次。
