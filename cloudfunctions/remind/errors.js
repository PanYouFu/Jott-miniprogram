'use strict';

const ERROR_CODES = Object.freeze({
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
  INVALID_REVIEW_TIME: 'INVALID_REVIEW_TIME',
  IN_FLIGHT: 'IN_FLIGHT',
  ALREADY_RESERVED: 'ALREADY_RESERVED',
  REVIEW_UNKNOWN: 'REVIEW_UNKNOWN',
  INVALID_STATE: 'INVALID_STATE'
});

class DomainError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
  }
}

module.exports = { ERROR_CODES, DomainError };
