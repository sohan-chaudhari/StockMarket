"""LEVERAGE + SCANX unified launcher.

Starts the Stock Market and News Sentiment backends, plus the Options engine when
it is installed, and stays in the foreground until Ctrl+C.

Note on what you'll see: the Stock Market backend does a large warm-up before it
binds port 8000, so there is a long gap with no output of its own. This launcher
prints a heartbeat while it waits so a slow start is distinguishable from a hang.
"""
import os
import subprocess
import sys
import time
import socket

# UTF-8 so model/scraper logs can't kill the process with a charmap error, and
# unbuffered so our own progress lines appear immediately instead of sitting in a
# block buffer when the output is piped to a file or another tool.
os.environ["PYTHONIOENCODING"] = "utf-8"
os.environ["PYTHONUNBUFFERED"] = "1"

_HERE = os.path.dirname(os.path.abspath(__file__))                  # leverage-dev (repo root)
STOCK_BACKEND_DIR = os.path.join(_HERE, "backend")
NEWS_BACKEND_DIR = os.path.join(_HERE, "news-sentiment", "backend")

OPTIONS_ENGINE_DIR = os.path.join(_HERE, "options-engine")

STOCK_PORT = 8000
NEWS_PORT = 8003
OPTIONS_PORT = 5001

project_root = os.path.dirname(os.path.abspath(__file__))      # leverage-dev (repo root)
repo_root = project_root
# The environment lives INSIDE leverage-dev: leverage-dev\.venv carries BOTH stacks (the
# stock deps and the news deps: pymongo, redis, celery, playwright, transformers), built
# from leverage-dev\.venv-requirements.lock.txt. Without one the launcher falls back to
# sys.executable, and the system interpreter kills the news backend with
# "ModuleNotFoundError: No module named 'pymongo'".
_VENV_CANDIDATES = [
    os.path.join(repo_root, ".venv", "Scripts", "python.exe"),
    os.path.join(repo_root, ".venv", "bin", "python"),
    os.path.join(project_root, "venv", "Scripts", "python.exe"),
    os.path.join(project_root, "venv", "bin", "python"),
]
venv_python = next((p for p in _VENV_CANDIDATES if os.path.exists(p)), "")
PYTHON_EXE = venv_python or sys.executable

# Modules each backend imports while starting. Probed up front so a missing
# dependency is named explicitly, instead of showing up as a child process that
# exits and leaves only a wall of traceback in the console.
REQUIRED_MODULES = {
    "Stock Market": ["fastapi", "uvicorn", "sqlalchemy", "psycopg2", "pandas", "yfinance"],
    "News Sentiment": ["fastapi", "uvicorn", "pymongo", "redis", "celery", "playwright", "feedparser"],
}


def _missing_modules(mods):
    """Return the subset of `mods` that PYTHON_EXE cannot import."""
    probe = (
        "from importlib import util\n"
        "import sys\n"
        "bad = [m for m in %r if util.find_spec(m) is None]\n"
        "sys.stdout.write(','.join(bad))\n" % (mods,)
    )
    try:
        out = subprocess.check_output(
            [PYTHON_EXE, "-c", probe], stderr=subprocess.DEVNULL
        ).decode(errors="ignore").strip()
        return [m for m in out.split(",") if m]
    except Exception:
        return []


def log(msg=""):
    # flush=True on every line: without it the launcher's own output is invisible
    # whenever stdout isn't a console, while the child processes (separate handles)
    # still print - which makes a working launcher look like it stalled.
    print(msg, flush=True)


def _listening_pids(port):
    """PIDs with the port actually bound."""
    pids = set()
    try:
        out = subprocess.check_output("netstat -ano", shell=True, stderr=subprocess.DEVNULL).decode(errors="ignore")
        for line in out.splitlines():
            parts = line.split()
            if len(parts) >= 5 and "LISTENING" in line:
                local = parts[1]
                if local.endswith(f":{port}"):
                    pids.add(parts[-1])
    except Exception:
        pass
    return pids


