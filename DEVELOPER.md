# RedactFlow Developer Documentation

This document provides an in-depth guide for developers looking to understand, modify, or extend the RedactFlow application.

## Table of Contents

1. [Architecture Overview](#architecture-overview)
2. [Directory Structure](#directory-structure)
3. [Backend API Documentation](#backend-api-documentation)
    * [Health Check](#health-check)
    * [Sanitize Text](#sanitize-text)
    * [Detokenize Text](#detokenize-text)
    * [Update Tokens](#update-tokens)
    * [Delete Token Map](#delete-token-map)
4. [State Management (Frontend)](#state-management-frontend)
5. [How to Extend](#how-to-extend)
    * [Adding New Entity Types](#adding-new-entity-types)
    * [Supporting New File Formats](#supporting-new-file-formats)
6. [Testing Guidelines](#testing-guidelines)
7. [Contributing Guidelines](#contributing-guidelines)

## 1. Architecture Overview

RedactFlow follows a client-server architecture, with a clear separation of concerns between the frontend and backend:

* **Frontend (React/TypeScript):** A single-page application (SPA) built with React and TypeScript, using Vite for tooling, Tailwind CSS for styling, and Zustand for state management. It provides the user interface for interacting with the RedactFlow workflow.
* **Backend (Python/FastAPI):** A RESTful API built with FastAPI, running on Python 3.11. It handles the core logic for PII detection (using Microsoft Presidio), anonymization, token mapping, and detokenization. It also manages temporary, in-memory token maps.

Browser development uses HTTP. Desktop loads the built file renderer. The isolated preload exposes fixed operations to that document. Electron main checks the sender and navigation generation, then sends one request at a time to the Python child through inherited streams. The worker enters the same FastAPI lifespan and validates inputs before calling the existing route handlers directly. HTTP middleware does not run on this path.

Each RF2 frame has a four-byte unsigned big-endian size and at most 20 MiB of UTF-8 JSON. The array contains protocol, random worker generation, increasing request number, operation and input. Replies echo the first four fields followed by status and result. A health exchange precedes document input. The request timeout is 90 seconds, with five seconds for retained exports. Invalid framing, oversized responses, cancellation or worker loss invalidate the session without replay. Dense reviews can exceed the frame limit even within the document character limit. The frame budget does not cap detector memory.

## 2. Directory Structure

```
redactflow/
├── backend/
│   ├── app/                    # FastAPI application source code
│   ├── Dockerfile              # Docker build instructions for backend
│   ├── requirements.txt        # Python dependencies
│   ├── .env.example            # Example environment variables
│   └── tests/                  # Backend unit and integration tests
├── frontend/
│   ├── src/                    # React application source code
│   ├── Dockerfile              # Docker build instructions for frontend
│   ├── package.json            # Frontend dependencies and scripts
│   ├── tsconfig.json           # TypeScript configuration
│   ├── vite.config.ts          # Vite build configuration
│   ├── tailwind.config.js      # Tailwind CSS configuration
│   └── ... (other config files)
├── desktop/                    # Electron desktop application source and build artifacts
│   ├── main.js                 # Electron main process (handles app lifecycle, backend spawning)
│   ├── preload.js              # Electron preload script (securely exposes Node.js APIs to renderer)
│   ├── package.json            # Electron app dependencies and build configuration (electron-builder)
│   ├── build.js                # Script for building the Electron app (if any custom build steps)
│   ├── assets/                 # Application assets (icons, etc.)
│   ├── dist/                   # Output directory for packaged installers (e.g., RedactFlow Setup 1.0.0.exe)
│   └── renderer/               # Copied frontend build (from frontend/dist)
│   └── backend/                # Copied backend build (from backend/dist/redactflow-backend)
├── docker-compose.yml          # Defines and runs multi-container Docker application
└── README.md                   # Project overview and running instructions
```

## 3. Backend API Documentation

The backend exposes the following RESTful API endpoints:

### Health Check

* **Endpoint:** `GET /api/health`
* **Description:** Checks the health status of the backend service and its dependencies (e.g., Presidio Analyzer).
* **Response:** `200 OK` with a JSON object indicating service status, version, and Presidio model status.

### Sanitize Text

* **Endpoint:** `POST /api/sanitize`
* **Description:** Analyzes the provided text for PII using Presidio and replaces detected entities with unique tokens.
* **Request Body (`application/json`):**

    ```json
    {
      "text": "string",
      "presidio_config": {
        "entity_types": ["PERSON", "EMAIL_ADDRESS"]
      } // Optional: Custom Presidio configuration
    }
    ```

- **Response (`200 OK`, `application/json`):**

    ```json
    {
      "revision": 1,
      "sanitized_text": "string",
      "token_map_id": "string" (UUID),
      "tokens": [
        {
          "token": "string",
          "entity_type": "string",
          "start": 0,
          "end": 0,
          "score": 0.0
        }
      ],
      "processing_time_ms": 0.0
    }
    ```

### Prepare export

Scan creates review revision 1. Every successful manual edit and revert increments it. The review field `sanitized_text` contains internal labels. To prepare an outgoing snapshot, post `token_map_id` and the displayed integer `revision` to `/api/exports`. A stale revision returns 409. Oversized payloads return 413. Success returns `namespace`, `revision`, `limit`, `retained` and `payload`. The UI intersects known exports with the retained namespace list. After a lost response, `POST /api/exports/retained` with `token_map_id` reads the same list without issuing another export or renewing expiry. If the check fails, the UI withdraws the outgoing preview and keeps earlier choices for explicit restoration attempts. Share only the payload. A new preparation always creates a new namespace. Copy and save reuse the same string. Future approval controls (#31) should gate that snapshot and clear approval on edits.

### Detokenize Text

* **Endpoint:** `POST /api/detokenize`
* **Description:** Requires an explicit export selection in the same live map. Older clients must upgrade.
* **Request Body (`application/json`):**

    ```json
    {
      "token_map_id": "string" (UUID),
      "namespace": "32 lowercase hexadecimal characters",
      "text": "string"
    }
    ```

- **Response (`200 OK`, `application/json`):**

    ```json
    {
      "replacements": 1,
      "detokenized_text": "string",
      "processing_time_ms": 0.0
    }
    ```

### Review identity and lifetime

Each live map keeps one binding per exact source string, including retired placeholders. Active occurrences retain individual labels and code point offsets. A manual selection uses its first issued placeholder if already known. New values advance the label counter past all issued numbers and skip placeholder literals in the source. Manual labels accept 1–64 characters excluding square brackets and CR/LF.

Revert removes all active occurrences of a placeholder. An unknown or already retired target returns HTTP 409. Successful manual edits and reverts renew the TTL. A stale concurrent write or an edit exceeding 2,000,000 code points of retired placeholders plus their values returns HTTP 409 without publishing changes or evicting history. Missing or expired maps return HTTP 404. Keep the original and check previous edits before starting over.

Each live map retains its last 10 preparations without extending expiry. Export order follows publication, including responses lost in transit. An unavailable selection returns 404. Each preparation independently numbers exact values within a random namespace. Reserved literal strings in untouched spans are encoded too. Restoration scans the original reply once. Unknown reserved strings or legacy placeholders return 409 without output. Plain text returns unchanged with zero replacements. The UI reports that nothing was restored. Missing and altered token reconciliation remains #19. A namespace establishes membership only. It cannot verify placement or intent.

### Confirm existing tokens (legacy)

* **Endpoint:** `POST /api/tokens/update`
* **Description:** Accepts only an exact match for every issued binding, including its first entity type. Unknown or changed bindings reject the entire batch with HTTP 409. To correct a span, revert and select it again.
* **Request Body (`application/json`):**

    ```json
    {
      "token_map_id": "string" (UUID),
      "updates": [
        {
          "token": "string",
          "original_value": "string",
          "entity_type": "string"
        }
      ]
    }
    ```

- **Response:** `200 OK` (or appropriate error response)

### Delete Token Map

* **Endpoint:** `DELETE /api/tokens/{token_map_id}`
* **Description:** Manually deletes a specific token map from memory.
* **Response:** `200 OK` (or appropriate error response)

## 4. State Management (Frontend)

The frontend uses **Zustand** for global state management. The main store is defined in `frontend/src/store/useAppStore.ts` and includes:

* `currentDocument`: The currently uploaded document.
* `sanitizedText`: The text after PII anonymization.
* `tokenMapId`: The ID of the token map generated by the backend.
* `tokens`: A list of detected tokens and their metadata.
* `llmOutput`: The text output from the external LLM.
* `detokenizedText`: The text after PII restoration.
* `currentStep`: The current step in the RedactFlow workflow.
* `isLoading`: Boolean to indicate loading states.
* `error`: Stores any error messages.

Actions are provided to update each piece of state, ensuring a centralized and predictable state flow.

## 5. How to Extend

### Adding New Entity Types

To add support for new PII entity types (e.g., custom identifiers):

1. **Backend (`backend/app/config.py`):**
    * Update the `SUPPORTED_ENTITY_TYPES` list in the `Settings` class to include the new entity type.
    * If it's a custom entity not recognized by Presidio out-of-the-box, you might need to implement a custom `Recognizer` in `backend/app/services/presidio_service.py` and add it to the `AnalyzerEngine`.

2. **Frontend (`frontend/src/types/index.ts`):**
    * If the new entity type requires specific handling or display, update the `TokenInfo` or related interfaces.

### Supporting New File Formats

Currently, RedactFlow primarily supports `.txt` files. To add support for other formats (e.g., `.docx`, `.pdf`):

1. **Frontend (`frontend/src/utils/fileReader.ts` & `frontend/src/components/Upload/FileUpload.tsx`):**
    * Modify `FileUpload.tsx` to accept the new file types (e.g., update `accept` prop for `react-dropzone`).
    * Implement a new function in `fileReader.ts` (or extend `readTextFile`) to parse the content of the new file type into plain text. Libraries like `mammoth.js` (for `.docx`) or `pdf.js` (for `.pdf`) might be useful.

2. **Backend (Optional):**
    * If the new file format requires server-side parsing or specific handling, you might need to extend the backend to accept and process these files. This could involve adding new endpoints or modifying existing ones to handle different `Content-Type` headers and use Python libraries like `python-docx` or `PyPDF2`.

## 6. Testing Guidelines

### Backend Testing

* **Location:** `backend/tests/`
* **Framework:** `pytest`
* **To Run:**
  * **With Docker:** From the project root, run `docker compose exec backend pytest`.
  * **Without Docker (Local venv):** If you have a local virtual environment set up (see `README.md` for instructions), navigate to the `backend` directory, activate your virtual environment, and run `pytest`.
* **Focus:** Unit tests for services (`presidio_service.py`, `tokenmap_service.py`) and integration tests for API endpoints.

### Frontend Testing

* **Manual Testing:** This is crucial for verifying the end-to-end user workflow and UI responsiveness.
* **Automated Testing (Future):** Consider adding unit tests for React components (e.g., using `@testing-library/react` and `Jest`) and end-to-end tests (e.g., using Cypress or Playwright) for critical user flows.

### Desktop Application Testing

After packaging the application (see `README.md` for packaging steps):

* **Installation Verification:** Run the generated installer (`RedactFlow Setup X.Y.Z.exe` from `desktop/dist`) and ensure the application installs correctly.
* **End-to-End Functional Testing:** Launch the installed application and perform the full workflow (upload text with PII, sanitize, review, detokenize) to verify that the bundled frontend and backend communicate and function as expected.
* **Backend Process Management:** Verify that the Python backend process (`redactflow-backend.exe`) starts automatically when the Electron app launches and terminates correctly when the Electron app is closed (check Task Manager).

## 7. Contributing Guidelines

We welcome contributions to RedactFlow! Please follow these guidelines:

1. **Fork the repository** and create your branch from `main`.
2. **Ensure code quality:** Adhere to existing coding styles, use clear variable names, and comment complex logic.
3. **Write tests:** If you add new features or fix bugs, please add corresponding tests.
4. **Update documentation:** Ensure `README.md` and `DEVELOPER.md` are updated with any changes to features, installation, or API.
5. **Understand the Packaging Process:** Familiarize yourself with the application packaging steps outlined in `README.md` if your changes impact the build or deployment.
6. **Create a Pull Request:** Provide a clear description of your changes and their purpose.

Thank you for contributing to RedactFlow!
