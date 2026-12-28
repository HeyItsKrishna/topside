'use strict';

(function initTopsideImageUtils(root) {
  const DEFAULT_MAX_LONG_SIDE = 1600;

  function computeTargetDimensions(width, height, maxLongSide = DEFAULT_MAX_LONG_SIDE) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      throw new RangeError('Source image dimensions must be positive finite numbers.');
    }
    if (!Number.isFinite(maxLongSide) || maxLongSide <= 0) {
      throw new RangeError('maxLongSide must be a positive finite number.');
    }

    const longSide = Math.max(width, height);
    if (longSide <= maxLongSide) {
      return {
        width: Math.round(width),
        height: Math.round(height),
        resized: false,
      };
    }

    const scale = maxLongSide / longSide;
    return {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      resized: true,
    };
  }

  function formatByteSize(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) {
      throw new RangeError('Byte count must be a non-negative finite number.');
    }

    const wholeBytes = Math.round(bytes);
    if (wholeBytes < 1024) {
      return `${wholeBytes} B`;
    }

    const formattedBytes = wholeBytes.toLocaleString('en-US');
    if (wholeBytes < 1024 * 1024) {
      const kb = (wholeBytes / 1024).toFixed(1);
      return `${kb} KB (${formattedBytes} bytes)`;
    }

    const mb = (wholeBytes / (1024 * 1024)).toFixed(2);
    return `${mb} MB (${formattedBytes} bytes)`;
  }

  const api = {
    DEFAULT_MAX_LONG_SIDE,
    computeTargetDimensions,
    formatByteSize,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.TopsideImageUtils = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
