"""로컬 실행에서 FastAPI와 프로젝트가 시작한 Redis의 수명을 함께 관리합니다."""

import os
import shutil
import socket
import subprocess
import sys
import time
from contextlib import contextmanager
from pathlib import Path

import uvicorn
from redis import Redis
from redis.backoff import NoBackoff
from redis.connection import parse_url
from redis.exceptions import RedisError
from redis.retry import Retry

from app.common.config import get_settings


def find_redis_executable() -> str | None:
    program_files = os.environ.get("ProgramFiles")
    if program_files:
        memurai = Path(program_files) / "Memurai" / "memurai.exe"
        if memurai.is_file():
            return str(memurai)
    return shutil.which("redis-server") or shutil.which("memurai")


def is_listening(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=0.25):
            return True
    except OSError:
        return False


def owns_redis(client: Redis, process: subprocess.Popen) -> bool:
    if process.poll() is not None:
        return False
    try:
        return client.info("server")["process_id"] == process.pid
    except (RedisError, KeyError):
        return False


def stop_redis(client: Redis, process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    # Check ownership and send SHUTDOWN on the same Redis connection.
    try:
        with client.client() as connection:
            if owns_redis(connection, process):
                try:
                    connection.shutdown(save=True)
                except RedisError:
                    pass
                process.wait(timeout=5)
                return
    except (RedisError, subprocess.TimeoutExpired):
        pass
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


@contextmanager
def local_weather_redis():
    settings = get_settings()
    url = settings.weather_redis_url
    if not settings.weather_cache_ttl_seconds or not url.startswith("redis://"):
        yield
        return

    try:
        connection_options = parse_url(url)
        port = int(connection_options.get("port", 6379))
    except ValueError:
        yield
        return

    hostname = connection_options.get("host")
    if (
        hostname not in ("127.0.0.1", "localhost", "::1")
        or not 1 <= port <= 65535
        or any(connection_options.get(key) for key in ("username", "password", "credential_provider"))
    ):
        yield
        return

    host = "::1" if hostname == "::1" else "127.0.0.1"
    if is_listening(hostname, port):
        print(f"[redis] Port {port} is already in use. Leaving it running.", flush=True)
        yield
        return

    executable = find_redis_executable()
    if not executable:
        print("[redis] Local server executable is unavailable. Using the in-process cache.", flush=True)
        yield
        return

    cache_dir = Path(sys.prefix) / "redis-cache" / str(port)
    try:
        cache_dir.mkdir(parents=True, exist_ok=True)
        process = subprocess.Popen(
            [executable, "--bind", host, "--port", str(port), "--protected-mode", "yes",
             "--dir", str(cache_dir), "--save", "", "--appendonly", "no", "--loglevel", "warning"],
            creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0,
        )
    except OSError:
        print("[redis] Could not start the local server. Using the in-process cache.", flush=True)
        yield
        return

    with Redis(
        host=host, port=port, socket_connect_timeout=0.2, socket_timeout=0.25,
        retry=Retry(NoBackoff(), 0),
    ) as client:
        try:
            deadline = time.monotonic() + 5
            while process.poll() is None and time.monotonic() < deadline:
                if owns_redis(client, process):
                    print(f"[redis] Started on {host}:{port}.", flush=True)
                    break
                time.sleep(0.1)
            else:
                stop_redis(client, process)
                print("[redis] Local server did not become ready. Using the in-process cache.", flush=True)
            yield
        finally:
            stop_redis(client, process)


def main(port: int) -> None:
    with local_weather_redis():
        print(f"[server] http://127.0.0.1:{port}/docs", flush=True)
        uvicorn.run("main:app", host="127.0.0.1", port=port, reload=True)


if __name__ == "__main__":
    try:
        main(int(sys.argv[1]))
    except KeyboardInterrupt:
        raise SystemExit(130) from None
