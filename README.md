<p align="center">
  <a href="https://github.com/DochertyDev/Redact-Flow">
    <img src="frontend/public/apple-touch-icon.png" width="150" alt="RedactFlow">
  </a>
</p>

<h1 align="center">
RedactFlow
</h1>

<h2 align="center">Review English text and replace sensitive details with reversible placeholders.</h2>

<div align="center">

[![Release](https://img.shields.io/github/release/DochertyDev/Redact-Flow)](https://github.com/DochertyDev/Redact-Flow/releases) [![License](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE) [![GitHub Stars](https://img.shields.io/github/stars/DochertyDev/Redact-Flow)](https://github.com/DochertyDev/Redact-Flow)

</div>

:star: _Love RedactFlow? Give us a star to help other developers discover it!_

<br />

<div align="center">
<img src="images/RedactFlowscreenshot.JPG" alt="RedactFlow Screenshot" width="800" style="border-radius: 16px; box-shadow: 0 20px 40px rgba(0, 0, 0, 0.3), 0 0 0 1px rgba(255, 255, 255, 0.1), inset 0 1px 0 rgba(255, 255, 255, 0.2); transform: perspective(1000px) rotateX(2deg); transition: transform 0.3s ease;">
</div>

---

## Table of Contents

- [Overview](#-overview)
  - [Features](#features)
  - [Architecture and Data Flow](#architecture-and-data-flow)
- [Quick Start Local Development](#-quick-start-local-development)
  - [Prerequisites](#prerequisites)
  - [Backend Setup](#backend-setup)
  - [Frontend Setup](#frontend-setup)
- [Usage](#️-usage)
  - [Running the Desktop Application](#running-the-desktop-application)
  - [Running in Development Docker](#running-in-development-docker)
  - [Running in Development Local](#running-in-development-local)
  - [Building the Desktop Installer](#building-the-desktop-installer)
- [Technologies Used](#️-technologies-used)
  - [Tech Stack Diagram](#tech-stack-diagram)
- [Security Notes](#-security-notes)
- [Troubleshooting](#-troubleshooting)
- [Contributing](#-contributing)
- [Support the Project](#-support-the-project)
- [Disclaimer](#️-disclaimer)

## 📄 Overview

**Use synthetic examples while the privacy safeguards are under review.** Detection can miss identifying details even when analysis succeeds. Older builds may have retained original values in logs. See the [privacy checklist and verification limits](PRIVACY.md).

### Features

1. Paste plain text or select a `.txt` file. **Sanitize** sends its text to the configured backend for English detection with Microsoft Presidio.
2. Compare the original and proposed redactions. Mark missed details manually and check the entire result. Repeated placeholders link mentions, and context can still identify people.
3. Confirm the masks and any reverted text you want to keep visible. Choose **Prepare export**. Review and approve the full outgoing text even if nothing was detected, then use Copy or Download (`sanitized.txt`). The editable review uses internal labels that cannot restore a reply. You decide whether to send anything to an external service.
4. Select the matching export by revision and the identifier shown in its placeholders. Paste or load the reply and choose **Detokenize**. Verify the sensitive preview before copying or downloading (`restored.txt`). This requires intact placeholders and the matching live map. Keep your original.
5. Copy and Download leave the result visible. Check your browser for download completion. **Finish** hides the preview. Use **Previous Step** to recover the reply or **Start Over** to clear the session and request deletion of its token map.

### Architecture and Data Flow

The desktop app normally uses a backend on the same device. Browser builds can point elsewhere. The diagram follows one local session.

```mermaid
flowchart TD
    subgraph Device[Local installation]
        UI["React review · source and filename"]
        API["FastAPI and Presidio"]
        Map["Backend memory · source, spans and original values"]
        Out["Reviewed text with placeholders"]
        Restored["Restored text with sensitive values"]
        Diagnostics["Operational diagnostics"]
        UI -->|Source text and review edits| API
        API -->|Text, map ID, spans and values| UI
        API <-->|Create, edit or look up| Map
        UI --> Out
        UI -->|Reply text, selected namespace and map ID| API
        API --> Restored
        UI -.->|Startup status| Diagnostics
        API -.->|Counts, timing and errors| Diagnostics
    end
    Out -->|User copies or downloads| OS["Clipboard or files"]
    OS -.->|User chooses to share| Provider["External provider"]
    Provider -.->|User imports reply| UI
    Restored -->|User copies or downloads| OS
```

## 🚀 Quick Start (Local Development)

If you prefer to run the application without Docker, directly managing Python and Node.js environments and dependencies, follow these steps.

### Prerequisites

Before you begin, ensure you have the following installed:

-   **Python 3.11:** [Download Python](https://www.python.org/downloads/)
-   **Node.js 18+ & npm:** [Download Node.js](https://nodejs.org/en/download/)

### Backend Setup

1.  **Navigate to the `backend` directory:**

    ```bash
    cd Redact-Flow/backend
    ```

2.  **Create and activate a Python virtual environment:**

    ```bash
    python -m venv venv
    # On Windows:
    # .\venv\Scripts\activate
    # On macOS/Linux:
    # source venv/bin/activate
    ```

3.  **Install backend dependencies:**

    ```bash
    pip install -r requirements.txt
    ```

4.  **Install spaCy language model (required for Presidio):**

    ```bash
    python -m spacy download en_core_web_lg
    ```

5.  **Create a `.env` file:**
    Copy the contents of `.env.example` to a new file named `.env` in the `backend` directory. You can modify the values if needed, but the defaults should work for local development.

    ```bash
    cp .env.example .env
    ```

### Frontend Setup

1.  **Navigate to the `frontend` directory:**

    ```bash
    cd Redact-Flow/frontend
    ```

2.  **Install frontend dependencies:**

    ```bash
    npm install
    ```

## ⚙️ Usage

This section outlines how to install, build, and run the RedactFlow application in its various forms.

### Running the Desktop Application

For the easiest way to run RedactFlow, download and install the pre-built desktop application from the project's official GitHub Releases. This version is self-contained and does not require Docker, Python, or Node.js to be installed on your system.

#### Prerequisites

-   Windows 10 or newer (64-bit)

#### Steps

1.  **Navigate to Releases:**
    -   Go to the [**Releases**](https://github.com/DochertyDev/Redact-Flow/releases) page for this repository.

2.  **Download the Installer:**
    -   On the latest release, look under the **Assets** section.
    -   Click on the `RedactFlow.Setup.X.Y.Z.exe` file to download it.

3.  **Run the Installer:**
    -   Double-click the downloaded `.exe` file.
    -   Follow the on-screen instructions. It's generally safe to accept the default installation options.

4.  **Launch RedactFlow:**
    -   Once the installation is complete, you can launch RedactFlow from your Windows Start Menu or via the desktop shortcut that may have been created.

### Running in Development (Docker)

Compose publishes the UI and API on host loopback only (127.0.0.1, ports 5173 and 8000). The servers listen on all interfaces inside their containers for Docker networking. Use synthetic data. The `docker compose config` command shows the configured bindings but cannot verify network isolation.

Use Docker Engine 28.0.0 or newer for localhost isolation. [Docker warns](https://docs.docker.com/engine/network/port-publishing/) that on earlier versions, other devices on the same network segment may reach ports published to localhost.

#### Prerequisites

Before you begin, ensure you have the following installed:

-   **Docker Desktop:** Ensure Docker Desktop is installed and running on your system. You can download it from the official Docker website.

#### Setup

1.  **Navigate to the Project Root Directory:**
    Open your terminal (e.g., PowerShell, Command Prompt, Git Bash) and navigate to the main `Redact-Flow` directory where the `docker-compose.yml` file is located.

    ```bash
    cd ~\Redact-Flow
    ```

2.  **Build the Docker Images:**
    This command reads the `Dockerfile`s for both the backend and frontend services and creates the necessary Docker images. You only need to run this command once, or whenever you make changes to the `Dockerfile`s or `requirements.txt`, `package.json` or `package-lock.json`.

    ```bash
    docker compose build
    ```

#### Running the Application

To start both the backend and frontend services using Docker Compose for development, navigate to the root `Redact-Flow` directory and use:

```bash
docker compose up -d --renew-anon-volumes
```

Renewing the anonymous dependency volumes on container recreation prevents stale dependencies from masking a rebuilt image. Open `http://localhost:5173` in your browser.

To stop the application, run:

```bash
docker compose down
```

### Running in Development (Local)

1.  **Start the Backend:**
    In a terminal, navigate to the `backend` directory, activate its virtual environment, and run:

    ```bash
    # Activate venv first (see Quick Start (Local Development))
    uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
    ```

2.  **Start the Frontend:**
    In a *separate* terminal, navigate to the `frontend` directory and run:

    ```bash
    npm run dev
    ```

Once both are running, the application will typically be accessible in your web browser at `http://localhost:5173`.

### Building the Desktop Installer

Use a fresh disposable Windows checkout with Node.js 24.22.3 and Python 3.11.14 as in CI. From the
repository root in PowerShell, create a fresh build environment. Installation
requires network access. The freeze uses the installed packages only.

```powershell
py -3.11 -m venv backend\venv
.\backend\venv\Scripts\Activate.ps1
python -m pip install -r backend\requirements.txt -r backend\requirements-build.txt
python -m pip check
.\backend\build-backend.ps1
```

Stop on any error. The freeze refuses an existing `backend/dist/redactflow-backend`.
Use a new checkout for a retry. Keep the sibling `rf2.sha256` receipt with
the output. Only a successful RF2 health and EOF probe with unchanged source
inputs and frozen files produces that receipt.
The script launches the result from a temporary directory and checks that
startup completes after Presidio warms up. Keep the entire output directory,
including `redactflow-backend.exe` and `_internal`, together. This check does
not exercise Electron or an installed copy.

The backend requirements pin Explosion's `en_core_web_lg` wheel by SHA-256.
The spec includes the pipeline, package metadata and model notices
(`LICENSE` and `LICENSES_SOURCES`), plus the repository license. The frozen
email recognizer uses the public suffix snapshot shipped with `tldextract`
instead of refreshing it online. Refresh these assets through dependency
updates and rebuilds.

Use Node.js 24.22.3 as in CI for desktop tooling. Electron 45.8.2 requires
Node.js 22.12 or newer. The first development launch may download Electron
separately from `npm ci`. Run `npx --no-install install-electron` from
`desktop` to fetch it in advance. Builder can also download packaging assets.

From the repository root, run `npm ci --prefix frontend`
and `npm ci --prefix desktop`, then change to `desktop`.

- `npm run build` checks the worker receipt, builds the frontend and replaces
  the tracked `desktop/renderer` snapshot with `frontend/dist`. Use a disposable
  checkout with one writer. Windows Builder hooks check the staged renderer,
  copied worker tree and archived shell and renderer before installer creation.
  Rebuild after changing worker, shell, frontend or dependency inputs. These
  local SHA-256 comparisons detect stale files in a trusted build directory.
  They do not authenticate the builder, installed dependencies or later edits.
  Discard output after any failure. Never launch a partially built directory.
- `npm run pack` (unpacked) and `npm run dist:win` (Windows installer) each run
  that build before Electron Builder. The builder copies the backend directory
  separately into `resources/backend`. The desktop build does not use `desktop/web`.

The desktop backend uses a console build with private stdin and stdout pipes.
Electron hides its window. Rebuild both components together and run
`backend/test-backend.ps1` before Windows packaging. Do not redirect the
streams to disk. The desktop worker opens no HTTP listener. For local
Electron development build the frontend first, then run `npm start` in
`desktop`. Electron loads the local build and starts a worker for each scan.
Cancel scan, reload, worker loss and closing the last window end that session.
Keep the original. A new scan cannot recover an earlier reply.

For standalone web development use the Uvicorn command above. The browser
API setting does not configure the packaged renderer.

After freezing the backend and installing frontend dependencies,
`node --test desktop/session.test.js` from the repository root exercises
synthetic edits, restore, expiry and worker loss against the built executable.
It substitutes Electron events and does not launch Chromium.

#### Linux desktop runtime smoke test

After both clean npm installs above, run `npm run build --prefix frontend`
and `npm run test:runtime --prefix desktop` from the repository root on a
Linux x64 host with Chromium sandbox support. The test uses Electron Builder
in a temporary directory, the built renderer and a synthetic child process.
It checks isolated preload access, a synthetic scan after reload with a
read-only backend directory and stale port file, and shutdown. It does not
exercise the Windows installer or Python backend.

## 🛠️ Technologies Used

#### Tech Stack Diagram

```mermaid
graph TD;
    subgraph Frontend
        React[React];
        Tailwind[Tailwind CSS];
        Zustand[Zustand];
        Axios[Axios];
    end

    subgraph Backend
        FastAPI[FastAPI];
        Python[Python];
        Presidio[Microsoft Presidio];
        Uvicorn[Uvicorn];
    end

    subgraph Desktop
        Electron[Electron];
    end

    subgraph Infrastructure
        Docker[Docker];
    end

    subgraph Testing
        Playwright[Playwright];
        Pytest[Pytest];
    end

    subgraph BuildTools
        Vite[Vite];
        NodeJS[Node.js];
    end

    React --> Vite;
    FastAPI --> Python;
    Uvicorn -- Serves --> FastAPI;
    Electron -- Packages --> Frontend;
    Electron -- Packages --> Backend;
    
    style Frontend fill:#e1f5ff;
    style Backend fill:#fff4e1;
    style Desktop fill:#f3e5f5;
    style Infrastructure fill:#e8f5e9;
    style Testing fill:#fff3e0;
    style BuildTools fill:#fce4ec;
```

-   **Frontend:** React, Tailwind CSS, Zustand, Axios
-   **Backend:** FastAPI, Python, Microsoft Presidio, Uvicorn
-   **Desktop:** Electron
-   **Infrastructure:** Docker
-   **Testing:** Playwright, Pytest
-   **Build Tools:** Vite, Node.js

## 🔒 Security Notes

- **Local processing depends on setup.** Obtain the software and model before working offline. Check the backend destination and listening interfaces. A hosted preview cannot establish offline operation. Use synthetic text there.
- **Redaction is reversible and incomplete.** English detection can miss details or mark harmless text. Neither a blank findings list nor a successful export establishes anonymity.
- **Revert exposes the value in the current review.** All occurrences of the same exact value share the first placeholder issued for it, even under different labels. Reverting removes all those marks. Re-adding that value restores its placeholder.
- **Copy AI instruction only** copies a fixed request to preserve placeholders separately. It never appends anything to approved text.
- **Check reply warnings.** Unknown or damaged placeholders that RedactFlow recognizes block the entire result. If only the RF prefix changed case and every identifier matches, you can fix capitalization in the reply and run **Detokenize** again. Otherwise compare with the shared text or request another reply. Unused counts refer to distinct placeholders with no exact match. Missing repeats count additional occurrences omitted. These include placeholders protecting literal text. Arbitrary rewrites and substitutions of one valid token for another may go undetected.
- **Only the last 10 prepared exports in the current session are retained.** Preparing another export creates a fresh identifier, even for an unchanged review. Copy and download reuse one prepared export. Edits clear the outgoing preview but previously prepared exports can still restore reverted values. Mixed or foreign placeholders block restoration. Check the result because a model can move a valid placeholder into the wrong context.
- **Maps are temporary.** The default lifetime is one hour. Manual additions and reverts can renew it. Expiry or backend restart prevents restoration with that map. There is no encrypted map backup in this workflow.
- **Copies can outlive the session.** Logs from older builds may still contain originals. Clipboard history, downloads and provider copies can persist. Closing the app does not guarantee secure erasure. See [what to check before relying on a build](PRIVACY.md).

## ❓ Troubleshooting

Currently, there are no specific troubleshooting steps documented. If you encounter issues, please refer to the "Contributing" section to open an issue on the GitHub repository.

## 🤝 Contributing

<div align="center">
<a href="https://github.com/DochertyDev/Redact-Flow/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=DochertyDev/Redact-Flow&max=400&columns=20"  width="100"/>
</a>
</div>

We welcome contributions from the community! If you have suggestions for improvements or new features, feel free to open an issue or submit a pull request. Please refer to **[DEVELOPER.md](DEVELOPER.md)** for more detailed contribution guidelines.

## 🌟 Support the Project

**Love RedactFlow?** Give us a ⭐ on GitHub!

<div align="center">
  <p>
      <img width="800" src="https://api.star-history.com/svg?repos=DochertyDev/Redact-Flow&type=Date" alt="Star-history">
  </p>
</div>

## ⚠️ Disclaimer

This software is provided "as is," without warranty of any kind, express or implied, including but not limited to the warranties of merchantability, fitness for a particular purpose, and non-infringement. In no event shall the authors or copyright holders be liable for any claim, damages, or other liability, whether in an action of contract, tort, or otherwise, arising from, out of, or in connection with the software or the use or other dealings in the software. Users are responsible for ensuring compliance with all applicable data privacy regulations when using RedactFlow.
