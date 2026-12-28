'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { evaluateGasCheck } = require('../src/gasCheckRules');

const PROHIBITED_WORD_RE = new RegExp(['s', 'a', 'f', 'e'].join(''), 'i');
const ENTRY_PERMISSION_RE = /\b(permit|permitted|cleared to enter|may enter|allowed to enter)\b/i;

function makeValidInput() {
  return {
    typed: {
      o2: '20.9',
      co: '0',
      h2s: '0',
      lel: '0',
    },
    photo: {
      readings: {
        o2: { value: '20.9', unit: '%' },
        co: { value: '0', unit: 'ppm' },
        h2s: { value: '0', unit: 'ppm' },
        lel: { value: '0', unit: '%LEL' },
      },
      controlCode: '0427',
      displayState: 'normal',
      photoProblem: 'none',
      simulationMarker: true,
    },
    controlCode: {
      expected: '0427',
      expired: false,
      used: false,
    },
  };
}

function assertValidResultShape(result) {
  assert.equal(typeof result, 'object');
  assert.notEqual(result, null);
  assert.ok(['STOP', 'RECHECK', 'NO STOP FOUND'].includes(result.outcome));
  assert.ok(Array.isArray(result.reasons));
  assert.equal(PROHIBITED_WORD_RE.test(result.outcome), false);

  for (const reason of result.reasons) {
    assert.equal(typeof reason.code, 'string');
    assert.ok(reason.code.length > 0);
    assert.ok(['STOP', 'RECHECK'].includes(reason.severity));
    assert.ok(['crew', 'supervisor'].includes(reason.audience));
    assert.equal(typeof reason.message, 'string');
    assert.ok(reason.message.length > 0);
    assert.equal(
      PROHIBITED_WORD_RE.test(reason.message),
      false,
      `Reason message must not contain prohibited wording: ${reason.message}`
    );
    assert.equal(
      ENTRY_PERMISSION_RE.test(reason.message),
      false,
      `Reason message must not imply entry permission: ${reason.message}`
    );
  }
}

