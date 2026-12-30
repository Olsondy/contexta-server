#!/usr/bin/env bash
set -euo pipefail

usage() {
    printf 'Usage: %s [--engine qwen3|voxcpm2|kokoro] [--environment-name NAME]\n' "${0##*/}"
}

environment_name=
while (( $# )); do
    case "$1" in
        --engine|--environment-name)
            if [[ -z "${2:-}" || "$2" == -* ]]; then
                usage >&2
                exit 2
            fi
            if [[ "$1" == --engine ]]; then
                export TTS_ENGINE="$2"
            else
                environment_name="$2"
            fi
            shift 2
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            usage >&2
            exit 2
            ;;
    esac
done

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
# The flag sets the process environment. Otherwise read the last .env setting,
# without evaluating the file as shell code.
if [[ "${TTS_ENGINE+x}" ]]; then
    engine="$TTS_ENGINE"
elif [[ -f .env ]]; then
    engine="$(awk '
        BEGIN { value = "qwen3" }
        match(toupper($0), /^[[:space:]]*(EXPORT[[:space:]]+)?TTS_ENGINE[[:space:]]*=[[:space:]]*/) {
            value = substr($0, RLENGTH + 1)
            sub(/[[:space:]]+#.*/, "", value)
            sub(/[[:space:]]+$/, "", value)
            quote = substr(value, 1, 1)
            if ((quote == "\"" || quote == sprintf("%c", 39)) &&
                substr(value, length(value)) == quote && length(value) >= 2) {
                value = substr(value, 2, length(value) - 2)
            }
        }
        END { print value }
    ' .env)"
else
    engine=qwen3
fi

case "$engine" in
    qwen3) default_environment=contexta-tts-qwen ;;
    voxcpm2) default_environment=contexta-tts ;;
    kokoro) default_environment=contexta-tts-kokoro ;;
    *)
        printf 'Invalid TTS_ENGINE; expected qwen3, voxcpm2 or kokoro\n' >&2
        exit 2
        ;;
esac
environment_name="${environment_name:-$default_environment}"

printf 'Starting Contexta TTS: environment=%s engine=%s\n' "$environment_name" "$engine"
exec conda run --no-capture-output -n "$environment_name" python -u -m tts_provider.cli
