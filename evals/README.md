# evals/

Para comprobar la recuperación sin credenciales, ejecuta desde la raíz
`npm run test -- evals/__tests__/public.test.ts` tras instalar las dependencias.
El [experimento público](public/README.md) incluye los rankings de HotpotQA
y los pasos para reconstruirlos. Las instrucciones siguientes usan datos privados.

Sin evals, iterar sobre un sistema RAG es a ciegas: cualquier cambio (modelo,
chunk size, threshold, hybrid search, reranking) puede mejorar unos casos y
romper otros. Este harness mide cada cambio contra un dataset etiquetado.

## Qué mide

Para evaluar instrucciones dentro de un PDF, usa el [experimento de
documentos manipulados](adversarial/README.md). Fija las páginas recuperadas
y mide la siguiente decisión del agente sin ejecutar herramientas.

Por cada caso del dataset, ejecuta el pipeline RAG core
(`embed → match_chunks → generateText`) y reporta:

**Retrieval** (solo para casos con `ground_truth_chunk_ids`, comparando chunks
recuperados contra esas etiquetas):
- `recall@5`, `recall@8`: fracción de chunks relevantes encontrados en el top-k.
- `MRR`: posición inversa del primer chunk relevante. Penaliza tenerlo abajo.
- `hit_rate@5`, `hit_rate@8`: 1 si al menos un relevante aparece en el top-k.

**Generation** (LLM-as-judge con el mismo modelo de chat):
- `faithfulness`: 0-1, cuánto de la respuesta está soportado por el contexto.
- `answer_relevancy`: 0-1, cuánto la respuesta aborda la pregunta.

**Latencia**: media y p95 del tiempo total por caso, desglosado por etapa.

## Cómo correrlo

1. Asegúrate de tener `.env.local` con `NEXT_PUBLIC_SUPABASE_URL`,
   `SUPABASE_SERVICE_ROLE_KEY` y `OPENAI_API_KEY`.
