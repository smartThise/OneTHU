import assert from 'node:assert/strict';
import {
  buildOhCourseAdvicePrompt,
  generatePlanCombinations,
  parsePlanTimeSlots,
  solveStageCombinations,
} from '../apps/desktop/src/lib/xkPlanCombo.ts';

const planItems = [
  { code: '10421055', name: '微积分A(2)', credits: 5, attr: '必修' },
  { code: '30240184', name: '数据结构', credits: 4, attr: '必修' },
  { code: '20240013', name: '离散数学', credits: 3, attr: '限选' },
  { code: '00690212', name: '写作与沟通', credits: 2, attr: '限选' },
];

const offeringsByCode = new Map([
  ['10421055', [
    { code: '10421055', seq: '01', name: '微积分A(2)', teacher: '张老师', time: '1-1(全周),3-1(全周)', note: '', credits: 5, flag: 'bx', remaining: 18, capacity: 120, prob: 0.95, available: true },
    { code: '10421055', seq: '02', name: '微积分A(2)', teacher: '李老师', time: '1-2(全周),3-2(全周)', note: '', credits: 5, flag: 'bx', remaining: 6, capacity: 120, prob: 0.55, available: true },
  ]],
  ['30240184', [
    { code: '30240184', seq: '01', name: '数据结构', teacher: '王老师', time: '2-1(全周),4-2(全周)', note: '', credits: 4, flag: 'bx', remaining: 2, capacity: 80, prob: 0.35, available: true },
    { code: '30240184', seq: '02', name: '数据结构', teacher: '赵老师', time: '2-3(全周),4-3(全周)', note: '', credits: 4, flag: 'bx', remaining: 25, capacity: 80, prob: 0.92, available: true },
  ]],
  ['20240013', [
    { code: '20240013', seq: '01', name: '离散数学', teacher: '周老师', time: '2-3(全周)', note: '', credits: 3, flag: 'xx', remaining: 15, capacity: 60, prob: 0.88, available: true },
    { code: '20240013', seq: '02', name: '离散数学', teacher: '陈老师', time: '5-2(全周)', note: '', credits: 3, flag: 'xx', remaining: 30, capacity: 60, prob: 0.96, available: true },
  ]],
  ['00690212', [
    { code: '00690212', seq: '01', name: '写作与沟通', teacher: '孙老师', time: '1-2(全周)', note: '', credits: 2, flag: 'xx', remaining: 5, capacity: 25, prob: 0.62, available: true },
    { code: '00690212', seq: '02', name: '写作与沟通', teacher: '吴老师', time: '4-6(全周)', note: '', credits: 2, flag: 'xx', remaining: 12, capacity: 25, prob: 0.9, available: true },
  ]],
]);

const locked = [{ day: 3, slot: 4 }];

// 1. Legacy plan combination generator still produces conflict-free combinations
const solutions = generatePlanCombinations(planItems, offeringsByCode, locked, { maxAddCredits: 16 });
assert.ok(solutions.length >= 2, 'Expected multiple distinct combinations');
for (const sol of solutions) {
  assert.ok(sol.addedCredits <= 16);
  const seenSlots = new Set(locked.map((s) => `${s.day}-${s.slot}`));
  const seenCodes = new Set();
  for (const c of sol.courses) {
    assert.ok(!seenCodes.has(c.code));
    seenCodes.add(c.code);
    for (const sl of parsePlanTimeSlots(c.time)) {
      const key = `${sl.day}-${sl.slot}`;
      assert.ok(!seenSlots.has(key));
      seenSlots.add(key);
    }
  }
}

// 2. Stage-box mechanical constraint solver
const stagePool = [...offeringsByCode.values()].flat();

// 2a. Mutually exclusive sections per course + pinned required + avoid early + Friday free
const res1 = solveStageCombinations(stagePool, locked, {
  requiredCodes: ['10421055', '30240184'],
  maxAddCredits: 14,
  avoidEarly: true,
  freeWeekdays: [5],
  objective: 'balanced',
  topK: 4,
});
assert.equal(res1.diagnostics.length, 0, 'Expected feasible stage solutions');
assert.ok(res1.solutions.length >= 1, 'Expected at least 1 solution');
for (const sol of res1.solutions) {
  assert.ok(sol.addedCredits <= 14, 'Respects maxAddCredits');
  assert.equal(sol.earlySessions, 0, 'Respects avoidEarly');
  assert.ok(sol.freeWeekdays.includes(5), 'Respects Friday free');
  const codes = sol.courses.map((c) => c.code);
  assert.equal(new Set(codes).size, codes.length, 'At most 1 section per course code');
  assert.ok(codes.includes('10421055') && codes.includes('30240184'), 'Includes all pinned courses');
  const seen = new Set(locked.map((s) => `${s.day}-${s.slot}`));
  for (const c of sol.courses) {
    for (const sl of parsePlanTimeSlots(c.time)) {
      const k = `${sl.day}-${sl.slot}`;
      assert.ok(!seen.has(k), `Conflict in stage combo on ${k}`);
      seen.add(k);
    }
  }
}

// 2b. Over-constrained pinned course produces actionable pinned_filtered diagnostic
const res2 = solveStageCombinations(stagePool, locked, {
  requiredCodes: ['10421055'],
  freeWeekdays: [1], // both sections of 10421055 meet on Monday
});
assert.equal(res2.solutions.length, 0);
assert.equal(res2.diagnostics[0]?.reason, 'pinned_filtered');
assert.deepEqual(res2.diagnostics[0]?.codes, ['10421055']);

// 2c. Pinned mutual conflict produces pinned_conflict diagnostic
const conflictPool = [
  { code: 'A001', seq: '01', name: '课程A', teacher: '甲', time: '2-2(全周)', note: '', credits: 3, flag: 'bx', remaining: 5, capacity: 30, prob: 0.9, available: true },
  { code: 'B001', seq: '01', name: '课程B', teacher: '乙', time: '2-2(全周)', note: '', credits: 3, flag: 'bx', remaining: 5, capacity: 30, prob: 0.9, available: true },
];
const res3 = solveStageCombinations(conflictPool, [], { requiredCodes: ['A001', 'B001'] });
assert.equal(res3.solutions.length, 0);
assert.equal(res3.diagnostics[0]?.reason, 'pinned_conflict');

// 2d. OH course advice prompt includes structured sections & constraints
const prompt = buildOhCourseAdvicePrompt({
  semester: '2026-2027-1',
  isQueuePhase: false,
  selected: [{ code: '00000001', seq: '01', name: '体育(1)', teacher: '体老师', time: '3-4(全周)', credits: 1 }],
  stageCandidates: stagePool,
  requiredCodes: ['10421055'],
  constraints: { avoidEarly: true, freeWeekdays: [5], maxAddCredits: 14, objective: 'safe' },
  topSolutions: res1.solutions,
  userNote: '希望周五去实验室',
});
assert.ok(prompt.includes('[必选] 微积分A(2)'));
assert.ok(prompt.includes('不要早八'));
assert.ok(prompt.includes('留空 周五'));
assert.ok(prompt.includes('希望周五去实验室'));
assert.ok(prompt.includes('方案#1'));

console.log(`xkPlanCombo tests passed (${res1.solutions.length} stage combos + diagnostics + OH prompt verified)`);
