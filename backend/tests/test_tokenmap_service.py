import pytest
import time
from uuid import UUID

from app.services.tokenmap_service import EditConflict, TokenMapService
from app.models.requests import TokenUpdate

@pytest.fixture
def token_map_service():
    # Use a short TTL for testing purposes
    service = TokenMapService(ttl_seconds=1)
    yield service
    # Ensure cleanup task is stopped after tests
    service._cleanup_timer.cancel()

@pytest.fixture
def token_map_id(token_map_service):
    details = {"original_value": "value1", "entity_type": "PERSON", "score": 0.85}
    return token_map_service.create_token_map(
        mappings={"[PERSON_1]": details},
        original_text="Hi value1.",
        tokens_info_raw=[{"token": "[PERSON_1]", "start": 3, "end": 9, **details}],
    )

def test_create_token_map(token_map_service, token_map_id):
    assert isinstance(token_map_id, UUID)
    assert token_map_service.get_token_map(token_map_id) == {
        "[PERSON_1]": {"original_value": "value1", "entity_type": "PERSON", "score": 0.85}
    }

    entry = token_map_service.get_token_map_entry(token_map_id)
    assert entry.original_text == "Hi value1."
    assert entry.tokens_info_raw == [
        {"token": "[PERSON_1]", "start": 3, "end": 9, "original_value": "value1",
         "entity_type": "PERSON", "score": 0.85}
    ]

def test_get_token_map_not_found(token_map_service):
    non_existent_id = UUID('00000000-0000-0000-0000-000000000000')
    assert token_map_service.get_token_map(non_existent_id) is None

def test_token_map_expiration(token_map_service, token_map_id):
    assert token_map_service.get_token_map(token_map_id) == {
        "[PERSON_1]": {"original_value": "value1", "entity_type": "PERSON", "score": 0.85}
    }
    time.sleep(1.5)  # Wait for TTL to expire
    assert token_map_service.get_token_map(token_map_id) is None
    assert token_map_service.get_token_map_entry(token_map_id) is None

def test_update_token_map(token_map_service, token_map_id):

    updates = [
        TokenUpdate(token="[PERSON_1]", original_value="newValue1", entity_type="PERSON"),
        TokenUpdate(token="[LOCATION_1]", original_value="newValue2", entity_type="LOCATION") # Non-existent token
    ]
    
    with pytest.raises(EditConflict):
        token_map_service.update_token_map(token_map_id, updates)
    updated_map = token_map_service.get_token_map(token_map_id)
    assert updated_map["[PERSON_1]"]["original_value"] == "value1"
    assert "[LOCATION_1]" not in updated_map # Should not add new tokens

def test_delete_token_map(token_map_service, token_map_id):
    assert token_map_service.get_token_map(token_map_id) is not None

    success = token_map_service.delete_token_map(token_map_id)
    assert success
    assert token_map_service.get_token_map(token_map_id) is None
    assert token_map_service.get_token_map_entry(token_map_id) is None

def test_delete_non_existent_token_map(token_map_service):
    non_existent_id = UUID('00000000-0000-0000-0000-000000000000')
    success = token_map_service.delete_token_map(non_existent_id)
    assert not success


def test_competing_edits_cannot_publish_two_bindings(token_map_service, token_map_id):
    # Both writers read the same snapshot and independently allocate PERSON_2.
    service = token_map_service
    before = service.get_token_map_entry(token_map_id)

    def commit(value):
        mappings = {**before.mappings, "[PERSON_2]": {"original_value": value, "entity_type": "PERSON"}}
        return service.update_token_map_entry_after_manual_tokenization(
            token_map_id, before, mappings, before.tokens_info_raw
        )

    assert commit("Hi")
    with pytest.raises(EditConflict):
        commit("value")
    assert service.get_token_map(token_map_id)["[PERSON_2]"]["original_value"] == "Hi"
    assert "[PERSON_2]" not in before.mappings
