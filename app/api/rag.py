"""RAG (Retrieval-Augmented Nutrition) Router.

Exposes:
  - `POST /api/rag/query` — hybrid dense + BM25 RRF retrieval on one collection
  - `POST /api/rag/query-multi` — cross-collection ranked retrieval
  - `POST /api/rag/ingest` — semantic chunking & runtime knowledge ingestion (admin)
  - `GET /api/rag/health` — readiness & indexed document counts
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status

from app.api.auth import require_admin_user
from app.models.schemas import AuthSession
from app.services.rag_service import (
    RAGChunk,
    RAGIngestRequest,
    RAGMultiQueryRequest,
    RAGQueryRequest,
    RAGQueryResponse,
    RAGServiceUnavailable,
    get_rag_service,
)

router = APIRouter(prefix="/api/rag", tags=["rag"])


@router.post("/query", response_model=RAGQueryResponse)
def query_rag(request: RAGQueryRequest) -> RAGQueryResponse:
    """Execute a hybrid vector + BM25 query against one curated knowledge collection."""
    service = get_rag_service()
    try:
        kwargs = {
            "collection_name": request.collection_name,
            "query_text": request.query,
            "filters": request.filters,
            "top_k": request.top_k,
        }
        if request.profile_tags:
            kwargs["profile_tags"] = request.profile_tags
        chunks = service.query(**kwargs)
    except RAGServiceUnavailable as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="RAG knowledge base is temporarily unavailable.",
        ) from exc
    return RAGQueryResponse(
        query=request.query,
        collection=request.collection_name,
        results=chunks,
    )


@router.post("/query-multi", response_model=list[RAGChunk])
def query_rag_multi(request: RAGMultiQueryRequest) -> list[RAGChunk]:
    """Execute a cross-collection hybrid query across curated nutrition & methodology collections."""
    service = get_rag_service()
    try:
        return service.query_multi(
            query_text=request.query,
            collections=request.collections,
            top_k=request.top_k,
            profile_tags=request.profile_tags,
            use_intent_routing=request.use_intent_routing,
        )
    except RAGServiceUnavailable as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="RAG knowledge base is temporarily unavailable.",
        ) from exc


@router.post("/ingest", status_code=status.HTTP_201_CREATED)
def ingest_rag_document(
    request: RAGIngestRequest,
    _admin: AuthSession = Depends(require_admin_user),
) -> dict[str, object]:
    """Semantically chunk and index a new document into a curated RAG collection."""
    service = get_rag_service()
    try:
        chunk_ids = service.ingest_document(
            collection_name=request.collection_name,
            doc_id=request.doc_id,
            text=request.text,
            metadata=request.metadata,
            chunk_size=request.chunk_size,
            chunk_overlap=request.chunk_overlap,
        )
    except RAGServiceUnavailable as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="RAG knowledge base is temporarily unavailable.",
        ) from exc
    return {
        "status": "indexed",
        "collection": request.collection_name,
        "chunk_ids": chunk_ids,
        "chunks_indexed": len(chunk_ids),
    }


@router.get("/health")
def rag_health() -> dict[str, object]:
    """Report readiness, indexed document counts, and retrieval telemetry."""
    try:
        service = get_rag_service()
        counts = service.health()
    except RAGServiceUnavailable as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="RAG knowledge base is temporarily unavailable.",
        ) from exc
    payload: dict[str, object] = {"status": "ok", "collections": counts}
    telemetry_fn = getattr(service, "telemetry", None)
    if callable(telemetry_fn):
        payload["telemetry"] = telemetry_fn()
    return payload
