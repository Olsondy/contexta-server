import multiprocessing
from copy import deepcopy

import uvicorn
from uvicorn.config import LOGGING_CONFIG

from tts_provider.api import create_app
from tts_provider.config import Settings


def main() -> None:
    multiprocessing.freeze_support()
    try:
        settings = Settings()
        settings.serving_voices()
    except Exception:
        raise SystemExit(
            "Invalid TTS configuration; check .env and README (values hidden)"
        ) from None
    if not all((path / "provider-model.json").is_file() for path in settings.runtime_model_dirs()):
        raise SystemExit("Model missing; run contexta-tts-download first")
    log_config = deepcopy(LOGGING_CONFIG)
    log_config["loggers"]["tts_provider"] = {
        "handlers": ["default"],
        "level": "INFO",
        "propagate": False,
    }
    uvicorn.run(
        create_app(settings),
        host=settings.host,
        port=settings.port,
        workers=1,
        access_log=False,
        log_level="info",
        log_config=log_config,
        timeout_keep_alive=5,
        limit_concurrency=16,
        timeout_graceful_shutdown=10,
    )


if __name__ == "__main__":
    main()
