#!/usr/bin/env python3
import argparse, json, os, re, socket, subprocess, sys, tarfile, tempfile, time, zipfile
from pathlib import Path, PurePosixPath
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, Request, build_opener

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = re.compile(r"regyre-(v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)-(linux|windows)-amd64\.(tar\.gz|zip)")
BASE = ""
LOCAL = build_opener(ProxyHandler({}))

class SmokeError(RuntimeError):
    pass

def fail(message: str) -> None:
    raise SmokeError(message)

def call(path: str, payload=None, headers=None):
    data = None if payload is None else json.dumps(payload).encode()
    request_headers = {"Content-Type": "application/json"} if payload is not None else {}
    request_headers.update(headers or {})
    try:
        with LOCAL.open(Request(BASE + path, data=data, headers=request_headers), timeout=5) as response:
            return response.status, response.headers, response.read()
    except HTTPError as error:
        return error.code, error.headers, error.read()

def json_call(path: str, payload=None, expected=200):
    status, headers, body = call(path, payload)
    try:
        value = json.loads(body)
    except json.JSONDecodeError:
        fail(f"{path} returned invalid JSON with HTTP {status}")
    if status != expected:
        fail(f"{path} returned HTTP {status}: {value!r}")
    return value, headers

def validate_archive(archive: Path, target: str, root: str) -> str:
    suffix = "tar.gz" if target == "linux" else "zip"
    if archive.name != f"{root}.{suffix}":
        fail(f"archive name does not match the {target} package format")
    if suffix == "tar.gz":
        with tarfile.open(archive) as package:
            names = {item.name.rstrip("/") for item in package.getmembers()}
    else:
        with zipfile.ZipFile(archive) as package:
            names = {item.filename.rstrip("/") for item in package.infolist()}
    executable = f"{root}/regyre.exe" if target == "windows" else f"{root}/regyre"
    required = {executable, f"{root}/web/dist/index.html", f"{root}/README.md",
                f"{root}/.env.example", f"{root}/LICENSE"}
    if missing := sorted(required - names):
        fail("archive is missing: " + ", ".join(missing))
    allowed = {"README.md", ".env.example", "LICENSE", "web", "regyre", "regyre.exe"}
    for name in names:
        parts = PurePosixPath(name).parts
        if len(parts) > 1 and parts[1] not in allowed:
            fail(f"unexpected top-level archive entry: {parts[1]}")
        if {"node_modules", "testplace"} & set(parts) or PurePosixPath(name).name == ".env":
            fail(f"archive contains excluded content: {name}")
    if not any(name.startswith(f"{root}/web/dist/assets/") and not name.endswith("/") for name in names):
        fail("archive contains no built frontend assets")
    return suffix

def page(path: str) -> bytes:
    status, _, body = call(path)
    if status != 200 or b'<div id="root"></div>' not in body:
        fail(f"{path} did not return the frontend entry point, HTTP {status}")
    return body

def wait_ready(process, log_path: Path) -> None:
    for _ in range(150):
        if process.poll() is not None:
            output = log_path.read_text(encoding="utf-8", errors="replace")[-4000:]
            fail(f"regyre exited with {process.returncode}\n{output}")
        try:
            value, _ = json_call("/readyz")
            if value == {"ready": True}:
                return
        except (SmokeError, URLError, OSError):
            pass
        time.sleep(0.2)
    fail("regyre did not become ready within 30 seconds")

def verify() -> None:
    book, _ = json_call("/api/books", {"title": f"regyre smoke {time.time_ns()}"}, 201)
    book_id, branch_id = book.get("id"), book.get("baselineBranchId")
    if not isinstance(book_id, str) or not isinstance(branch_id, str):
        fail("book creation response lacks stable IDs")
    json_call(f"/api/books/{book_id}")
    body = page("/")
    assets = set(re.findall(rb'(?:src|href)="(/assets/[^"]+)"', body))
    if not assets:
        fail("frontend index references no built assets")
    for asset in assets:
        status, _, asset_body = call(asset.decode())
        if status != 200 or not asset_body:
            fail(f"frontend asset {asset.decode()} returned HTTP {status}")
    for path in (f"/books/{book_id}?branch={branch_id}", f"/books/{book_id}/graph?branch={branch_id}"):
        page(path)
    status, headers, raw = call("/mcp", {
        "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": "2025-06-18", "capabilities": {},
                   "clientInfo": {"name": "regyre-smoke", "version": "1"}},
    }, {"Accept": "application/json, text/event-stream", "Origin": BASE})
    if b"data:" in raw:
        raw = [line[5:].strip() for line in raw.decode().splitlines() if line.startswith("data:")][-1]
    try:
        initialized = json.loads(raw)
    except json.JSONDecodeError:
        fail(f"MCP initialize returned invalid JSON with HTTP {status}")
    if status != 200 or initialized.get("result", {}).get("serverInfo", {}).get("name") != "regyre":
        fail(f"MCP initialize failed with HTTP {status}: {initialized!r}")
    if not headers.get("Mcp-Session-Id"):
        fail("MCP initialize did not return Mcp-Session-Id")

def main() -> int:
    global BASE
    parser = argparse.ArgumentParser()
    parser.add_argument("archive", type=Path)
    archive = parser.parse_args().archive.resolve()
    match = ARCHIVE.fullmatch(archive.name)
    if not archive.is_file() or match is None:
        raise SystemExit("archive must be regyre-<version>-linux-amd64.tar.gz or regyre-<version>-windows-amd64.zip")
    target, suffix = match.group(2), match.group(3)
    if (target == "linux" and not sys.platform.startswith("linux")) or (target == "windows" and os.name != "nt"):
        raise SystemExit(f"the {target} archive must be smoked on {target}")
    root = archive.name.removesuffix(f".{suffix}")
    validate_archive(archive, target, root)
    database_url = os.environ.get("DATABASE_URL")
    if not database_url:
        raise SystemExit("DATABASE_URL is required and must point to a dedicated database")
    (ROOT / "testplace").mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="regyre-smoke-", dir=ROOT / "testplace") as temp:
        if suffix == "tar.gz":
            with tarfile.open(archive) as package:
                package.extractall(temp, filter="data")
        else:
            with zipfile.ZipFile(archive) as package:
                package.extractall(temp)
        package_root = Path(temp) / root
        executable = package_root / ("regyre.exe" if target == "windows" else "regyre")
        if not os.access(executable, os.X_OK): fail("archive executable lacks execute permission")
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            port = listener.getsockname()[1]
        BASE = f"http://127.0.0.1:{port}"
        log_path = Path(temp) / "regyre.log"
        environment = os.environ | {"DATABASE_URL": database_url, "REGYRE_ADDR": f"127.0.0.1:{port}",
                                     "REGYRE_MODE": "local"}
        with log_path.open("wb") as log:
            process = subprocess.Popen([executable], cwd=package_root, env=environment,
                                       stdout=log, stderr=subprocess.STDOUT)
            try:
                wait_ready(process, log_path)
                verify()
            finally:
                if process.poll() is None:
                    process.kill()
                process.wait()
    print(f"smoke passed: {archive}")
    return 0

if __name__ == "__main__":
    try:
        sys.exit(main())
    except SmokeError as error:
        raise SystemExit(f"smoke failed: {error}") from error