describe('evaluateGasCheck — baseline and boundaries', () => {
  it('returns NO STOP FOUND with empty reasons when everything matches and is in range', () => {
    const result = evaluateGasCheck(makeValidInput());
    assertValidResultShape(result);
    assert.equal(result.outcome, 'NO STOP FOUND');
    assert.deepEqual(result.reasons, []);
  });

  it('O2 lower boundary: 19.5 is in range, 19.4 is STOP', () => {
    const inRange = makeValidInput();
    inRange.typed.o2 = '19.5';
    inRange.photo.readings.o2.value = '19.5';
    const inRangeResult = evaluateGasCheck(inRange);
    assertValidResultShape(inRangeResult);
    assert.equal(inRangeResult.outcome, 'NO STOP FOUND');

    const lowTyped = makeValidInput();
    lowTyped.typed.o2 = '19.4';
    lowTyped.photo.readings.o2.value = '19.4';
    const lowTypedResult = evaluateGasCheck(lowTyped);
    assertValidResultShape(lowTypedResult);
    assert.equal(lowTypedResult.outcome, 'STOP');

    const lowPhotoOnly = makeValidInput();
    lowPhotoOnly.photo.readings.o2.value = '19.4';
    assert.equal(evaluateGasCheck(lowPhotoOnly).outcome, 'STOP');
  });

  it('O2 upper boundary: 21.0 is in range, 21.1 is STOP', () => {
    const inRange = makeValidInput();
    inRange.typed.o2 = '21.0';
    inRange.photo.readings.o2.value = '21.0';
    assert.equal(evaluateGasCheck(inRange).outcome, 'NO STOP FOUND');

    const highBoth = makeValidInput();
    highBoth.typed.o2 = '21.1';
    highBoth.photo.readings.o2.value = '21.1';
    assert.equal(evaluateGasCheck(highBoth).outcome, 'STOP');

    const highPhotoOnly = makeValidInput();
    highPhotoOnly.photo.readings.o2.value = '21.1';
    assert.equal(evaluateGasCheck(highPhotoOnly).outcome, 'STOP');
  });

  it('CO boundary: 34 is in range, 35 is STOP', () => {
    const inRange = makeValidInput();
    inRange.typed.co = '34';
    inRange.photo.readings.co.value = '34';
    assert.equal(evaluateGasCheck(inRange).outcome, 'NO STOP FOUND');

    const nearBoundary = makeValidInput();
    nearBoundary.typed.co = '34.999999';
    nearBoundary.photo.readings.co.value = '34.999999';
    assert.equal(evaluateGasCheck(nearBoundary).outcome, 'NO STOP FOUND');

    const atLimit = makeValidInput();
    atLimit.typed.co = '35';
    atLimit.photo.readings.co.value = '35';
    assert.equal(evaluateGasCheck(atLimit).outcome, 'STOP');

    const photoAtLimit = makeValidInput();
    photoAtLimit.photo.readings.co.value = '35';
    assert.equal(evaluateGasCheck(photoAtLimit).outcome, 'STOP');
  });

  it('H2S boundary: 9 is in range, 10 is STOP', () => {
    const inRange = makeValidInput();
    inRange.typed.h2s = '9';
    inRange.photo.readings.h2s.value = '9';
    assert.equal(evaluateGasCheck(inRange).outcome, 'NO STOP FOUND');

    const nearBoundary = makeValidInput();
    nearBoundary.typed.h2s = '9.999999';
    nearBoundary.photo.readings.h2s.value = '9.999999';
    assert.equal(evaluateGasCheck(nearBoundary).outcome, 'NO STOP FOUND');

    const atLimit = makeValidInput();
    atLimit.typed.h2s = '10';
    atLimit.photo.readings.h2s.value = '10';
    assert.equal(evaluateGasCheck(atLimit).outcome, 'STOP');

    const photoAtLimit = makeValidInput();
    photoAtLimit.photo.readings.h2s.value = '10';
    assert.equal(evaluateGasCheck(photoAtLimit).outcome, 'STOP');
  });

  it('LEL boundary: 9 is in range, 10 is STOP', () => {
    const inRange = makeValidInput();
    inRange.typed.lel = '9';
    inRange.photo.readings.lel.value = '9';
    assert.equal(evaluateGasCheck(inRange).outcome, 'NO STOP FOUND');

    const nearBoundary = makeValidInput();
    nearBoundary.typed.lel = '9.999999';
    nearBoundary.photo.readings.lel.value = '9.999999';
    assert.equal(evaluateGasCheck(nearBoundary).outcome, 'NO STOP FOUND');

    const atLimit = makeValidInput();
    atLimit.typed.lel = '10';
    atLimit.photo.readings.lel.value = '10';
    assert.equal(evaluateGasCheck(atLimit).outcome, 'STOP');

    const photoAtLimit = makeValidInput();
    photoAtLimit.photo.readings.lel.value = '10';
    assert.equal(evaluateGasCheck(photoAtLimit).outcome, 'STOP');
  });
});

describe('evaluateGasCheck — units and precedence', () => {
  it('CO 36 with unit MM returns STOP and still records unexpected unit reason', () => {
    const input = makeValidInput();
    input.typed.co = '36';
    input.photo.readings.co = { value: '36', unit: 'MM' };
    const result = evaluateGasCheck(input);
    assertValidResultShape(result);
    assert.equal(result.outcome, 'STOP');
    assert.ok(result.reasons.some((r) => r.severity === 'STOP'));
    assert.ok(result.reasons.some((r) => r.severity === 'RECHECK' && r.audience === 'supervisor' && r.message.includes('MM')));
  });

  it('CO 24 with unit MM and typed 24 returns RECHECK', () => {
    const input = makeValidInput();
    input.typed.co = '24';
    input.photo.readings.co = { value: '24', unit: 'MM' };
    const result = evaluateGasCheck(input);
    assertValidResultShape(result);
    assert.equal(result.outcome, 'RECHECK');
  });

  it('LEL 2.5 with unit % returns RECHECK', () => {
    const input = makeValidInput();
    input.typed.lel = '2.5';
    input.photo.readings.lel = { value: '2.5', unit: '%' };
    const result = evaluateGasCheck(input);
    assertValidResultShape(result);
    assert.equal(result.outcome, 'RECHECK');
  });

  it('accepts LEL unit variants ignoring letter case and spaces only', () => {
    for (const unit of ['%LEL', 'LEL%', '% lel', 'lel %', '  LEL %  ', '%  LEL']) {
      const input = makeValidInput();
      input.photo.readings.lel.unit = unit;
      assert.equal(evaluateGasCheck(input).outcome, 'NO STOP FOUND', `Expected unit "${unit}" to pass`);
    }

    const withSpaceO2 = makeValidInput();
    withSpaceO2.photo.readings.o2.unit = ' % ';
    withSpaceO2.photo.readings.co.unit = ' PPM ';
    withSpaceO2.photo.readings.h2s.unit = ' P p M ';
    assert.equal(evaluateGasCheck(withSpaceO2).outcome, 'NO STOP FOUND');

    for (const badUnit of ['%LEL.', '%\tlel', '%-LEL', '', '   ', null, undefined, 123]) {
      const input = makeValidInput();
      input.photo.readings.lel.unit = badUnit;
      assert.equal(evaluateGasCheck(input).outcome, 'RECHECK', `Expected unit "${String(badUnit)}" to fail`);
    }
  });
});

