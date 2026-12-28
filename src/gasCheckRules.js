'use strict';

const OUTCOMES = Object.freeze({
  STOP: 'STOP',
  RECHECK: 'RECHECK',
  NO_STOP_FOUND: 'NO STOP FOUND',
});

const AUDIENCES = Object.freeze({
  CREW: 'crew',
  SUPERVISOR: 'supervisor',
});

const GAS_KEYS = Object.freeze(['o2', 'co', 'h2s', 'lel']);

const GAS_THRESHOLDS = Object.freeze({
  o2: Object.freeze({
    label: 'O2',
    min: 19.5,
    max: 21.0,
    expectedUnits: Object.freeze(['%']),
    expectedUnitDisplay: '%',
  }),
  co: Object.freeze({
    label: 'CO',
    min: 0,
    maxExclusive: 35,
    expectedUnits: Object.freeze(['ppm']),
    expectedUnitDisplay: 'ppm',
  }),
  h2s: Object.freeze({
    label: 'H2S',
    min: 0,
    maxExclusive: 10,
    expectedUnits: Object.freeze(['ppm']),
    expectedUnitDisplay: 'ppm',
  }),
  lel: Object.freeze({
    label: 'LEL',
    min: 0,
    maxExclusive: 10,
    expectedUnits: Object.freeze(['%lel', 'lel%']),
    expectedUnitDisplay: '%LEL',
  }),
});

const PLAIN_DECIMAL_RE = /^-?\d{1,6}(?:\.\d{1,6})?$/;
const GREATER_THAN_NUMBER_RE = /^>\d+(?:\.\d+)?$/;
const FOUR_DIGIT_CODE_RE = /^\d{4}$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function formatRaw(value) {
  if (value === undefined) {
    return 'undefined';
  }
  if (value === null) {
    return 'null';
  }
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  try {
    return `${typeof value}:${JSON.stringify(value)}`;
  } catch {
    return typeof value;
  }
}

function parseReadingValue(raw) {
  if (raw === null || raw === undefined) {
    return { kind: 'missing', raw };
  }
  if (typeof raw !== 'string') {
    return { kind: 'unreadable', raw };
  }

  const trimmed = raw.replace(/^ +| +$/g, '');
  if (trimmed === '') {
    return { kind: 'missing', raw };
  }

  const compactUpper = trimmed.replace(/ /g, '').toUpperCase();
  if (
    compactUpper === 'OL' ||
    compactUpper === 'OVER' ||
    compactUpper === 'OVERRANGE' ||
    compactUpper === 'OVER-RANGE' ||
    GREATER_THAN_NUMBER_RE.test(compactUpper)
  ) {
    return { kind: 'over_range', raw: trimmed };
  }

  if (!PLAIN_DECIMAL_RE.test(trimmed)) {
    return { kind: 'unreadable', raw: trimmed };
  }

  const numericValue = Number(trimmed);
  if (!Number.isFinite(numericValue)) {
    return { kind: 'unreadable', raw: trimmed };
  }

  return {
    kind: 'number',
    value: Object.is(numericValue, -0) ? 0 : numericValue,
    hasLeadingMinus: trimmed.startsWith('-'),
    raw: trimmed,
  };
}

function normalizeUnit(unit) {
  if (typeof unit !== 'string') {
    return null;
  }
  return unit.replace(/ /g, '').toLowerCase();
}

function createReasonRecorder() {
  const reasons = [];
  const seenCrewKeys = new Set();

  function add(code, severity, crewMessage, supervisorMessage) {
    const crewKey = `${severity}|${code}|${crewMessage}`;
    if (!seenCrewKeys.has(crewKey)) {
      seenCrewKeys.add(crewKey);
      reasons.push({
        code,
        severity,
        audience: AUDIENCES.CREW,
        message: crewMessage,
      });
    }
    reasons.push({
      code,
      severity,
      audience: AUDIENCES.SUPERVISOR,
      message: supervisorMessage,
    });
  }

  return { reasons, add };
}

