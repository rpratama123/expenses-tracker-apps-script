#!/usr/bin/env python3
"""Convert the repository's reviewed .eml fixtures into rule-engine input."""
import json
from email import policy
from email.parser import BytesParser
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent / "fixtures"


def load_fixture(path):
    message = BytesParser(policy=policy.default).parsebytes(path.read_bytes())
    bodies = {"text/plain": [], "text/html": []}
    for part in message.walk():
        mime = part.get_content_type()
        if mime in bodies and part.get_content_disposition() != "attachment":
            bodies[mime].append(part.get_content(errors="replace"))
    return {
        "from": str(message.get("From", "")),
        "subject": str(message.get("Subject", "")),
        "headers": [
            {"name": name, "value": value}
            for name, value in message.raw_items()
            if name.lower() in {"authentication-results", "message-id"}
        ],
        "text": "\n".join(bodies["text/plain"]),
        "html": "\n".join(bodies["text/html"]),
    }


def main():
    print(json.dumps({
        path.relative_to(ROOT).as_posix(): load_fixture(path)
        for path in sorted(ROOT.rglob("*.eml"))
    }))


if __name__ == "__main__":
    main()