describe('evaluateGasCheck — STOP precedence and one-way photo rule', () => {
  it('dangerous photo value with expired control code returns STOP', () => {
    const input = makeValidInput();
    input.photo.readings.h2s.value = '15';
    input.controlCode.expired = true;
    const result = evaluateGasCheck(input);
    assertValidResultShape(result);
    assert.equal(result.outcome, 'STOP');
    assert.ok(result.reasons.some((r) => r.severity === 'STOP'));
    assert.ok(result.reasons.some((r) => r.severity === 'RECHECK'));
  });

  it('dangerous photo value with all other values null returns STOP', () => {
    const input = {
      typed: { o2: null, co: null, h2s: null, lel: null },
      photo: {
        readings: {
          o2: { value: null, unit: null },
          co: { value: '50', unit: null },
          h2s: { value: null, unit: null },
          lel: { value: null, unit: null },
        },
        controlCode: null,
        displayState: null,
        photoProblem: null,
        simulationMarker: null,
      },
      controlCode: {
        expected: null,
        expired: null,
        used: null,
      },
    };
    const result = evaluateGasCheck(input);
    assertValidResultShape(result);
    assert.equal(result.outcome, 'STOP');
    assert.ok(result.reasons.some((r) => r.severity === 'STOP'));
    assert.ok(result.reasons.some((r) => r.severity === 'RECHECK'));
  });

  it('alarm display state with wrong control code returns STOP', () => {
    const input = makeValidInput();
    input.photo.displayState = 'alarm';
    input.photo.controlCode = '9999';
    const result = evaluateGasCheck(input);
    assertValidResultShape(result);
    assert.equal(result.outcome, 'STOP');
    assert.ok(result.reasons.some((r) => r.severity === 'STOP'));
    assert.ok(result.reasons.some((r) => r.severity === 'RECHECK'));
  });

  it('over-range display state returns STOP and non-normal non-alarm display state returns RECHECK', () => {
    for (const state of ['over_range', 'over-range', 'over range', 'ALARM']) {
      const input = makeValidInput();
      input.photo.displayState = state;
      assert.equal(evaluateGasCheck(input).outcome, 'STOP', `Expected displayState "${state}" to STOP`);
    }

    for (const state of ['fault', 'warmup', 'calibrating', 'off', '', null, undefined]) {
      const input = makeValidInput();
      input.photo.displayState = state;
      assert.equal(evaluateGasCheck(input).outcome, 'RECHECK', `Expected displayState "${String(state)}" to RECHECK`);
    }
  });

  it('one-way photo rule: in-range photo cannot clear a typed STOP', () => {
    const lowO2 = makeValidInput();
    lowO2.typed.o2 = '19.0';
    lowO2.photo.readings.o2.value = '20.9';
    const o2Result = evaluateGasCheck(lowO2);
    assertValidResultShape(o2Result);
    assert.equal(o2Result.outcome, 'STOP');
    assert.ok(o2Result.reasons.some((r) => r.severity === 'STOP'));
    assert.ok(o2Result.reasons.some((r) => r.severity === 'RECHECK'));

    const highCo = makeValidInput();
    highCo.typed.co = '40';
    highCo.photo.readings.co.value = '0';
    assert.equal(evaluateGasCheck(highCo).outcome, 'STOP');
  });
});

