"""Colector de Instagram para ig-follow-tracker.

Corre en un servidor siempre encendido (p. ej. Oracle Cloud gratis) con una cuenta
SECUNDARIA de Instagram. Cada INTERVAL_SECONDS lee los conteos de las cuentas
rastreadas y, cuando cambia el número de seguidos (o cada 6 h), descarga la lista
completa. Todo se envía al Worker de Cloudflare (/api/ingest).

Uso:
  python collector.py --login   # primer inicio de sesión (interactivo, por si pide código)
  python collector.py           # bucle normal (lo corre el servicio systemd)
  python collector.py --once    # una sola vuelta, para probar
"""

from __future__ import annotations

import os
import random
import sys
import time
from pathlib import Path

import requests
from dotenv import load_dotenv
from instagrapi import Client
from instagrapi.exceptions import (
    BadPassword,
    ChallengeRequired,
    FeedbackRequired,
    LoginRequired,
    PleaseWaitFewMinutes,
    RateLimitError,
    TwoFactorRequired,
    UserNotFound,
)

HERE = Path(__file__).resolve().parent
load_dotenv(HERE / ".env")

TRACKER_URL = os.environ.get("TRACKER_URL", "").rstrip("/")
INGEST_TOKEN = os.environ.get("INGEST_TOKEN", "")
IG_USERNAME = os.environ.get("IG_USERNAME", "")
IG_PASSWORD = os.environ.get("IG_PASSWORD", "")
INTERVAL = max(120, int(os.environ.get("INTERVAL_SECONDS", "300")))
IG_PROXY = os.environ.get("IG_PROXY", "").strip()
SESSION_FILE = HERE / "session.json"

BACKOFF_START = 15 * 60  # tras un aviso de límite de Instagram
BACKOFF_MAX = 2 * 3600
CHALLENGE_WAIT = 60 * 60


def log(msg: str) -> None:
    print(time.strftime("%Y-%m-%d %H:%M:%S"), msg, flush=True)


def check_config() -> None:
    missing = [k for k, v in {
        "TRACKER_URL": TRACKER_URL,
        "INGEST_TOKEN": INGEST_TOKEN,
        "IG_USERNAME": IG_USERNAME,
        "IG_PASSWORD": IG_PASSWORD,
    }.items() if not v]
    if missing:
        sys.exit(f"Faltan valores en .env: {', '.join(missing)}")


# ---------- Worker ----------

def api(method: str, path: str, **kwargs):
    r = requests.request(
        method,
        f"{TRACKER_URL}{path}",
        headers={"authorization": f"Bearer {INGEST_TOKEN}"},
        timeout=60,
        **kwargs,
    )
    if r.status_code == 401:
        raise SystemExit("El Worker rechazó el token: revisa INGEST_TOKEN en .env y en Cloudflare")
    r.raise_for_status()
    return r.json()


def report_error(username: str, message: str) -> None:
    try:
        api("POST", "/api/ingest", json={"username": username, "error": message})
    except Exception as exc:  # el Worker caído no debe tumbar el colector
        log(f"No se pudo reportar el error al Worker: {exc}")


# ---------- Instagram ----------

def new_client() -> Client:
    cl = Client(delay_range=[2, 5])
    cl.set_locale("es_CO")
    cl.set_country_code(57)
    cl.set_timezone_offset(-5 * 3600)
    if IG_PROXY:
        cl.set_proxy(IG_PROXY)
    return cl


def login(interactive: bool = False) -> Client:
    """Reutiliza la sesión guardada para no iniciar sesión en cada arranque."""
    cl = new_client()
    if SESSION_FILE.exists():
        cl.load_settings(SESSION_FILE)
        try:
            cl.login(IG_USERNAME, IG_PASSWORD)
            cl.get_timeline_feed()  # comprueba que la sesión sigue viva
            cl.dump_settings(SESSION_FILE)
            log("Sesión reutilizada")
            return cl
        except LoginRequired:
            log("La sesión guardada expiró; iniciando sesión de nuevo con el mismo dispositivo")
            old = cl.get_settings()
            cl = new_client()
            cl.set_settings({})
            cl.set_uuids(old.get("uuids", {}))

    if not interactive:
        # Sin terminal no se puede escribir el código que a veces pide Instagram.
        cl.challenge_code_handler = lambda username, choice: (_ for _ in ()).throw(
            ChallengeRequired("Instagram pide un código de verificación")
        )
    cl.login(IG_USERNAME, IG_PASSWORD)
    cl.dump_settings(SESSION_FILE)
    log("Sesión iniciada y guardada en session.json")
    return cl


