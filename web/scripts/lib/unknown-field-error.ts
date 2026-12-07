/**
 * Recognise an EmDash REST "this collection has no such field" failure for one specific field.
 *
 * A generic `VALIDATION_ERROR` is deliberately NOT enough: it also covers bad slugs, stale `_rev`s,
 * malformed values and so on, and retrying without a field on those would silently hide a real
 * problem. The message must name the field and say it is unknown / unrecognised / not defined.
 */
export function isUnknownFieldError(message: string, field: string): boolean {
	if (!message.includes(field)) return false;
	return /unknown field|unrecognized|unrecognised|not a (known |valid )?field|no such field|unknown key|not defined|does not exist|unexpected (field|key|property)/i.test(
		message,
	);
}
