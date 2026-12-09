import os
import json
from typing import TypedDict, Literal
from datetime import datetime
from dotenv import load_dotenv
from langchain_groq import ChatGroq
from langchain_core.messages import HumanMessage
from langgraph.graph import StateGraph, END
from langgraph.checkpoint.memory import MemorySaver

from tools import collect_from_gdelt, collect_from_newsapi, analyze_with_finbert

load_dotenv()

MEMORY_FILE = "/tmp/memoire_historique.json" if os.getenv("VERCEL") else "memoire_historique.json"

llm = ChatGroq(
    model="openai/gpt-oss-120b",
    temperature=0.2,
    api_key=os.getenv("GROQ_API_KEY")
)


class MarketState(TypedDict):
    sujet_initial: str
    requete_courante: str
    iteration: int
    articles_bruts: list[dict]
    articles_analyses: list[dict]
    stats_par_canal: dict
    analyse_divergence: str
    besoin_recherche_supplementaire: bool
    logs_agents: list[str]
    rapport_final: str


def agent_collecteur(state: MarketState) -> dict:
    iter_num = state.get("iteration", 0) + 1
    requete = state["requete_courante"]
    logs = list(state.get("logs_agents", []))
    logs.append(f"🕵️ [Agent Collecteur - Tour {iter_num}] Recherche pour : '{requete}'")

    gdelt_data = collect_from_gdelt(requete, max_records=8)
    newsapi_data = collect_from_newsapi(requete, max_records=8)

    existants = {a["titre"]: a for a in state.get("articles_bruts", [])}
    for art in gdelt_data + newsapi_data:
        if art["titre"] not in existants:
            existants[art["titre"]] = art

    tous_articles = list(existants.values())
    logs.append(f"📥 [Agent Collecteur] {len(tous_articles)} articles uniques collectés.")
    return {"iteration": iter_num, "articles_bruts": tous_articles, "logs_agents": logs}


def agent_analyste_sentiment(state: MarketState) -> dict:
    logs = list(state["logs_agents"])
    articles = state["articles_bruts"]
    logs.append(f"📊 [Agent Analyste] Analyse FinBERT sur {len(articles)} articles...")

    analyses = analyze_with_finbert(articles)
    stats = {}
    for canal in ["GDELT (Presse Mondiale)", "NewsAPI (Médias Majeurs)"]:
        sous_liste = [a for a in analyses if a["canal"] == canal]
        if sous_liste:
            moyenne = round(sum(a["score_signe"] for a in sous_liste) / len(sous_liste), 3)
            stats[canal] = {
                "total": len(sous_liste),
                "score_moyen": moyenne,
                "positifs": sum(1 for a in sous_liste if a["sentiment"] == "positive"),
                "negatifs": sum(1 for a in sous_liste if a["sentiment"] == "negative"),
                "neutres": sum(1 for a in sous_liste if a["sentiment"] == "neutral")
            }

    logs.append(f"📈 [Agent Analyste] Résultats : {json.dumps(stats, ensure_ascii=False)}")
    return {"articles_analyses": analyses, "stats_par_canal": stats, "logs_agents": logs}


