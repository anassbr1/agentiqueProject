import os
import requests
from datetime import datetime, timedelta
from gdeltdoc import GdeltDoc, Filters
from dotenv import load_dotenv

load_dotenv()

def collect_from_gdelt(query: str, max_records: int = 10) -> list[dict]:
    articles = []
    try:
        url = "https://api.gdeltproject.org/api/v2/doc/doc"
        params = {
            "query": f"{query} sourcelang:english",
            "mode": "artlist",
            "maxrecords": max_records,
            "timespan": "14d",
            "format": "json"
        }
        response = requests.get(url, params=params, timeout=15)
        data = response.json()
        for item in data.get("articles", []):
            titre = item.get("title", "").strip()
            if titre:
                articles.append({
                    "canal": "GDELT (Presse Mondiale)",
                    "source": item.get("domain", "Inconnu"),
                    "titre": titre,
                    "url": item.get("url", ""),
                    "date": str(item.get("seendate", ""))[:8]
                })
    except Exception as e:
        print(f"[Erreur GDELT] {e}")
    return articles

def collect_from_newsapi(query: str, max_records: int = 10) -> list[dict]:
    api_key = os.getenv("NEWSAPI_KEY")
    if not api_key:
        return []
    articles = []
    try:
        url = "https://newsapi.org/v2/everything"
        params = {
            "q": query,
            "language": "en",
            "sortBy": "publishedAt",
            "pageSize": max_records,
            "apiKey": api_key
        }
        response = requests.get(url, params=params, timeout=10)
        data = response.json()
        if data.get("status") == "ok":
            for item in data.get("articles", []):
                titre = item.get("title") or ""
                if titre and "[Removed]" not in titre:
                    articles.append({
                        "canal": "NewsAPI (Médias Majeurs)",
                        "source": item.get("source", {}).get("name", "Inconnu"),
                        "titre": titre.strip(),
                        "url": item.get("url", ""),
                        "date": str(item.get("publishedAt", ""))[:10]
                    })
    except Exception as e:
        print(f"[Erreur NewsAPI] {e}")
    return articles

def analyze_with_finbert(articles: list[dict]) -> list[dict]:
    if not articles:
        return []
    hf_token = os.getenv("HF_TOKEN", "")
    headers = {"Authorization": f"Bearer {hf_token}"} if hf_token else {}
    api_url = "https://router.huggingface.co/hf-inference/models/ProsusAI/finbert"

    titres = [art["titre"][:512] for art in articles]
    try:
        resp = requests.post(api_url, headers=headers, json={"inputs": titres}, timeout=20)
        results = resp.json()
    except Exception:
        results = []

    enriched = []
    for i, art in enumerate(articles):
        label, conf = "neutral", 0.5
        if isinstance(results, list) and i < len(results) and isinstance(results[i], list):
            top = max(results[i], key=lambda x: x["score"])
            label = top["label"].lower()
            conf = round(float(top["score"]), 3)
        signed_score = conf if label == "positive" else (-conf if label == "negative" else 0.0)
        enriched.append({
            **art,
            "sentiment": label,
            "confiance": conf,
            "score_signe": round(signed_score, 3)
        })
    return enriched