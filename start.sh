#!/usr/bin/env bash

# Set up error handling
set -e

# Get absolute path to the directory containing this script
ROOT="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
WEB_DIR="$ROOT/invest_assistant/ui/web"
H5_DIR="$ROOT/invest_assistant/ui/android/h5"
LOG_DIR="$ROOT/var/logs"
PID_DIR="$ROOT/var/run"

# Ensure log and pid directories exist
mkdir -p "$LOG_DIR"
mkdir -p "$PID_DIR"

echo "Starting Liuli backend, desktop Web and Android H5 on Linux..."
echo "Root directory: $ROOT"

# 1. Check for python/python3
if command -v python3 >/dev/null 2>&1; then
  PYTHON="python3"
elif command -v python >/dev/null 2>&1; then
  # Ensure it is python 3
  if python -c "import sys; sys.exit(0 if sys.version_info[0] >= 3 else 1)" >/dev/null 2>&1; then
    PYTHON="python"
  else
    echo "[ERROR] Python 3 is required but only Python 2 was found." >&2
    exit 1
  fi
else
  echo "[ERROR] python3 or python was not found in PATH." >&2
  exit 1
fi

# 2. Check for node and npm
if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] node was not found in PATH." >&2
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "[ERROR] npm was not found in PATH." >&2
  exit 1
fi

# 3. Check and sync frontend dependencies when missing or lockfile changed
ensure_node_dependencies() {
  local dir=$1
  local label=$2
  if [ ! -d "$dir/node_modules" ] || [ ! -f "$dir/node_modules/.package-lock.json" ] || [ "$dir/package-lock.json" -nt "$dir/node_modules/.package-lock.json" ]; then
    echo "[INFO] Syncing $label dependencies..."
    pushd "$dir" >/dev/null
    npm install --no-audit --no-fund
    popd >/dev/null
  fi
}

ensure_node_dependencies "$WEB_DIR" "Web"
ensure_node_dependencies "$H5_DIR" "Android H5"

# Function to check if a port is in use
is_port_in_use() {
  local port=$1
  if command -v lsof >/dev/null 2>&1; then
    lsof -i :"$port" >/dev/null 2>&1
  elif command -v ss >/dev/null 2>&1; then
    ss -tln | grep -q ":$port "
  elif command -v netstat >/dev/null 2>&1; then
    netstat -tln | grep -q ":$port "
  else
    # Fallback to bash socket if enabled
    (exec 3<>/dev/tcp/127.0.0.1/"$port") >/dev/null 2>&1
  fi
}

# 4. Check if ports are free
if is_port_in_use 8000; then
  echo "[ERROR] Port 8000 is already in use (API). Please run stop.sh first." >&2
  exit 1
fi

if is_port_in_use 5173; then
  echo "[ERROR] Port 5173 is already in use (Web). Please run stop.sh first." >&2
  exit 1
fi

if is_port_in_use 5174; then
  echo "[ERROR] Port 5174 is already in use (H5). Please run stop.sh first." >&2
  exit 1
fi

# 5. Build frontend production bundles before starting API/Worker to keep peak memory low on 2GB hosts
build_frontend() {
  local dir=$1
  local label=$2
  echo "[INFO] Building $label production bundle..."
  pushd "$dir" >/dev/null
  NODE_OPTIONS="${NODE_OPTIONS:+${NODE_OPTIONS} }--max-old-space-size=768" npm run build
  popd >/dev/null
}

build_frontend "$WEB_DIR" "Liuli Web"
build_frontend "$H5_DIR" "Android H5"

# 6. Start API
echo "[INFO] Starting Liuli API on port 8000..."
nohup "$PYTHON" -m uvicorn invest_assistant.main:app --host 0.0.0.0 --port 8000 > "$LOG_DIR/api.log" 2>&1 &
echo $! > "$PID_DIR/api.pid"

# 7. Start Worker
echo "[INFO] Starting Liuli Worker..."
nohup "$PYTHON" -m invest_assistant.worker > "$LOG_DIR/worker.log" 2>&1 &
echo $! > "$PID_DIR/worker.pid"

# 8. Start Web Frontend
echo "[INFO] Starting Liuli Web on port 5173..."
pushd "$WEB_DIR" >/dev/null
nohup node server.mjs --host 0.0.0.0 --port 5173 > "$LOG_DIR/web.log" 2>&1 &
echo $! > "$PID_DIR/web.pid"
popd >/dev/null

# 9. Start Android H5
echo "[INFO] Starting Android H5 on port 5174..."
pushd "$H5_DIR" >/dev/null
nohup node server.mjs --host 0.0.0.0 --port 5174 > "$LOG_DIR/h5.log" 2>&1 &
echo $! > "$PID_DIR/h5.pid"
popd >/dev/null

echo ""
echo "Liuli has been started in the background!"
echo "Log files are located in: $LOG_DIR"
echo "  - API Log:     $LOG_DIR/api.log"
echo "  - Worker Log:  $LOG_DIR/worker.log"
echo "  - Web Log:     $LOG_DIR/web.log"
echo "  - H5 Log:      $LOG_DIR/h5.log"
echo ""
echo "Access endpoints:"
echo "  - API: http://127.0.0.1:8000/api/health"
echo "  - Web: http://127.0.0.1:5173"
echo "  - Android H5: http://127.0.0.1:5174/"
echo ""
echo "Use ./stop.sh to stop all processes."
