'use strict';

function createStubPhotoReader() {
  return {
    async readDetectorPhoto(_context) {
      return {
        status: 'UNVERIFIED',
        reason: 'reader not connected',
      };
    },
  };
}

module.exports = {
  createStubPhotoReader,
};
