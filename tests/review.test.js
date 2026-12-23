import test from 'node:test';
import assert from 'node:assert/strict';
import { createReviewModel } from '../src/review.ts';
import { DIFF_VERSION, groups, sections } from '../src/sample-data.ts';

const { createReview, reduceReview, getVisibleSections, getProgress, getActiveSection } = createReviewModel({ version: DIFF_VERSION, groups, sections });

// These tests protect the reviewer's progress and the completeness of the diff.
test('a behavior can be followed from pipeline to UI, tests, and docs without marking unseen code reviewed', () => {
  let state = createReview();
  state = reduceReview(state, { type: 'group', id: 'failure-status' });
  const roles = [getActiveSection(state).role];
  for (let i = 0; i < 3; i++) {
    state = reduceReview(state, { type: 'next' });
    roles.push(getActiveSection(state).role);
  }
  assert.deepEqual(roles, ['Pipeline', 'UI', 'Tests', 'Docs']);
  assert.equal(getProgress(state).reviewed, 0);
});

test('review decisions are idempotent and scoped to one hunk even in a shared file', () => {
  const decide = (state, reviewed) => reduceReview(state, { type: 'set-reviewed', id: 'status-ui', reviewed });
  const reviewed = decide(createReview(), true);
  assert.equal(decide(reviewed, true), reviewed);
  assert.deepEqual(reviewed.reviewed, ['status-ui']);
  assert.equal(getProgress(reviewed, 'failure-status').reviewed, 1);
  assert.equal(getProgress(reviewed, 'retry-runs').reviewed, 0);
  const pending = decide(reviewed, false);
  assert.equal(decide(pending, false), pending);
  assert.deepEqual(pending.reviewed, []);
});

test('ungrouped changes stay discoverable even after every guided behavior has been reviewed', () => {
  let state = createReview();
  for (const id of ['status-pipeline', 'status-ui', 'status-tests', 'status-docs', 'retry-pipeline', 'retry-ui', 'retry-tests', 'setup-docs']) {
    state = reduceReview(state, { type: 'set-reviewed', id, reviewed: true });
  }
  state = reduceReview(state, { type: 'view', view: 'ungrouped' });
  assert.deepEqual(getVisibleSections(state).map(section => section.id), ['ungrouped-config', 'ungrouped-readme']);
  assert.deepEqual(getProgress(state), { reviewed: 8, total: 10, percent: 80 });
});

test('search finds code across behaviors and review filters exclude the opposite status', () => {
  let state = createReview();
  state = reduceReview(state, { type: 'set-reviewed', id: 'status-ui', reviewed: true });
  state = reduceReview(state, { type: 'search', query: 'StatusBadge' });
  assert.deepEqual(getVisibleSections(state).map(section => section.id), ['status-ui']);
  state = reduceReview(state, { type: 'filter', filter: 'unreviewed' });
  assert.equal(getVisibleSections(state).length, 0);
  assert.equal(getActiveSection(state), undefined);
  state = reduceReview(state, { type: 'search', query: '' });
  state = reduceReview(state, { type: 'view', view: 'all' });
  assert.equal(getVisibleSections(state).length, 9);
});

test('notes, checklists, theme, and review progress survive serialization without completing other sections', () => {
  let state = createReview();
  state = reduceReview(state, { type: 'note', id: 'status-ui', text: 'Check the failed-state color contrast.' });
  state = reduceReview(state, { type: 'check', id: 'status-ui', index: 0 });
  state = reduceReview(state, { type: 'set-reviewed', id: 'status-ui', reviewed: true });
  state = { ...state, theme: 'dark' };
  const restored = createReview(JSON.parse(JSON.stringify(state)));
  assert.equal(restored.notes['status-ui'], 'Check the failed-state color contrast.');
  assert.deepEqual(restored.checks['status-ui'], [0]);
  assert.deepEqual(restored.reviewed, ['status-ui']);
  assert.equal(restored.theme, 'dark');
});

test('stale diff data, malformed saved state, and unknown section actions cannot inflate progress', () => {
  assert.equal(getProgress(createReview(null)).reviewed, 0);
  const saved = reduceReview(createReview(), { type: 'set-reviewed', id: 'status-ui', reviewed: true });
  const stale = createReview({ ...saved, version: 'old-diff' });
  assert.equal(getProgress(stale).reviewed, 0);
  let state = createReview();
  assert.equal(reduceReview(state, { type: 'set-reviewed', id: 'missing-section', reviewed: true }), state);
  state = reduceReview(state, { type: 'section', id: 'missing-section' });
  assert.equal(getProgress(state).reviewed, 0);
  assert.equal(getActiveSection(state).id, 'status-pipeline');
});

