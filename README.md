# AapdaDrishti360

**GIS- and AI-assisted disaster preparedness, evacuation planning, and response support.**

AapdaDrishti360 brings regional hazard information, vulnerable-population data, relocation sites, evacuation routes, and drone-media review into one operator dashboard. It is designed to help disaster-management teams understand risk, assess evacuation corridors, and respond to new field information. It is a decision-support tool: route recommendations and AI detections require appropriate operator review.

## Table of contents

- [Project overview](#project-overview)
- [Features](#features)
- [Technology stack](#technology-stack)
- [Prerequisites](#prerequisites)
- [First-time installation on Windows](#first-time-installation-on-windows)
- [Running the application](#running-the-application)
- [Drone obstruction detection and rerouting](#drone-obstruction-detection-and-rerouting)
- [Environment variables and security](#environment-variables-and-security)
- [Project structure](#project-structure)
- [Troubleshooting](#troubleshooting)
- [Contribution and Git workflow](#contribution-and-git-workflow)
- [Data and limitations](#data-and-limitations)

## Project overview

Disaster-prone communities need to know which areas face elevated risk, where people could relocate, whether routes are usable, and how to react when field conditions change. AapdaDrishti360 connects those preparedness and response tasks in a regional web application.

The project is intended for disaster-management officers, emergency planners, field operators, and teams reviewing evacuation and relief requirements. Its objectives are to:

- Make mapped hazards and regional vulnerability easier to inspect.
- Support relocation-site and evacuation-corridor assessment.
- Help operators review drone evidence of road access conditions.
- Keep AI findings distinguishable from operator-confirmed information.
- Provide regional planning context for Uttarakhand and Odisha.

The platform uses preprocessed regional geospatial files and local runtime records; a PostgreSQL/PostGIS service is not required for the documented local setup.

## Features

Implemented functionality includes:

- **Disaster monitoring and hazard visualization:** inspect regional hazard layers, villages, boundaries, and other available geographic data on interactive Leaflet maps.
- **Tactical relocation map:** review regional villages and relocation sites, select a village, and inspect its route and suitability information.
- **Evacuation corridors and route feasibility:** view candidate corridors and feasibility scores, mapped route geometry, and route verification status.
- **Dispatch and corridor review:** select an evacuation corridor and review or update road conditions from the dispatch/map workflow.
- **Drone road-obstruction analysis with Gemini:** upload a supported image or video for analysis of visible road or bridge obstruction evidence, including landslide debris, floodwater, fallen trees, collapsed structures, damaged bridges, and other visible obstructions.
- **Location resolution:** use operator-entered obstruction coordinates or embedded image EXIF GPS/video geospatial metadata. If location is unavailable or cannot be matched reliably, an operator can provide a location manually.
- **Road matching and persistence:** match a resolved location to a nearby road segment when possible and persist road-condition records per region for continued review.
- **Operator verification:** inspect evidence and confidence, verify or clear a road condition, and provide a location when automatic matching is unavailable or ambiguous. AI output is not the same as field confirmation.
- **Alternative-route calculation:** recalculate the selected corridor around a blocked segment, or apply a higher routing cost to a restricted segment. Suggested routes remain subject to operator review.
- **Road and route overlays:** distinguish blocked, restricted/caution, clear, and suggested alternative route information on the map.
- **Recorded footage review and person detection:** analyze uploaded footage using the available computer-vision models and review estimated cases. Human review is required before dispatching a mission.
- **Disaster prediction and relief planning:** adjust the page's hazard scenario inputs, review projected impacts and regional map data, and calculate Sphere-standard relief inventory estimates. The page also provides the existing NDMA requisition workflow.
- **Regional data:** switch between Uttarakhand and Odisha; available data and routes depend on each region's processed datasets.

Data provenance and status labels matter: some values are estimates, AI-generated assessments, demonstration data, or operator-entered information rather than live sensor readings.

## Technology stack

| Area | Technologies used |
|---|---|
| Frontend | React, Vite, JavaScript, Leaflet, React Leaflet |
| Backend/API | Python, FastAPI, Uvicorn, Pydantic |
| GIS and routing | GeoPandas, Shapely, Rasterio, OSMnx, NetworkX, NumPy, PyProj |
| Drone-media and AI | Google GenAI SDK (Gemini), OpenCV headless, Pillow, Ultralytics, Hugging Face Hub, ByteTrack support, imageio-ffmpeg |
| Other backend libraries | pandas, python-multipart, requests |

Regional map and analysis inputs are stored as files such as GeoJSON, CSV, and raster data. Dynamic road-condition state is stored in the backend runtime directory.

## Prerequisites

- **Git**
- **Python 3.12**
- **Node.js LTS** and npm (npm is included with the standard Node.js installer)
- **VS Code** (optional)
- **Gemini API key** for Gemini-based drone obstruction analysis. Other application views can be explored without using that analysis feature.

Install Git and Node.js LTS from their official websites if they are not already available. On Windows, use PowerShell for the commands below.

## First-time installation on Windows

### 1. Clone the repository and update `main`

Open PowerShell in the directory where you want the project, then run:

```powershell
git clone https://github.com/tanumishra2906/AapdaDrishti360-Hackathon.git
Set-Location .\AapdaDrishti360-Hackathon
git switch main
git pull origin main
```

### 2. Create and prepare the backend environment

```powershell
Set-Location .\backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
```

`backend/main.py` also imports `python-dotenv`, which is not currently listed in `backend/requirements.txt`. Install that package in the virtual environment as well:

```powershell
python -m pip install python-dotenv
```

#### If PowerShell blocks virtual-environment activation

In the same PowerShell window, allow locally run scripts for that window only, then activate again:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy RemoteSigned
.\.venv\Scripts\Activate.ps1
```

This setting applies only to the current PowerShell process. If your device is managed and policy changes are blocked, use the virtual environment's Python executable directly instead of activating it, for example:

```powershell
.\.venv\Scripts\python.exe -m pip install --upgrade pip
```

### 3. Configure the backend Gemini key

Create a key in [Google AI Studio](https://aistudio.google.com/apikey). From the `backend` directory, create and open the local environment file:

```powershell
New-Item -ItemType File -Path .env
notepad .env
```

Put this line in `backend/.env`, replacing the placeholder with your own key:

```dotenv
GEMINI_API_KEY=your_gemini_api_key
```

Save and close Notepad. Do not include the key in frontend files or share it in screenshots.

### 4. Install frontend dependencies and configure the API URL

Return to the repository root, install the frontend packages, and create its environment file:

```powershell
Set-Location ..
Set-Location .\frontend
npm install
New-Item -ItemType File -Path .env
notepad .env
```

Put this line in `frontend/.env`:

```dotenv
VITE_API_URL=http://127.0.0.1:8000
```

Save the file. Vite reads environment variables at startup, so restart the frontend after changing this file.

## Running the application

Run the backend and frontend in **separate PowerShell terminals**. Both commands below assume the terminal starts in the repository root.

### Backend terminal

```powershell
cd backend
.\.venv\Scripts\Activate.ps1
python -m uvicorn main:app --reload --host 127.0.0.1 --port 8000
```

If activation is blocked, use `.\.venv\Scripts\python.exe -m uvicorn main:app --reload --host 127.0.0.1 --port 8000` from the `backend` directory.

### Frontend terminal

```powershell
cd frontend
npm run dev -- --host 127.0.0.1 --port 5173
```

Open:

- Frontend: [http://127.0.0.1:5173](http://127.0.0.1:5173)
- Backend: [http://127.0.0.1:8000](http://127.0.0.1:8000)
- Interactive API documentation: [http://127.0.0.1:8000/docs](http://127.0.0.1:8000/docs)

Press **Ctrl+C** in each terminal to stop its development server.

## Drone obstruction detection and rerouting

The dispatch workflow reviews road-access evidence for a selected evacuation corridor:

1. Open **Dispatch** and select a village-to-relocation-site evacuation corridor.
2. Choose a road-obstruction review and upload a drone image or video. Supported extensions are JPG, JPEG, PNG, WEBP, MP4, MOV, and AVI; uploads must be non-empty and no larger than 100 MB. Person-detection analysis is a separate recorded-footage workflow and requires video.
3. Gemini reviews the image or sampled video frames for visible road/bridge obstruction evidence and reports a category, passage status, severity, explanation, and confidence. The result is an AI assessment, not a confirmed field report.
4. The system resolves location from operator-entered latitude/longitude when supplied; otherwise it checks image EXIF GPS or supported video geospatial metadata. If location is missing or uncertain, enter the observed obstruction coordinates through the operator location workflow.
5. When coordinates are available, the system attempts to match them to a nearby road segment in the selected region's road graph. A segment that is too far away, ambiguous, or outside the selected corridor requires operator review.
6. The road-condition record is persisted for the selected region. A confidently matched obstruction may trigger automatic recalculation; low-confidence, uncertain, unmatched, or corridor-mismatched results require operator action first.
7. The routing engine recalculates the selected corridor around a blocked road segment. A restricted segment is penalized rather than removed. The Dispatch view and Tactical Relocation Map display the road-condition overlay and, when found, the recommended alternative route.

Automatic rerouting requires a matched road segment and an obstruction confidence of at least **0.70**. The calculated route is a recommendation, not an assurance of field safety. If no valid alternative is found, the interface reports that no verified safe alternative route is available; operators should assess conditions before movement.

### Map colors

- **Red:** a blocked route/road or an impasse according to the route status/feasibility score. A newly detected road condition that has not been verified is not necessarily shown as confirmed blocked.
- **Amber:** caution, restricted access, provisional status, or a detection that still needs review. Restricted route segments are shown differently from a cleared road.
- **Green:** clear/ready route status or a calculated alternative route.

Route feasibility scores also influence route colors: scores of 50 or higher are green, 20–49 are amber, and lower scores are red unless a blocked status already determines the color. A suggested alternative route is shown as a separate green overlay.

## Environment variables and security

| File | Variable | Purpose |
|---|---|---|
| `backend/.env` | `GEMINI_API_KEY` | Server-side Gemini access for drone obstruction analysis |
| `frontend/.env` | `VITE_API_URL` | Backend base URL used by the Vite frontend |

The backend loads `backend/.env` from the directory containing `main.py`. Existing environment variables take precedence over values in the file. The frontend API client also has a configured fallback URL, but use the local URL above when running the local backend.

The repository's root `.gitignore` excludes `.env` files. Keep these safeguards:

- Never commit `.env` files or API keys.
- Never put `GEMINI_API_KEY` in frontend source or any `VITE_` variable. Variables with the `VITE_` prefix are exposed to browser code.
- Do not share API keys in screenshots, logs, or public issue reports.
- If a key is accidentally exposed, revoke it in Google AI Studio and create a replacement.

## Project structure

This is the relevant structure present in the repository; generated runtime data and the full set of regional datasets are abbreviated.

```text
AapdaDrishti360-Hackathon/
├── backend/
│   ├── main.py
│   ├── requirements.txt
│   ├── api/
│   │   └── index.py
│   ├── regions/
│   │   ├── drone_verify.py
│   │   ├── hazard_layers.py
│   │   ├── rerouting.py
│   │   ├── road_conditions.py
│   │   ├── uttarakhand/
│   │   │   ├── build_routes.py
│   │   │   ├── score_route_feasibility.py
│   │   │   └── data/processed/  # GeoJSON, CSV, and raster datasets
│   │   └── odisha/
│   │       ├── build_routes.py
│   │       ├── score_route_feasibility.py
│   │       └── data/processed/  # GeoJSON, CSV, and raster datasets
│   ├── runtime/                 # Runtime road-condition records (generated)
│   └── ai_outputs/              # Uploaded media and analysis output (generated)
├── frontend/
│   ├── package.json
│   ├── vite.config.js
│   ├── public/
│   └── src/
│       ├── App.jsx
│       ├── api/
│       │   └── client.js
│       └── components/
│           ├── DisasterPredictor.jsx
│           ├── LiveDroneConsole.jsx
│           ├── MapView.jsx
│           ├── RoadConditionPanel.jsx
│           └── RouteDrawer.jsx
├── model/                       # Computer-vision assets and related files
└── README.md
```

## Troubleshooting

### `python` is not found

Install Python 3.12 and enable **Add Python to PATH** in the installer. Close and reopen PowerShell, then check:

```powershell
py -3.12 --version
```

If `python` is unavailable but the Python launcher works, create the environment with `py -3.12 -m venv .venv` from `backend`.

### `node` or `npm` is not found

Install Node.js LTS, close and reopen PowerShell, and check `node --version` and `npm --version`. Re-run `npm install` from `frontend` if dependencies have not been installed.

### Virtual-environment activation is blocked

Use the process-scoped policy command in [First-time installation](#if-powershell-blocks-virtual-environment-activation), or run Python commands using `.\.venv\Scripts\python.exe` from `backend`.

### A Python module is missing

Confirm the virtual environment is active in the backend terminal. From `backend`, run:

```powershell
python -m pip install -r requirements.txt
python -m pip install python-dotenv
```

If installation reports a platform or Python-version incompatibility, verify that Python 3.12 is selected and recreate the environment with that interpreter.

### Port 8000 or 5173 is already in use

Stop the other development server with **Ctrl+C** in its terminal, then retry. Keeping the frontend on port 5173 avoids a cross-origin configuration mismatch. If you must use another frontend port, the backend CORS allow-list in `backend/main.py` must include that frontend origin. If you move the backend to another port, update `VITE_API_URL` in `frontend/.env` and restart Vite.

### The frontend says the backend connection failed

Check that Uvicorn is running, that `VITE_API_URL` is exactly `http://127.0.0.1:8000`, and that the backend terminal has no startup errors. Restart the frontend after editing `.env`, then open [http://127.0.0.1:8000](http://127.0.0.1:8000) to check backend reachability.

### Gemini API key is missing or not loaded

Check that `backend/.env` is beside `backend/main.py` and contains `GEMINI_API_KEY=...` with a valid key. Restart Uvicorn after creating or changing the file. Confirm `python-dotenv` is installed in the active environment. Keep the key out of frontend files.

### Drone upload validation fails

Use a JPG, JPEG, PNG, WEBP, MP4, MOV, or AVI file; make sure it is not empty and is at most 100 MB. Person-detection analysis accepts video only. Road-obstruction analysis also requires a selected corridor. If entering a manual location, provide both latitude and longitude and ensure they are within valid coordinate ranges.

### Gemini analysis fails

Confirm the API key is valid, the backend can reach Google AI services, and the media can be decoded. For video, use a playable MP4, MOV, or AVI with extractable frames. An API error is not treated as proof that a road is clear; resolve the analysis error before relying on its result.

### No valid alternative route is found

The selected location may not match a road in the regional road graph, may be ambiguous, or may not lie on the selected corridor. Provide or verify the obstruction location and corridor. A valid detour may not exist in the available graph; in that case, review field conditions and do not assume the original route is safe.

## Contribution and Git workflow

Use a feature branch for changes. These commands assume the terminal is at the repository root:

```powershell
# Check the current branch and working tree
git status
git branch --show-current

# Update main
git switch main
git pull origin main

# Create and switch to a feature branch
git switch -c feature/describe-your-change

# Review, stage, and commit your changes
git status
git add README.md
git commit -m "docs: describe your change"

# Push the feature branch to GitHub
git push -u origin feature/describe-your-change
```

Replace the example branch name and commit message with ones that describe your changes. Review `git status` before staging so you do not include local environment files or unrelated work.

## Data and limitations

The application supports Uttarakhand and Odisha using the regional datasets present in the repository. The data includes geospatial, route, population, hazard, relocation-site, and related processed files. Availability and freshness vary by region and dataset.

Drone analysis uses uploaded or recorded media, not an autonomous live drone feed. Gemini output is an AI assessment of visible evidence; coordinates and road matching can be uncertain, and reroute recommendations require human operational judgment. Some vulnerability, hazard, capacity, relief, and demonstration values may be estimates. The interface and provenance labels should be consulted before treating a value as verified.

The current local setup runs a Vite development server and a FastAPI backend. A PostgreSQL/PostGIS service and Docker Compose deployment are not required by these instructions.
