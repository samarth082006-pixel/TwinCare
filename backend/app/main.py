"""TWINCARE API entrypoint."""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api.routes import APIError, router
from app.core.config import settings
from app.database.repository import get_repo
from app.services import twin

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

def startup() -> None:
    get_repo()
    twin.twin_record()
    # Mark runs interrupted by a restart as failed so the UI never shows a phantom "running" job.
    repo = get_repo()
    for coll in ("simulations", "experiments", "arena_runs"):
        for doc in repo.list(coll, limit=500):
            if doc.get("status") == "running":
                doc["status"], doc["error"] = "failed", "Interrupted by a server restart."
                repo.put(coll, doc, ref=doc.get("scenario_id"))
    for sc in repo.list("scenarios", limit=500):
        if sc.get("status") == "running":
            sc["status"] = "failed"
            repo.put("scenarios", sc)



@asynccontextmanager
async def lifespan(_: FastAPI):
    startup()
    yield


app = FastAPI(
    lifespan=lifespan,
    title="TWINCARE API",
    version="1.0.0",
    description="Healthcare infrastructure digital twin and resilience research prototype. All data is synthetic.",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_origin_regex=settings.cors_origin_regex,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["Content-Type"],
)


def _err(status: int, code: str, message: str, details=None) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"code": code, "message": message, "details": details}})


@app.exception_handler(APIError)
async def api_error(_: Request, exc: APIError):
    return _err(exc.status, exc.code, exc.message, exc.details)


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, exc: RequestValidationError):
    details = [{"field": ".".join(str(p) for p in e["loc"] if p != "body"), "message": e["msg"]} for e in exc.errors()]
    return _err(422, "validation_error", "The request is invalid.", details)


@app.exception_handler(StarletteHTTPException)
async def http_error(_: Request, exc: StarletteHTTPException):
    return _err(exc.status_code, "http_error", str(exc.detail))


@app.exception_handler(Exception)
async def unhandled(_: Request, exc: Exception):
    logging.getLogger("twincare").exception("unhandled error")
    return _err(500, "internal_error", "An unexpected error occurred.", type(exc).__name__)


app.include_router(router)


@app.get("/", include_in_schema=False)
def root():
    return {"name": "TWINCARE API", "docs": "/docs", "health": "/api/health"}
