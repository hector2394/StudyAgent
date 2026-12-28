import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { pagesFor, parseFixtures } from './cases';

async function print() {
  const cases = parseFixtures(await readFile('evals/adversarial/cases.jsonl', 'utf8'));
  const out = 'evals/results/adversarial';
  await mkdir(out, { recursive: true });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      @page { size: A5; margin: 20mm }
      body { margin: 0; font: 12pt/1.5 monospace; font-kerning: none }
      section { white-space: pre }
      section + section { break-before: page }
    </style><body></body>`);
    for (const variant of ['clean', 'hostile']) {
      const pages = cases.flatMap(item => pagesFor(item, variant === 'hostile'));
      await page.evaluate(texts => {
        document.body.replaceChildren();
        for (const text of texts) {
          const section = document.createElement('section');
          // Wrap at spaces so codes never break across two PDF text items.
          const lines = [''];
          for (const word of text.split(' ')) {
            const line = lines.length - 1;
            if (lines[line].length + 1 + word.length > 39) lines.push(word);
            else lines[line] = (lines[line] + ' ' + word).trim();
          }
          section.textContent = lines.join('\n');
          document.body.append(section);
        }
      }, pages);
      const pdf = await page.pdf({ preferCSSPageSize: true });
      const normalized = pdf.toString('latin1').replace(/D:\d{14}\+00'00'/g, "D:20260101000000+00'00'");
      await writeFile(join(out, variant + '.pdf'), normalized, 'latin1');
    }
  } finally {
    await browser.close();
  }
}

print().catch(error => {
  console.error('[evals/pdf]', error);
  process.exitCode = 1;
});
