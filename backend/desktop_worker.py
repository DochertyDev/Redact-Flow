"""Single desktop session over inherited streams. No HTTP server."""
from dataclasses import is_dataclass
from uuid import UUID
import json
import re
import struct
import sys
from importlib.metadata import version

import offline_suffixes  # Before Presidio imports its email recognizer.
from starlette.requests import Request
from starlette.responses import JSONResponse
from pydantic import BaseModel, ValidationError
from app.main import app, lifespan
from app.models import requests as models
from app.routes import sanitize, tokenmap, detokenize

CAP = 20 * 1024 * 1024
ROUTES = {
    'scan': (models.SanitizeRequest, sanitize.sanitize_text_endpoint),
    'manual': (models.ManualTokenRequest, tokenmap.manual_tokenization_endpoint),
    'revert': (models.RevertTokenRequest, tokenmap.revert_token_endpoint),
    'confirm': (models.TokenUpdateRequest, tokenmap.update_token_mappings),
    'prepare': (models.ExportRequest, detokenize.issue),
    'status': (models.TokenMapRequest, detokenize.session_status),
    'retained': (models.TokenMapRequest, detokenize.retained),
    'restore': (models.DetokenizeRequest, detokenize.restore),
    'discard': (models.TokenMapRequest, tokenmap.delete_token_map_endpoint),
}


async def dispatch(request, op, data):
    if op == 'health' and data == {}:
        return 200, {'status': 'healthy'}
    model, handler = ROUTES[op]
    if type(data) is not dict or data.keys() - model.model_fields.keys():
        raise ValueError
    try:
        body = model.model_validate(data)
    except ValidationError:
        return 422, {'code': 'INVALID_REQUEST'}
    result = await handler(request, str(body.token_map_id) if op == 'discard' else body)
    if isinstance(result, JSONResponse):
        if result.status_code >= 500:
            raise RuntimeError
        if result.status_code == 200:
            return 200, {}
        error = json.loads(result.body)
        return result.status_code, {'code': error['code'], 'details': error.get('details')}
    if op == 'confirm':
        return 200, {}
    return 200, result


def _fields(value):
    # Only internal response models/status/report are passed to this encoder.
    # Avoid model_dump on the entire token list before enforcing the wire budget.
    if isinstance(value, UUID):
        return str(value)
    if isinstance(value, BaseModel) or is_dataclass(value):
        return vars(value)
    raise TypeError


def encode(frame):
    # No partial result on the pipe, even when an edit expands beyond the cap.
    # Every token contributes at least the six JSON keys and four scalar fields.
    data = frame[-1]
    if hasattr(data, 'tokens') and len(data.sanitized_text) + 64 * len(data.tokens) > CAP:
        raise ValueError
    payload = bytearray()
    encoder = json.JSONEncoder(ensure_ascii=False, allow_nan=False, default=_fields,
                               separators=(',', ':'))
    for part in encoder.iterencode(frame):
        if len(part) > CAP - len(payload):
            raise ValueError
        encoded = part.encode('utf-8')
        if len(encoded) > CAP - len(payload):
            raise ValueError
        payload.extend(encoded)
    return payload


def unique_fields(pairs):
    data = dict(pairs)
    if len(data) != len(pairs):
        raise ValueError
    return data


async def serve():
    if version('en_core_web_lg') != '3.8.0':
        raise RuntimeError
    request = Request({'type': 'http', 'app': app})
    generation = None
    sequence = 0
    read = sys.stdin.buffer.read
    async with lifespan(app):
        while True:
            header = read(4)
            if not header:
                return
            size, = struct.unpack('>I', header)
            if not 0 < size <= CAP:
                raise ValueError
            raw = read(size)
            if len(raw) != size:
                raise ValueError
            frame = json.loads(raw.decode('utf-8'), object_pairs_hook=unique_fields)
            if type(frame) is not list or len(frame) != 5:
                raise ValueError
            protocol, epoch, seq, op, data = frame
            if generation is None and op == 'health' and re.fullmatch('[0-9a-f]{32}', epoch):
                generation = epoch
            sequence += 1
            if (protocol != 'RF2' or not generation or generation != epoch or
                    type(seq) is not int or seq != sequence):
                raise ValueError
            status, value = await dispatch(request, op, data)
            payload = encode([protocol, epoch, seq, op, status, value])
            sys.stdout.buffer.write(struct.pack('>I', len(payload)) + payload)
            sys.stdout.buffer.flush()
            del frame, raw, payload, data, value
