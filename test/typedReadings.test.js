'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { evaluateTypedReadings } = require('../src/gasCheckRules');

const PROHIBITED_WORD_RE = new RegExp(['s', 'a', 'f', 'e'].join(''), 'i');
const ENTRY_PERMISSION_RE = /\b(permit|permitted|cleared to enter|may enter|allowed to enter)\b/i;

function assertSafeReasons(reasons) {
  assert.ok(Array.isArray(reasons));
  for (const reason of reasons) {
    assert.equal(typeof reason.code, 'string');
    assert.ok(['STOP', 'RECHECK'].includes(reason.severity));
    assert.ok(['crew', 'supervisor'].includes(reason.audience));
    assert.equal(typeof reason.message, 'string');
    assert.ok(reason.message.length > 0);
    assert.equal(PROHIBITED_WORD_RE.test(reason.message), false, `Prohibited word in: ${reason.message}`);
    assert.equal(ENTRY_PERMISSION_RE.test(reason.message), false, `Entry permission implied in: ${reason.message}`);
  }
}

describe('evaluateTypedReadings — typed-only pre-check rules', () => {
  it('returns IN_RANGE (canLock=true, issueCode=true) when all 4 typed values are in range', () => {
    const result = evaluateTypedReadings({
      o2: '20.9',
      co: '0',
      h2s: '0',
      lel: '0',
    });

    assert.equal(result.status, 'IN_RANGE');
    assert.equal(result.outcome, null);
    assert.equal(result.canLock, true);
    assert.equal(result.issueCode, true);
    assert.deepEqual(result.reasons, []);
  });

  it('respects exact inclusive/exclusive boundaries for O2, CO, H2S, and LEL', () => {
    const boundariesIn = evaluateTypedReadings({
      o2: '19.5',
      co: '34.999999',
      h2s: '9.999999',
      lel: '9.999999',
    });
    assert.equal(boundariesIn.status, 'IN_RANGE');
    assert.equal(boundariesIn.issueCode, true);

    const o2UpperIn = evaluateTypedReadings({ o2: '21.0', co: '0', h2s: '0', lel: '0' });
    assert.equal(o2UpperIn.status, 'IN_RANGE');

    const stopCases = [
      { o2: '19.4', co: '0', h2s: '0', lel: '0' },
      { o2: '21.1', co: '0', h2s: '0', lel: '0' },
      { o2: '-1', co: '0', h2s: '0', lel: '0' },
      { o2: '20.9', co: '35', h2s: '0', lel: '0' },
      { o2: '20.9', co: '0', h2s: '10', lel: '0' },
      { o2: '20.9', co: '0', h2s: '0', lel: '10' },
    ];

    for (const typed of stopCases) {
      const result = evaluateTypedReadings(typed);
      assert.equal(result.status, 'STOP');
      assert.equal(result.outcome, 'STOP');
      assert.equal(result.canLock, true);
      assert.equal(result.issueCode, false);
      assertSafeReasons(result.reasons);
      assert.ok(result.reasons.some((r) => r.audience === 'crew' && r.severity === 'STOP'));
      assert.ok(result.reasons.some((r) => r.audience === 'supervisor' && r.severity === 'STOP'));
    }
  });

  it('returns STOP with no code issued for over-range tokens (OL, OVER, OVERRANGE, >N)', () => {
    for (const token of ['OL', 'ol', 'OVER', 'over-range', '>100', '> 50']) {
      const result = evaluateTypedReadings({
        o2: '20.9',
        co: token,
        h2s: '0',
        lel: '0',
      });
      assert.equal(result.status, 'STOP', `Expected "${token}" to produce STOP`);
      assert.equal(result.outcome, 'STOP');
      assert.equal(result.issueCode, false);
      assertSafeReasons(result.reasons);
    }
  });

  it('returns RECHECK with no code issued for negative CO, H2S, or LEL (including -0)', () => {
    for (const gas of ['co', 'h2s', 'lel']) {
      for (const neg of ['-1', '-0.5', '-0', '-0.0']) {
        const typed = { o2: '20.9', co: '0', h2s: '0', lel: '0' };
        typed[gas] = neg;
        const result = evaluateTypedReadings(typed);
        assert.equal(result.status, 'RECHECK', `Expected ${gas}=${neg} to produce RECHECK`);
        assert.equal(result.outcome, 'RECHECK');
        assert.equal(result.canLock, true);
        assert.equal(result.issueCode, false);
        assertSafeReasons(result.reasons);
        assert.ok(result.reasons.some((r) => r.code === 'READING_NEGATIVE' && r.audience === 'crew'));
      }
    }
  });

  it('rejects blank, missing, non-string, or unreadable typed values (canLock=false, issueCode=false)', () => {
    const invalidInputs = [
      null,
      undefined,
      {},
      { o2: '', co: '0', h2s: '0', lel: '0' },
      { o2: '   ', co: '0', h2s: '0', lel: '0' },
      { o2: '20.9', co: null, h2s: '0', lel: '0' },
      { o2: '20.9', co: '0', h2s: undefined, lel: '0' },
      { o2: '20.9', co: '0', h2s: '0', lel: 'abc' },
      { o2: '20,9', co: '0', h2s: '0', lel: '0' },
      { o2: 20.9, co: '0', h2s: '0', lel: '0' },
      { o2: '20.1234567', co: '0', h2s: '0', lel: '0' },
      { o2: '\t20.9', co: '0', h2s: '0', lel: '0' },
    ];

    for (const typed of invalidInputs) {
      const result = evaluateTypedReadings(typed);
      assert.equal(result.status, 'INVALID', `Expected ${JSON.stringify(typed)} to be INVALID`);
      assert.equal(result.outcome, null);
      assert.equal(result.canLock, false);
      assert.equal(result.issueCode, false);
      assertSafeReasons(result.reasons);
      assert.ok(result.reasons.length > 0);
    }
  });

  it('gives STOP precedence even if another typed field is blank, unreadable, or negative', () => {
    const stopWithBlank = evaluateTypedReadings({
      o2: '18.5',
      co: '',
      h2s: 'abc',
      lel: '-1',
    });
    assert.equal(stopWithBlank.status, 'STOP');
    assert.equal(stopWithBlank.outcome, 'STOP');
    assert.equal(stopWithBlank.canLock, true);
    assert.equal(stopWithBlank.issueCode, false);
    assertSafeReasons(stopWithBlank.reasons);

    const overRangeWithBlank = evaluateTypedReadings({
      o2: '',
      co: 'OL',
      h2s: '',
      lel: '',
    });
    assert.equal(overRangeWithBlank.status, 'STOP');
    assert.equal(overRangeWithBlank.outcome, 'STOP');
    assert.equal(overRangeWithBlank.issueCode, false);
  });
});