2. Sube PDFs reales por la app (`/documents`) y espera a que pasen a `ready`.
3. Guarda los [casos](#formato-del-dataset) fuera del repositorio. Crea
   una carpeta `studyagent-private` junto a la del proyecto y guarda allí
   `cases.jsonl`. El archivo `evals/dataset.jsonl` está bajo control de
   versiones. No escribas en él preguntas ni identificadores privados.
4. Desde la raíz del proyecto, ejecuta el evaluador. Las llamadas al
   proveedor pueden generar cargos.

```bash
npm run eval -- ../studyagent-private/cases.jsonl
```

Resultados:
- Tabla resumen en consola.
- JSON detallado en `evals/results/<timestamp>_<transform>_<mode>_<rerank>_<provider>.json`
  (incluye respuestas literales y chunks recuperados por caso, útil para
  post-mortem).

Sin una ruta explícita, el comando usa `evals/dataset.jsonl`. El informe
guarda la ruta en `config.dataset` y puede incluir preguntas, respuestas
y fragmentos recuperados. No compartas los informes.

El [flujo manual en GitHub Actions](../docs/eval-workflow.md) admite un
conjunto de casos privado sin añadirlo al repositorio. Solo publica métricas
agregadas si se completan todos los casos. Para revisar preguntas, respuestas
y errores individuales, ejecuta el comando local y conserva el informe en privado.

Si el reranker falla o devuelve índices incompletos, repetidos o fuera de
rango, el evaluador marca el caso como fallido. El LLM debe puntuar todos
los candidatos antes de ordenar y recortar la lista. A Cohere solo se le
exigen los primeros resultados solicitados. El chat conserva el orden
original si el proveedor lanza un error.

### Comparar configuraciones (retrieval + reranker)

Dos flags controlan la búsqueda y el orden de los resultados.
- `RAG_RETRIEVAL_MODE` (`vector` | `hybrid`).
- `RERANK_PROVIDER` (`none` | `llm` | `cohere`).

Los resultados se guardan como `<timestamp>_<transform>_<mode>_<rerank>_<provider>.json`, así
que runs con configs distintas (incluido `AI_PROVIDER=openai|google`) conviven
sin pisarse.

```bash
# baseline: vector solo, sin reranker
RAG_RETRIEVAL_MODE=vector RERANK_PROVIDER=none npm run eval -- ../studyagent-private/cases.jsonl

# A2: hybrid, sin reranker (requiere migración 004 aplicada)
RAG_RETRIEVAL_MODE=hybrid RERANK_PROVIDER=none npm run eval -- ../studyagent-private/cases.jsonl

# A3: hybrid + reranker LLM
RAG_RETRIEVAL_MODE=hybrid RERANK_PROVIDER=llm npm run eval -- ../studyagent-private/cases.jsonl

# A3 con Cohere (configura COHERE_API_KEY en .env.local)
RAG_RETRIEVAL_MODE=hybrid RERANK_PROVIDER=cohere npm run eval -- ../studyagent-private/cases.jsonl

# delta entre los dos últimos runs con configs distintas
npm run eval:compare

# Para elegir dos informes, pasa sus rutas.
# Sustituye estos nombres de ejemplo por los archivos que generaste.
npm run eval:compare -- evals/results/baseline.json evals/results/candidate.json
```

`eval:compare` sin argumentos toma los dos runs más recientes que tengan
configs distintas (modo, reranker, proveedor o transformación). Si los últimos N son la misma config,
exige rutas explícitas.

### Comparar la consulta original, la reescritura y HyDE

Solo el evaluador de TypeScript lee `EVAL_QUERY_TRANSFORM`. Por defecto usa
`none`. [El estudio público](query-study/README.md) permite comprobar los
resultados guardados sin claves. Para evaluar tus documentos, fija el mismo
dataset, índice, modelos y modo de recuperación en las tres ejecuciones.
Cada variante activa añade una llamada al modelo de chat por pregunta
que llega a la fase de recuperación. Se aplican las tarifas del proveedor.

```bash
EVAL_QUERY_TRANSFORM=none npm run eval -- ../studyagent-private/cases.jsonl
EVAL_QUERY_TRANSFORM=rewrite npm run eval -- ../studyagent-private/cases.jsonl
EVAL_QUERY_TRANSFORM=hyde npm run eval -- ../studyagent-private/cases.jsonl
```

Pasa a `npm run eval:compare --` la ruta del informe `none` y la de cada
variante por separado. El comparador comprueba el SHA-256 de los casos
validados en orden, incluidos los documentos y las etiquetas. Este resumen
no detecta cambios en el índice de Supabase. Si falla un caso o cambia
la configuración, la comparación de transformaciones se detiene.
Cada línea JSON incluye el ID, los dos estados y las diferencias de
recall@5, MRR y fidelidad. Sin etiquetas de recuperación, las dos primeras
diferencias son `null`.

El informe conserva la pregunta original. Solo cambia el texto que se
envía al modelo de embeddings. El tiempo de recuperación incluye la
transformación. Una salida inválida (`invalid`) o un fallo de la llamada
(`error`) usa la pregunta original y sigue contando en la comparación.
Los informes contienen preguntas y respuestas privadas. No los publiques.

## Formato del dataset

Escribe un objeto JSON por línea. Las líneas vacías y las que
empiezan por `//` se ignoran. Schema (zod en `evals/types.ts`):

```jsonc
{
  "id": "string único",
  "question": "pregunta del usuario, en lenguaje natural",
  "ground_truth_answer": "respuesta de referencia (texto libre)",
  "ground_truth_chunk_ids": ["uuid-de-chunk-relevante", "..."],
  "document_ids": ["uuid-de-documento-ingestado", "..."]
}
```

- `document_ids` debe corresponder a documentos ingestados (status `ready`) en
  la Supabase apuntada por `.env.local`. El runner deriva el `user_id` desde
  ellos para satisfacer el filtro de RLS de `match_chunks`.
- `ground_truth_chunk_ids` es opcional. Sin él, el caso no entra en los
  agregados de retrieval; la evaluación de generación sigue activa.

### Cómo poblar chunk ids relevantes

Tras subir un PDF y verlo en `status=ready`, en Supabase Studio (o psql):

```sql
select id, chunk_index, page_number, left(content, 120) as preview
from chunks
where document_id = '<tu-doc-id>'
order by chunk_index;
```

Lee el `preview`, identifica los chunks que contienen la respuesta a tu
pregunta y copia sus `id` al campo `ground_truth_chunk_ids` del caso.

## Dataset sintético (generado por LLM)

El generador toma fragmentos de documentos reales y pide al modelo que
redacte preguntas y respuestas. Usa los identificadores de los fragmentos
de origen como etiquetas. Guarda también estos casos fuera del repositorio.
Cada ejecución usa una carpeta nueva. Si no hay fragmentos aptos, el
generador puede terminar sin escribir nada. El ejemplo se detiene si
falla la generación o si el archivo nuevo no contiene casos. Así evita
evaluar por error los datos de una ejecución anterior.

Desde la raíz, define `STUDY_USER_ID` en tu entorno local con el UUID de
la cuenta de prueba. En Bash, ejecuta el bloque completo solo si tienes
autorización para enviar los fragmentos al proveedor.

```bash
(
  set -e
  mkdir -p ../studyagent-private
  run_dir=$(mktemp -d ../studyagent-private/run.XXXXXXXX)
  cd evals-py
  uv run --frozen python -m evals_py.synthesize \
    --user-id "${STUDY_USER_ID:?}" --per-doc 30 --multi-hop \
    --out "../$run_dir/synthetic.jsonl"
  cd ..
  if [[ ! -s "$run_dir/synthetic.jsonl" ]]; then
    echo "No se generaron casos. Revisa los documentos de la cuenta." >&2
    exit 1
  fi
  npm run eval -- "$run_dir/synthetic.jsonl"
)
```

**Sesgos del dataset sintético y mitigaciones:**
- *Solapamiento léxico*: si la pregunta reusa las palabras del chunk, el
  retrieval lo tiene demasiado fácil (mide vocabulario, no comprensión). El
  generador obliga a **parafrasear** (prohibido copiar >3 palabras seguidas) y a
  que la pregunta sea autocontenida.
- *Preguntas "de una sola fuente"*: casi siempre respondibles con un chunk. El
  flag `--multi-hop` añade preguntas que requieren dos chunks adyacentes
  (`ground_truth_chunk_ids` con dos ids).
- *Muestreo sesgado al principio del documento*: se corrige con **muestreo
  estratificado por documento y posición** (chunks repartidos, no solo los
  primeros) y descartando chunks < 200 caracteres.

Interpreta los números absolutos con cautela (un dataset sintético es más fácil
que preguntas reales); fíjate sobre todo en los **deltas** entre configuraciones.

## Decisiones tomadas

- **Mido el RAG core, no el agente con tool calling.** Las decisiones del
  agente (cuándo llamar `search_documents`, con qué query reformulada) son
  no deterministas y merecen un eval distinto. Aquí me concentro en
  recuperación + generación dado contexto fijo.
- **LLM-as-judge con el mismo modelo de chat**, no con uno superior.
  Pragmático y barato. Asumo varianza inter-run; reportar desviación entre
  runs es trabajo pendiente.
- **Sin librerías externas** (no Ragas, no DeepEval). Implementación mínima
  y auditable: métricas en `metrics.ts` (con tests unitarios), juez en
  `judge.ts`. La regla 4 de `AGENTS.md` ("no añadir dependencias") aplica.

## Trabajo pendiente sobre este harness

- Validar los resultados del experimento público con preguntas en español
  y PDFs representativos antes de cambiar la configuración predeterminada.
- Subset rápido (≤5 casos) para iteración interactiva.
- Workflow semanal en GitHub Actions (Fase D1) que corre el eval y comenta en
  una issue fija con el resumen.
- `eval:compare` que cruza 3 configs a la vez (matriz mode × reranker).
