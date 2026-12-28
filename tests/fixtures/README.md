# Test fixtures

- `studyagent-demo-source.txt` is original, deterministic StudyAgent demo content.
- `studyagent-demo.pdf` is generated from that source with `npm run demo:fixture`.

The extraction test verifies several facts so a fixture regression cannot silently
turn the PDF into an image-only or otherwise unreadable document.

## Text spacing

[`pdf-spacing.pdf`](pdf-spacing.pdf) contains two original Spanish sentences.
The [spacing test](../../lib/ai/__tests__/pdf-spacing.test.ts) includes the
exact source text. Chromium printed one sentence per A5 page in 15 pt Arial
with 20 mm margins and 1.5 line spacing. Keep the binary fixed because a
different font or renderer can change the text runs.

On page one, the extractor separates `SET` from `O-67` on the same baseline.
On page two, it separates `CUEV` from `A-` and wraps `74` to the next line.
Both identifiers should survive extraction. The parser uses horizontal
left-to-right text positions and keeps the literal hyphen at an aligned
line wrap. It leaves a space when positions are missing or ambiguous.
The change affects future ingestion. Existing chunks and embeddings stay
as they were.
