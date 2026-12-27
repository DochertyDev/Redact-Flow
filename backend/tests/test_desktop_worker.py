import io
import json
import struct
import sys
import asyncio
from contextlib import asynccontextmanager

import pytest
import desktop_worker as worker


def test_bounded_encoding(monkeypatch):
    value = ["🌱\r\n" * 100, {"token": "x"}]
    raw = worker.encode(value)
    assert json.loads(raw) == value
    monkeypatch.setattr(worker, 'CAP', len(raw))
    assert worker.encode(value) == raw
    with pytest.raises(ValueError):
        worker.encode([*value, "x"])


@pytest.mark.parametrize('raw', [
    struct.pack('>I', worker.CAP + 1), b'\0\0\0\0', b'\0\0\0\x05[',
    b'\0\0\0\x01\xff', b'\0\0\0\x0d{"x":1,"x":2}',
])
def test_invalid_frames_never_dispatch(monkeypatch, raw):
    @asynccontextmanager
    async def no_model(app):
        yield

    monkeypatch.setattr(worker, 'lifespan', no_model)
    monkeypatch.setattr(sys, 'stdin', io.TextIOWrapper(io.BytesIO(raw)))
    with pytest.raises(ValueError):
        asyncio.run(worker.serve())
