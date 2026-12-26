# DisasterMesh

Decentralized, offline-first disaster communication & emergency coordination
network. Communication continues when conventional internet infrastructure
fails — local device-to-device messaging, store-and-forward multi-hop routing,
emergency reporting, and a rescue-coordination dashboard.

## Project status

**Phase 1 (in progress): Project foundation.**
- Git repository initialized
- Shared message protocol (versioned JSON Schema, single source of truth)
- Python + TypeScript protocol validation
- FastAPI backend scaffold with message-routing engine
- Simulated multi-node mesh test environment
- Automated tests: serialization, validation, duplicate suppression, TTL,
  routing, acknowledgements

## Repository layout

```
DisasterMesh/
├── protocol/                 # shared message protocol (language-agnostic)
│   └── schema.json           # JSON Schema for the versioned message envelope
├── apps/
│   ├── mobile/               # React Native + TypeScript (BLE/Wi-Fi Direct in PHASE 3)
│   └── dashboard/            # React + TS + Tailwind + Leaflet/OSM
├── services/
│   └── backend/              # FastAPI + Python 3.13 (+ PostgreSQL)
│       ├── app/
│       │   ├── protocol/     # Python message validation (from schema.json)
│       │   ├── router/       # message-routing engine (dedup, TTL, acks)
│       │   ├── api/          # REST endpoints
│       │   ├── ws/           # WebSocket live updates
│       │   └── sync/         # cloud-sync dedupe & delivery status
│       └── tests/
├── tests/                    # simulated multi-node mesh network (NOT hardware)
│   └── mesh_simulator/
├── docker-compose.yml        # local backend + postgres
└── README.md
```

## Technology stack

- Mobile: React Native, TypeScript, SQLite (offline storage)
- Mobile transport: BLE (`react-native-ble-plx`) + native Kotlin modules — **not yet implemented**; Android toolchain handled before Phase 3
- Web dashboard: React, TypeScript, Tailwind CSS, Leaflet + OpenStreetMap
- Backend: FastAPI, Python 3.13, PostgreSQL, WebSockets
- AI: Google Gemini API (server-side key management; advisory only)
- Local dev: Docker + Docker Compose

## Running the project (Phase 1)

### Prerequisites
- Python 3.13
- Docker + Docker Compose (optional; for running backend + Postgres together)
- Node.js / pnpm (for mobile & dashboard — not required for Phase 1 backend tests)

### Backend (FastAPI)

```bash
cd services/backend
python3.13 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python -m app.main          # or: uvicorn app.main:app --reload
```

API docs: http://localhost:8000/docs

### Run the backend test suite

```bash
cd services/backend
source .venv/bin/activate
pytest
```

### Simulated multi-node mesh tests

```bash
cd tests/mesh_simulator
python3.13 run_simulation.py   # clearly marked as simulation, not hardware
```

### Docker (local stack)

```bash
docker compose up -d
```

## Hardware requirements (Phase 3+)

Genuine offline multi-hop communication requires **3+ physical Android devices**
with internet disabled, an Android SDK toolchain, and BLE/Wi-Fi Direct capable
hardware. Simulation is used in Phase 1 and is explicitly distinguished from
physical-device networking — see `tests/mesh_simulator/`.

## Security

- API keys never committed; server-side only (Gemini key in backend env)
- Message integrity verification and signing planned for Phase 7
- See `docs/` for architecture decisions and hardware/OS limitations
