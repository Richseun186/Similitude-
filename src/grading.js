'use strict';

/**
 * Nigerian (WAEC / NECO) grading scale used by senior and junior secondary schools.
 * Total is out of 100: Continuous Assessment (CA1 + CA2, max 40) + Examination (max 60).
 */

const GRADE_BANDS = [
  { min: 75, grade: 'A1', remark: 'Excellent' },
  { min: 70, grade: 'B2', remark: 'Very Good' },
  { min: 65, grade: 'B3', remark: 'Good' },
  { min: 60, grade: 'C4', remark: 'Credit' },
  { min: 55, grade: 'C5', remark: 'Credit' },
  { min: 50, grade: 'C6', remark: 'Credit' },
  { min: 45, grade: 'D7', remark: 'Pass' },
  { min: 40, grade: 'E8', remark: 'Pass' },
  { min: 0, grade: 'F9', remark: 'Fail' },
];

/** Maximum obtainable marks per component. */
const SCORE_MAX = { ca1: 20, ca2: 20, exam: 60 };

function gradeFor(total) {
  const score = Number(total) || 0;
  const band = GRADE_BANDS.find((b) => score >= b.min) || GRADE_BANDS[GRADE_BANDS.length - 1];
  return { grade: band.grade, remark: band.remark };
}

/** Clamp a component score to [0, max]. */
function clampScore(value, key) {
  const max = SCORE_MAX[key] ?? 100;
  const n = Number(value);
  if (Number.isNaN(n)) return 0;
  return Math.max(0, Math.min(max, n));
}

/** Compute total + grade from raw components. */
function computeResult({ ca1, ca2, exam }) {
  const total = clampScore(ca1, 'ca1') + clampScore(ca2, 'ca2') + clampScore(exam, 'exam');
  const { grade, remark } = gradeFor(total);
  return { ca1: clampScore(ca1, 'ca1'), ca2: clampScore(ca2, 'ca2'), exam: clampScore(exam, 'exam'), total, grade, remark };
}

/**
 * Assign competition-style positions to a list of { total } items.
 * Ties share the same position (e.g. 1, 2, 2, 4).
 */
function assignPositions(rows) {
  const sorted = [...rows].sort((a, b) => (b.total || 0) - (a.total || 0));
  let position = 0;
  let prev = null;
  sorted.forEach((row, index) => {
    if (prev === null || row.total !== prev) position = index + 1;
    row.position = position;
    prev = row.total;
  });
  return sorted;
}

module.exports = { GRADE_BANDS, SCORE_MAX, gradeFor, computeResult, assignPositions, clampScore };
