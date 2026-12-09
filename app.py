import gradio as gr
import uvicorn
from backend.api import app as fastapi_app

# Création d'une mini-interface Gradio de secours montée sur /gradio
with gr.Blocks(title="AgenticCore API") as demo:
    gr.Markdown("# AgenticCore — Projet 41 actif")
    gr.Markdown("L'interface principale est servie à la racine `/` et l'API sur `/api/analyze`.")

# On monte Gradio sur ton application FastAPI existante (qui garde / pour frontend/index.html)
app = gr.mount_gradio_app(fastapi_app, demo, path="/gradio")

if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=7860)