function evaluateParsedReading(gasKey, parsed, sourceLabel, recorder) {
  const spec = GAS_THRESHOLDS[gasKey];

  if (parsed.kind === 'over_range') {
    recorder.add(
      'READING_OVER_RANGE',
      OUTCOMES.STOP,
      'One or more gas readings are over range. Do not enter.',
      `${sourceLabel} ${spec.label} reading "${parsed.raw}" is over range.`
    );
    return;
  }

  if (parsed.kind === 'missing') {
    recorder.add(
      'READING_MISSING',
      OUTCOMES.RECHECK,
      'One or more gas readings are missing or unreadable. Recheck required.',
      `${sourceLabel} ${spec.label} reading is missing or blank.`
    );
    return;
  }

  if (parsed.kind === 'unreadable') {
    recorder.add(
      'READING_UNREADABLE',
      OUTCOMES.RECHECK,
      'One or more gas readings are missing or unreadable. Recheck required.',
      `${sourceLabel} ${spec.label} reading (${formatRaw(parsed.raw)}) is unreadable.`
    );
    return;
  }

  if (gasKey === 'o2') {
    if (parsed.value < spec.min || parsed.value > spec.max) {
      recorder.add(
        'READING_OUT_OF_RANGE',
        OUTCOMES.STOP,
        'One or more gas readings are out of range. Do not enter.',
        `${sourceLabel} O2 reading "${parsed.raw}" is out of range (required ${spec.min} to ${spec.max}).`
      );
    }
    return;
  }

  if (parsed.value >= spec.maxExclusive) {
    recorder.add(
      'READING_OUT_OF_RANGE',
      OUTCOMES.STOP,
      'One or more gas readings are out of range. Do not enter.',
      `${sourceLabel} ${spec.label} reading "${parsed.raw}" is at or above the STOP limit (${spec.maxExclusive}).`
    );
    return;
  }

  if (parsed.value < spec.min || parsed.hasLeadingMinus) {
    recorder.add(
      'READING_NEGATIVE',
      OUTCOMES.RECHECK,
      'One or more gas readings are invalid. Recheck required.',
      `${sourceLabel} ${spec.label} reading "${parsed.raw}" is negative.`
    );
  }
}

function evaluateUnit(gasKey, rawUnit, recorder) {
  const spec = GAS_THRESHOLDS[gasKey];
  const normalized = normalizeUnit(rawUnit);

  if (normalized === null || normalized === '') {
    recorder.add(
      'UNIT_MISSING',
      OUTCOMES.RECHECK,
      'Detector unit could not be verified. Recheck required.',
      `Photo ${spec.label} unit (${formatRaw(rawUnit)}) is missing (expected ${spec.expectedUnitDisplay}).`
    );
    return;
  }

  if (!spec.expectedUnits.includes(normalized)) {
    recorder.add(
      'UNIT_UNEXPECTED',
      OUTCOMES.RECHECK,
      'Detector unit could not be verified. Recheck required.',
      `Photo ${spec.label} unit ${formatRaw(rawUnit)} is unexpected (expected ${spec.expectedUnitDisplay}).`
    );
  }
}

function evaluateControlCode(controlCode, photo, recorder) {
  const hasControlCodeObj = isPlainObject(controlCode);
  const hasPhotoObj = isPlainObject(photo);

  if (!hasControlCodeObj) {
    recorder.add(
      'CONTROL_CODE_DETAILS_MISSING',
      OUTCOMES.RECHECK,
      'Control code could not be verified. Recheck required.',
      'Control code details are missing or invalid.'
    );
  }

  const expected = hasControlCodeObj ? controlCode.expected : undefined;
  const observed = hasPhotoObj ? photo.controlCode : undefined;

  const expectedValid = typeof expected === 'string' && FOUR_DIGIT_CODE_RE.test(expected);
  const observedValid = typeof observed === 'string' && FOUR_DIGIT_CODE_RE.test(observed);

  if (hasControlCodeObj && !expectedValid) {
    recorder.add(
      'CONTROL_CODE_EXPECTED_INVALID',
      OUTCOMES.RECHECK,
      'Control code could not be verified. Recheck required.',
      `Expected control code (${formatRaw(expected)}) is missing or not a 4-digit string.`
    );
  }

  if (hasPhotoObj && !observedValid) {
    recorder.add(
      'CONTROL_CODE_PHOTO_INVALID',
      OUTCOMES.RECHECK,
      'Control code could not be verified. Recheck required.',
      `Photo control code (${formatRaw(observed)}) is missing or not a 4-digit string (expected ${formatRaw(expected)}).`
    );
  }

  if (expectedValid && observedValid && expected !== observed) {
    recorder.add(
      'CONTROL_CODE_MISMATCH',
      OUTCOMES.RECHECK,
      'Control code does not match. Recheck required.',
      `Control code mismatch: expected "${expected}" does not match photo "${observed}".`
    );
  }

  if (hasControlCodeObj) {
    if (controlCode.expired === true) {
      recorder.add(
        'CONTROL_CODE_EXPIRED',
        OUTCOMES.RECHECK,
        'Control code has expired. Recheck required with a new code.',
        'Control code is expired.'
      );
    } else if (controlCode.expired !== false) {
      recorder.add(
        'CONTROL_CODE_EXPIRED_INVALID',
        OUTCOMES.RECHECK,
        'Control code could not be verified. Recheck required.',
        `Control code expired status (${formatRaw(controlCode.expired)}) is not a strict boolean.`
      );
    }

    if (controlCode.used === true) {
      recorder.add(
        'CONTROL_CODE_USED',
        OUTCOMES.RECHECK,
        'Control code has already been used. Recheck required with a new code.',
        'Control code has already been used.'
      );
    } else if (controlCode.used !== false) {
      recorder.add(
        'CONTROL_CODE_USED_INVALID',
        OUTCOMES.RECHECK,
        'Control code could not be verified. Recheck required.',
        `Control code used status (${formatRaw(controlCode.used)}) is not a strict boolean.`
      );
    }
  }
}

