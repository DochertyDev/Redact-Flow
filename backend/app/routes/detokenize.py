import logging
import time

from fastapi import APIRouter, Request, status
from fastapi.responses import JSONResponse

from app.models.requests import DetokenizeRequest
from app.models.responses import DetokenizeResponse, ErrorResponse
from app.services.presidio_service import PLACEHOLDER

router = APIRouter()
logger = logging.getLogger(__name__)


@router.post("/detokenize", response_model=DetokenizeResponse, status_code=status.HTTP_200_OK, summary="Detokenize text using a stored token map")
async def detokenize_text_endpoint(request: Request, detokenize_request: DetokenizeRequest):
    """
    Receives text containing tokens and a token_map_id, then replaces the tokens
    with their original PII values from the stored token map.
    """
    start_time = time.time()
    token_map_service = request.app.state.token_map_service

    try:
        token_map = token_map_service.get_token_map(detokenize_request.token_map_id)

        if token_map is None:
            error_response = ErrorResponse(
                code="TOKEN_MAP_NOT_FOUND",
                message="Token map not found or expired.",
            ).model_dump()
            return JSONResponse(content=error_response, status_code=status.HTTP_404_NOT_FOUND)

        # Scan only the reply. Never interpret a restored original as another token.
        def restore(match):
            binding = token_map.get(match.group())
            return binding["original_value"] if binding else match.group()

        detokenized_text = PLACEHOLDER.sub(restore, detokenize_request.text)

        processing_time_ms = (time.time() - start_time) * 1000
        logger.info(f"Detokenization complete in {processing_time_ms:.2f}ms")

        return DetokenizeResponse(
            detokenized_text=detokenized_text,
            processing_time_ms=processing_time_ms,
        )

    except Exception:
        logger.error("Detokenization failed.")
        error_response = ErrorResponse(
            code="DETOKENIZATION_ERROR",
            message="Failed to detokenize text.",
        ).model_dump()
        return JSONResponse(content=error_response, status_code=status.HTTP_500_INTERNAL_SERVER_ERROR)
