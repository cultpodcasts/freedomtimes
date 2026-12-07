import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { isUnknownFieldError } from './lib/unknown-field-error.ts';

describe('isUnknownFieldError', () => {
	it('matches an unknown-field message that names the field', () => {
		assert.ok(isUnknownFieldError('Unknown field "seo_image_square" in collection posts', 'seo_image_square'));
		assert.ok(isUnknownFieldError('VALIDATION_ERROR: unrecognized key seo_image_square', 'seo_image_square'));
	});

	it('does not match a generic VALIDATION_ERROR, so unrelated failures are never swallowed', () => {
		assert.equal(isUnknownFieldError('VALIDATION_ERROR: title is required', 'seo_image_square'), false);
		assert.equal(isUnknownFieldError('VALIDATION_ERROR: invalid _rev', 'seo_image_square'), false);
	});

	it('does not match an unknown-field message about a different field', () => {
		assert.equal(isUnknownFieldError('Unknown field "social_image"', 'seo_image_square'), false);
	});

	it('does not match a message that names the field without saying it is unknown', () => {
		assert.equal(isUnknownFieldError('seo_image_square must be a string', 'seo_image_square'), false);
	});
});
