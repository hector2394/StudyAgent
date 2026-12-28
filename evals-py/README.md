# evals-py — harness de evals RAG en Python (+ Ragas)

Para reproducir el [experimento público de recuperación](../evals/public/README.md)
sin credenciales, ejecuta `uv run --frozen python -m evals_py.public.report`
desde este directorio. El evaluador privado que se describe a continuación
requiere una instancia de Supabase y acceso a los proveedores configurados.

Harness paralelo al de TypeScript (`../evals/`) que corre el **mismo pipeline**
(mismos RPC de Supabase, mismo dataset, mismo formato de salida) y añade métricas
**Ragas**. Es el componente Python del proyecto y la base del agente LangGraph del
Nivel 2. Motivación y decisiones en `../docs/adr/0002-evals-en-python-con-ragas.md`.

## Qué comparte con el harness TS

- Mismo formato de [casos JSONL](../evals/README.md#formato-del-dataset), validado con Pydantic.
- Mismos RPC: `match_chunks` / `match_chunks_hybrid` con los mismos argumentos
  que `../lib/ai/retrieval.ts`.
- Mismos embeddings: OpenAI `text-embedding-3-small` a 1536D (pega sobre el mismo
  índice HNSW).
- Mismo prompt RAG (port literal de `buildRagPrompt`) y mismas métricas de
  retrieval (recall@k, MRR, hit_rate@k).
- Mismo formato de salida: escribe en `../evals/results/<ts>_<mode>_<rerank>_<provider>_py.json`,
  compatible con `RunReport`, así que `npm run eval:compare` compara runs TS vs Py.

## Qué añade

- **4 métricas Ragas** como campos EXTRA (`aggregate.generation.avg_ragas_*` y por
  caso `generation.ragas_*`): `faithfulness`, `answer_relevancy`,
  `context_precision`, `context_recall`. Las dos de contexto miden retrieval por
  LLM sin etiquetar chunks a mano (usan `ground_truth_answer` como referencia).
- **Meta-evaluación "mi judge vs Ragas"**: el harness calcula TANTO el LLM-as-judge
  propio (mismos prompts que `../evals/judge.ts`) como las métricas Ragas sobre las
  mismas respuestas, para contrastar el juez casero con el de referencia.

## Decisiones y límites deliberados

- **Solo OpenAI en la generación (v1)**: el eje de proveedor (OpenAI vs Gemini) se
  compara con el harness TS (`AI_PROVIDER`). Ver ADR 0002.
- **El reranker `llm` NO se porta**: solo `none` y `cohere`. El eje "LLM reranker"
  se cubre con el harness TS.

## Setup

```bash
cd evals-py
uv sync              # crea .venv e instala deps (incluye grupo dev)
uv run pytest        # tests de paridad de métricas (no requieren red)
```

## Uso

Requiere `../.env.local` con `NEXT_PUBLIC_SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY` y `OPENAI_API_KEY` (se cargan automáticamente).

Mantén los casos privados fuera del repositorio. El ejemplo usa el mismo
archivo que el comando de TypeScript de la [guía](../evals/README.md#cómo-correrlo).
La ruta parte de `evals-py/`. Las llamadas al proveedor pueden generar cargos.

```bash
uv run --frozen python -m evals_py.runner --dataset ../../studyagent-private/cases.jsonl
```

Añade `--skip-ragas` para ejecutar solo las métricas propias. Si omites
`--dataset`, el comando lee `../evals/dataset.jsonl`, un archivo bajo
control de versiones. No guardes allí datos privados.

Los ejes `RAG_RETRIEVAL_MODE` y `RERANK_PROVIDER` se leen del entorno igual que en
el harness TS.

## Nota sobre la API de Ragas

Para comparar dos configuraciones, usa el mismo `uv.lock` y ejecuta
`uv sync --frozen` antes de medirlas. Si tienes resultados de Ragas 0.2.15,
vuelve a medir la referencia con 0.4.4. El campo `answer_relevancy` conserva
el nombre, pero cambia el cálculo.

Ragas genera tres preguntas a partir de la respuesta y marca en cada muestra
si la respuesta es evasiva (`noncommittal`). En 0.2.15 bastaba una marca para
anular la puntuación. En 0.4.4 hacen falta las tres. Con vectores idénticos y
una marca, el mismo ejemplo pasa de 0 a 1 sin cambiar la respuesta. La
[prueba sin red](tests/test_ragas_compatibility.py) cubre los cuatro casos.

Con el juez predeterminado, el adaptador conserva la temperatura de
`1e-8` y pide las tres muestras por separado. Así cada métrica conserva
sus parámetros aunque varias se ejecuten a la vez. Otros modelos pueden
tener restricciones de temperatura distintas.

Ragas cambia de API entre minors. `ragas_eval.py` hace imports defensivos y tolera
nombres de métrica alternativos, pero antes de fijar versiones conviene verificar
la API instalada (`evaluate()`, `EvaluationDataset`, `SingleTurnSample`). Si Ragas
no está disponible o falla, el runner continúa sin esas métricas.

## Sesgos del dataset sintético

Ver `../evals/README.md`. El generador (`evals_py/synthesize.py`) produce preguntas
parafraseadas para reducir el solape léxico pregunta↔chunk, pero un dataset
sintético sigue siendo más fácil que preguntas reales de usuario: interpreta los
números absolutos con cautela y fíjate sobre todo en los **deltas** entre
configuraciones.
