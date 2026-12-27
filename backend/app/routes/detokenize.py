from dataclasses import asdict
import time

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from app.models.requests import DetokenizeRequest, ExportRequest, TokenMapRequest
from app.models.responses import DetokenizeResponse, ErrorResponse
from app.services.exports import InvalidReply, ExportTooLarge
from app.services.tokenmap_service import EditConflict, ExportUnavailable, MAX_EXPORTS, SessionStatus

router = APIRouter()


def error(status, code, message, details=None):
    return JSONResponse(status_code=status, content=ErrorResponse(code=code, message=message, details=details).model_dump())


@router.post("/session/status", response_model=SessionStatus)
async def session_status(request: Request, body: TokenMapRequest):
    """Remaining milliseconds are rounded down at observation time, with no renewal."""
    try:
        return request.app.state.token_map_service.session_status(body.token_map_id)
    except ExportUnavailable:
        return error(404, "TOKEN_MAP_NOT_FOUND", "Session unavailable.")


@router.post("/exports/retained")
async def retained(request: Request, body: TokenMapRequest):
    """Read public identifiers without publishing, returning bindings or renewing TTL."""
    try:
        return request.app.state.token_map_service.session_status(body.token_map_id).retained
    except ExportUnavailable:
        return error(404, "TOKEN_MAP_NOT_FOUND", "Session unavailable.")


@router.post("/exports")
async def issue(request: Request, body: ExportRequest):
    try:
        snapshot = request.app.state.token_map_service.issue_export(body.token_map_id, body.revision)
        return {"namespace": snapshot.namespace, "revision": snapshot.revision,
                "payload": snapshot.payload, "limit": MAX_EXPORTS,
                "retained": request.app.state.token_map_service.session_status(body.token_map_id).retained}
    except ExportUnavailable:
        return error(404, "TOKEN_MAP_NOT_FOUND", "Session unavailable.")
    except ExportTooLarge:
        return error(413, "EXPORT_TOO_LARGE", "Export exceeds the reply limit.")
    except EditConflict:
        return error(409, "TOKEN_EDIT_CONFLICT", "Review changed.")
    except Exception:
        return error(500, "EXPORT_ERROR", "Failed to prepare export.")


@router.post("/detokenize", response_model=DetokenizeResponse)
async def restore(request: Request, body: DetokenizeRequest):
    start = time.monotonic()
    service = request.app.state.token_map_service
    try:
        result = service.restore_export(body.token_map_id, body.namespace, body.text)
        return DetokenizeResponse(report=result.report, detokenized_text=result.text, replacements=result.replacements,
                                  processing_time_ms=(time.monotonic() - start) * 1000)
    except ExportUnavailable:
        if service.get_token_map_entry(body.token_map_id) is None:
            return error(404, "TOKEN_MAP_NOT_FOUND", "Session unavailable.")
        return error(404, "EXPORT_UNAVAILABLE", "Export unavailable.")
    except InvalidReply as exc:
        return error(409, "INVALID_REPLY", "Reply does not match this export.",
                     asdict(exc.report) if exc.report else None)
    except Exception:
        return error(500, "DETOKENIZATION_ERROR", "Failed to detokenize text.")
