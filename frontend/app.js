(() => {
  // Auto-detect API base URL: relative when served by FastAPI on port 8000, fallback to localhost:8000 if opened via file:// or other port
  const API_BASE =
    window.location.protocol === "file:" || (window.location.port && window.location.port !== "8000")
      ? "http://127.0.0.1:8000"
      : "";

  const AGENT_DETAILS = {
    collecteur: {
      badge: "Agent 01",
      title: "Collecteur-Multi-Sources (agent_collecteur)",
      desc: "Interroge simultanément GDELT 2.0 (presse mondiale sur 14 jours) et NewsAPI (médias anglophones récents), puis déduplique les articles par titre dans MarketState.articles_bruts.",
      state: "iteration, articles_bruts, logs_agents",
    },
    analyste: {
      badge: "Agent 02",
      title: "Analyste-Sentiment (agent_analyste_sentiment)",
      desc: "Exécute le pipeline NLP ProsusAI/finbert sur les titres collectés, calcule un score signé [-1, +1] et agrège les moyennes et comptages par canal (GDELT vs NewsAPI).",
      state: "articles_analyses, stats_par_canal, logs_agents",
    },
    divergence: {
      badge: "Agent 03",
      title: "Détecteur-Divergence (agent_detecteur_divergence)",
      desc: "Évalue les écarts et contradictions entre sources via Groq LLM. Si itération < 2 et (< 5 articles ou contradiction majeure), déclenche une boucle vers le Collecteur avec une nouvelle requête.",
      state: "analyse_divergence, besoin_recherche_supplementaire, requete_courante",
    },
    redacteur: {
      badge: "Agent 04",
      title: "Rédacteur-Note (agent_redacteur)",
      desc: "Lit la mémoire précédente dans memoire_historique.json, synthétise l'ensemble des résultats en note financière structurée avec gpt-oss-120b et sauvegarde le nouvel état en mémoire.",
      state: "rapport_final, memoire_historique.json",
    },
  };

  let lastResult = null;
  let scoreChartInstance = null;
  let distributionChartInstance = null;
  let progressInterval = null;
  let timerInterval = null;

  // DOM Elements
  const htmlEl = document.documentElement;
  const themeToggleBtn = document.getElementById("theme-toggle");
  const themeLabel = document.getElementById("theme-label");
  const sunIcon = document.getElementById("theme-icon-sun");
  const moonIcon = document.getElementById("theme-icon-moon");

  const apiStatusDot = document.getElementById("api-status-dot");
  const apiStatusText = document.getElementById("api-status-text");

  const analyzeForm = document.getElementById("analyze-form");
  const sujetInput = document.getElementById("sujet-input");
  const analyzeBtn = document.getElementById("analyze-btn");
  const analyzeBtnText = document.getElementById("analyze-btn-text");
  const errorBanner = document.getElementById("error-banner");
  const errorMessage = document.getElementById("error-message");

  const progressContainer = document.getElementById("progress-container");
  const executionTimerBadge = document.getElementById("execution-timer-badge");
  const elapsedTimeEl = document.getElementById("elapsed-time");

  const emptyDashboard = document.getElementById("empty-dashboard");
  const resultsDashboard = document.getElementById("results-dashboard");

  const filterSearch = document.getElementById("filter-search");
  const filterCanal = document.getElementById("filter-canal");
  const filterSentiment = document.getElementById("filter-sentiment");

  const downloadReportBtn = document.getElementById("download-report-btn");
  const copyReportBtn = document.getElementById("copy-report-btn");
  const copyReportText = document.getElementById("copy-report-text");
  const refreshHistoryBtn = document.getElementById("refresh-history-btn");

  // ---------- THEME HANDLING ----------
  function applyTheme(theme) {
    const isDark = theme === "dark";
    htmlEl.classList.toggle("dark", isDark);
    themeLabel.textContent = isDark ? "Mode Clair" : "Mode Sombre";
    sunIcon.classList.toggle("hidden", !isDark);
    moonIcon.classList.toggle("hidden", isDark);
    localStorage.setItem("agenticcore-theme", theme);
    if (lastResult) {
      renderCharts(lastResult.stats_par_canal || {});
    }
  }

  const savedTheme = localStorage.getItem("agenticcore-theme") || "light";
  applyTheme(savedTheme);

  themeToggleBtn.addEventListener("click", () => {
    const nextTheme = htmlEl.classList.contains("dark") ? "light" : "dark";
    applyTheme(nextTheme);
  });

  // ---------- INTERACTIVE ARCHITECTURE DIAGRAM ----------
  document.querySelectorAll(".agent-node").forEach((node) => {
    node.addEventListener("click", () => {
      const key = node.dataset.agent;
      const detail = AGENT_DETAILS[key];
      if (!detail) return;

      document.querySelectorAll(".agent-node").forEach((n) => n.classList.remove("active-agent"));
      node.classList.add("active-agent");

      document.getElementById("detail-badge").textContent = detail.badge;
      document.getElementById("detail-title").textContent = detail.title;
      document.getElementById("detail-desc").textContent = detail.desc;
      document.getElementById("detail-state").textContent = detail.state;
    });
  });

  function setAgentDiagramState(activeKey, completedKeys = []) {
    const keys = ["collecteur", "analyste", "divergence", "redacteur"];
    keys.forEach((k) => {
      const dot = document.querySelector(`[data-dot="${k}"]`);
      if (!dot) return;
      dot.className = "agent-state-dot w-2.5 h-2.5 rounded-full transition-colors";
      if (k === activeKey) {
        dot.classList.add("bg-amber-500", "animate-pulse");
      } else if (completedKeys.includes(k)) {
        dot.classList.add("bg-emerald-500");
      } else {
        dot.classList.add("bg-stone-400");
      }
    });
  }

  // ---------- API HEALTH CHECK ----------
  async function checkApiHealth() {
    try {
      const res = await fetch(`${API_BASE}/api/health`);
      if (res.ok) {
        apiStatusDot.className = "w-2 h-2 rounded-full bg-emerald-500";
        apiStatusText.textContent = "API Connectée";
        return;
      }
    } catch (_) {
      // ignore
    }
    apiStatusDot.className = "w-2 h-2 rounded-full bg-red-500";
    apiStatusText.textContent = "API Hors ligne";
  }

  // ---------- PROGRESS STEPPER SIMULATION DURING SYNC INVOKE ----------
  function setStepState(stepNumber, state) {
    const card = document.querySelector(`.step-card[data-step="${stepNumber}"]`);
    if (!card) return;
    const indicator = card.querySelector(".step-indicator");
    card.classList.remove("step-active", "step-done");

    if (state === "active") {
      card.classList.add("step-active");
      indicator.textContent = "En cours...";
      indicator.className = "step-indicator text-xs font-mono accent-text font-semibold";
    } else if (state === "done") {
      card.classList.add("step-done");
      indicator.textContent = "Terminé ✓";
      indicator.className = "step-indicator text-xs font-mono text-emerald-600 dark:text-emerald-400 font-semibold";
    } else {
      indicator.textContent = "En attente";
      indicator.className = "step-indicator text-xs font-mono muted-text";
    }
  }

  function startExecutionProgress() {
    progressContainer.classList.remove("hidden");
    executionTimerBadge.classList.remove("hidden");
    executionTimerBadge.classList.add("inline-flex");

    [1, 2, 3, 4].forEach((n) => setStepState(n, "pending"));
    setStepState(1, "active");
    setAgentDiagramState("collecteur", []);

    const startTime = Date.now();
    elapsedTimeEl.textContent = "00:00";

    clearInterval(timerInterval);
    timerInterval = setInterval(() => {
      const secs = Math.floor((Date.now() - startTime) / 1000);
      const mins = String(Math.floor(secs / 60)).padStart(2, "0");
      const rem = String(secs % 60).padStart(2, "0");
      elapsedTimeEl.textContent = `${mins}:${rem}`;
    }, 500);

    // Advance stepper stages smoothly while backend runs LangGraph
    let currentStep = 1;
    clearInterval(progressInterval);
    progressInterval = setInterval(() => {
      if (currentStep < 4) {
        setStepState(currentStep, "done");
        currentStep += 1;
        setStepState(currentStep, "active");
        const map = { 1: "collecteur", 2: "analyste", 3: "divergence", 4: "redacteur" };
        const done = Object.keys(map)
          .filter((n) => Number(n) < currentStep)
          .map((n) => map[n]);
        setAgentDiagramState(map[currentStep], done);
      }
    }, 3200);
  }

  function finishExecutionProgress(success) {
    clearInterval(progressInterval);
    clearInterval(timerInterval);
    executionTimerBadge.classList.add("hidden");
    executionTimerBadge.classList.remove("inline-flex");

    if (success) {
      [1, 2, 3, 4].forEach((n) => setStepState(n, "done"));
      setAgentDiagramState(null, ["collecteur", "analyste", "divergence", "redacteur"]);
    } else {
      setAgentDiagramState(null, []);
    }
  }

  // ---------- QUICK SUGGESTIONS ----------
  document.querySelectorAll(".quick-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      if (analyzeBtn.disabled) return;
      sujetInput.value = chip.dataset.topic;
      analyzeForm.requestSubmit();
    });
  });

  // ---------- ANALYZE EXECUTION ----------
  analyzeForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const sujet = sujetInput.value.trim();
    if (!sujet) return;

    errorBanner.classList.add("hidden");
    analyzeBtn.disabled = true;
    analyzeBtnText.textContent = "Agents en cours d'exécution...";
    startExecutionProgress();

    try {
      const response = await fetch(`${API_BASE}/api/analyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sujet }),
      });

      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.detail || `Erreur serveur HTTP ${response.status}`);
      }

      lastResult = data;
      finishExecutionProgress(true);
      renderDashboard(data);
      await loadHistory();
    } catch (err) {
      finishExecutionProgress(false);
      errorMessage.textContent = err.message || "Impossible de contacter l'API FastAPI.";
      errorBanner.classList.remove("hidden");
    } finally {
      analyzeBtn.disabled = false;
      analyzeBtnText.textContent = "Lancer l'analyse multi-agents";
    }
  });

  // ---------- RENDER DASHBOARD ----------
  function escapeHtml(str) {
    return String(str ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function renderDashboard(data) {
    emptyDashboard.classList.add("hidden");
    resultsDashboard.classList.remove("hidden");

    const articles = data.articles_analyses || [];
    const stats = data.stats_par_canal || {};
    const logs = data.logs_agents || [];

    const hasLoop = logs.some(
      (l) => l.includes("Boucle déclenchée") || l.includes("Tour 2") || l.includes("🔄")
    );

    // KPIs
    document.getElementById("kpi-topic").textContent = data.sujet || sujetInput.value.trim();
    document.getElementById("kpi-iterations").textContent = `${data.iteration || 1} tour(s) exécuté(s)`;
    document.getElementById("kpi-articles").textContent = String(articles.length);

    const canalKeys = Object.keys(stats);
    document.getElementById("kpi-canals-count").textContent =
      canalKeys.length > 0 ? `${canalKeys.length} canal(aux) actif(s)` : "Aucune source trouvée";

    const globalAvg =
      articles.length > 0
        ? articles.reduce((acc, a) => acc + Number(a.score_signe || 0), 0) / articles.length
        : 0;
    const kpiScoreEl = document.getElementById("kpi-avg-score");
    kpiScoreEl.textContent = `${globalAvg >= 0 ? "+" : ""}${globalAvg.toFixed(3)}`;
    kpiScoreEl.className = `mt-1 text-xl font-bold font-mono ${
      globalAvg > 0.05
        ? "text-emerald-600 dark:text-emerald-400"
        : globalAvg < -0.05
          ? "text-rose-600 dark:text-rose-400"
          : ""
    }`;
    document.getElementById("kpi-sentiment-label").textContent =
      globalAvg > 0.05 ? "Tendance Haussière / Positive" : globalAvg < -0.05 ? "Tendance Baissière / Négative" : "Tendance Neutre / Mixte";

    const loopEl = document.getElementById("kpi-loop-status");
    loopEl.textContent = hasLoop ? "Activée (2 tours)" : "Direct (1 tour)";
    loopEl.className = `mt-1 text-base font-bold ${hasLoop ? "accent-text" : ""}`;

    // Logs Trace
    const loopAlertPill = document.getElementById("loop-alert-pill");
    loopAlertPill.classList.toggle("hidden", !hasLoop);

    const logsList = document.getElementById("logs-list");
    logsList.innerHTML = "";
    if (logs.length === 0) {
      logsList.innerHTML = `<li class="text-xs muted-text">Aucun log disponible.</li>`;
    } else {
      logs.forEach((log, idx) => {
        const isLoopLog = log.includes("Boucle déclenchée") || log.includes("🔄") || log.includes("Tour 2");
        const li = document.createElement("li");
        li.className = isLoopLog
          ? "rounded-xl p-3 text-xs font-mono leading-relaxed loop-badge flex items-start gap-2.5"
          : "rounded-xl p-3 text-xs font-mono leading-relaxed subcard border flex items-start gap-2.5";

        li.innerHTML = `
          <span class="shrink-0 w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-bold ${
            isLoopLog ? "accent-bg text-white" : "card-surface border muted-text"
          }">${idx + 1}</span>
          <span class="break-words">${escapeHtml(log)}</span>
        `;
        logsList.appendChild(li);
      });
    }

    // Divergence Analysis
    document.getElementById("divergence-text").textContent =
      data.analyse_divergence || "Aucune divergence majeure signalée par l'agent.";

    // Canal Stat Cards
    const canalContainer = document.getElementById("canal-stats-cards");
    canalContainer.innerHTML = "";
    if (canalKeys.length === 0) {
      canalContainer.innerHTML = `<p class="text-xs muted-text">Aucune statistique disponible par canal.</p>`;
    } else {
      canalKeys.forEach((canal) => {
        const s = stats[canal];
        const avg = Number(s.score_moyen || 0);
        const card = document.createElement("div");
        card.className = "subcard rounded-xl p-3.5 border space-y-2";
        card.innerHTML = `
          <div class="flex items-center justify-between gap-2">
            <span class="font-semibold text-xs sm:text-sm">${escapeHtml(canal)}</span>
            <span class="font-mono text-xs font-bold px-2 py-0.5 rounded ${
              avg > 0.05
                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                : avg < -0.05
                  ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                  : "card-surface border muted-text"
            }">
              Moy. ${avg >= 0 ? "+" : ""}${avg.toFixed(3)}
            </span>
          </div>
          <div class="grid grid-cols-4 gap-2 text-center text-[11px] font-mono">
            <div class="card-surface rounded-lg py-1 border">
              <div class="muted-text">Total</div>
              <div class="font-bold">${s.total ?? 0}</div>
            </div>
            <div class="card-surface rounded-lg py-1 border">
              <div class="text-emerald-600 dark:text-emerald-400">Pos.</div>
              <div class="font-bold">${s.positifs ?? 0}</div>
            </div>
            <div class="card-surface rounded-lg py-1 border">
              <div class="muted-text">Neu.</div>
              <div class="font-bold">${s.neutres ?? 0}</div>
            </div>
            <div class="card-surface rounded-lg py-1 border">
              <div class="text-rose-600 dark:text-rose-400">Nég.</div>
              <div class="font-bold">${s.negatifs ?? 0}</div>
            </div>
          </div>
        `;
        canalContainer.appendChild(card);
      });
    }

    // Charts
    renderCharts(stats);

    // Markdown Report
    const rawMd = data.rapport_final || "_Aucun rapport généré._";
    const parsedHtml = window.marked ? window.marked.parse(rawMd) : `<pre>${escapeHtml(rawMd)}</pre>`;
    const cleanHtml = window.DOMPurify ? window.DOMPurify.sanitize(parsedHtml) : parsedHtml;
    document.getElementById("report-markdown").innerHTML = cleanHtml;

    // Articles Table
    renderArticlesTable();

    resultsDashboard.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // ---------- CHARTS (CHART.JS) ----------
  function renderCharts(stats) {
    if (!window.Chart) return;
    const isDark = htmlEl.classList.contains("dark");
    const textColor = isDark ? "#EAE3D7" : "#4A4947";
    const gridColor = isDark ? "rgba(255,255,255,0.08)" : "rgba(74,73,71,0.12)";
    const accentColor = isDark ? "#CE8968" : "#B17457";

    const labels = ["GDELT (Presse Mondiale)", "NewsAPI (Médias Majeurs)"];
    const shortLabels = ["GDELT (Presse Mondiale)", "NewsAPI (Médias Majeurs)"];

    const scores = labels.map((l) => (stats[l] ? Number(stats[l].score_moyen || 0) : 0));
    const positives = labels.map((l) => (stats[l] ? Number(stats[l].positifs || 0) : 0));
    const neutrals = labels.map((l) => (stats[l] ? Number(stats[l].neutres || 0) : 0));
    const negatives = labels.map((l) => (stats[l] ? Number(stats[l].negatifs || 0) : 0));

    if (scoreChartInstance) scoreChartInstance.destroy();
    if (distributionChartInstance) distributionChartInstance.destroy();

    const scoreCtx = document.getElementById("scoreChart").getContext("2d");
    scoreChartInstance = new Chart(scoreCtx, {
      type: "bar",
      data: {
        labels: shortLabels,
        datasets: [
          {
            label: "Score Moyen FinBERT",
            data: scores,
            backgroundColor: scores.map((v) =>
              v >= 0 ? accentColor : isDark ? "#D97777" : "#B85656"
            ),
            borderRadius: 8,
            maxBarThickness: 64,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: textColor, font: { family: "Plus Jakarta Sans" } } },
        },
        scales: {
          y: {
            min: -1,
            max: 1,
            grid: { color: gridColor },
            ticks: { color: textColor },
          },
          x: {
            grid: { display: false },
            ticks: { color: textColor },
          },
        },
      },
    });

    const distCtx = document.getElementById("distributionChart").getContext("2d");
    distributionChartInstance = new Chart(distCtx, {
      type: "bar",
      data: {
        labels: shortLabels,
        datasets: [
          {
            label: "Positif",
            data: positives,
            backgroundColor: isDark ? "#4EA883" : "#3D8B68",
            borderRadius: 6,
          },
          {
            label: "Neutre",
            data: neutrals,
            backgroundColor: isDark ? "#8E877D" : "#B4AD9E",
            borderRadius: 6,
          },
          {
            label: "Négatif",
            data: negatives,
            backgroundColor: isDark ? "#D97777" : "#C05D5D",
            borderRadius: 6,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: textColor, font: { family: "Plus Jakarta Sans" } } },
        },
        scales: {
          y: {
            beginAtZero: true,
            ticks: { stepSize: 1, color: textColor },
            grid: { color: gridColor },
          },
          x: {
            grid: { display: false },
            ticks: { color: textColor },
          },
        },
      },
    });
  }

  // ---------- ARTICLES FILTERABLE TABLE ----------
  function renderArticlesTable() {
    const tbody = document.getElementById("articles-tbody");
    const countBadge = document.getElementById("articles-count-badge");
    const articles = lastResult?.articles_analyses || [];

    const query = filterSearch.value.trim().toLowerCase();
    const canalFilter = filterCanal.value;
    const sentimentFilter = filterSentiment.value;

    const filtered = articles.filter((a) => {
      const matchQuery =
        !query ||
        (a.titre || "").toLowerCase().includes(query) ||
        (a.source || "").toLowerCase().includes(query);
      const matchCanal = canalFilter === "all" || (a.canal || "").includes(canalFilter);
      const matchSentiment = sentimentFilter === "all" || (a.sentiment || "").toLowerCase() === sentimentFilter;
      return matchQuery && matchCanal && matchSentiment;
    });

    countBadge.textContent = `${filtered.length} / ${articles.length} article(s)`;
    tbody.innerHTML = "";

    if (filtered.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="5" class="py-8 text-center text-xs muted-text">
            Aucun article ne correspond aux filtres sélectionnés.
          </td>
        </tr>`;
      return;
    }

    filtered.forEach((art) => {
      const sent = (art.sentiment || "neutral").toLowerCase();
      const score = Number(art.score_signe ?? 0);
      const conf = Number(art.confiance ?? 0);
      const isGdelt = (art.canal || "").includes("GDELT");

      const sentimentBadgeClass =
        sent === "positive"
          ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
          : sent === "negative"
            ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
            : "subcard border muted-text";

      const tr = document.createElement("tr");
      tr.className = "hover:bg-black/[0.02] dark:hover:bg-white/[0.02] transition-colors";
      tr.innerHTML = `
        <td class="py-3 px-3 align-top whitespace-nowrap">
          <span class="inline-block text-[11px] font-mono px-2 py-0.5 rounded ${
            isGdelt ? "pill-accent" : "subcard border"
          }">
            ${isGdelt ? "GDELT" : "NewsAPI"}
          </span>
        </td>
        <td class="py-3 px-3 align-top">
          <div class="text-[11px] font-mono muted-text mb-0.5">${escapeHtml(art.source || "Inconnu")}</div>
          ${
            art.url
              ? `<a href="${escapeHtml(art.url)}" target="_blank" rel="noopener noreferrer" class="font-medium hover:underline accent-text">${escapeHtml(art.titre)}</a>`
              : `<span class="font-medium">${escapeHtml(art.titre)}</span>`
          }
        </td>
        <td class="py-3 px-3 align-top text-xs font-mono muted-text whitespace-nowrap">
          ${escapeHtml(art.date || "—")}
        </td>
        <td class="py-3 px-3 align-top whitespace-nowrap">
          <span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-mono font-medium ${sentimentBadgeClass}">
            ${escapeHtml(sent)} (${(conf * 100).toFixed(0)}%)
          </span>
        </td>
        <td class="py-3 px-3 align-top text-right font-mono font-semibold whitespace-nowrap">
          ${score >= 0 ? "+" : ""}${score.toFixed(3)}
        </td>
      `;
      tbody.appendChild(tr);
    });
  }

  [filterSearch, filterCanal, filterSentiment].forEach((el) => {
    el.addEventListener("input", renderArticlesTable);
    el.addEventListener("change", renderArticlesTable);
  });

  // ---------- REPORT DOWNLOAD & COPY ----------
  downloadReportBtn.addEventListener("click", () => {
    if (!lastResult?.rapport_final) return;
    const slug = (lastResult.sujet || "rapport")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_");
    const blob = new Blob([lastResult.rapport_final], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `note_agenticcore_${slug}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  copyReportBtn.addEventListener("click", async () => {
    if (!lastResult?.rapport_final) return;
    try {
      await navigator.clipboard.writeText(lastResult.rapport_final);
      copyReportText.textContent = "Copié !";
      setTimeout(() => {
        copyReportText.textContent = "Copier Markdown";
      }, 1800);
    } catch (_) {
      copyReportText.textContent = "Erreur copie";
    }
  });

  // ---------- HISTORICAL MEMORY ----------
  async function loadHistory() {
    const historyList = document.getElementById("history-list");
    try {
      const res = await fetch(`${API_BASE}/api/history`);
      if (!res.ok) throw new Error("Erreur HTTP");
      const data = await res.json();
      const entries = Object.entries(data || {}).sort((a, b) =>
        String(b[1]?.date || "").localeCompare(String(a[1]?.date || ""))
      );

      if (entries.length === 0) {
        historyList.innerHTML = `
          <div class="text-xs muted-text py-8 text-center subcard rounded-xl border px-4">
            Aucune analyse enregistrée dans <code>memoire_historique.json</code> pour le moment.
          </div>`;
        return;
      }

      historyList.innerHTML = "";
      entries.forEach(([topic, item]) => {
        const stats = item?.stats || {};
        const gdeltAvg = stats["GDELT (Presse Mondiale)"]?.score_moyen;
        const newsAvg = stats["NewsAPI (Médias Majeurs)"]?.score_moyen;

        const card = document.createElement("div");
        card.className = "subcard rounded-xl p-3.5 border space-y-2";
        card.innerHTML = `
          <div class="flex items-center justify-between gap-2">
            <button type="button" class="history-replay font-bold text-sm capitalize hover:underline accent-text text-left cursor-pointer" data-topic="${escapeHtml(topic)}">
              ${escapeHtml(topic)}
            </button>
            <span class="text-[11px] font-mono muted-text">${escapeHtml(item?.date || "")}</span>
          </div>
          <div class="flex flex-wrap gap-2 text-[11px] font-mono">
            ${
              gdeltAvg !== undefined
                ? `<span class="px-2 py-0.5 rounded card-surface border">GDELT: ${gdeltAvg >= 0 ? "+" : ""}${Number(gdeltAvg).toFixed(3)}</span>`
                : ""
            }
            ${
              newsAvg !== undefined
                ? `<span class="px-2 py-0.5 rounded card-surface border">NewsAPI: ${newsAvg >= 0 ? "+" : ""}${Number(newsAvg).toFixed(3)}</span>`
                : ""
            }
          </div>
          <p class="text-xs muted-text leading-relaxed line-clamp-3">
            ${escapeHtml(item?.resume_divergence || "Aucun résumé enregistré.")}
          </p>
        `;
        historyList.appendChild(card);
      });

      historyList.querySelectorAll(".history-replay").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (analyzeBtn.disabled) return;
          sujetInput.value = btn.dataset.topic;
          sujetInput.scrollIntoView({ behavior: "smooth", block: "center" });
          sujetInput.focus();
        });
      });
    } catch (_) {
      historyList.innerHTML = `
        <div class="text-xs muted-text py-6 text-center subcard rounded-xl border px-3">
          Impossible de charger la mémoire historique (vérifiez que le serveur FastAPI est démarré).
        </div>`;
    }
  }

  refreshHistoryBtn.addEventListener("click", loadHistory);

  // Initial load
  checkApiHealth();
  loadHistory();
})();
