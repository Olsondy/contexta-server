import re

MAX_CHUNK_CHARACTERS = 280


def _prepare_line(value: str) -> str:
    # Parentheses mark voice instructions in VoxCPM2. Business text uses them as
    # ordinary asides, so read the aside aloud instead of rejecting the request.
    text = re.sub(r"\s*[(（]\s*", ", ", value)
    text = re.sub(r"\s*[)）]\s*", ", ", text)
    text = re.sub(r"\s+", " ", text)
    text = re.sub(r"(?:,\s*)+([.!?;:])", r"\1", text)
    text = re.sub(r"(?:,\s*){2,}", ", ", text)
    return text.strip(" ,")


_LONE_WORD = re.compile(r"[A-Za-z][A-Za-z'’-]*")


def is_lone_word(text: str) -> bool:
    return _LONE_WORD.fullmatch(text) is not None


def _as_utterance(line: str) -> str:
    # A bare lowercase word gives the model no context, and it misreads some of
    # them: "thank" came out as "tank", and "think", "thank." and "think." lost
    # their final consonant. Written as a one-word sentence, "Thank.", the same
    # words are read correctly. Case does not select between words here ("polish." and "Polish."
    # sound alike), so capitalizing costs nothing. See the README's known issues.
    if not is_lone_word(line):
        return line
    return (line.capitalize() if line.islower() else line) + "."


def prepare_text(value: str) -> str:
    """Return the words to speak, one paragraph per line, with control syntax neutralized."""
    # Line breaks are the caller's paragraph boundaries. A title carries no closing
    # punctuation, so without its break it would run straight into the body.
    lines = (_prepare_line(line) for line in value.splitlines())
    return "\n".join(_as_utterance(line) for line in lines if line)


def split_paragraphs(prepared: str) -> list[str]:
    return prepared.split("\n") if prepared else []


def _pack(parts: list[str], limit: int) -> list[str]:
    chunks: list[str] = []
    current = ""
    for part in parts:
        candidate = f"{current} {part}" if current else part
        if len(candidate) <= limit or not current:
            current = candidate
        else:
            chunks.append(current)
            current = part
    if current:
        chunks.append(current)
    return chunks


def split_text(text: str, limit: int = MAX_CHUNK_CHARACTERS) -> list[str]:
    """Split prepared text at sentence boundaries into chunks the model keeps stable."""
    parts: list[str] = []
    # Chinese punctuation ends a sentence or clause without a following space.
    for sentence in re.split(r"(?<=[.!?;:])\s+|(?<=[。！？；])", text):
        if len(sentence) <= limit:
            parts.append(sentence)
            continue
        clauses = [part for part in re.split(r"(?<=,)\s+|(?<=[，、])", sentence) if part]
        for clause in _pack(clauses, limit):
            parts.extend(_pack(clause.split(" "), limit) if len(clause) > limit else [clause])
    return _pack([part for part in parts if part], limit)