test('navigation crosses behavior boundaries and stops safely after the last guided section', () => {
  let state = createReview();
  state = reduceReview(state, { type: 'section', id: 'status-docs' });
  state = reduceReview(state, { type: 'next' });
  assert.equal(getActiveSection(state).id, 'retry-pipeline');
  state = reduceReview(state, { type: 'section', id: 'setup-docs' });
  state = reduceReview(state, { type: 'next' });
  assert.equal(getActiveSection(state).id, 'setup-docs');
  state = reduceReview(state, { type: 'section', id: 'status-pipeline' });
  state = reduceReview(state, { type: 'previous' });
  assert.equal(getActiveSection(state).id, 'status-pipeline');
});

test('search reuses the normalized text of an unchanged section across queries', () => {
  let reads = 0;
  const model = createReviewModel({
    version: 'v1', groups: [],
    sections: [{ id: 'file', path: 'file.txt', lines: [{ get text() { reads++; return 'Needle'; } }] }],
  });
  const state = model.createReview();
  for (const query of ['needle', 'NEE', 'absent']) {
    const filtered = { ...state, query };
    assert.equal(model.getVisibleSections(filtered).length, query === 'absent' ? 0 : 1);
  }
  assert.equal(reads, 1);
});

// A real checkout can contain a sample ID in any position.
const dataset = { version: 'real-v1', groups: [], sections: [
  { id: 'one', path: 'ui/a.ts' }, { id: 'status-ui', path: 'ui/a.ts' },
] };

test('a repository without an agent plan starts in all changes and every hunk can be reviewed', () => {
  const model = createReviewModel(dataset);
  let state = model.createReview();
  assert.equal(state.view, 'all');
  assert.equal(model.getActiveSection(state).id, 'one');
  state = model.reduceReview(state, { type: 'set-reviewed', id: 'one', reviewed: true });
  assert.equal(model.getReviewStatus(state), 'reviewing');
  state = model.reduceReview(state, { type: 'set-reviewed', id: 'status-ui', reviewed: true });
  assert.equal(model.getReviewStatus(state), 'complete');
  state = model.reduceReview(state, { type: 'set-reviewed', id: 'one', reviewed: false });
  assert.equal(model.getReviewStatus(state), 'reviewing');
});

test('zero changes has zero progress and is never treated as an approved or completed review', () => {
  const model = createReviewModel({ version: 'empty', groups: [], sections: [] });
  const state = model.createReview();
  assert.deepEqual(model.getProgress(state), { reviewed: 0, total: 0, percent: 0 });
  assert.equal(model.getReviewStatus(state), 'clean');
  assert.equal(model.getActiveSection(state), undefined);
  assert.doesNotThrow(() => model.reduceReview(state, { type: 'next' }));
});

test('a shared hunk stays in the behavior the reviewer selected and counts once overall', () => {
  const model = createReviewModel({ ...dataset, groups: [
    { id: 'first', sections: ['one'] },
    { id: 'second', sections: ['one', 'status-ui'] },
  ] });
  let state = model.createReview();
  state = model.reduceReview(state, { type: 'group', id: 'second' });
  state = model.reduceReview(state, { type: 'section', id: 'status-ui' });
  state = model.reduceReview(state, { type: 'section', id: 'one' });
  assert.equal(state.groupId, 'second');
  state = model.reduceReview(state, { type: 'set-reviewed', id: 'one', reviewed: true });
  assert.equal(model.getProgress(state).reviewed, 1);
  assert.equal(model.getProgress(state, 'first').reviewed, 1);
  assert.equal(model.getProgress(state, 'second').reviewed, 1);
});

test('moving through filtered results reuses the list until membership changes', () => {
  const model = createReviewModel(dataset);
  let state = { ...model.createReview(), query: 'ui/', filter: 'unreviewed' };
  const visible = model.getVisibleSections(state);
  assert.equal(visible[0].id, 'one');
  state = model.reduceReview(state, { type: 'next' });
  assert.equal(model.getActiveSection(state).id, 'status-ui');
  assert.equal(model.getVisibleSections(state), visible);
  state = model.reduceReview(state, { type: 'set-reviewed', id: 'status-ui', reviewed: true });
  assert.equal(model.getActiveSection(state), undefined);
  assert.deepEqual(model.getVisibleSections(state).map(s => s.id), ['one']);
});