function evaluatePhotoMetadata(photo, recorder) {
  const { displayState, photoProblem, simulationMarker } = photo;

  if (typeof displayState !== 'string' || displayState.trim() === '') {
    recorder.add(
      'DISPLAY_STATE_MISSING',
      OUTCOMES.RECHECK,
      'Gas detector display state could not be verified. Recheck required.',
      `Detector display state (${formatRaw(displayState)}) is missing or invalid (expected "normal").`
    );
  } else {
    const normalizedState = displayState
      .trim()
      .toLowerCase()
      .replace(/[\s_-]+/g, '_');

    if (
      normalizedState.includes('alarm') ||
      normalizedState === 'over_range' ||
      normalizedState === 'overrange'
    ) {
      recorder.add(
        'DISPLAY_STATE_STOP',
        OUTCOMES.STOP,
        'Gas detector display indicates an alarm or over-range condition. Do not enter.',
        `Detector display state is "${displayState}".`
      );
    } else if (displayState !== 'normal') {
      recorder.add(
        'DISPLAY_STATE_ABNORMAL',
        OUTCOMES.RECHECK,
        'Gas detector display is not in normal state. Recheck required.',
        `Detector display state is "${displayState}" (expected "normal").`
      );
    }
  }

  if (photoProblem !== 'none') {
    recorder.add(
      'PHOTO_PROBLEM',
      OUTCOMES.RECHECK,
      'Detector photo could not be verified. Retake a clear photo.',
      `Photo problem reported: ${formatRaw(photoProblem)} (expected "none").`
    );
  }

  if (simulationMarker !== true) {
    recorder.add(
      'SIMULATION_MARKER_INVALID',
      OUTCOMES.RECHECK,
      'Required training card marker was not verified. Recheck required.',
      `Simulation marker (${formatRaw(simulationMarker)}) is not strict boolean true.`
    );
  }
}

