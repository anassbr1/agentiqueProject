import streamlit as st
import pandas as pd
from graph_agents import build_graph

st.set_page_config(page_title="AgenticCore - Veille Financière", page_icon="📈", layout="wide")
st.title("📈 AgenticCore — Veille & Sentiment de Marché Multi-Sources")
st.caption("LangGraph + Groq (gpt-oss-120b) + FinBERT + GDELT & NewsAPI")

sujet = st.text_input("Sujet financier à analyser (en anglais) :", value="Nvidia")

if st.button("Lancer l'analyse multi-agents", type="primary"):
    if sujet.strip():
        app_graph = build_graph()
        initial_state = {
            "sujet_initial": sujet.strip(),
            "requete_courante": sujet.strip(),
            "iteration": 0,
            "articles_bruts": [],
            "articles_analyses": [],
            "stats_par_canal": {},
            "analyse_divergence": "",
            "besoin_recherche_supplementaire": False,
            "logs_agents": [],
            "rapport_final": ""
        }

        with st.spinner("Les 4 agents collaborent..."):
            config = {"configurable": {"thread_id": f"session_{sujet.strip()}"}}
            resultat = app_graph.invoke(initial_state, config=config)

        st.subheader("1. Trace d'exécution des Agents")
        for log in resultat["logs_agents"]:
            st.info(log)

        st.subheader("2. Comparaison des Scores FinBERT par Canal")
        stats = resultat["stats_par_canal"]
        if stats:
            df_stats = pd.DataFrame(stats).T
            col1, col2 = st.columns(2)
            with col1:
                st.dataframe(df_stats, use_container_width=True)
            with col2:
                st.bar_chart(df_stats["score_moyen"])

        st.subheader("3. Note de Synthèse Finale")
        st.markdown(resultat["rapport_final"])

        st.download_button(
            label="📥 Télécharger la note (.md)",
            data=resultat["rapport_final"],
            file_name=f"note_{sujet.strip().lower()}.md",
            mime="text/markdown"
        )

        with st.expander("Détail des articles analysés"):
            if resultat["articles_analyses"]:
                st.dataframe(pd.DataFrame(resultat["articles_analyses"]), use_container_width=True)