describe('evaluateGasCheck — mismatches, missing/blank values, and strict text validation', () => {
  it('typed CO 12 and photo CO 28 returns RECHECK', () => {
    const input = makeValidInput();
    input.typed.co = '12';
    input.photo.readings.co.value = '28';
    const result = evaluateGasCheck(input);
    assertValidResultShape(result);
    assert.equal(result.outcome, 'RECHECK');
  });

  it('numeric equivalence without tolerance: 20.9 matches 20.90, 20.9 does not match 20.91', () => {
    const matching = makeValidInput();
    matching.typed.o2 = '20.9';
    matching.photo.readings.o2.value = '20.90';
    matching.typed.co = '0';
    matching.photo.readings.co.value = '0.00';
    assert.equal(evaluateGasCheck(matching).outcome, 'NO STOP FOUND');

    const mismatch = makeValidInput();
    mismatch.typed.o2 = '20.9';
    mismatch.photo.readings.o2.value = '20.91';
    assert.equal(evaluateGasCheck(mismatch).outcome, 'RECHECK');
  });

  it('null, undefined, empty, or blank photo CO with typed 0 returns RECHECK (never coerced to 0)', () => {
    for (const blankVal of [null, undefined, '', '   ']) {
      const input = makeValidInput();
      input.typed.co = '0';
      input.photo.readings.co.value = blankVal;
      const result = evaluateGasCheck(input);
      assertValidResultShape(result);
      assert.equal(result.outcome, 'RECHECK', `Expected photo CO "${String(blankVal)}" to RECHECK`);
    }

    for (const blankVal of [null, undefined, '', '   ']) {
      const input = makeValidInput();
      input.typed.co = blankVal;
      input.photo.readings.co.value = '0';
      assert.equal(evaluateGasCheck(input).outcome, 'RECHECK', `Expected typed CO "${String(blankVal)}" to RECHECK`);
    }
  });

  it('treats non-plain-decimal strings (20,9, 1e1, 0x10, +20.9, .5, 20.) as unreadable RECHECK', () => {
    for (const bad of ['20,9', '1e1', '0x10', '+20.9', '.5', '20.', 'NaN', 'Infinity', '20 9']) {
      const input = makeValidInput();
      input.photo.readings.o2.value = bad;
      const result = evaluateGasCheck(input);
      assertValidResultShape(result);
      assert.equal(result.outcome, 'RECHECK', `Expected "${bad}" to be unreadable RECHECK`);
    }
  });

  it('Change 1: accepts reading values as strings only; numbers, booleans, objects, arrays are unreadable', () => {
    for (const nonString of [20.9, 0, 50, true, false, {}, ['20.9']]) {
      const typedInput = makeValidInput();
      typedInput.typed.o2 = nonString;
      const typedResult = evaluateGasCheck(typedInput);
      assertValidResultShape(typedResult);
      assert.equal(typedResult.outcome, 'RECHECK', `Expected typed non-string ${JSON.stringify(nonString)} to RECHECK`);

      const photoInput = makeValidInput();
      photoInput.photo.readings.co.value = nonString;
      const photoResult = evaluateGasCheck(photoInput);
      assertValidResultShape(photoResult);
      assert.equal(photoResult.outcome, 'RECHECK', `Expected photo non-string ${JSON.stringify(nonString)} to RECHECK`);
    }
  });

  it('Change 2: allows at most 6 digits before and 6 digits after decimal point; longer is unreadable', () => {
    const maxBefore = makeValidInput();
    maxBefore.typed.o2 = '000020.9';
    maxBefore.photo.readings.o2.value = '000020.9';
    assert.equal(evaluateGasCheck(maxBefore).outcome, 'NO STOP FOUND');

    const maxAfter = makeValidInput();
    maxAfter.typed.o2 = '20.123456';
    maxAfter.photo.readings.o2.value = '20.123456';
    assert.equal(evaluateGasCheck(maxAfter).outcome, 'NO STOP FOUND');

    const sixDigitDangerous = makeValidInput();
    sixDigitDangerous.typed.co = '123456';
    sixDigitDangerous.photo.readings.co.value = '123456';
    assert.equal(evaluateGasCheck(sixDigitDangerous).outcome, 'STOP');

    const sevenBefore = makeValidInput();
    sevenBefore.typed.o2 = '0000020.9';
    sevenBefore.photo.readings.o2.value = '0000020.9';
    assert.equal(evaluateGasCheck(sevenBefore).outcome, 'RECHECK');

    const sevenBeforeLarge = makeValidInput();
    sevenBeforeLarge.typed.co = '1234567';
    sevenBeforeLarge.photo.readings.co.value = '1234567';
    assert.equal(evaluateGasCheck(sevenBeforeLarge).outcome, 'RECHECK');

    const sevenAfter = makeValidInput();
    sevenAfter.typed.o2 = '20.1234567';
    sevenAfter.photo.readings.o2.value = '20.1234567';
    assert.equal(evaluateGasCheck(sevenAfter).outcome, 'RECHECK');

    const sevenAfterPhotoOnly = makeValidInput();
    sevenAfterPhotoOnly.photo.readings.co.value = '0.0000001';
    assert.equal(evaluateGasCheck(sevenAfterPhotoOnly).outcome, 'RECHECK');
  });

  it('Change 3: treats OL, OVER, and ">" followed by any number as over-range STOP', () => {
    for (const token of ['OL', 'ol', 'OVER', ' Over ', '>100', '> 100', '>0', '>50', '>500.5', '>9999999']) {
      const photoInput = makeValidInput();
      photoInput.photo.readings.co.value = token;
      const photoResult = evaluateGasCheck(photoInput);
      assertValidResultShape(photoResult);
      assert.equal(photoResult.outcome, 'STOP', `Expected photo over-range "${token}" to STOP`);

      const typedInput = makeValidInput();
      typedInput.typed.lel = token;
      assert.equal(evaluateGasCheck(typedInput).outcome, 'STOP', `Expected typed over-range "${token}" to STOP`);
    }

    for (const notOverRange of ['>', '>abc', '>-10', '>10,5']) {
      const input = makeValidInput();
      input.photo.readings.co.value = notOverRange;
      assert.equal(evaluateGasCheck(input).outcome, 'RECHECK', `Expected "${notOverRange}" to be unreadable RECHECK`);
    }
  });

  it('negative O2 is STOP; negative CO, H2S, and LEL are RECHECK unless STOP applies', () => {
    const negO2 = makeValidInput();
    negO2.typed.o2 = '-1';
    negO2.photo.readings.o2.value = '-1';
    assert.equal(evaluateGasCheck(negO2).outcome, 'STOP');

    const negO2Photo = makeValidInput();
    negO2Photo.photo.readings.o2.value = '-0.1';
    assert.equal(evaluateGasCheck(negO2Photo).outcome, 'STOP');

    for (const gas of ['co', 'h2s', 'lel']) {
      const negTyped = makeValidInput();
      negTyped.typed[gas] = '-1';
      negTyped.photo.readings[gas].value = '-1';
      assert.equal(evaluateGasCheck(negTyped).outcome, 'RECHECK', `Expected negative ${gas} to RECHECK`);

      const negPhoto = makeValidInput();
      negPhoto.photo.readings[gas].value = '-0.5';
      assert.equal(evaluateGasCheck(negPhoto).outcome, 'RECHECK', `Expected negative photo ${gas} to RECHECK`);
    }

    const negCoWithStop = makeValidInput();
    negCoWithStop.typed.co = '-1';
    negCoWithStop.photo.readings.co.value = '-1';
    negCoWithStop.photo.readings.o2.value = '19.0';
    assert.equal(evaluateGasCheck(negCoWithStop).outcome, 'STOP');
  });
});

