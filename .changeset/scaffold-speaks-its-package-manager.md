---
"create-loopzero": patch
---

The generated README uses the package manager the project was installed with (`npm run dev` under npm), and `pnpm-workspace.yaml` is written only for pnpm. The package README shows the `src/` layout the scaffold writes, and both READMEs and `.env.example` show how to try the app at no cost with a free OpenRouter account and `LLM_MODEL=openrouter/openrouter/free`. (#66, #68)
