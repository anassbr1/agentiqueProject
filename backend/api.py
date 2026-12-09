import json
import os
import sys
import uuid
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

# Ensure the project root is on sys.path so `graph_agents` and `tools` resolve reliably
ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

import graph_agents  # noqa: E402
from graph_agents import build_graph  # noqa: E402

MEMORY_PATH = ROOT_DIR / getattr(graph_agents, "MEMORY_FILE", "memoire_historique.json")
FRONTEND_DIR = ROOT_DIR / "frontend"

app = FastAPI(
    title="AgenticCore API",
    description="API de veille et synthèse de sentiment de marché multi-sources (LangGraph + FinBERT + Groq).",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Compile the LangGraph workflow once at startup
app_graph = build_graph()


class AnalyzeRequest(BaseModel):
    sujet: str = Field(..., min_length=1, max_length=120, description="Sujet financier à analyser")


class AnalyzeResponse(BaseModel):
    sujet: str
    iteration: int
    besoin_recherche_supplementaire: bool
    logs_agents: list[str]
    stats_par_canal: dict[str, Any]
    analyse_divergence: str
    rapport_final: str
    articles_analyses: list[dict[str, Any]]


def _run_analysis_graph(sujet: str) -> dict[str, Any]:
    """Execute the full LangGraph multi-agent pipeline synchronously."""
    initial_state = {
        "sujet_initial": sujet,
        "requete_courante": sujet,
        "iteration": 0,
        "articles_bruts": [],
        "articles_analyses": [],
        "stats_par_canal": {},
        "analyse_divergence": "",
        "besoin_recherche_supplementaire": False,
        "logs_agents": [],
        "rapport_final": "",
    }
    config = {"configurable": {"thread_id": f"session_{sujet}_{uuid.uuid4().hex[:8]}"}}
    return app_graph.invoke(initial_state, config=config)


@app.get("/api/health")
def health_check() -> dict[str, str]:
    """Health check endpoint."""
    return {"status": "ok"}


@app.post("/api/analyze", response_model=AnalyzeResponse)
async def analyze_topic(payload: AnalyzeRequest) -> AnalyzeResponse:
    """Run the 4-agent LangGraph pipeline for a given financial topic."""
    sujet = payload.sujet.strip()
    if not sujet:
        raise HTTPException(status_code=400, detail="Le sujet d'analyse ne peut pas être vide.")

    try:
        # Ensure CWD aligns with ROOT_DIR so relative MEMORY_FILE writes land at project root
        os.chdir(ROOT_DIR)
        result = await run_in_threadpool(_run_analysis_graph, sujet)
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=f"Erreur lors de l'exécution du graphe multi-agents : {exc}",
        ) from exc

    return AnalyzeResponse(
        sujet=sujet,
        iteration=result.get("iteration", 1),
        besoin_recherche_supplementaire=bool(result.get("besoin_recherche_supplementaire", False)),
        logs_agents=result.get("logs_agents", []),
        stats_par_canal=result.get("stats_par_canal", {}),
        analyse_divergence=result.get("analyse_divergence", ""),
        rapport_final=result.get("rapport_final", ""),
        articles_analyses=result.get("articles_analyses", []),
    )


@app.get("/api/history")
def get_history() -> dict[str, Any]:
    """Read and return the contents of memoire_historique.json."""
    if not MEMORY_PATH.exists():
        return {}

    try:
        with open(MEMORY_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except json.JSONDecodeError:
        return {}
    except Exception as exc:
        raise HTTPException(
            status_code=500,
            detail=f"Impossible de lire la mémoire historique : {exc}",
        ) from exc


if FRONTEND_DIR.exists():
    @app.get("/", include_in_schema=False)
    def serve_frontend_index() -> FileResponse:
        return FileResponse(FRONTEND_DIR / "index.html")

    app.mount("/", StaticFiles(directory=str(FRONTEND_DIR), html=True), name="frontend")