describe('evaluateGasCheck — control code, photo problem, and simulation marker', () => {
  it('expected code "0427" vs photo "427" returns RECHECK', () => {
    const input = makeValidInput();
    input.controlCode.expected = '0427';
    input.photo.controlCode = '427';
    const result = evaluateGasCheck(input);
    assertValidResultShape(result);
    assert.equal(result.outcome, 'RECHECK');
  });

  it('Change 4: both control codes must be exactly 4 digits', () => {
    const invalidCodes = ['ABCD', '042A', '04275', '427', ' 0427', '0427 ', '', null, undefined, 427, 1234];
    for (const code of invalidCodes) {
      const bothInvalid = makeValidInput();
      bothInvalid.controlCode.expected = code;
      bothInvalid.photo.controlCode = code;
      assert.equal(
        evaluateGasCheck(bothInvalid).outcome,
        'RECHECK',
        `Expected control code ${JSON.stringify(code)} to fail`
      );
    }

    const mismatch = makeValidInput();
    mismatch.controlCode.expected = '0427';
    mismatch.photo.controlCode = '0428';
    assert.equal(evaluateGasCheck(mismatch).outcome, 'RECHECK');
  });

  it('expired or already-used control code returns RECHECK unless STOP applies', () => {
    const expired = makeValidInput();
    expired.controlCode.expired = true;
    assert.equal(evaluateGasCheck(expired).outcome, 'RECHECK');

    const used = makeValidInput();
    used.controlCode.used = true;
    assert.equal(evaluateGasCheck(used).outcome, 'RECHECK');

    const nonBoolUsed = makeValidInput();
    nonBoolUsed.controlCode.used = 'false';
    assert.equal(evaluateGasCheck(nonBoolUsed).outcome, 'RECHECK');

    const usedWithStop = makeValidInput();
    usedWithStop.controlCode.used = true;
    usedWithStop.typed.lel = '12';
    assert.equal(evaluateGasCheck(usedWithStop).outcome, 'STOP');
  });

  it('simulation marker as text "true" or any non-boolean returns RECHECK', () => {
    for (const marker of ['true', false, 1, null, undefined, {}]) {
      const input = makeValidInput();
      input.photo.simulationMarker = marker;
      const result = evaluateGasCheck(input);
      assertValidResultShape(result);
      assert.equal(result.outcome, 'RECHECK', `Expected simulationMarker ${JSON.stringify(marker)} to RECHECK`);
    }
  });

  it('blurred photo with matching in-range values returns RECHECK', () => {
    const input = makeValidInput();
    input.photo.photoProblem = 'blurred';
    const result = evaluateGasCheck(input);
    assertValidResultShape(result);
    assert.equal(result.outcome, 'RECHECK');
  });
});