def _uvicorn_pids_for_port(port):
    """PIDs of our uvicorn processes for this port, listening or not.

    The old launcher only looked at LISTENING sockets. A previous run still inside
    its (multi-minute) startup hasn't bound the port yet, so it survived the
    "free the port" step and then raced the new instance for it - which is how
    several duplicate backends end up alive at once.
    """
    pids = set()
    ps = (
        "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | "
        f"Where-Object {{ $_.CommandLine -match 'uvicorn' -and $_.CommandLine -match '--port\\s+{port}' }} | "
        "ForEach-Object {{ $_.ProcessId }}"
    ).replace("{{", "{").replace("}}", "}")
    try:
        out = subprocess.check_output(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command", ps],
            stderr=subprocess.DEVNULL,
        ).decode(errors="ignore")
        for line in out.split():
            if line.strip().isdigit():
                pids.add(line.strip())
    except Exception:
        pass
    return pids


def free_port(port, timeout=20):
    """Stop anything already using (or about to use) the port, and confirm it's free."""
    targets = _listening_pids(port) | _uvicorn_pids_for_port(port)
    for pid in targets:
        try:
            subprocess.run(["taskkill", "/PID", str(pid), "/F"],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
            log(f"  freed port {port}: stopped PID {pid}")
        except Exception:
            pass

    deadline = time.time() + timeout
    while time.time() < deadline:
        if not _listening_pids(port):
            return True
        time.sleep(0.5)
    log(f"  WARNING: port {port} still occupied after {timeout}s")
    return False


def port_is_serving(port):
    import urllib.error
    import urllib.request
    if port == OPTIONS_PORT:
        # /api/health answers 503 while the broker login is off — still "serving".
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=2.0):
                return True
        except urllib.error.HTTPError:
            return True
        except Exception:
            return False
    try:
        url = f"http://127.0.0.1:{port}/api/time" if port == 8000 else f"http://127.0.0.1:{port}/docs"
        with urllib.request.urlopen(url, timeout=1.0) as resp:
            return resp.status in (200, 404)
    except Exception:
        return False


def wait_until_serving(proc, port, name, timeout=900):
    """Block until the port answers, printing a heartbeat so a slow start is visible."""
    started = time.time()
    next_beat = 15
    while time.time() - started < timeout:
        if proc.poll() is not None:
            log(f"  {name} exited during startup (code {proc.poll()})")
            return False
        if port_is_serving(port):
            log(f"  {name} is serving on port {port} (took {int(time.time() - started)}s)")
            return True
        waited = int(time.time() - started)
        if waited >= next_beat:
            log(f"  ...still starting {name} ({waited}s elapsed, port {port} not open yet)")
            next_beat += 15
        time.sleep(1)
    log(f"  {name} did not open port {port} within {timeout}s")
    return False


def _spawn(cwd, module, port, extra_env=None):
    env = os.environ.copy()
    if extra_env:
        env.update(extra_env)
    # -u on the child too, so its logs stream instead of arriving in chunks.
    return subprocess.Popen(
        [PYTHON_EXE, "-u", "-m", "uvicorn", module, "--host", "127.0.0.1", "--port", str(port)],
        cwd=cwd, env=env,
    )


def start_news_sentiment():
    log(f"Starting News Sentiment backend on port {NEWS_PORT}...")
    free_port(NEWS_PORT)
    return _spawn(NEWS_BACKEND_DIR, "app.main:app", NEWS_PORT)


def _read_env_file(path):
    """KEY=VALUE lines of a .env file (comments/blank lines skipped, quotes stripped)."""
    values = {}
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def options_engine_python():
    """The engine has its own Python 3.12 venv (its pinned libraries need it)."""
    for p in (os.path.join(OPTIONS_ENGINE_DIR, ".venv", "bin", "python"),
              os.path.join(OPTIONS_ENGINE_DIR, ".venv", "Scripts", "python.exe")):
        if os.path.exists(p):
            return p
    return ""


