import logging
from uuid import UUID

from fastapi import APIRouter, Request, status
from fastapi.responses import JSONResponse

from app.models.requests import TokenUpdateRequest, ManualTokenRequest, RevertTokenRequest
from app.models.responses import ErrorResponse, SanitizeResponse
from app.services.tokenmap_service import EditConflict

router = APIRouter()
logger = logging.getLogger(__name__)


@router.post("/tokens/update", status_code=status.HTTP_200_OK, summary="Confirm existing token mappings")
async def update_token_mappings(request: Request, token_update_request: TokenUpdateRequest):
    """Issued bindings cannot be corrected in place. Revert and select a new span."""
    try:
        if not request.app.state.token_map_service.update_token_map(
            token_update_request.token_map_id, token_update_request.updates
        ):
            return _missing_map()
        return {"message": "Token mappings confirmed."}
    except EditConflict:
        return _conflict()
    except Exception:
        logger.error("Failed to update token map.")
        error_response = ErrorResponse(
            code="TOKEN_MAP_UPDATE_ERROR",
            message="An unexpected error occurred while updating the token map.",
        ).model_dump()
        return JSONResponse(content=error_response, status_code=status.HTTP_500_INTERNAL_SERVER_ERROR)


@router.delete("/tokens/{token_map_id}", status_code=status.HTTP_200_OK, summary="Delete a token map")
async def delete_token_map_endpoint(request: Request, token_map_id: str):
    """
    Deletes a specific token map by its ID.
    """
    token_map_service = request.app.state.token_map_service

    try:
        success = token_map_service.delete_token_map(UUID(token_map_id))
        if success:
            logger.info("Token map deleted successfully.")
            return JSONResponse(content={"message": "Token map deleted successfully."}, status_code=status.HTTP_200_OK)
        else:
            error_response = ErrorResponse(
                code="TOKEN_MAP_NOT_FOUND",
                message="Token map not found.",
            ).model_dump()
            return JSONResponse(content=error_response, status_code=status.HTTP_404_NOT_FOUND)

    except Exception:
        logger.error("Failed to delete token map.")
        error_response = ErrorResponse(
            code="TOKEN_MAP_DELETE_ERROR",
            message="An unexpected error occurred while deleting the token map.",
        ).model_dump()
        return JSONResponse(content=error_response, status_code=status.HTTP_500_INTERNAL_SERVER_ERROR)


def _missing_map():
    error = ErrorResponse(code="TOKEN_MAP_NOT_FOUND", message="Token map not found or expired.")
    return JSONResponse(content=error.model_dump(), status_code=status.HTTP_404_NOT_FOUND)


def _conflict():
    error = ErrorResponse(code="TOKEN_EDIT_CONFLICT", message="Cannot apply this edit to the current token map.")
    return JSONResponse(content=error.model_dump(), status_code=status.HTTP_409_CONFLICT)


def _save_review(state, map_id, entry, results, additional_occurrences=None):
    text, mappings, tokens = state.presidio_service.anonymize_text(
        entry.original_text, results, issued=entry.mappings
    )
    response = SanitizeResponse(
        revision=entry.revision + 1, sanitized_text=text, token_map_id=map_id, tokens=tokens,
        processing_time_ms=0.0, additional_occurrences=additional_occurrences,
    )
    if not state.token_map_service.update_token_map_entry_after_manual_tokenization(
        token_map_id=map_id, expected=entry, token_mapping=mappings, tokens_info=tokens
    ):
        return _missing_map()
    return response


@router.post("/tokens/manual", status_code=status.HTTP_200_OK, summary="Manually add a token")
async def manual_tokenization_endpoint(request: Request, manual_token_request: ManualTokenRequest):
    """
    Allows a user to manually tokenize a selected span of text.
    """
    presidio_service = request.app.state.presidio_service
    token_map_service = request.app.state.token_map_service

    try:
        # 1. Retrieve the existing token map and original text
        token_map_entry = token_map_service.get_token_map_entry(manual_token_request.token_map_id)
        if not token_map_entry:
            return _missing_map()

        original_text = token_map_entry.original_text
        existing_results = token_map_entry.tokens_info_raw

        start, end = manual_token_request.start, manual_token_request.end
        if (
            not 0 <= start < end <= len(original_text)
            or original_text[start:end] != manual_token_request.text_to_tokenize
        ):
            return JSONResponse(
                status_code=status.HTTP_400_BAD_REQUEST,
                content=ErrorResponse(
                    code="INVALID_TOKEN_RANGE",
                    message="Selection does not match the original document.",
                ).model_dump(),
            )

        # 2. Integrate the manual token and find all occurrences
        updated_results, additional_occurrences = presidio_service.integrate_manual_token(
            original_text,
            existing_results,
            manual_token_request.model_dump() # Pass the relevant info from the request
        )

        return _save_review(
            request.app.state, manual_token_request.token_map_id, token_map_entry,
            updated_results, additional_occurrences,
        )
    except EditConflict:
        return _conflict()
    except ValueError:
        # Handle overlap validation errors with a specific error response
        logger.warning("Manual tokenization validation failed")
        error_response = ErrorResponse(
            code="MANUAL_TOKEN_OVERLAP",
            message="Selection overlaps an existing token. Revert it first.",
        ).model_dump()
        return JSONResponse(content=error_response, status_code=status.HTTP_400_BAD_REQUEST)
    except Exception:
        logger.error("Failed to manually add token to map.")
        error_response = ErrorResponse(
            code="MANUAL_TOKEN_ERROR",
            message="An unexpected error occurred while manually adding a token.",
        ).model_dump()
        return JSONResponse(content=error_response, status_code=status.HTTP_500_INTERNAL_SERVER_ERROR)


@router.post("/tokens/revert", status_code=status.HTTP_200_OK, summary="Revert a token back to its original value")
async def revert_token_endpoint(request: Request, revert_token_request: RevertTokenRequest):
    """Remove every active occurrence of this exact placeholder, retaining its binding."""
    try:
        state = request.app.state
        map_id = revert_token_request.token_map_id
        entry = state.token_map_service.get_token_map_entry(map_id)
        if not entry:
            return _missing_map()

        remaining = [
            row for row in entry.tokens_info_raw if row["token"] != revert_token_request.token
        ]
        if len(remaining) == len(entry.tokens_info_raw):
            return _conflict()
        return _save_review(state, map_id, entry, remaining)
    except EditConflict:
        return _conflict()
    except Exception:
        logger.error("Failed to revert token.")
        error_response = ErrorResponse(
            code="REVERT_TOKEN_ERROR",
            message="An unexpected error occurred while reverting the token.",
        ).model_dump()
        return JSONResponse(content=error_response, status_code=status.HTTP_500_INTERNAL_SERVER_ERROR)