describe('evaluateGasCheck — missing or null structures (Change 5)', () => {
  it('returns RECHECK without crashing when whole input or containers are missing or null', () => {
    const emptyCases = [
      undefined,
      null,
      {},
      'not-an-object',
      42,
      { typed: null, photo: null, controlCode: null },
      { ...makeValidInput(), typed: null },
      { ...makeValidInput(), typed: undefined },
      { ...makeValidInput(), photo: null },
      { ...makeValidInput(), photo: undefined },
      { ...makeValidInput(), photo: { ...makeValidInput().photo, readings: null } },
      { ...makeValidInput(), photo: { ...makeValidInput().photo, readings: undefined } },
      { ...makeValidInput(), controlCode: null },
      { ...makeValidInput(), controlCode: undefined },
    ];

    for (const input of emptyCases) {
      const result = evaluateGasCheck(input);
      assertValidResultShape(result);
      assert.equal(result.outcome, 'RECHECK');
      assert.ok(result.reasons.length > 0);
    }
  });

  it('still returns STOP without crashing when a container is missing or null but a dangerous value is present', () => {
    const noTypedDangerousPhoto = {
      typed: null,
      photo: {
        readings: {
          o2: { value: '20.9', unit: '%' },
          co: { value: '40', unit: 'ppm' },
          h2s: null,
          lel: undefined,
        },
        controlCode: '0427',
        displayState: 'normal',
        photoProblem: 'none',
        simulationMarker: true,
      },
      controlCode: null,
    };
    const r1 = evaluateGasCheck(noTypedDangerousPhoto);
    assertValidResultShape(r1);
    assert.equal(r1.outcome, 'STOP');

    const noPhotoDangerousTyped = {
      typed: { o2: '19.0', co: '0', h2s: '0', lel: '0' },
      photo: null,
      controlCode: null,
    };
    const r2 = evaluateGasCheck(noPhotoDangerousTyped);
    assertValidResultShape(r2);
    assert.equal(r2.outcome, 'STOP');

    const noReadingsAlarmDisplay = {
      typed: null,
      photo: {
        readings: null,
        displayState: 'alarm',
      },
      controlCode: null,
    };
    const r3 = evaluateGasCheck(noReadingsAlarmDisplay);
    assertValidResultShape(r3);
    assert.equal(r3.outcome, 'STOP');

    const noControlCodeDangerousPhoto = makeValidInput();
    noControlCodeDangerousPhoto.controlCode = null;
    noControlCodeDangerousPhoto.photo.readings.lel = { value: '15', unit: '%LEL' };
    const r4 = evaluateGasCheck(noControlCodeDangerousPhoto);
    assertValidResultShape(r4);
    assert.equal(r4.outcome, 'STOP');
  });
});