def start_options_engine():
    """Start the Options engine (Flask/waitress on 5001), or return None to skip it.

    Optional: the Stock Market site runs without it. Its .env is exported into the
    child's environment first, because the engine reads WEEKEND_MODE before it
    loads .env itself. An engine already answering on 5001 is reused, not killed.
    """
    py = options_engine_python()
    env_file = os.path.join(OPTIONS_ENGINE_DIR, ".env")
    if not py or not os.path.exists(env_file):
        log("Options engine: not installed (options-engine/.venv or .env missing) - skipped.")
        return None
    if port_is_serving(OPTIONS_PORT):
        log(f"Options engine: already running on port {OPTIONS_PORT} - reusing it.")
        return None
    log(f"Starting Options engine on port {OPTIONS_PORT}...")
    env = os.environ.copy()
    env.update(_read_env_file(env_file))
    env.pop("PYTHONPATH", None)
    return subprocess.Popen([py, "-u", "run_server.py"], cwd=OPTIONS_ENGINE_DIR, env=env)


def start_stock_market():
    log(f"Starting Stock Market backend on port {STOCK_PORT}...")
    free_port(STOCK_PORT)
    return _spawn(STOCK_BACKEND_DIR, "main:app", STOCK_PORT, {"PYTHONPATH": STOCK_BACKEND_DIR})


if __name__ == "__main__":
    log("========================================")
    log("   LEVERAGE & SCANX UNIFIED LAUNCHER")
    log("========================================")
    log(f"Python: {PYTHON_EXE}")
    log()

    if not venv_python:
        log("WARNING: no virtualenv was found, so the system interpreter is in use.")
        log("         Create the project environment (once), then run the launcher again:")
        log(r"         py -3.13 -m venv .venv  &&  .venv\Scripts\python.exe -m pip install -r .venv-requirements.lock.txt --extra-index-url https://download.pytorch.org/whl/cpu")
        log()

    deps_ok = True
    for name, mods in REQUIRED_MODULES.items():
        missing = _missing_modules(mods)
        if missing:
            deps_ok = False
            log(f"  {name}: MISSING modules -> {', '.join(missing)}")
        else:
            log(f"  {name}: dependencies OK")
    log()
    if not deps_ok:
        log("Aborting before launch: the interpreter above cannot import the modules")
        log("listed as MISSING. Install them into it, or point PYTHON_EXE at a venv")
        log("that already has them.")
        sys.exit(1)

    processes = []
    try:
        p_news = start_news_sentiment()
        processes.append(("News Sentiment", p_news, NEWS_PORT))

        p_stock = start_stock_market()
        processes.append(("Stock Market", p_stock, STOCK_PORT))

        p_options = start_options_engine()
        if p_options is not None:
            processes.append(("Options Engine", p_options, OPTIONS_PORT))

        log()
        log("Processes launched. Waiting for them to accept connections")
        log("(the Stock Market backend warms a large ticker set first - this can take a few minutes).")
        log()

        ready = {}
        for name, proc, port in processes:
            ready[name] = wait_until_serving(proc, port, name)

        log()
        if all(ready.values()):
            log("All platforms are running:")
        else:
            log("Launcher finished starting, but not everything came up:")
        log(f"   - Stock Market:   http://127.0.0.1:{STOCK_PORT}   [{'ready' if ready.get('Stock Market') else 'NOT READY'}]")
        log(f"   - News Sentiment: http://127.0.0.1:{NEWS_PORT}   [{'ready' if ready.get('News Sentiment') else 'NOT READY'}]")
        if "Options Engine" in ready:
            log(f"   - Options Engine: http://127.0.0.1:{OPTIONS_PORT}   [{'ready' if ready['Options Engine'] else 'NOT READY'}]")
        log()
        log("Press Ctrl+C to stop all services.")
        log()

        while True:
            time.sleep(1)
            for name, proc, _port in list(processes):
                if proc.poll() is not None:
                    log(f"{name} stopped unexpectedly (exit code {proc.poll()})")
                    if name == "Options Engine":
                        # Optional service: keep the site up without it.
                        processes.remove((name, proc, _port))
                        log("  The Stock Market site keeps running without the Options engine.")
                        continue
                    raise KeyboardInterrupt

    except KeyboardInterrupt:
        log()
        log("Stopping all services...")
        for _name, proc, _port in processes:
            try:
                proc.terminate()
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
            except Exception:
                pass
        log("Services stopped.")

