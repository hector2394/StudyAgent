# Two-minute demo

[Download the walkthrough](media/aurora.mp4?raw=true) (MP4, 1:49, 1 MB).
The app is in Spanish. The silent video adds English captions below the
screen captures. The timings are edited for reading.

## Follow the evidence

| Time | View | What to check |
| --- | --- | --- |
| 0:00 | [Login](media/login.png) | The session starts with a new test account. |
| 0:06 | [Documents](media/ready.png) | The worker processes one page of the [sample PDF](../tests/fixtures/studyagent-demo.pdf). Its status changes from `pending` to `ready`. |
| 0:24 | [Question and citation](media/answer.png) | When should you review a difficult card? The answer cites page 1. |
| 0:51 | [Source text](../tests/fixtures/studyagent-demo-source.txt) | The last paragraph says one, three and seven days. The video shows the text area of the PDF returned by the citation. |
| 1:06 | [Flashcards](media/flashcards.png) | The two cards cover the study steps and the 25-minute session. |
| 1:26 | [Reloaded conversation](media/reload.png) | The first answer still links to the PDF. The second request and its cards are saved in the same thread. |
| 1:38 | [Offline replay](media/replay.png) | The final screen summarizes a separate retrieval benchmark on HotpotQA. It does not score this conversation. |

### How the answer was found

The question was “¿Cuándo se repasa una ficha difícil según el método
Aurora? Busca en todos mis apuntes y cita la página.” The vector search
returned zero matches above 0.5. The
[lexical fallback](https://github.com/hector2394/StudyAgent/blob/7c9b76e21fd1ede5a68119e89954badfaac258fc/lib/ai/tools.ts#L350-L374)
returned one passage. The page link opened an authenticated PDF response
that matched the uploaded file byte for byte.

The follow-up was “Crea dos fichas breves de repaso en español sobre el
método Aurora.” The model called `generate_flashcards`. You can check
the cards against the first two paragraphs of the same handout.

### Recording setup

- [App revision](https://github.com/hector2394/StudyAgent/tree/7c9b76e21fd1ede5a68119e89954badfaac258fc)
  with page links and saved sources, a production build on localhost,
  Chromium and a disposable Supabase instance. The worker ran once.
- A capture-only adapter routed model requests to local Qwen3-4B-Instruct-2507
  Q4_K_M and all-MiniLM-L6-v2. Only this empty test collection used
  zero-padded local embeddings. The app's normal providers are different.
  The adapter is outside the product. Tool choices and wording vary.
  In an earlier run the local model answered a different question without
  searching. This session illustrates one successful path.
- The last screen uses the JSON output from the
  [benchmark revision](https://github.com/hector2394/StudyAgent/tree/4a6a2d67d2e87a79db9a3863432836f0deb5419b/evals/public).
  After reranking, 254 of 256 questions had at least one labeled source in
  the first five results. Only 160 had both. The same candidates in
  vector order covered both for 121. To replay from that revision, run

  ```bash
  cd evals-py
  uv run --frozen python -m evals_py.public.report
  ```

## Prepare safely

Use a dedicated demo account and the committed original fixture, generated with `npm run demo:fixture`. Never demonstrate private, personal, copyrighted, or regulated documents. Confirm the worker endpoint and `CRON_SECRET` are configured, ingest the fixture once, and keep an empty conversation ready.

## Timed script

Use the script for the checked-out version. The recording above identifies
the revisions that support its page links and public benchmark.

- **0:00–0:15 — Login:** sign in and note that each user's document access is isolated with Supabase RLS.
- **0:15–0:35 — Upload:** upload the StudyAgent demo PDF and show its status become ready after ingestion.
- **0:35–1:05 — Ask:** ask a factual question whose answer is explicitly present in the fixture.
- **1:05–1:20 — Cite.** Open a numbered source in a new tab. Compare the answer with the cited page in the private PDF, then return to the chat.
- **1:20–1:40 — Study tool:** request a quiz or flashcards grounded in the same document.
- **1:40–1:50 — Persistence:** reload or reopen the conversation and show that messages persist.
- **1:50–2:00 — Evals.** Open [the public experiment](../evals/public/README.md) and show how the first hit can hide a missing second source. The experiment uses HotpotQA, separate from the demo PDF.

CTA: “Try it, tell me what breaks, and open an issue if you find something useful to improve.”

## Screenshot shot list

Capture login, documents with a ready fixture, a grounded answer with citation, a quiz or flashcard result, persisted conversation history, and a sanitized evaluation command. Crop browser and terminal chrome that might reveal usernames, paths, keys, IDs, or unrelated files.

## Refresh the recording

1. Follow [local setup](setup.md) with an isolated account. The standard
   setup uses external providers and can incur charges. Use an empty queue
   and the committed fixture. Keep account creation and sign-in off camera.
2. Capture the empty login form, then the signed-in flow above in a
   1256 × 800 browser viewport. Wait for the worker and both tool calls
   to finish. Open the source, compare the cited fact with the PDF and
   reload the thread before the final product shot.
3. Save the six PNGs using the linked filenames. The last is a summary
   of the replay command and its output. Recheck the counts from the
   pinned experiment. Update the revisions, prompts and captions if the
   run changes. Only describe a retrieval path you verified.
4. Hold the reviewed stills for reading and add a separate 112-pixel
   caption band below them. Export `media/aurora.mp4` as H.264, 2 fps,
   YUV 4:2:0, no audio, with fast start. Keep a text equivalent in the
   table above. Inspect the final file and its metadata before committing.

## Video checklist

Record at readable resolution, keep the final edit under two minutes, remove idle time, avoid cursor jitter, verify no secrets or personal data appear frame-by-frame, add concise captions, and show only behavior that exists. Do not fabricate scores, deployment URLs, or product states.