describe('evaluateGasCheck — reason audience tagging and wording guarantees', () => {
  it('tags crew-visible reasons with general wording and supervisor-only reasons with full detail', () => {
    const mismatchInput = makeValidInput();
    mismatchInput.typed.co = '12';
    mismatchInput.photo.readings.co.value = '28';
    mismatchInput.photo.controlCode = '427';

    const result = evaluateGasCheck(mismatchInput);
    assertValidResultShape(result);
    assert.equal(result.outcome, 'RECHECK');

    const crewReasons = result.reasons.filter((r) => r.audience === 'crew');
    const supervisorReasons = result.reasons.filter((r) => r.audience === 'supervisor');

    assert.ok(crewReasons.length > 0, 'Expected crew-visible reasons');
    assert.ok(supervisorReasons.length > 0, 'Expected supervisor-only reasons');

    // Crew-visible wording stays general and does not expose blind-entry photo value or expected code
    for (const r of crewReasons) {
      assert.equal(r.message.includes('28'), false, 'Crew reason must not leak photo value');
      assert.equal(r.message.includes('0427'), false, 'Crew reason must not leak expected control code');
    }

    // Supervisor-only reasons include full detail
    assert.ok(
      supervisorReasons.some((r) => r.message.includes('12') && r.message.includes('28')),
      'Supervisor reason should include typed and photo values on mismatch'
    );
    assert.ok(
      supervisorReasons.some((r) => r.message.includes('0427') && r.message.includes('427')),
      'Supervisor reason should include expected and photo control codes'
    );
  });

  it('includes both crew-visible and supervisor-only STOP reasons without prohibited wording', () => {
    const input = makeValidInput();
    input.typed.o2 = '19.0';
    input.photo.readings.o2.value = '19.0';
    input.photo.readings.co = { value: 'OL', unit: 'MM' };
    input.photo.displayState = 'alarm';
    input.photo.photoProblem = 'blurred';
    input.photo.simulationMarker = 'true';
    input.controlCode.expired = true;
    input.controlCode.used = true;

    const result = evaluateGasCheck(input);
    assertValidResultShape(result);
    assert.equal(result.outcome, 'STOP');

    const crewStop = result.reasons.filter((r) => r.audience === 'crew' && r.severity === 'STOP');
    const supStop = result.reasons.filter((r) => r.audience === 'supervisor' && r.severity === 'STOP');
    assert.ok(crewStop.length > 0);
    assert.ok(supStop.length > 0);
  });
});