function evaluateGasCheck(input) {
  const recorder = createReasonRecorder();

  if (!isPlainObject(input)) {
    recorder.add(
      'INPUT_INVALID',
      OUTCOMES.RECHECK,
      'Gas check data is incomplete. Recheck required.',
      `Gas check input (${formatRaw(input)}) is missing or not an object.`
    );
    return {
      outcome: OUTCOMES.RECHECK,
      reasons: recorder.reasons,
    };
  }

  const typedParsed = {};
  const photoParsed = {};

  if (!isPlainObject(input.typed)) {
    recorder.add(
      'TYPED_READINGS_MISSING',
      OUTCOMES.RECHECK,
      'Typed gas readings are missing. Recheck required.',
      `Typed readings container (${formatRaw(input.typed)}) is missing or not an object.`
    );
  } else {
    for (const gasKey of GAS_KEYS) {
      const parsed = parseReadingValue(input.typed[gasKey]);
      typedParsed[gasKey] = parsed;
      evaluateParsedReading(gasKey, parsed, 'Typed', recorder);
    }
  }

  if (!isPlainObject(input.photo)) {
    recorder.add(
      'PHOTO_MISSING',
      OUTCOMES.RECHECK,
      'Detector photo data is missing. Recheck required.',
      `Photo container (${formatRaw(input.photo)}) is missing or not an object.`
    );
  } else {
    if (!isPlainObject(input.photo.readings)) {
      recorder.add(
        'PHOTO_READINGS_MISSING',
        OUTCOMES.RECHECK,
        'Detector photo readings are missing. Recheck required.',
        `Photo readings container (${formatRaw(input.photo.readings)}) is missing or not an object.`
      );
    } else {
      for (const gasKey of GAS_KEYS) {
        const entry = input.photo.readings[gasKey];
        if (!isPlainObject(entry)) {
          const spec = GAS_THRESHOLDS[gasKey];
          recorder.add(
            'PHOTO_READING_ENTRY_MISSING',
            OUTCOMES.RECHECK,
            'One or more gas readings are missing or unreadable. Recheck required.',
            `Photo ${spec.label} reading entry (${formatRaw(entry)}) is missing or not an object.`
          );
          continue;
        }
        const parsed = parseReadingValue(entry.value);
        photoParsed[gasKey] = parsed;
        evaluateParsedReading(gasKey, parsed, 'Photo', recorder);
        evaluateUnit(gasKey, entry.unit, recorder);
      }
    }

    evaluatePhotoMetadata(input.photo, recorder);
  }

  for (const gasKey of GAS_KEYS) {
    const t = typedParsed[gasKey];
    const p = photoParsed[gasKey];
    if (t && p && t.kind === 'number' && p.kind === 'number' && t.value !== p.value) {
      const spec = GAS_THRESHOLDS[gasKey];
      recorder.add(
        'READING_MISMATCH',
        OUTCOMES.RECHECK,
        'Typed gas readings do not match the detector photo. Recheck required.',
        `${spec.label} mismatch: typed "${t.raw}" does not equal photo "${p.raw}".`
      );
    }
  }

  evaluateControlCode(input.controlCode, input.photo, recorder);

  let outcome = OUTCOMES.NO_STOP_FOUND;
  if (recorder.reasons.some((r) => r.severity === OUTCOMES.STOP)) {
    outcome = OUTCOMES.STOP;
  } else if (recorder.reasons.some((r) => r.severity === OUTCOMES.RECHECK)) {
    outcome = OUTCOMES.RECHECK;
  }

  return {
    outcome,
    reasons: recorder.reasons,
  };
}

function evaluateTypedReadings(typed) {
  const recorder = createReasonRecorder();

  if (!isPlainObject(typed)) {
    recorder.add(
      'TYPED_READINGS_MISSING',
      OUTCOMES.RECHECK,
      'Typed gas readings are missing. Enter all four gas readings before locking.',
      `Typed readings container (${formatRaw(typed)}) is missing or not an object.`
    );
    return {
      status: 'INVALID',
      outcome: null,
      canLock: false,
      issueCode: false,
      reasons: recorder.reasons,
    };
  }

  for (const gasKey of GAS_KEYS) {
    const parsed = parseReadingValue(typed[gasKey]);
    evaluateParsedReading(gasKey, parsed, 'Typed', recorder);
  }

  if (recorder.reasons.some((r) => r.severity === OUTCOMES.STOP)) {
    return {
      status: OUTCOMES.STOP,
      outcome: OUTCOMES.STOP,
      canLock: true,
      issueCode: false,
      reasons: recorder.reasons,
    };
  }

  if (
    recorder.reasons.some(
      (r) => r.code === 'READING_MISSING' || r.code === 'READING_UNREADABLE'
    )
  ) {
    return {
      status: 'INVALID',
      outcome: null,
      canLock: false,
      issueCode: false,
      reasons: recorder.reasons,
    };
  }

  if (recorder.reasons.some((r) => r.code === 'READING_NEGATIVE')) {
    return {
      status: OUTCOMES.RECHECK,
      outcome: OUTCOMES.RECHECK,
      canLock: true,
      issueCode: false,
      reasons: recorder.reasons,
    };
  }

  return {
    status: 'IN_RANGE',
    outcome: null,
    canLock: true,
    issueCode: true,
    reasons: [],
  };
}

module.exports = {
  OUTCOMES,
  AUDIENCES,
  GAS_THRESHOLDS,
  evaluateGasCheck,
  evaluateTypedReadings,
};
