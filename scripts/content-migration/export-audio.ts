import { availableParallelism } from 'node:os'
import { Worker } from 'node:worker_threads'
import {
  AudioMediaValidationError,
  inspectMp3Media,
  validateAudioMedia,
} from '@/modules/content/tts/audio-validation'
import { contentMp3BitrateKbps } from '@/modules/content/tts/mp3-encoder'
import { sha256Bytes } from '@/modules/object-storage/provider'
import { migratedMp3 } from './audio'
import { ContentMigrationError } from './failure'

type ConversionWorker = (
  bytes: Uint8Array,
  mimeType: 'audio/wav' | 'audio/mpeg',
) => Promise<Uint8Array>
type WorkerResult = { bytes: Uint8Array } | { errorCode: string }

function startWorker(workerUrl: URL) {
  if (!workerUrl.pathname.endsWith('.ts')) return new Worker(workerUrl)
  // Source entrypoints use tsx. The Operations build ships a compiled worker beside its entry.
  return new Worker(
    `const { workerData } = require('node:worker_threads')
     import('tsx/esm/api').then(({ tsImport }) => tsImport(workerData, workerData))`,
    {
      eval: true,
      execArgv: ['--conditions=react-server'],
      workerData: workerUrl.href,
    },
  )
}

function convert(worker: Worker, bytes: Uint8Array, mimeType: 'audio/wav' | 'audio/mpeg') {
  return new Promise<Uint8Array>((resolve, reject) => {
    const cleanup = () => {
      worker.off('message', message)
      worker.off('error', error)
      worker.off('exit', exit)
    }
    const message = (result: WorkerResult) => {
      cleanup()
      if ('errorCode' in result) reject(new Error(result.errorCode))
      else resolve(result.bytes)
    }
    const error = (cause: Error) => {
      cleanup()
      reject(cause)
    }
    const exit = () => error(new Error('AUDIO_WORKER_EXITED'))
    worker.once('message', message)
    worker.once('error', error)
    worker.once('exit', exit)
    worker.postMessage({ bytes, mimeType })
  })
}

export async function runAudioExportTasks(
  tasks: Array<(encode: ConversionWorker) => Promise<void>>,
  parallel: boolean,
  workerUrl = new URL('./audio-worker.ts', import.meta.url),
) {
  let next = 0
  let failed = false
  const results = await Promise.allSettled(
    Array.from(
      { length: Math.min(tasks.length, parallel ? availableParallelism() : 1, 4) },
      async () => {
        let worker: Worker | undefined
        try {
          const encode: ConversionWorker = (bytes, mimeType) => {
            worker ??= startWorker(workerUrl)
            return convert(worker, bytes, mimeType)
          }
          while (!failed && next < tasks.length) await tasks[next++]?.(encode)
        } catch (error) {
          failed = true
          throw error
        } finally {
          await worker?.terminate()
        }
      },
    ),
  )
  const failure = results.find((result) => result.status === 'rejected')
  if (failure) throw failure.reason
}

export async function prepareExportMp3<
  T extends { objectKey: string; sha256: string; mimeType: string; byteSize: number },
>(asset: T, bytes: Uint8Array, encode: ConversionWorker) {
  if (sha256Bytes(bytes) !== asset.sha256 || bytes.byteLength !== asset.byteSize) {
    throw new ContentMigrationError(`迁移包音频与清单不一致：${asset.objectKey}`)
  }
  const { mimeType } = asset
  if (mimeType !== 'audio/wav' && mimeType !== 'audio/mpeg') {
    throw new ContentMigrationError(`不支持的音频格式：${asset.objectKey}`)
  }
  try {
    validateAudioMedia({ bytes, mimeType })
    if (
      mimeType === 'audio/mpeg' &&
      inspectMp3Media(bytes).maxBitrateKbps <= contentMp3BitrateKbps
    ) {
      return { asset, bytes, transcoded: false }
    }
    const encoded = await encode(bytes, mimeType)
    if (inspectMp3Media(encoded).maxBitrateKbps > contentMp3BitrateKbps) {
      throw new Error('AUDIO_BITRATE_INVALID')
    }
    return migratedMp3(asset, encoded)
  } catch (error) {
    const diagnostic =
      error instanceof AudioMediaValidationError
        ? error.code
        : error instanceof Error && /^[A-Z_]+$/.test(error.message)
          ? error.message
          : 'AUDIO_ENCODING_FAILED'
    throw new ContentMigrationError(`音频转码失败：${asset.objectKey} (${diagnostic})`, {
      cause: error,
    })
  }
}
