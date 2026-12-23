import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const catalog = JSON.parse(readFileSync(join(root, 'seed', 'catalog.json'), 'utf8'));
const quote = value => `'${String(value).replaceAll("'", "''")}'`;

const examIds = new Set(catalog.exams.map(exam => exam.id));
const questionIds = new Set();
for (const question of catalog.questions) {
  if (!examIds.has(question.examId)) throw new Error(`unknown exam ${question.examId}`);
  if (questionIds.has(question.id)) throw new Error(`duplicate question ${question.id}`);
  questionIds.add(question.id);
  if (!Array.isArray(question.options) || question.options.length !== 4) throw new Error(`question ${question.id} needs 4 options`);
  if (!Number.isInteger(question.answer) || question.answer < 0 || question.answer > 3) throw new Error(`question ${question.id} has invalid answer`);
}

const lines = ['-- Generated from seed/catalog.json by scripts/build-seed.mjs. Do not edit by hand.', 'BEGIN TRANSACTION;'];
for (const exam of catalog.exams) {
  lines.push(`INSERT OR REPLACE INTO exams (id, name, category, description, accent) VALUES (${[exam.id, exam.name, exam.category, exam.description, exam.accent].map(quote).join(', ')});`);
}
for (const question of catalog.questions) {
  const values = [
    question.id,
    question.examId,
    question.topic,
    question.difficulty,
    question.prompt,
    JSON.stringify(question.options),
    question.answer,
    question.explanation,
    question.hint,
    JSON.stringify(question.tags || [])
  ];
  lines.push(`INSERT OR REPLACE INTO questions (id, exam_id, topic, difficulty, prompt, options, answer, explanation, hint, tags) VALUES (${values.map((value, index) => index === 3 || index === 6 ? String(value) : quote(value)).join(', ')});`);
}
lines.push('COMMIT;', '');
writeFileSync(join(root, 'migrations', '0002_seed.sql'), lines.join('\n'));
console.log(`Seeded ${catalog.exams.length} exams and ${catalog.questions.length} questions.`);
