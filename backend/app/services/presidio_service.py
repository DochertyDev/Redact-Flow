import logging
import re
from collections import defaultdict
from copy import copy
from typing import Dict, List, Optional, Tuple

from presidio_analyzer import AnalyzerEngine, Pattern, PatternRecognizer, RecognizerResult
from presidio_anonymizer import AnonymizerEngine

logger = logging.getLogger(__name__)

PLACEHOLDER = re.compile(r"\[[^\[\]\r\n]+_[0-9]+\]")


class BankAccountRecognizer(PatternRecognizer):
    # Only exclude an entire, explicitly non-financial field. A generic
    # reference or a nearby inventory word is ambiguous.
    _inventory_field = re.compile(
        r"^[ \t]*(?:inventory|item|sku|stock|catalog|order reference)"
        r"(?:[ \t]+(?:id|number|no\.?))?(?:[ \t]*[:#][ \t]*|[ \t]+)"
        r"(?P<value>\d{9})[ \t]*\r?$",
        re.IGNORECASE | re.MULTILINE,
    )

    def __init__(self):
        super().__init__(
            supported_entity="US_BANK_ACCOUNT_NUMBER",
            patterns=[Pattern(name="Bank Account Pattern (9 digits)", regex=r"\b\d{9}\b", score=0.99)],
            name="Custom Bank Account Recognizer",
        )

    def analyze(self, text, entities, nlp_artifacts=None, regex_flags=None):
        matches = super().analyze(text, entities, nlp_artifacts, regex_flags)
        if not matches:
            return matches

        inventory = {m.start("value") for m in self._inventory_field.finditer(text)}
        if not inventory:
            return matches

        # A repeated value may also be an account. Keep every occurrence
        # if any candidate appears outside the excluded fields.
        protected = {text[m.start:m.end] for m in matches if m.start not in inventory}
        return [m for m in matches if text[m.start:m.end] in protected]