def agent_detecteur_divergence(state: MarketState) -> dict:
    logs = list(state["logs_agents"])
    analyses = state["articles_analyses"]
    stats = state["stats_par_canal"]
    iteration = state["iteration"]

    extrait = "\n".join(
        [f"- [{a['canal']} | {a['sentiment']} ({a['score_signe']})]: {a['titre']}" for a in analyses[:15]]
    )

    prompt = f"""Tu es l'Agent Détecteur de Divergence financière.
Sujet : {state['sujet_initial']} | Itération : {iteration} (max 2)
Statistiques : {json.dumps(stats, ensure_ascii=False)}
Articles :
{extrait}

Repère les contradictions entre sources et signaux faibles. Décide s'il faut relancer une recherche (uniquement si iteration < 2 ET moins de 5 articles OU contradiction majeure).
Réponds STRICTEMENT en JSON sans balises markdown :
{{"analyse_divergence": "texte en français", "relancer_recherche": true ou false, "nouvelle_requete": "mot-clé anglais si true"}}"""

    reponse = llm.invoke([HumanMessage(content=prompt)]).content.strip()
    if reponse.startswith("```"):
        reponse = reponse.strip("`").replace("json", "", 1).strip()

    try:
        decision = json.loads(reponse)
    except Exception:
        decision = {"analyse_divergence": reponse, "relancer_recherche": False, "nouvelle_requete": ""}

    relancer = bool(decision.get("relancer_recherche", False)) and (iteration < 2)
    nouvelle_req = decision.get("nouvelle_requete") or state["requete_courante"]

    if relancer:
        logs.append(f"🔄 [Agent Divergence] Boucle déclenchée → Nouvelle recherche : '{nouvelle_req}'")
    else:
        logs.append("✅ [Agent Divergence] Divergences analysées. Passage à la rédaction.")

    return {
        "analyse_divergence": decision.get("analyse_divergence", ""),
        "besoin_recherche_supplementaire": relancer,
        "requete_courante": nouvelle_req if relancer else state["requete_courante"],
        "logs_agents": logs
    }


def decider_suite(state: MarketState) -> Literal["collecteur", "redacteur"]:
    return "collecteur" if state.get("besoin_recherche_supplementaire", False) else "redacteur"


def agent_redacteur(state: MarketState) -> dict:
    logs = list(state["logs_agents"])
    logs.append("✍️ [Agent Rédacteur] Lecture de la mémoire et rédaction de la note...")

    historique = {}
    if os.path.exists(MEMORY_FILE):
        try:
            with open(MEMORY_FILE, "r", encoding="utf-8") as f:
                historique = json.load(f)
        except Exception:
            historique = {}

    sujet_cle = state["sujet_initial"].lower().strip()
    memoire_passee = historique.get(sujet_cle, "Aucune analyse précédente.")

    sources_citees = "\n".join(
        [f"- {a['titre']} ({a['source']} - {a['canal']}) : {a['sentiment']} [{a['score_signe']}]"
         for a in state["articles_analyses"][:12]]
    )

    prompt = f"""Rédige en français une note structurée de veille financière sur **{state['sujet_initial']}**.
Stats : {json.dumps(state['stats_par_canal'], ensure_ascii=False)}
Divergences : {state['analyse_divergence']}
Mémoire précédente : {json.dumps(memoire_passee, ensure_ascii=False)}
Articles :
{sources_citees}

Sections obligatoires :
1. Synthèse Exécutive & Comparaison Historique
2. Analyse Comparative par Canal (GDELT vs NewsAPI)
3. Contradictions & Signaux Faibles
4. Sources Clés"""

    rapport = llm.invoke([HumanMessage(content=prompt)]).content

    historique[sujet_cle] = {
        "date": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "stats": state["stats_par_canal"],
        "resume_divergence": state["analyse_divergence"][:300]
    }
    with open(MEMORY_FILE, "w", encoding="utf-8") as f:
        json.dump(historique, f, ensure_ascii=False, indent=2)

    logs.append("💾 [Agent Rédacteur] Note terminée et sauvegardée en mémoire.")
    return {"rapport_final": rapport, "logs_agents": logs}


def build_graph():
    workflow = StateGraph(MarketState)
    workflow.add_node("collecteur", agent_collecteur)
    workflow.add_node("analyste", agent_analyste_sentiment)
    workflow.add_node("divergence", agent_detecteur_divergence)
    workflow.add_node("redacteur", agent_redacteur)

    workflow.set_entry_point("collecteur")
    workflow.add_edge("collecteur", "analyste")
    workflow.add_edge("analyste", "divergence")
    workflow.add_conditional_edges("divergence", decider_suite, {"collecteur": "collecteur", "redacteur": "redacteur"})
    workflow.add_edge("redacteur", END)

    return workflow.compile(checkpointer=MemorySaver())