describe('evaluateGasCheck — review hardening fixes', () => {
  it('treats any leading minus sign including "-0" and "-0.0" on CO, H2S, and LEL as RECHECK', () => {
    for (const gas of ['co', 'h2s', 'lel']) {
      for (const negZero of ['-0', '-0.0', '-0.00']) {
        const bothNegZero = makeValidInput();
        bothNegZero.typed[gas] = negZero;
        bothNegZero.photo.readings[gas].value = negZero;
        const r1 = evaluateGasCheck(bothNegZero);
        assertValidResultShape(r1);
        assert.equal(r1.outcome, 'RECHECK', `Expected both ${gas} "${negZero}" to RECHECK`);
        assert.ok(r1.reasons.some((r) => r.code === 'READING_NEGATIVE'));

        const photoNegZero = makeValidInput();
        photoNegZero.typed[gas] = '0';
        photoNegZero.photo.readings[gas].value = negZero;
        const r2 = evaluateGasCheck(photoNegZero);
        assertValidResultShape(r2);
        assert.equal(r2.outcome, 'RECHECK', `Expected photo ${gas} "${negZero}" vs typed "0" to RECHECK`);

        const typedNegZero = makeValidInput();
        typedNegZero.typed[gas] = negZero;
        typedNegZero.photo.readings[gas].value = '0';
        const r3 = evaluateGasCheck(typedNegZero);
        assertValidResultShape(r3);
        assert.equal(r3.outcome, 'RECHECK', `Expected typed ${gas} "${negZero}" vs photo "0" to RECHECK`);
      }
    }

    const negZeroO2 = makeValidInput();
    negZeroO2.typed.o2 = '-0';
    negZeroO2.photo.readings.o2.value = '-0.0';
    assert.equal(evaluateGasCheck(negZeroO2).outcome, 'STOP');

    const negZeroWithStop = makeValidInput();
    negZeroWithStop.typed.co = '-0';
    negZeroWithStop.photo.readings.co.value = '-0';
    negZeroWithStop.photo.readings.o2.value = '19.0';
    assert.equal(evaluateGasCheck(negZeroWithStop).outcome, 'STOP');
  });

  it('trims only ordinary spaces on readings; tabs, newlines, and hidden characters are unreadable RECHECK', () => {
    const withSpaces = makeValidInput();
    withSpaces.typed.o2 = ' 20.9 ';
    withSpaces.photo.readings.o2.value = '  20.9  ';
    withSpaces.typed.co = ' 0 ';
    withSpaces.photo.readings.co.value = '  0  ';
    assert.equal(evaluateGasCheck(withSpaces).outcome, 'NO STOP FOUND');

    const hiddenCharReadings = [
      '\t20.9',
      '20.9\n',
      '\n20.9\t',
      '20.9\r',
      '\u00A020.9',
      '20.9\u00A0',
      '\uFEFF20.9',
      '20.9\u200B',
      '\t',
      '\n',
    ];
    for (const bad of hiddenCharReadings) {
      const photoInput = makeValidInput();
      photoInput.photo.readings.o2.value = bad;
      const photoResult = evaluateGasCheck(photoInput);
      assertValidResultShape(photoResult);
      assert.equal(photoResult.outcome, 'RECHECK', `Expected photo reading ${JSON.stringify(bad)} to RECHECK`);
      assert.ok(
        photoResult.reasons.some((r) => r.code === 'READING_UNREADABLE'),
        `Expected photo reading ${JSON.stringify(bad)} to be READING_UNREADABLE`
      );

      const typedInput = makeValidInput();
      typedInput.typed.o2 = bad;
      const typedResult = evaluateGasCheck(typedInput);
      assertValidResultShape(typedResult);
      assert.equal(typedResult.outcome, 'RECHECK', `Expected typed reading ${JSON.stringify(bad)} to RECHECK`);
      assert.ok(
        typedResult.reasons.some((r) => r.code === 'READING_UNREADABLE'),
        `Expected typed reading ${JSON.stringify(bad)} to be READING_UNREADABLE`
      );
    }

    for (const badOver of ['\tOVER', 'OVER\n', 'OVER\tRANGE', '>\t100']) {
      const input = makeValidInput();
      input.photo.readings.co.value = badOver;
      const result = evaluateGasCheck(input);
      assertValidResultShape(result);
      assert.equal(result.outcome, 'RECHECK', `Expected ${JSON.stringify(badOver)} to be unreadable RECHECK`);
      assert.ok(result.reasons.some((r) => r.code === 'READING_UNREADABLE'));
    }
  });

  it('treats displayState "overrange" or any state containing "alarm" as STOP', () => {
    const stopStates = [
      'overrange',
      'OVERRANGE',
      'OverRange',
      ' overrange ',
      'high_alarm',
      'low_alarm',
      'gas alarm',
      'STEL-ALARM',
      'alarming',
      'in_alarm',
    ];
    for (const state of stopStates) {
      const input = makeValidInput();
      input.photo.displayState = state;
      const result = evaluateGasCheck(input);
      assertValidResultShape(result);
      assert.equal(result.outcome, 'STOP', `Expected displayState "${state}" to STOP`);
      assert.ok(result.reasons.some((r) => r.code === 'DISPLAY_STATE_STOP'));
    }
  });

  it('treats reading tokens "OVERRANGE", "OVER RANGE", and "OVER-RANGE" as over-range STOP', () => {
    const tokens = [
      'OVERRANGE',
      'overrange',
      ' OverRange ',
      'OVER RANGE',
      'over range',
      '  OVER   RANGE  ',
      'OVER-RANGE',
      'over-range',
      'OVER - RANGE',
    ];
    for (const token of tokens) {
      const photoInput = makeValidInput();
      photoInput.photo.readings.co.value = token;
      const photoResult = evaluateGasCheck(photoInput);
      assertValidResultShape(photoResult);
      assert.equal(photoResult.outcome, 'STOP', `Expected photo reading "${token}" to STOP`);
      assert.ok(photoResult.reasons.some((r) => r.code === 'READING_OVER_RANGE'));

      const typedInput = makeValidInput();
      typedInput.typed.lel = token;
      const typedResult = evaluateGasCheck(typedInput);
      assertValidResultShape(typedResult);
      assert.equal(typedResult.outcome, 'STOP', `Expected typed reading "${token}" to STOP`);
      assert.ok(typedResult.reasons.some((r) => r.code === 'READING_OVER_RANGE'));
    }
  });
});