class PresidioService:
    """
    Service for interacting with Microsoft Presidio for PII detection and anonymization.
    """

    def __init__(self, supported_entities: List[str]):
        # --- Phase 4: Advanced Conflict Resolution and Recognizer Tuning ---
        from presidio_analyzer.recognizer_registry import RecognizerRegistry

        registry = RecognizerRegistry()
        registry.load_predefined_recognizers(languages=["en"])

        # -- 4.3: Fine-Tune the Recognizer Registry --
        # Remove recognizers that cause false positives on numeric data.
        registry.remove_recognizer("UsLicenseRecognizer")
        registry.remove_recognizer("UsPassportRecognizer")

        # Presidio rejects sample and invalid SSNs. Mask explicitly labelled
        # values by shape too, without treating them as verified identifiers.
        labelled_ssn = Pattern(
            name="Labelled hyphenated SSN",
            regex=(
                r"(?i)(?<=\b(?:ssn|social security number)"
                r"(?:[ \t]+is[ \t]+|[ \t]*[:#][ \t]*|[ \t]+))"
                r"[0-9]{3}-[0-9]{2}-[0-9]{4}\b"
            ),
            score=0.5,
        )
        registry.add_recognizer(PatternRecognizer(
            supported_entity="US_SSN",
            patterns=[labelled_ssn],
            name="Labelled SSN Recognizer",
        ))

        registry.add_recognizer(BankAccountRecognizer())

        # Initialize the AnalyzerEngine with our custom registry
        try:
            self.analyzer = AnalyzerEngine(registry=registry, supported_languages=["en"])
        except Exception:
            logger.error("Error initializing Presidio AnalyzerEngine")
            raise # Re-raise to ensure startup failure is propagated

        self.anonymizer = AnonymizerEngine()
        self.supported_entities = supported_entities
        logger.info(f"PresidioService initialized with custom recognizer registry.")

    def _resolve_conflicts(self, results: List[RecognizerResult]) -> List[RecognizerResult]:
        """Union overlapping half-open spans, leaving adjacent spans separate.

        Highest confidence determines the label. Equal scores favor the
        lexicographically first entity type, independent of detector order.
        """
        if not results:
            return []

        resolved = []
        for result in sorted(results, key=lambda r: r.start):
            if not resolved or result.start >= resolved[-1].end:
                resolved.append(result)
                continue

            previous = resolved[-1]
            winner = min(previous, result, key=lambda r: (-r.score, r.entity_type))
            merged = copy(winner)
            merged.start = previous.start
            merged.end = max(previous.end, result.end)
            resolved[-1] = merged

        return resolved

    def analyze_text(self, text: str, entities: Optional[List[str]] = None) -> List[RecognizerResult]:
        """
        Analyzes text for PII, resolving any conflicting/overlapping entities.
        """
        if not text:
            return []

        if entities is None:
            entities = self.supported_entities

        try:
            # The public IBAN label differs from Presidio's registered name.
            # Keep direct IBAN_CODE requests working under their original label.
            use_iban_label = "IBAN" in entities
            if use_iban_label:
                entities = ["IBAN_CODE" if name == "IBAN" else name for name in entities]

            # 1. Get all potential results from the analyzer
            initial_results = self.analyzer.analyze(text=text, entities=entities, language='en')
            if not isinstance(initial_results, list):
                raise ValueError("Invalid detector output.")
            logger.debug(f"Analyzed text and found {len(initial_results)} initial entities.")

            # Validate before merging so an overlap cannot hide a malformed span.
            for result in initial_results:
                if (
                    not isinstance(result, RecognizerResult)
                    or not isinstance(result.entity_type, str) or not result.entity_type.strip()
                    or type(result.score) not in (int, float) or not 0 <= result.score <= 1
                    or type(result.start) is not int or type(result.end) is not int
                    or not 0 <= result.start < result.end <= len(text)
                ):
                    raise ValueError("Invalid detector result.")
                if use_iban_label and result.entity_type == "IBAN_CODE":
                    result.entity_type = "IBAN"

            # 2. Resolve conflicts to get a clean list
            final_results = self._resolve_conflicts(initial_results)
            logger.debug(f"After conflict resolution, {len(final_results)} entities remain.")
            
            return final_results

        except Exception:
            logger.error("An error occurred during text analysis")
            raise

    def anonymize_text(
        self, text: str, analyzer_results: List[RecognizerResult] | List[Dict],
        issued: Optional[Dict[str, Dict]] = None,
    ) -> Tuple[str, Dict[str, Dict], List[Dict]]:
        """Return the current rendering, all issued bindings and active occurrences.

        Identity follows the exact value, even across different occurrence labels.
        Build a new map so failed or competing edits cannot affect the live one.
        """
        if analyzer_results and isinstance(analyzer_results[0], dict):
            analyzer_results = [
                RecognizerResult(entity_type=row["entity_type"], start=row["start"],
                                 end=row["end"], score=row["score"])
                for row in analyzer_results
            ]

        mappings = dict(issued or {})
        by_value = {}
        counters = defaultdict(int)
        for token, details in mappings.items():
            by_value[details["original_value"]] = token
            label, number = token[1:-1].rsplit("_", 1)
            counters[label] = max(counters[label], int(number))

        # Source literals must not start resolving after a later edit.
        reserved = {match.group() for match in PLACEHOLDER.finditer(text)}
        output_parts = []
        tokens_info = []
        last_end = 0
        for result in self._resolve_conflicts(analyzer_results):
            value = text[result.start:result.end]
            label = result.entity_type
            if value not in by_value:
                while True:
                    counters[label] += 1
                    token = f"[{label}_{counters[label]}]"
                    if token not in reserved:
                        break
                if not PLACEHOLDER.fullmatch(token):
                    raise ValueError("Invalid entity label.")
                by_value[value] = token
                mappings[token] = {
                    "original_value": value, "entity_type": label, "score": result.score,
                }

            token = by_value[value]
            output_parts.extend((text[last_end:result.start], token))
            last_end = result.end
            tokens_info.append({
                "token": token, "original_value": value, "entity_type": label,
                "start": result.start, "end": result.end, "score": result.score,
            })

        output_parts.append(text[last_end:])
        logger.info("Anonymized %d occurrences.", len(tokens_info))
        return "".join(output_parts), mappings, tokens_info

    def integrate_manual_token(
        self,
        original_text: str,
        existing_results: List[Dict],
        manual_token_info: Dict
    ) -> Tuple[List[RecognizerResult], int]:
        """
        Integrates a manually provided token into the list of existing RecognizerResults.
        Finds all exact, case-sensitive occurrences of the selected text and tokenizes them,
        but ONLY if they don't overlap with existing tokens (automatic or manual).
        
        Returns:
            Tuple[List[RecognizerResult], int]: A tuple of (final_results, additional_occurrences_count)
        """
        text_to_tokenize = manual_token_info["text_to_tokenize"]
        entity_type = manual_token_info["entity_type"]
        manual_start = manual_token_info["start"]
        manual_end = manual_token_info["end"]
        
        # Convert existing_results (List[Dict]) to List[RecognizerResult]
        converted_existing_results = []
        for res_dict in existing_results:
            converted_existing_results.append(
                RecognizerResult(
                    entity_type=res_dict["entity_type"],
                    start=res_dict["start"],
                    end=res_dict["end"],
                    score=res_dict["score"],
                )
            )
        
        # Check if the user's selected text overlaps with any existing token
        for existing_result in converted_existing_results:
            # Check for any overlap: two ranges overlap if start1 < end2 AND start2 < end1
            if manual_start < existing_result.end and existing_result.start < manual_end:
                logger.warning("Manual selection overlaps an existing token.")
                raise ValueError(
                    f"Cannot tokenize text that overlaps with an existing token. "
                    f"The selected text overlaps with an existing {existing_result.entity_type} token. "
                    f"Please revert the existing token first if you want to change it."
                )
        
        # Find all exact, case-sensitive occurrences of the text
        manual_results = []
        search_start = 0
        
        while True:
            index = original_text.find(text_to_tokenize, search_start)
            if index == -1:
                break
            
            end_index = index + len(text_to_tokenize)
            # An earlier overlapping repeat must never displace the selected span.
            if index < manual_start < end_index:
                search_start = manual_start
                continue

            # Whole-word restrictions apply only to additional occurrences.
            if index != manual_start and (
                (index > 0 and original_text[index - 1].isalnum())
                or (end_index < len(original_text) and original_text[end_index].isalnum())
            ):
                search_start = index + 1
                continue

            # Check if this occurrence overlaps with any existing token
            overlaps_with_existing = False
            for existing_result in converted_existing_results:
                if index < existing_result.end and existing_result.start < end_index:
                    overlaps_with_existing = True
                    logger.debug("Skipping overlapping occurrence.")
                    break
            
            if not overlaps_with_existing:
                # Create a RecognizerResult for this occurrence
                manual_results.append(
                    RecognizerResult(
                        entity_type=entity_type,
                        start=index,
                        end=end_index,
                        score=1.0,  # Assign highest score
                        analysis_explanation="Manually added token"
                    )
                )
            
            search_start = end_index
        
        # Calculate additional occurrences (total found minus the original selection)
        additional_occurrences = max(0, len(manual_results) - 1)
        
        logger.info(
            f"Found {len(manual_results)} total non-overlapping occurrences "
            f"({additional_occurrences} additional)"
        )

        # Combine existing and manual results
        combined_results = converted_existing_results + manual_results

        # Sort by start position for consistency
        combined_results.sort(key=lambda x: x.start)

        return combined_results, additional_occurrences