def needs_list(account: dict, following: int, resync: int) -> bool:
    synced = account.get("list_synced_at")
    return (
        synced is None
        or account.get("prev_following") != following
        or time.time() - synced > resync
    )


def collect(cl: Client, account: dict, resync: int) -> None:
    username = account["username"]
    user = cl.user_info_by_username_v1(username)
    payload = {
        "username": username,
        "profile": {
            "pk": str(user.pk),
            "full_name": user.full_name,
            "followers": user.follower_count,
            "following": user.following_count,
            "posts": user.media_count,
        },
    }
    if needs_list(account, user.following_count, resync):
        if user.is_private:
            log(f"@{username} es privada: solo conteos")
        else:
            log(f"@{username}: descargando lista de {user.following_count} seguidos")
            users = cl.user_following_v1(str(user.pk), amount=0)
            payload["following"] = [
                {"pk": str(u.pk), "username": u.username, "full_name": u.full_name} for u in users
            ]
            payload["complete"] = True
    api("POST", "/api/ingest", json=payload)
    extra = f", lista {len(payload['following'])}" if "following" in payload else ""
    log(f"@{username}: {user.following_count} seguidos, {user.follower_count} seguidores{extra}")


def run_once(cl: Client) -> None:
    plan = api("GET", "/api/plan")
    resync = int(plan.get("list_resync_seconds", 6 * 3600))
    for account in plan.get("accounts", []):
        try:
            collect(cl, account, resync)
        except UserNotFound:
            report_error(account["username"], "La cuenta no existe o cambió de nombre")
        time.sleep(random.uniform(3, 8))  # pausa humana entre cuentas


def main() -> None:
    check_config()
    args = set(sys.argv[1:])

    if "--login" in args:
        try:
            login(interactive=True)
        except TwoFactorRequired:
            code = input("Código de verificación en dos pasos: ").strip()
            cl = new_client()
            cl.login(IG_USERNAME, IG_PASSWORD, verification_code=code)
            cl.dump_settings(SESSION_FILE)
        except BadPassword:
            sys.exit("Contraseña incorrecta (o Instagram bloqueó el intento). Revisa .env.")
        log("Listo. Ya puedes iniciar el servicio.")
        return

    cl = login()
    backoff = BACKOFF_START
    while True:
        try:
            run_once(cl)
            backoff = BACKOFF_START
            if "--once" in args:
                return
            time.sleep(INTERVAL * random.uniform(0.85, 1.15))
        except LoginRequired:
            log("Instagram cerró la sesión; reconectando")
            time.sleep(60)
            cl = login()
        except ChallengeRequired:
            msg = ("Instagram pide verificar la cuenta secundaria. Ábrela en el celular, confirma que "
                   "eres tú y luego ejecuta: python collector.py --login")
            log(msg)
            for a in api("GET", "/api/plan").get("accounts", []):
                report_error(a["username"], msg)
            time.sleep(CHALLENGE_WAIT)
            cl = login()
        except (PleaseWaitFewMinutes, RateLimitError, FeedbackRequired) as exc:
            log(f"Instagram pidió esperar ({type(exc).__name__}); pausa de {backoff // 60} min")
            time.sleep(backoff)
            backoff = min(backoff * 2, BACKOFF_MAX)
        except requests.RequestException as exc:
            log(f"No se pudo hablar con el Worker: {exc}; reintento en 2 min")
            time.sleep(120)


if __name__ == "__main__":
    main()
