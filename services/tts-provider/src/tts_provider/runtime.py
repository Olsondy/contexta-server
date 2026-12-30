import asyncio
import contextlib
import logging
import multiprocessing
import time
from collections.abc import Callable

from tts_provider.config import Settings
from tts_provider.worker import model_worker

logger = logging.getLogger("tts_provider")


class ProviderError(Exception):
    def __init__(self, code: str, status: int = 503):
        super().__init__(code)
        self.code = code
        self.status = status


class Runtime:
    def __init__(self, settings: Settings, worker: Callable = model_worker):
        self.settings = settings
        self.worker = worker
        self.process = None
        self.connection = None
        self.ready = False
        self.busy = False
        self.metadata = {}
        self.closed = False
        self.pending: set[asyncio.Task] = set()

    async def start(self) -> None:
        self.ready = False
        logger.info("loading model engine=%s", self.settings.engine)
        context = multiprocessing.get_context("spawn")
        parent, child = context.Pipe()
        self.connection = parent
        self.process = context.Process(
            target=self.worker,
            args=(
                child,
                {
                    "engine": self.settings.engine,
                    "device": self.settings.device,
                    "voices": self.settings.serving_voices(),
                    "voxcpm_model_dir": str(self.settings.voxcpm_model_dir),
                    "qwen_model_root_dir": str(self.settings.qwen_model_root_dir),
                    "kokoro_model_dir": str(self.settings.kokoro_model_dir),
                    "voice_dir": str(self.settings.voice_dir),
                    "max_audio_seconds": self.settings.max_audio_seconds,
                    "chunk_characters": self.settings.chunk_characters,
                    "seed": self.settings.seed,
                    "qwen_temperature": self.settings.qwen_temperature,
                    "ffmpeg_exe": str(self.settings.ffmpeg_exe)
                    if self.settings.ffmpeg_exe
                    else None,
                },
            ),
            daemon=True,
        )
        self.process.start()
        child.close()
        try:
            message = await self.receive(self.settings.startup_timeout_seconds)
            if not message.get("ready"):
                self.report(message)
                raise ProviderError(message.get("error", "MODEL_STARTUP_FAILED"))
            self.metadata = message
            self.ready = True
            logger.info(
                "model ready engine=%s device=%s voices=%d sample_rate=%s",
                self.settings.engine,
                message["device"],
                len(message.get("voiceVersions", {})),
                message.get("sampleRate"),
            )
        except BaseException:
            await self.stop_worker()
            raise

    @staticmethod
    def report(message: dict) -> None:
        # Worker output is suppressed, so this is the only trace of what failed.
        logger.warning(
            "worker error code=%s detail=%s", message.get("error"), message.get("detail", "-")
        )

    async def receive(self, timeout: float) -> dict:
        deadline = time.monotonic() + timeout
        connection = self.connection
        process = self.process
        while True:
            # Poll without blocking the event loop or retaining a blocked receive thread.
            if connection.poll():
                return connection.recv()
            if not process.is_alive():
                raise ProviderError("MODEL_PROCESS_EXITED")
            if time.monotonic() >= deadline:
                raise ProviderError("INFERENCE_TIMEOUT", 504)
            await asyncio.sleep(0.02)

    def submit(self, request: dict) -> asyncio.Task:
        if not self.ready or self.closed:
            raise ProviderError("MODEL_NOT_READY")
        if self.busy:
            raise ProviderError("PROVIDER_BUSY", 429)
        self.busy = True
        task = asyncio.create_task(self.synthesize(request))
        self.pending.add(task)
        task.add_done_callback(self.finished)
        return task

    def finished(self, task: asyncio.Task) -> None:
        self.pending.discard(task)
        if not task.cancelled():
            task.exception()  # A disconnected caller must not leave unhandled exceptions.

    async def synthesize(self, request: dict) -> dict:
        try:
            self.connection.send(request)
            result = await self.receive(self.settings.inference_timeout_seconds)
            if "error" in result:
                self.report(result)
                if result.get("restart"):
                    self.ready = False
                code = result["error"]
                status = 422 if code in {"INVALID_REQUEST", "INVALID_PHONETIC"} else 502
                raise ProviderError(code, status)
            return result
        except (OSError, EOFError):
            self.ready = False
            raise ProviderError("MODEL_PROCESS_EXITED") from None
        except ProviderError as error:
            if error.code in {"INFERENCE_TIMEOUT", "MODEL_PROCESS_EXITED"}:
                self.ready = False
            raise
        finally:
            if not self.ready and not self.closed:
                await self.stop_worker()
                recovery = asyncio.create_task(self.recover())
                self.pending.add(recovery)
                recovery.add_done_callback(self.finished)
            self.busy = False

    async def recover(self) -> None:
        # A failed reload leaves readiness false; operator restart is then required.
        with contextlib.suppress(Exception):
            await self.start()

    async def stop_worker(self) -> None:
        self.ready = False
        process = self.process
        if process is not None:
            if process.is_alive():
                process.terminate()
            await asyncio.to_thread(process.join, 5)
            if process.is_alive():
                process.kill()
                await asyncio.to_thread(process.join, 5)
        if self.connection is not None:
            self.connection.close()

    async def close(self) -> None:
        self.closed = True
        for task in list(self.pending):
            task.cancel()
        await asyncio.gather(*self.pending, return_exceptions=True)
        await self.stop_worker()
